import { visibleRecipient } from '../adapters/notifications.ts';
import { activeSessions, changed, liveCommitted } from './live.ts';
import crypto from 'node:crypto';
import type pg from 'pg';

interface CardPlace { id: string; workspace_id: string; project_id: string; board_id: string; title: string }

const cardLink = (card: Pick<CardPlace, 'id' | 'project_id' | 'board_id'>) =>
  `/projects/${card.project_id}/boards/${card.board_id}?cardId=${card.id}`;

/**
 * Tell people they were given a card. Runs inside the caller's transaction, so an alert exists only
 * when the assignment itself was saved, and a retried request cannot add a second one. The caller has
 * already locked and checked every assignee's access. Nobody is told about their own action, and a
 * second alert is not added while an earlier one for the same card is still unread.
 */
export async function notifyAssigned(client: pg.ClientBase, card: CardPlace, actorId: string, addedUserIds: readonly string[]): Promise<void> {
  const recipients = [...new Set(addedUserIds)].filter((id) => id !== actorId);
  if (recipients.length === 0) return;
  const inserted = await client.query(
    `INSERT INTO notifications AS n (id, workspace_id, project_id, user_id, type, title, body, link, read, created_at, card_id)
     SELECT r.id, $3, $4, r.user_id, 'assigned', $5, 'You were assigned to this card.', $6, FALSE, NOW(), $7
     FROM UNNEST($1::TEXT[], $2::TEXT[]) AS r(id, user_id)
     WHERE NOT EXISTS (
       SELECT 1 FROM notifications n
       WHERE n.card_id = $7 AND n.user_id = r.user_id AND n.type = 'assigned' AND n.read = FALSE
     ) RETURNING ${visibleRecipient()}`,
    [recipients.map(() => 'ntf_' + crypto.randomUUID()), recipients, card.workspace_id, card.project_id, card.title, cardLink(card), card.id],
  );
  for (const row of inserted.rows) changed('notifySessions', ...row.recipient);
}

/** Someone taken off a card no longer needs to act on its unread assignment or due-date alerts. */
export async function settleUnassigned(client: pg.ClientBase, cardId: string, removedUserIds: readonly string[]): Promise<void> {
  if (removedUserIds.length === 0) return;
  const settled = await client.query<{ recipient: string[] }>(
    `UPDATE notifications n SET read = TRUE
     WHERE card_id = $1 AND user_id = ANY($2::TEXT[]) AND type IN ('assigned', 'due') AND read = FALSE RETURNING ${visibleRecipient()}`,
    [cardId, [...removedUserIds]],
  );
  for (const row of settled.rows) changed('notifySessions', ...row.recipient);
}

/** A new due date, or a finished card, makes earlier due-date alerts wrong. */
export async function settleDueAlerts(client: pg.ClientBase, cardId: string): Promise<void> {
  const settled = await client.query<{ recipient: string[] }>(`UPDATE notifications n SET read = TRUE WHERE card_id = $1 AND type = 'due' AND read = FALSE RETURNING ${visibleRecipient()}`, [cardId]);
  for (const row of settled.rows) changed('notifySessions', ...row.recipient);
}

/** A card back from Done may need its reminder again: forget the recent ones, and the next run adds what still applies. */
export async function reopenDueAlerts(client: pg.ClientBase, cardId: string): Promise<void> {
  const settled = await client.query<{ recipient: string[] }>(`DELETE FROM notifications n WHERE card_id = $1 AND type = 'due' AND created_at > NOW() - INTERVAL '2 days' RETURNING ${visibleRecipient()}`, [cardId]);
  for (const row of settled.rows) changed('notifySessions', ...row.recipient);
}

/** Reminders wait until the morning in the workspace's own timezone. */
export const DUE_REMINDER_HOUR = 8;

/** Open cards near their due date whose assignee can still open them. The scheduled check asks the same question. */
export const reminderCards = (now: string, hour: string) => `FROM cards c
       JOIN columns col ON col.id = c.column_id AND col.category <> 'done'
       JOIN boards b ON b.id = c.board_id AND b.archived = FALSE
       JOIN projects p ON p.id = c.project_id AND p.archived = FALSE
       JOIN workspaces w ON w.id = c.workspace_id
       JOIN card_assignees ca ON ca.card_id = c.id
       WHERE c.state = 'active' AND c.duplicate_of_card_id IS NULL
         AND c.due_date BETWEEN (${now} AT TIME ZONE 'UTC')::date - 1 AND (${now} AT TIME ZONE 'UTC')::date + 2
         AND EXTRACT(HOUR FROM ${now} AT TIME ZONE w.timezone) >= ${hour}
         AND (w.owner_id = ca.user_id OR (
           EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = c.project_id AND pm.user_id = ca.user_id AND pm.status = 'active')
           AND EXISTS (SELECT 1 FROM board_grants g WHERE g.board_id = c.board_id AND g.project_id = c.project_id
             AND g.workspace_id = c.workspace_id AND g.user_id = ca.user_id)))`;

/**
 * Remind assignees the day before a card is due and again on the day. The ID is made from the card,
 * person, date and reminder, so overlapping or repeated scheduled runs add each reminder once, and a
 * changed due date gets its own reminders. A card that someone is saving right now is left for the next run, so an
 * alert can never be written from a date that has just changed. Only open cards on active boards the person can still open count.
 */
export async function createDueReminders(pool: pg.Pool, options: { now?: Date; limit?: number } = {}): Promise<{ created: number }> {
  const now = options.now ?? new Date();
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const result = await pool.query(
    `WITH due AS (
       SELECT c.id AS card_id, c.title, c.board_id, c.project_id, c.workspace_id, ca.user_id,
              c.due_date - ($1::timestamptz AT TIME ZONE w.timezone)::date AS days_left,
              'ntf_due_' || md5(c.id || ':' || ca.user_id || ':' || c.due_date::text || ':'
                || (c.due_date - ($1::timestamptz AT TIME ZONE w.timezone)::date)::text) AS id
       ${reminderCards('$1::timestamptz', '$2')}
       ORDER BY c.id FOR SHARE OF c SKIP LOCKED
     ), fresh AS (
       SELECT * FROM due WHERE days_left IN (0, 1)
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.id = due.id)
       ORDER BY days_left, card_id, user_id LIMIT $3
     )
     INSERT INTO notifications (id, workspace_id, project_id, user_id, type, title, body, link, read, created_at, card_id)
     SELECT id, workspace_id, project_id, user_id, 'due', title,
            CASE days_left WHEN 0 THEN 'This card is due today.' ELSE 'This card is due tomorrow.' END,
            '/projects/' || project_id || '/boards/' || board_id || '?cardId=' || card_id, FALSE, $1::timestamptz, card_id
     FROM fresh
     ON CONFLICT (id) DO NOTHING RETURNING ${activeSessions('notifications.user_id', 'recipient')}`,
    [now, DUE_REMINDER_HOUR, limit],
  );
  for (const row of result.rows) changed('notifySessions', ...row.recipient);
  liveCommitted();
  // "Due today" replaces "due tomorrow". A separate statement, so it never holds alert rows while waiting for a card.
  const settled = await pool.query<{ recipient: string[] }>(
    `UPDATE notifications n SET read = TRUE
     WHERE n.type = 'due' AND n.read = FALSE AND EXISTS (
       SELECT 1 FROM notifications newer
       WHERE newer.type = 'due' AND newer.card_id = n.card_id AND newer.user_id = n.user_id AND newer.created_at > n.created_at) RETURNING ${visibleRecipient()}`,
  );
  for (const row of settled.rows) changed('notifySessions', ...row.recipient);
  return { created: result.rowCount ?? 0 };
}

/**
 * Tell a card's assignees that its GitHub pull request was merged or closed. GitHub is the source, so nobody
 * is skipped as "the person who did it". The ID is made from the facts, so a repeat adds nothing. The card
 * title is the heading, as in the other alerts; the pull request title stays on the card. Runs inside the
 * caller's transaction and reaches only people who can open the card now.
 */
export async function notifyPullRequestFinished(
  client: pg.ClientBase, card: CardPlace, pr: { id: string; number: number; state: 'merged' | 'closed'; updatedAt: Date },
): Promise<void> {
  const sent = await client.query(
    `INSERT INTO notifications (id, workspace_id, project_id, user_id, type, title, body, link, read, created_at, card_id)
     SELECT 'ntf_pr_' || md5($1 || ':' || ca.user_id || ':' || $5), $2, $3, ca.user_id, 'system', $6, $7, $8, FALSE, NOW(), $1
     FROM card_assignees ca JOIN workspaces w ON w.id = $2
     WHERE ca.card_id = $1 AND (w.owner_id = ca.user_id OR (
       EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id = $3 AND pm.user_id = ca.user_id AND pm.status = 'active')
       AND EXISTS (SELECT 1 FROM board_grants g WHERE g.board_id = $4 AND g.project_id = $3 AND g.workspace_id = $2 AND g.user_id = ca.user_id)))
     ON CONFLICT (id) DO NOTHING RETURNING ${activeSessions('notifications.user_id', 'recipient')}`,
    [card.id, card.workspace_id, card.project_id, card.board_id, `${pr.id}:${pr.state}:${pr.updatedAt.toISOString()}`, card.title,
      `Pull request #${pr.number} was ${pr.state === 'merged' ? 'merged' : 'closed without merging'}.`, cardLink(card)],
  );
  for (const row of sent.rows) changed('notifySessions', ...row.recipient);
}
