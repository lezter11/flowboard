import type pg from 'pg';
import { approvalColumnReady } from './boards.ts';
import { githubTablesReady } from './github.ts';

/** Used only after the viewer has access to board b in project p and workspace w. */
export async function boardChangeSql(pool: pg.Pool, probe = false): Promise<string> {
  const approval = !probe || await approvalColumnReady(pool);
  const github = !probe || await githubTablesReady(pool);

  // A pull request may change without a card edit. Its timestamp and ID determine
  // which state appears when several pull requests link to the same card.
  const pulls = github ? `(SELECT array_agg(ROW(cp.card_id, pr.id, pr.state, pr.github_updated_at)
      ORDER BY cp.card_id, pr.id)
     FROM active c JOIN card_pull_requests cp ON cp.card_id = c.id
     JOIN github_pull_requests pr ON pr.id = cp.pull_request_id
       AND pr.project_id = cp.project_id AND pr.workspace_id = cp.workspace_id
     WHERE cp.project_id = p.id AND cp.workspace_id = w.id)` : 'NULL';
  const connection = github ? `(SELECT ROW(g.id, g.version)::text FROM project_github_connections g
    WHERE g.project_id = p.id AND g.status = 'active')` : 'NULL';

  // The card version covers description edits, including checklist changes.
  // Keep long descriptions out of the sort. Hash each card before combining
  // them so that every filtered page is covered with a bounded sort key.
  return `md5(ROW(
    viewer.id, b.id, b.name, b.description, b.archived, b.created_at, b.updated_at,
    b.structure_version, b.snapshot_version, b.access_revision,
    p.id, p.name, p.key_prefix, p.archived, w.id, w.owner_id, w.timezone,
    (statement_timestamp() AT TIME ZONE w.timezone)::date, ${connection},
    (SELECT array_agg(ROW(col.id, col.name, col.category, col.color, col.tone, col.position) ORDER BY col.id)
     FROM columns col WHERE col.board_id = b.id AND col.deleted_at IS NULL),
    (SELECT display_name FROM users WHERE id = w.owner_id),
    -- Even an unassigned member can change the number next to a same-name assignee.
    (SELECT array_agg(ROW(pm.user_id, pm.status, pm.role, pm.created_at, u.display_name) ORDER BY pm.user_id)
     FROM project_memberships pm JOIN users u ON u.id = pm.user_id WHERE pm.project_id = p.id),
    (WITH active AS (
       SELECT c.id, md5(ROW(c.id, c.column_id, c.version, c.card_number, c.position,
         c.due_date, c.priority, c.created_at, c.updated_at, ${approval ? 'c.approval' : 'NULL'})::text) AS token
       FROM cards c WHERE c.board_id = b.id AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
     )
     SELECT md5(ROW(
       (SELECT string_agg(token, '' ORDER BY id) FROM active),
       (SELECT array_agg(ROW(card_id,n) ORDER BY card_id) FROM (
         -- Counted per card through its index. A join could read every comment there is, once for each board.
         SELECT id AS card_id, (SELECT count(*) FROM comments WHERE card_id=active.id AND deleted_at IS NULL) AS n FROM active
       ) comments_by_card WHERE n > 0),
       (SELECT array_agg(ROW(card_id,n) ORDER BY card_id) FROM (
         SELECT id AS card_id, (SELECT count(*) FROM card_images WHERE card_id=active.id) AS n FROM active
       ) images_by_card WHERE n > 0),
       (SELECT array_agg(ROW(ca.card_id, u.id, u.display_name, u.avatar_url) ORDER BY ca.card_id,u.id)
        FROM active JOIN card_assignees ca ON ca.card_id=active.id JOIN users u ON u.id=ca.user_id),
       ${pulls}
     )::text))
  )::text)`;
}
