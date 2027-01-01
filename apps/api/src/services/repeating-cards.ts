import { boardChanged, boardReaders, liveCheckpoint, liveCommitted } from './live.ts';
import type pg from 'pg';
import type { Card } from '@flowboard/contracts';
import { createCard } from '../adapters/cards.ts';
import { acquireWriteGrantLock, acquireWritableProjectContextLock } from '../adapters/rbac.ts';
import { lockSelectedAssignees } from './assignee-locks.ts';
import { HttpError } from '../http/errors.ts';

export function nextDue(due: string, today: string, frequency: NonNullable<Card['repeat']>, day: number) {
  const date = new Date(due + 'T00:00:00Z');
  const now = new Date(today + 'T00:00:00Z');
  if (frequency === 'monthly') {
    // Keep the original day so February does not permanently move a 31st to the 28th.
    date.setTime(now.getTime());
    date.setUTCDate(1);
    if (due.slice(0, 7) === today.slice(0, 7)) date.setUTCMonth(date.getUTCMonth() + 1);
    for (;;) {
      const end = new Date(date);
      end.setUTCMonth(end.getUTCMonth() + 1, 0);
      date.setUTCDate(Math.min(day, end.getUTCDate()));
      if (date > now) break;
      date.setUTCMonth(date.getUTCMonth() + 1, 1);
    }
  } else {
    const step = frequency === 'weekly' ? 7 : 1;
    const elapsed = (now.getTime() - date.getTime()) / 86400000;
    date.setUTCDate(date.getUTCDate() + (Math.floor(elapsed / step) + 1) * step);
  }
  if (date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}

export function resetChecks(description: string) {
  let code = false;
  return description.split('\n').map(line => {
    if (/^[ \t]*```[^`]*$/.test(line)) code = !code;
    return code ? line : line.replace(/^([ \t]*[-*+][ \t]+\[)[xX](?=\][ \t]+[^ \t\r])/, '$1 ');
  }).join('\n');
}

interface Candidate {
  id: string;
  board_id: string;
  project_id: string;
  version: number;
  actor: string;
  ids: string[];
}

async function advance(client: pg.PoolClient, item: Candidate) {
  const {id, actor, board_id: board, project_id: project} = item;
  const users = await client.query(`SELECT id FROM users WHERE id=ANY($1::text[])
    AND suspended_at IS NULL AND email NOT LIKE 'deleted-%@deleted.invalid' ORDER BY id FOR SHARE`,
    [[actor, ...item.ids]]);
  const active = new Set(users.rows.map(user => user.id));
  if (!active.has(actor)) return;
  await acquireWriteGrantLock(client, project, actor, 'member', board);
  const selection = await lockSelectedAssignees(client, project, board, item.ids);
  const eligible = item.ids.filter(uid => active.has(uid) && !selection.reasons.some(reason => reason.userId === uid));
  await acquireWritableProjectContextLock(client, project, board);
  const result = await client.query<{
    title:string; description:string | null; priority:Card['priority']; column_id:string;
    due:string; today:string; structure_version:number;
    repeat_rule:{frequency:NonNullable<Card['repeat']>; day:number};
  }>(`SELECT c.title,c.description,c.priority,c.column_id,c.repeat_rule,b.structure_version,
      to_char(c.due_date,'YYYY-MM-DD') due,
      to_char(now() AT TIME ZONE (c.repeat_rule->>'zone'),'YYYY-MM-DD') today
    FROM cards c JOIN boards b ON b.id=c.board_id
    WHERE c.id=$1 AND c.board_id=$2 AND c.project_id=$3 AND c.version=$4
      AND c.state='active' AND c.repeat_rule->>'actor'=$5 AND c.duplicate_of_card_id IS NULL
      AND ARRAY(SELECT user_id FROM card_assignees WHERE card_id=c.id ORDER BY user_id)=$6::text[]
    FOR UPDATE OF c`, [id,board,project,item.version,actor,item.ids]);
  const row = result.rows[0];
  if (!row || !row.due || row.due > row.today) return;
  const rule = row.repeat_rule;
  const dueDate = nextDue(row.due,row.today,rule.frequency,rule.day);
  if (!dueDate) {
    const finished = await client.query(`UPDATE cards SET repeat_rule=NULL, version=version+1, updated_at=now()
      WHERE id=$1 RETURNING ${boardReaders('cards')}`, [id]);
    boardChanged(board, finished.rows[0]!.readers);
    return;
  }
  const copy = await createCard(client, board, {
    title:row.title, description:resetChecks(row.description ?? ''), priority:row.priority,
    columnId:row.column_id, expectedBoardVersion:row.structure_version,
    dueDate, assigneeIds:eligible,
  }, actor, {type: 'schedule'}, {...selection,userIds:eligible,reasons:[]});
  await client.query(`UPDATE cards SET repeat_rule=NULL, version=version+1, updated_at=now() WHERE id=$1`, [id]);
  await client.query('UPDATE cards SET repeat_rule=$2 WHERE id=$1', [copy.id,rule]);
}

/** Cards whose repeat can run now. The scheduled check asks the same question. */
export const repeatCandidates = `FROM cards c JOIN boards b ON b.id=c.board_id JOIN projects p ON p.id=c.project_id
    JOIN workspaces w ON w.id=c.workspace_id
    JOIN users u ON u.id=c.repeat_rule->>'actor' AND u.suspended_at IS NULL
      AND u.email NOT LIKE 'deleted-%@deleted.invalid'
    WHERE c.repeat_rule IS NOT NULL AND c.state='active' AND c.duplicate_of_card_id IS NULL
      AND (w.owner_id=c.repeat_rule->>'actor' OR EXISTS (
        SELECT 1 FROM project_memberships m JOIN board_grants g
          ON g.project_id=m.project_id AND g.user_id=m.user_id
        WHERE m.project_id=c.project_id AND g.board_id=c.board_id
          AND m.user_id=c.repeat_rule->>'actor' AND m.status='active' AND m.role<>'viewer'))
      AND NOT b.archived AND NOT p.archived
      AND c.due_date <= (now() AT TIME ZONE (c.repeat_rule->>'zone'))::date`;

export async function repeatCards(pool: pg.Pool) {
  const ready = await pool.query("SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('cards') AND attname='repeat_rule' AND NOT attisdropped");
  if (!ready.rowCount) return;
  const candidates = await pool.query<Candidate>(`SELECT c.id,c.board_id,c.project_id,c.version,c.repeat_rule->>'actor' actor,
      ARRAY(SELECT user_id FROM card_assignees WHERE card_id=c.id ORDER BY user_id) ids
    ${repeatCandidates}
    -- A permanently failing card must not reserve the front of every batch.
    ORDER BY random() LIMIT 50`);
  let unexpectedFailures = 0;
  for (const item of candidates.rows) {
    const client = await pool.connect();
    const discard = liveCheckpoint();
    try {
      await client.query('BEGIN');
      await advance(client,item);
      await client.query('COMMIT');
      liveCommitted();
    } catch (error) {
      discard();
      await client.query('ROLLBACK').catch(() => {});
      if (error instanceof HttpError && [403,404].includes(error.status)) continue;
      if (error instanceof HttpError && [409,422].includes(error.status)) {
        console.warn(JSON.stringify({event:'repeat_skipped', code:error.code}));
        continue;
      }
      unexpectedFailures++;
    } finally {
      client.release();
    }
  }
  if (unexpectedFailures) throw new Error('Some repeating cards could not be created.');
}
