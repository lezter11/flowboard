import { schemaReady } from './schema-ready.ts';
import type pg from 'pg';
import { HttpError } from '../http/errors.ts';
import { acquireWritableProjectContextLock, acquireWriteGrantLock } from './rbac.ts';
import { lockBoardAccess } from './board-grants-foundation.ts';
import { moveCard } from './cards.ts';
import type { PullRequestEvent } from '../services/github-webhook.ts';

type Rule = { opened: string | null; merged: string | null; revision: string | null };

export async function movesReady(db: pg.ClientBase) {
  return schemaReady('pr-moves', async () => {
    const result = await db.query(`SELECT bool_and(coalesce(
      has_table_privilege(to_regclass('board_pr_moves'), permission), false)) AS ready
      FROM unnest(ARRAY['SELECT','INSERT','UPDATE']) AS required(permission)`);
    return result.rows[0].ready === true;
  });
}

export async function settings(db: pg.ClientBase, board: string, actor: string, input?: Rule) {
  // The settings upsert references the manager. Lock that user before the
  // workspace and grants so removal cannot hold the FK target behind us.
  if (input && !(await db.query(`SELECT id FROM users WHERE id=$1 AND suspended_at IS NULL
    AND email NOT LIKE 'deleted-%@deleted.invalid' FOR SHARE`,[actor])).rowCount) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }
  const { projectId } = await lockBoardAccess(db, board, actor);
  await acquireWriteGrantLock(db, projectId, actor, 'manager', board);
  if (!await movesReady(db)) {
    if (input) throw HttpError.conflict('PR_MOVES_UNAVAILABLE', 'Pull request moves are unavailable.');
    return null;
  }
  if (input) await acquireWritableProjectContextLock(db, projectId, board);
  const columns = (await db.query<{id:string; name:string}>(
    'SELECT id,name FROM columns WHERE board_id=$1 AND deleted_at IS NULL ORDER BY position,id', [board])).rows;
  const current = (await db.query<Rule>('SELECT opened,merged,revision FROM board_pr_moves WHERE board_id=$1', [board])).rows[0];
  const active = (id?: string | null) => columns.find(column => column.id === id)?.id ?? null;
  if (!input) return { columns, opened: active(current?.opened), merged: active(current?.merged), revision: current?.revision ?? null };
  if ((current?.revision ?? null) !== input.revision) throw HttpError.conflict('STALE_VERSION','Reopen board options to see the latest changes.');
  for (const id of [input.opened,input.merged]) {
    if (id !== null && !columns.some(column => column.id === id)) throw HttpError.badRequest('Choose a column on this board.');
  }
  const revision = crypto.randomUUID();
  await db.query(`INSERT INTO board_pr_moves(board_id,configured_by,opened,merged,revision) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(board_id) DO UPDATE SET configured_by=$2,opened=$3,merged=$4,revision=$5`,
    [board,actor,input.opened,input.merged,revision]);
  return { columns, ...input, revision };
}

export function moveTrigger(event: Pick<PullRequestEvent,'action'|'state'|'fromPublicFork'>, previous?: string) {
  if (event.fromPublicFork || previous === 'merged') return null;
  if (!previous && event.action === 'opened' && ['open','draft'].includes(event.state)) return 'opened';
  if (event.action === 'closed' && event.state === 'merged') return 'merged';
  return null;
}

// The webhook transaction has committed. Read the rule optimistically, then
// validate its revision under the board lock after taking the permission locks.
export async function moveForPull(db: pg.ClientBase, card: string, board: string, project: string,
  trigger: 'opened' | 'merged', event: PullRequestEvent, pullId: string, revision: string) {
  const rule = (await db.query<{configured_by:string; destination:string}>(
    `SELECT configured_by, ${trigger === 'opened' ? 'opened' : 'merged'} AS destination
     FROM board_pr_moves WHERE board_id=$1 AND revision=$2`, [board,revision])).rows[0];
  if (!rule?.destination) return;
  const actor = rule.configured_by;
  if (!(await db.query(`SELECT id FROM users WHERE id=$1 AND suspended_at IS NULL
    AND email NOT LIKE 'deleted-%@deleted.invalid' FOR SHARE`,[actor])).rowCount) return;
  await acquireWriteGrantLock(db, project, actor, 'manager', board);
  await acquireWritableProjectContextLock(db, project, board);
  const row = (await db.query<{version:number; structure_version:number}>(
    `SELECT c.version,b.structure_version FROM cards c JOIN boards b ON b.id=c.board_id
     JOIN columns src ON src.id=c.column_id AND src.board_id=b.id
     JOIN columns dst ON dst.id=$3 AND dst.board_id=b.id
     WHERE c.id=$1 AND b.id=$2 AND b.project_id=$4 AND c.project_id=$4
       AND EXISTS (SELECT FROM board_pr_moves WHERE board_id=b.id AND revision=$7)
       AND EXISTS (SELECT FROM card_pull_requests cp JOIN github_pull_requests pr ON pr.id=cp.pull_request_id
         WHERE cp.card_id=c.id AND pr.id=$8 AND pr.state=$9 AND pr.github_updated_at >= $5)
       AND c.state='active' AND c.duplicate_of_card_id IS NULL AND NOT b.archived
       AND src.deleted_at IS NULL AND dst.deleted_at IS NULL AND src.category <> 'done'
       AND dst.position > src.position
       AND NOT EXISTS (SELECT FROM activity_log a WHERE a.card_id=c.id AND a.action='card_moved'
         AND a.created_at >= $5 AND a.safe_changes->'source'->>'type' IS DISTINCT FROM 'github')
       AND (SELECT count(*) FROM card_pull_requests cp JOIN github_pull_requests pr ON pr.id=cp.pull_request_id
         WHERE cp.card_id=c.id AND pr.state IN ('open','draft')) = $6`,
    [card,board,rule.destination,project,event.updatedAt,trigger === 'opened' ? 1 : 0,revision,pullId,event.state])).rows[0];
  if (!row) return;
  await moveCard(db, card, {
    toColumnId: rule.destination, previousCardId:null, nextCardId:null,
    expectedVersion:row.version, expectedBoardVersion:row.structure_version,
  }, actor, { pullRequestNumber:event.number }, {type:'github'});
}
