import type pg from 'pg';
import type { ChangeCheck, ChangeFeed } from '@flowboard/contracts';
import type { Limits } from '../services/limits.ts';
import { boardChangeSql } from './board-change.ts';
import { readableDefaultBoardJoin } from './default-board.ts';
import { visibleNotification } from './notifications.ts';
import { activeAccessiblePin, pinAccessSql, pinnedBoardsReady } from './pinned-boards.ts';
import { hashSessionToken, isLegacyGoogleEmailSession, sessionFrom } from './session.ts';
import { invalidateSchemaOnError } from './schema-ready.ts';
import { calendarError } from './boards.ts';

// Both transports must agree on membership, ownership and individual grants.
export const accessSql = `WITH my_projects AS (
      SELECT p.id FROM workspaces w JOIN projects p ON p.workspace_id=w.id WHERE w.owner_id=viewer.id
      UNION
      SELECT project_id FROM project_memberships WHERE user_id=viewer.id AND status='active'
    ), accessible AS (
      SELECT p.id,p.workspace_id,p.archived,w.owner_id,pm.role,
             ROW(p.id,p.workspace_id,p.name,p.description,p.archived,p.version,p.created_at,p.updated_at,
                 to_jsonb(p)->>'is_sample',w.owner_id=viewer.id,pm.role,dbd.id) AS summary
      FROM my_projects mine JOIN projects p ON p.id=mine.id JOIN workspaces w ON w.id=p.workspace_id
      LEFT JOIN project_memberships pm ON pm.project_id=p.id AND pm.user_id=viewer.id AND pm.status='active'
      ${readableDefaultBoardJoin('viewer.id')}
    ), readable AS (
      SELECT b.*, a.archived AS project_archived
      FROM accessible a JOIN boards b ON b.project_id=a.id AND b.workspace_id=a.workspace_id
      WHERE a.owner_id=viewer.id OR EXISTS (
        SELECT FROM board_grants g WHERE g.board_id=b.id AND g.project_id=b.project_id
          AND g.workspace_id=b.workspace_id AND g.user_id=viewer.id)
    )
`;

export async function liveAccess(pool: pg.Pool, cookie: string, boards: string[]) {
  const result = await pool.query<{ user: string; session: string; expires: number; boards: string[]; projects: string[] }>(
    `SELECT viewer.id AS "user", viewer.session, viewer.expires, allowed.*
     FROM (SELECT u.id, s.id AS session, floor(extract(epoch FROM s.expires_at)*1000)::float8 AS expires
       ${sessionFrom(cookie)}) viewer
     CROSS JOIN LATERAL (
       ${accessSql}
       SELECT ARRAY(SELECT id FROM readable WHERE id=ANY($2::text[]) ORDER BY id) AS boards,
              ARRAY(SELECT id FROM accessible ORDER BY id) AS projects
     ) allowed`, [hashSessionToken(cookie), boards]);
  return result.rows[0];
}

const pins = `(SELECT array_agg(ROW(pb.board_id,pb.project_id,b.name,p.name,pb.pinned_at) ORDER BY pb.board_id)
  FROM pinned_boards pb
  JOIN boards b ON b.id=pb.board_id AND b.project_id=pb.project_id AND b.workspace_id=pb.workspace_id
  JOIN projects p ON p.id=pb.project_id AND p.workspace_id=pb.workspace_id
  JOIN workspaces w ON w.id=pb.workspace_id
  WHERE ${activeAccessiblePin('viewer.id')})`;

const feedSql: Record<ChangeFeed, string> = {
  // Everything a row of My work shows. Board access is included because the page cursors depend on it.
  tasks: `md5(ROW(viewer.id,
      (SELECT array_agg(ROW(id,access_revision) ORDER BY id) FROM readable WHERE NOT archived AND NOT project_archived),
      (SELECT md5(string_agg(md5(task::text), '' ORDER BY task.id)) FROM (
        SELECT c.id, c.version, c.column_id, c.position, c.updated_at, p.name AS project, p.key_prefix, b.name AS board,
          col.name AS column_name, col.category,
          (SELECT count(*) FROM comments WHERE card_id=c.id AND deleted_at IS NULL) AS comments,
          (SELECT count(*) FROM card_images WHERE card_id=c.id) AS images,
          (SELECT array_agg(user_id ORDER BY user_id) FROM card_assignees WHERE card_id=c.id) AS people
        FROM card_assignees mine JOIN cards c ON c.id=mine.card_id AND c.project_id=mine.project_id
        JOIN readable b ON b.id=c.board_id AND b.project_id=c.project_id AND NOT b.archived AND NOT b.project_archived
        JOIN projects p ON p.id=c.project_id
        JOIN columns col ON col.id=c.column_id AND col.board_id=b.id AND col.deleted_at IS NULL
        WHERE mine.user_id=viewer.id AND c.state='active' AND c.duplicate_of_card_id IS NULL
      ) task)
    )::text) AS tasks`,
  // The newest rows of every project whose activity this person may read. Twenty, not one: a save that began
  // earlier but finished later lands just below the top. The safety refresh covers anything older.
  // A card's name counts only where the row may show it: after a move to a hidden board, edits there stay silent.
  activity: `md5(ROW(viewer.id,
      (SELECT array_agg(ROW(id,access_revision) ORDER BY id) FROM readable),
      (SELECT string_agg(a.id || a.summary::text || COALESCE((SELECT md5(string_agg(
          md5(ROW(recent.id,recent.safe_changes,c.title,c.card_number)::text), '' ORDER BY recent.created_at DESC, recent.id DESC))
        FROM (SELECT l.id,l.created_at,l.card_id,l.board_id,l.visibility_scope,l.safe_changes FROM activity_log l
          WHERE l.project_id=a.id AND (a.owner_id=viewer.id OR l.visibility_scope='project'
            OR (l.visibility_scope='board' AND l.board_id IN (SELECT id FROM readable)))
          ORDER BY l.created_at DESC, l.id DESC LIMIT 20) recent
        LEFT JOIN cards c ON c.id=recent.card_id AND c.project_id=a.id AND c.state='active'
          AND c.board_id=recent.board_id AND recent.visibility_scope='board'), '-') || COALESCE((SELECT md5(string_agg(
          md5(ROW(u.id,u.display_name,u.avatar_url,pm.status,pm.role)::text), '' ORDER BY u.id))
        FROM project_memberships pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=a.id), '-')
        || (SELECT md5(ROW(display_name,avatar_url)::text) FROM users WHERE id=a.owner_id), ',' ORDER BY a.id)
       FROM accessible a WHERE a.owner_id=viewer.id OR a.role='manager')
    )::text) AS activity`,
};

// The normal board read allows archived boards. Pins and remembered places
// hide them. The project list token includes archived boards, for the list that shows them.
async function changeSql(pool: pg.Pool, cookie: string, probe: boolean, feeds: readonly ChangeFeed[]) {
  const tokens = { ...await tokenSql(pool, probe), ...Object.fromEntries(feeds.map(feed => [feed, feedSql[feed]])) };
  return `SELECT tokens.*
  FROM (${viewerSql(cookie)}) viewer
  CROSS JOIN LATERAL (
    ${accessSql}
    SELECT ${Object.values(tokens).join(',\n')}
  ) tokens`;
}

export function viewerSql(cookie: string) {
  return `SELECT u.id,u.email,u.display_name,u.avatar_url,u.first_name,u.last_name,u.name_confirmed_at,
           u.google_subject IS NOT NULL AS linked,u.google_email_conflict,u.last_project_id,u.last_board_id
    ${sessionFrom(cookie)}
  `;
}

export async function tokenSql(pool: pg.Pool, probe: boolean, scope?: keyof ChangeCheck) {
  const board = scope && scope !== 'boards' ? 'NULL' : await boardChangeSql(pool, probe);
  const available = (scope && scope !== 'pins') || !probe || await pinnedBoardsReady(pool);
  const pinState = available ? `CASE WHEN ${pinAccessSql} THEN ROW(true,${pins})::text END` : 'NULL';
  return {
    session: `-- Archived projects and sample flags also determine how many projects the owner has used.
    md5(ROW(viewer, $4::text, $5::boolean,
      (SELECT array_agg(ROW(id,name,timezone,version,created_at,updated_at) ORDER BY id)
       FROM workspaces WHERE owner_id=viewer.id),
      (SELECT array_agg(summary ORDER BY id) FROM accessible),
      (SELECT id FROM readable WHERE id=viewer.last_board_id AND project_id=viewer.last_project_id
         AND NOT archived AND NOT project_archived)
    )::text) AS session`,
    notifications: `-- Notification cursors also change when the viewer's board access changes.
    md5(ROW(viewer.id,
      (SELECT array_agg(ROW(project_id,id,access_revision) ORDER BY id) FROM readable),
      (SELECT array_agg(id ORDER BY id) FROM accessible WHERE owner_id=viewer.id),
      (SELECT array_agg(inbox ORDER BY created_at DESC,id DESC) FROM (
        SELECT n.* FROM notifications n WHERE ${visibleNotification('viewer.id')}
        ORDER BY n.created_at DESC,n.id DESC LIMIT 101
      ) inbox)
    )::text) AS notifications`,
    pins: `md5(ROW(viewer.id,${pinState})::text) AS pins`,
    boards: `(SELECT jsonb_object_agg(request.id, (
       SELECT ${board} FROM readable b
       JOIN projects p ON p.id=b.project_id AND p.workspace_id=b.workspace_id
       JOIN workspaces w ON w.id=b.workspace_id
       WHERE b.id=request.id
    )) FROM unnest($2::text[]) request(id)) AS boards`,
    projectBoards: `(SELECT jsonb_object_agg(request.id, (
       SELECT md5(ROW(viewer.id,a.id,a.role,a.summary,
         (SELECT array_agg(r ORDER BY r.id) FROM readable r WHERE r.project_id=a.id)
       )::text) FROM accessible a WHERE a.id=request.id
    )) FROM unnest($3::text[]) request(id)) AS "projectBoards"`,
  };
}

/** PostgreSQL rejects an unknown time zone when it computes the workspace's date. */
export const isCalendarError = (error: unknown) =>
  (error as pg.DatabaseError).code === '22023' && /time zone/i.test(String(error));

export async function readChanges(pool: pg.Pool, cookie: string, boards: string[], projects: string[], limits: Limits, feeds: readonly ChangeFeed[] = []) {
  const values = [hashSessionToken(cookie), boards, projects, JSON.stringify(limits), isLegacyGoogleEmailSession(cookie)];
  const run = async (probe: boolean) => pool.query<ChangeCheck>(await changeSql(pool, cookie, probe, feeds), values);
  try {
    return (await run(false)).rows[0];
  } catch (error) {
    invalidateSchemaOnError(error as Error);
    if (isCalendarError(error)) throw calendarError();
    // On a rolling upgrade only, ask the same readiness questions as the full reads.
    if (!['42P01', '42703', '42501'].includes((error as pg.DatabaseError).code ?? '')) throw error;
    return (await run(true)).rows[0];
  }
}
