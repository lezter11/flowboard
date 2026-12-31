import type pg from 'pg';
import type { ProjectOverview } from '@flowboard/contracts';
import { HttpError } from '../http/errors.ts';
import { getWorkspaceToday } from './boards.ts';

/**
 * GET /projects/:pid/overview: real counts for a project's dashboard.
 *
 * Who may read: the workspace owner, or any active project member (manager, member or viewer).
 * Which boards count: only boards the caller can read. The workspace owner reads every board in
 * the project. Anyone else reads a board only with an explicit board grant. The rule is written
 * once, in the `readable` CTE below, and every aggregate joins to it. Archived boards are left out
 * for everyone, matching the board list.
 *
 * Privacy: an unreadable board contributes nothing, not even to a total, so its name, id and card
 * counts never reach the response. Nothing is estimated: each number is a COUNT over real rows.
 *
 * Definitions (same as the board snapshot):
 *   - open: the card's column is not in the 'done' category;
 *   - overdue: open, with a due date before the workspace's today;
 *   - due soon: open, due from today to seven days later, inclusive;
 *   - unassigned open: open with no assignee.
 *
 * Recent activity: board-scoped rows on readable boards, plus project-scope rows (member, invitation,
 * brief and links events) for the owner and managers only (B-6). Members and viewers never see
 * project rows. Unscoped legacy rows are never shown. Token and invitee email are never logged, so
 * they cannot appear here.
 *
 * All reads run in one statement, so the numbers describe one moment.
 */

const READABLE_BOARDS = `
  readable AS (
    SELECT b.id
    FROM boards b
    JOIN workspaces w ON w.id = b.workspace_id
    WHERE b.project_id = $1
      AND b.archived = FALSE
      AND (
        w.owner_id = $2
        OR EXISTS (
          SELECT 1 FROM board_grants g
          WHERE g.board_id = b.id AND g.project_id = b.project_id AND g.user_id = $2
        )
      )
  )`;

export async function getProjectOverview(
  pool: pg.Pool,
  projectId: string,
  actorId: string,
): Promise<ProjectOverview> {
  const result = await pool.query(`SELECT ${overviewSql} FROM (SELECT $2::text id) viewer`, [projectId, actorId]);
  return overviewResult(result.rows[0].overview, projectId);
}

export const overviewSql = `(SELECT row_to_json(stats) FROM (
  SELECT p.id,w.timezone,(statement_timestamp() AT TIME ZONE w.timezone)::date AS today,
    (w.owner_id=viewer.id OR pm.role='manager') AS admin
  FROM projects p JOIN workspaces w ON w.id=p.workspace_id
  LEFT JOIN project_memberships pm ON pm.project_id=p.id AND pm.user_id=viewer.id AND pm.status='active'
  WHERE p.id=$1 AND (w.owner_id=viewer.id OR pm.user_id IS NOT NULL)
) ctx CROSS JOIN LATERAL (
  WITH ${READABLE_BOARDS.replaceAll('$2','viewer.id')}
  SELECT ctx.timezone,
      ARRAY(SELECT row_to_json(item) FROM (
       SELECT col.category,
              COUNT(*)::text AS active,
              COUNT(*) FILTER (WHERE c.due_date < ctx.today AND col.category <> 'done')::text AS overdue,
              COUNT(*) FILTER (
                WHERE c.due_date >= ctx.today AND c.due_date <= (ctx.today + 7) AND col.category <> 'done'
              )::text AS due_soon,
              COUNT(*) FILTER (
                WHERE col.category <> 'done'
                  AND NOT EXISTS (SELECT 1 FROM card_assignees ca WHERE ca.card_id = c.id)
              )::text AS unassigned_open
       FROM cards c
       JOIN readable r ON r.id = c.board_id
       JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
       WHERE c.project_id = ctx.id AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
       GROUP BY col.category) item) AS "cardRows",
      ARRAY(SELECT row_to_json(item) FROM (
       SELECT u.id AS user_id, u.display_name, u.avatar_url, COUNT(*)::text AS open_count
       FROM card_assignees ca
       JOIN cards c ON c.id = ca.card_id AND c.state = 'active' AND c.duplicate_of_card_id IS NULL AND c.project_id = ctx.id
       JOIN readable r ON r.id = c.board_id
       JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL AND col.category <> 'done'
       JOIN users u ON u.id = ca.user_id
       GROUP BY u.id, u.display_name, u.avatar_url
       ORDER BY COUNT(*) DESC, u.id ASC
       LIMIT 50) item) AS "assigneeRows",
      ARRAY(SELECT row_to_json(item) FROM (
       SELECT a.id, a.action, a.card_id, a.created_at, a.actor_id, u.display_name AS actor_name
       FROM activity_log a
       JOIN users u ON u.id = a.actor_id
       WHERE a.project_id = ctx.id
         AND (
           (a.visibility_scope = 'board' AND a.board_id IN (SELECT id FROM readable))
           OR (a.visibility_scope = 'project' AND ctx.admin)
         )
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT 10) item) AS "activityRows",
      (SELECT count(*) FROM readable) AS n
) stats) AS overview`;

type Totals = {
  timezone: string;
  n: number;
  cardRows: {
      category: 'todo' | 'active' | 'done';
      active: string;
      overdue: string;
      due_soon: string;
      unassigned_open: string;
    }[];
  assigneeRows: {
      user_id: string;
      display_name: string;
      avatar_url: string | null;
      open_count: string;
    }[];
  activityRows: {
      id: string;
      action: string;
      card_id: string | null;
      created_at: Date;
      actor_id: string;
      actor_name: string;
    }[];
};

export function overviewResult(data: Totals | null, projectId: string): ProjectOverview {
    if (!data) throw HttpError.notFound('Project not found.', 'NOT_FOUND');
    const today = getWorkspaceToday(data.timezone);
    const byCategory = { todo: 0, active: 0, done: 0 };
    let active = 0;
    let overdue = 0;
    let dueSoon = 0;
    let unassignedOpen = 0;
    for (const r of data.cardRows) {
      byCategory[r.category] = Number(r.active);
      active += Number(r.active);
      overdue += Number(r.overdue);
      dueSoon += Number(r.due_soon);
      unassignedOpen += Number(r.unassigned_open);
    }

    return {
      projectId,
      asOfDate: today,
      readableBoardCount: Number(data.n),
      cards: {
        active,
        byCategory,
        overdue,
        dueSoon,
        unassignedOpen,
      },
      assignees: data.assigneeRows.map((r) => ({
        userId: r.user_id,
        displayName: r.display_name,
        avatarUrl: r.avatar_url,
        openCount: Number(r.open_count),
      })),
      recentActivity: data.activityRows.map((r) => ({
        id: r.id,
        action: r.action,
        cardId: r.card_id,
        createdAt: new Date(r.created_at).toISOString(),
        actor: { id: r.actor_id, displayName: r.actor_name },
      })),
    };
}
