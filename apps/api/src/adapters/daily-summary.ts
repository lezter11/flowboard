import { schemaReady } from './schema-ready.ts';
import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Mailer } from '../services/mailer.ts';

export function unsubscribeHash(key: string) {
  return createHash('sha256').update(key).digest('hex');
}

export async function summaryAvailable(pool: pg.Pool) {
  return schemaReady('daily-summary', async () => {
    return (await pool.query(`SELECT bool_and(coalesce(has_table_privilege(to_regclass(rel),priv),false)) AS ready
      FROM (VALUES ('daily_summary'),('summary_budget')) tables(rel)
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) grants(priv)`)).rows[0].ready;
  });
}

export async function preference(pool: pg.Pool, user: string, zone?: string | null) {
  if (!await summaryAvailable(pool)) return { available: false, enabled: false };
  if (zone !== undefined) {
    await pool.query(`INSERT INTO daily_summary(user_id,timezone,enabled)
      SELECT id,coalesce($2,'UTC'),$2::text IS NOT NULL
      FROM users WHERE id=$1 AND suspended_at IS NULL AND email NOT LIKE 'deleted-%@deleted.invalid'
      ON CONFLICT(user_id) DO UPDATE SET timezone=excluded.timezone,
        enabled=excluded.enabled, unsubscribe_key=CASE WHEN excluded.enabled THEN daily_summary.unsubscribe_key
          ELSE NULL END`, [user,zone]);
  }
  const result = await pool.query('SELECT enabled FROM daily_summary WHERE user_id=$1',[user]);
  return { available: true, enabled: result.rows[0]?.enabled === true };
}

// Start with just this person's assignments and unread inbox entries. Apply the same
// live board boundary to both, including mentions on cards assigned to someone else.
const liveItems = `
WITH items AS (
  SELECT card_id,project_id,workspace_id,'task' AS kind FROM card_assignees WHERE user_id=d.user_id
  UNION ALL
  SELECT card_id,project_id,workspace_id,type FROM notifications n
  WHERE user_id=d.user_id AND NOT read AND (
    (type='assigned' AND EXISTS (SELECT FROM card_assignees a WHERE a.card_id=n.card_id AND a.user_id=d.user_id))
    OR (type='mention' AND EXISTS (SELECT FROM comments m WHERE m.id=n.comment_id
      AND m.card_id=n.card_id AND m.project_id=n.project_id AND m.workspace_id=n.workspace_id AND m.deleted_at IS NULL)))
)
SELECT kind,c.due_date,local_day,u.email,d.unsubscribe_key
FROM items i JOIN cards c ON c.id=i.card_id AND c.project_id=i.project_id AND c.workspace_id=i.workspace_id
JOIN boards b ON b.id=c.board_id AND b.project_id=c.project_id AND b.workspace_id=c.workspace_id
JOIN columns col ON col.id=c.column_id AND col.board_id=b.id AND col.deleted_at IS NULL
JOIN projects p ON p.id=b.project_id AND p.workspace_id=b.workspace_id
JOIN workspaces w ON w.id=p.workspace_id
CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE d.timezone)::date AS local_day) clock
WHERE u.suspended_at IS NULL AND u.email NOT LIKE 'deleted-%@deleted.invalid'
 AND d.enabled AND col.category<>'done' AND (kind<>'task' OR c.due_date<=local_day)
 AND NOT p.archived AND NOT b.archived AND c.state='active' AND c.duplicate_of_card_id IS NULL
 AND (w.owner_id=d.user_id OR (
   EXISTS (SELECT FROM project_memberships pm WHERE pm.project_id=p.id AND pm.user_id=d.user_id AND pm.status='active')
   AND EXISTS (SELECT FROM board_grants g WHERE g.board_id=b.id AND g.project_id=p.id
     AND g.workspace_id=w.id AND g.user_id=d.user_id)))
`;

const summarySql = `
SELECT i.email,i.unsubscribe_key,
  count(*) FILTER (WHERE kind='task' AND i.due_date<local_day) AS overdue,
  count(*) FILTER (WHERE kind='task' AND i.due_date=local_day) AS today,
  count(*) FILTER (WHERE kind='mention') AS mentions,
  count(*) FILTER (WHERE kind='assigned') AS assignments
FROM daily_summary d JOIN users u ON u.id=d.user_id
CROSS JOIN LATERAL (${liveItems}) i
WHERE d.user_id=$1 AND d.last_day=i.local_day
GROUP BY i.email,i.unsubscribe_key`;

const utcDay = "(now() AT TIME ZONE 'UTC')::date";
export const summaryDue = `enabled AND extract(hour FROM now() AT TIME ZONE timezone) BETWEEN 9 AND 11
  AND (last_day IS NULL OR last_day < (now() AT TIME ZONE timezone)::date)`;
export function summaryCap(value?: string) {
  if (value === undefined) return 250;
  const cap = Number(value);
  if (Number.isSafeInteger(cap) && cap > 0 && cap <= 250) return cap;
  console.error(JSON.stringify({event:'invalid_daily_summary_cap'}));
  throw new Error('Invalid DAILY_SUMMARY_CAP');
}

// A personal recurring outbox. Commit the slot before provider I/O. Even a timeout
// may mean accepted mail, so an ambiguous attempt consumes the slot for the day.
export async function sendSummaries(pool: pg.Pool, mailer: Mailer | null, cap = 250) {
  if (!mailer || !cap || !Number.isSafeInteger(cap) || cap < 0 || !await summaryAvailable(pool)) return;
  await pool.query(`DELETE FROM summary_budget WHERE day IN
    (SELECT day FROM summary_budget WHERE day < ${utcDay}-30 ORDER BY day LIMIT 30)`);
  await pool.query(`INSERT INTO summary_budget(day) VALUES (${utcDay}) ON CONFLICT DO NOTHING`);
  // Rank before filtering the local morning window. This leaves room for later
  // time zones even when the first region alone could use up the entire cap.
  const candidates = await pool.query(`WITH recipients AS MATERIALIZED (
    SELECT d.user_id,d.last_day,d.timezone,d.enabled FROM daily_summary d JOIN users u ON u.id=d.user_id
    WHERE d.enabled AND EXISTS (SELECT FROM daily_summary WHERE ${summaryDue})
      AND EXISTS (${liveItems})
    ORDER BY d.last_day NULLS FIRST,d.user_id
    LIMIT greatest(0, $1::integer - (SELECT attempts FROM summary_budget WHERE day=${utcDay}))
  ) SELECT user_id FROM recipients WHERE ${summaryDue}
    ORDER BY last_day NULLS FIRST,user_id LIMIT 15`,[cap]);
  let deliveryFailed = false;
  for (const {user_id} of candidates.rows) {
    // Rotate the link only for a reserved attempt.
    const key = randomUUID();
    const hash = unsubscribeHash(key);
    let day: string;
    let previousKey: string | null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const claim = await client.query(`UPDATE daily_summary SET last_day=(now() AT TIME ZONE timezone)::date
        WHERE user_id=$1 AND ${summaryDue} RETURNING user_id`,[user_id]);
      if (!claim.rowCount) {
        await client.query('ROLLBACK');
        continue;
      }
      const row = (await client.query(summarySql,[user_id])).rows[0];
      if (!row || ![row.overdue,row.today,row.mentions,row.assignments].some(Number)) {
        await client.query('COMMIT');
        continue;
      }
      const slot = await client.query(`UPDATE summary_budget SET attempts=attempts+1
        WHERE day=${utcDay} AND attempts<$1 RETURNING day::text AS day`,[cap]);
      if (!slot.rowCount) {
        await client.query('ROLLBACK');
        break;
      }
      previousKey = row.unsubscribe_key;
      await client.query('UPDATE daily_summary SET unsubscribe_key=$2 WHERE user_id=$1',[user_id,hash]);
      await client.query('COMMIT');
      day = slot.rows[0].day;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    // A preference or grant may have changed while waiting for the shared budget.
    const fresh = (await pool.query(summarySql,[user_id])).rows[0];
    if (!fresh || fresh.unsubscribe_key !== hash ||
        ![fresh.overdue,fresh.today,fresh.mentions,fresh.assignments].some(Number)) {
      // Restore the old link only if nobody disabled or replaced this subscription.
      await pool.query(`WITH restore AS (
        UPDATE daily_summary SET unsubscribe_key=$2 WHERE user_id=$1 AND unsubscribe_key=$3
      ) UPDATE summary_budget SET attempts=attempts-1 WHERE day=$4`,[user_id,previousKey,hash,day]);
      continue;
    }
    const stop = mailer.appOrigin+'/api/v1/session/unsubscribe?key='+key;
    const tasks = mailer.appOrigin+'/my-tasks';
    const inbox = mailer.appOrigin+'/inbox';
    const cards = `Overdue: ${fresh.overdue} · Due today: ${fresh.today}`;
    const unread = `Unread mentions: ${fresh.mentions} · Unread assignments: ${fresh.assignments}`;
    const outcome = await mailer.send({
      to: fresh.email, unsubscribeUrl: stop, subject: 'Your daily Flowboard summary',
      text: `${cards}\nMy tasks: ${tasks}\n\n${unread}\nInbox: ${inbox}\n\nUnsubscribe: ${stop}`,
      html: `<p>${cards}</p><a href="${tasks}">My tasks</a><p>${unread}</p><a href="${inbox}">Inbox</a><p><a href="${stop}">Unsubscribe</a></p>`,
    });
    if (outcome.status === 'retry' || (outcome.status === 'permanent' &&
        ['brevo_http_401','brevo_http_402','brevo_http_403'].includes(outcome.reason))) deliveryFailed = true;
    else if (outcome.status === 'permanent') console.warn(JSON.stringify({event:'summary_recipient_rejected'}));
  }
  if (deliveryFailed) throw new Error('Daily summary delivery failed');
}
