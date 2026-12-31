import { activeSessions, changed } from '../services/live.ts';
import { schemaReady } from './schema-ready.ts';
import type pg from 'pg';
import { MAX_PINNED_BOARDS, type PinnedBoard, type PinnedBoardsData } from '@flowboard/contracts';
import { HttpError } from '../http/errors.ts';
import { lockBoardAccess } from './board-grants-foundation.ts';
import { quotaExceeded } from './quotas.ts';

export const pinAccessSql = `COALESCE(
         has_table_privilege(to_regclass('pinned_boards'), 'SELECT') AND
         has_table_privilege(to_regclass('pinned_boards'), 'INSERT') AND
         has_table_privilege(to_regclass('pinned_boards'), 'DELETE'),
         FALSE
       )`;

/** Retry until ready so a running Worker sees migration 0037 and its grants immediately. */
export async function pinnedBoardsReady(db: pg.Pool | pg.ClientBase): Promise<boolean> {
  return schemaReady('pinned-boards', async () => {
    const result = await db.query<{ ready: boolean }>(
      `SELECT ${pinAccessSql} AS ready`,
    );
    return result.rows[0]?.ready === true;
  });
}

async function lockUserPinQuota(client: pg.ClientBase, userId: string): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fb:quota:pinned_boards:${userId}`]);
}

async function assertUserExists(db: pg.Pool | pg.ClientBase, userId: string, lock: boolean): Promise<void> {
  const res = await db.query(
    `SELECT 1 FROM users WHERE id = $1${lock ? ' FOR KEY SHARE' : ''}`,
    [userId],
  );
  if (!res.rowCount) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }
}

export const activeAccessiblePin = (actor = '$1') => `
  pb.user_id = ${actor}
  AND b.archived = FALSE
  AND p.archived = FALSE
  AND (
    w.owner_id = ${actor}
    OR (
      EXISTS (
        SELECT 1 FROM project_memberships pm
        WHERE pm.project_id = p.id AND pm.user_id = ${actor} AND pm.status = 'active'
      )
      AND EXISTS (
        SELECT 1 FROM board_grants bg
        WHERE bg.board_id = b.id AND bg.project_id = p.id AND bg.workspace_id = p.workspace_id AND bg.user_id = ${actor}
      )
    )
  )`;

/**
 * Re-checks access on every read in a single MVCC statement snapshot. Revoked,
 * archived, or deleted boards are omitted completely (including their names).
 */
export const pinListSql = `SELECT pb.board_id, pb.project_id, b.name AS board_name, p.name AS project_name, pb.pinned_at
     FROM pinned_boards pb
     JOIN boards b ON b.id = pb.board_id AND b.project_id = pb.project_id AND b.workspace_id = pb.workspace_id
     JOIN projects p ON p.id = pb.project_id AND p.workspace_id = pb.workspace_id
     JOIN workspaces w ON w.id = pb.workspace_id
     WHERE ${activeAccessiblePin()}
     ORDER BY pb.pinned_at ASC, pb.board_id ASC
     LIMIT $2`;

export async function listPinnedBoards(pool: pg.Pool, userId: string): Promise<PinnedBoardsData> {
  await assertUserExists(pool, userId, false);
  if (!(await pinnedBoardsReady(pool))) {
    return { available: false, boards: [] };
  }
  const result = await pool.query<{
    board_id: string;
    project_id: string;
    board_name: string;
    project_name: string;
    pinned_at: Date;
  }>(
    pinListSql,
    [userId, MAX_PINNED_BOARDS],
  );
  return pinRows(result.rows);
}

export function pinRows(rows: {board_id:string;project_id:string;board_name:string;project_name:string;pinned_at:Date}[]) {
  return {
    available: true,
    boards: rows.map((row) => ({
      boardId: row.board_id,
      projectId: row.project_id,
      boardName: row.board_name,
      projectName: row.project_name,
      pinnedAt: new Date(row.pinned_at).toISOString(),
    })),
  };
}

/**
 * Pins an active accessible board for the caller (up to MAX_PINNED_BOARDS active
 * accessible pins per user).
 *
 * Lock order:
 *   1. Per-user advisory lock (fb:quota:pinned_boards:<userId>) — before any row lock.
 *   2. users FOR KEY SHARE — matches cards.ts and guides.ts.
 *   3. lockBoardAccess: workspaces (SHARE) -> project_memberships (SHARE) -> board_grants (SHARE).
 *   4. projects (SHARE) -> boards (SHARE) -> pinned_boards (INSERT).
 *
 * This matches removeSample (workspaces -> project_memberships -> board_grants -> projects ->
 * cards -> card_image_uploads -> boards -> pinned_boards cascade), changeBoardGrant, and
 * board/project archive locks, without holding a pin row while waiting for a project.
 */
export async function pinBoard(pool: pg.Pool, userId: string, boardId: string): Promise<PinnedBoard> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockUserPinQuota(client, userId);
    await assertUserExists(client, userId, true);
    const access = await lockBoardAccess(client, boardId, userId);
    if (!(await pinnedBoardsReady(client))) {
      throw HttpError.conflict('PINNED_BOARDS_UNAVAILABLE', 'Pinned boards are coming soon.');
    }

    const projectRes = await client.query<{ name: string; archived: boolean }>(
      'SELECT name, archived FROM projects WHERE id = $1 AND workspace_id = $2 FOR SHARE',
      [access.projectId, access.workspaceId],
    );
    const projectRow = projectRes.rows[0];
    if (!projectRow) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    if (projectRow.archived) {
      throw HttpError.conflict('READ_ONLY_CONTEXT', 'Cannot pin a board in an archived project.', {
        reason: 'project_archived',
        contextId: access.projectId,
      });
    }

    const boardRes = await client.query<{ name: string; archived: boolean }>(
      'SELECT name, archived FROM boards WHERE id = $1 AND project_id = $2 AND workspace_id = $3 FOR SHARE',
      [boardId, access.projectId, access.workspaceId],
    );
    const boardRow = boardRes.rows[0];
    if (!boardRow) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    if (boardRow.archived) {
      throw HttpError.conflict('BOARD_ARCHIVED', 'Archived boards cannot be pinned.');
    }

    // Re-pinning an already pinned board is idempotent, even when at the limit.
    const existing = await client.query<{ pinned_at: Date }>(
      'SELECT pinned_at FROM pinned_boards WHERE user_id = $1 AND board_id = $2',
      [userId, boardId],
    );
    if (existing.rows[0]) {
      await client.query('COMMIT');
      return {
        boardId,
        projectId: access.projectId,
        boardName: boardRow.name,
        projectName: projectRow.name,
        pinnedAt: new Date(existing.rows[0].pinned_at).toISOString(),
      };
    }

    // Reclaim a hidden slot only when full. Otherwise restoring access
    // could produce six pins. Read other projects without locking their
    // parents, since sample removal may already be cascading into their pins.
    const slots = await client.query<{ board_id: string; usable: boolean }>(
      `SELECT pb.board_id, (${activeAccessiblePin()}) AS usable
       FROM pinned_boards pb
       JOIN boards b ON b.id = pb.board_id AND b.project_id = pb.project_id AND b.workspace_id = pb.workspace_id
       JOIN projects p ON p.id = pb.project_id AND p.workspace_id = pb.workspace_id
       JOIN workspaces w ON w.id = pb.workspace_id
       WHERE pb.user_id = $1
       ORDER BY pb.pinned_at, pb.board_id`,
      [userId],
    );
    if (slots.rows.length >= MAX_PINNED_BOARDS) {
      const hidden = slots.rows.find(row => !row.usable);
      if (!hidden) throw quotaExceeded('pinned_boards', MAX_PINNED_BOARDS, 'unpin_board', slots.rows.length);
      await client.query('DELETE FROM pinned_boards WHERE user_id = $1 AND board_id = $2', [userId, hidden.board_id]);
    }

    const inserted = await client.query<{ pinned_at: Date; members: string[] }>(
      `INSERT INTO pinned_boards (user_id, board_id, project_id, workspace_id)
       VALUES ($1, $2, $3, $4) RETURNING pinned_at, ${activeSessions('pinned_boards.user_id', 'members')}`,
      [userId, boardId, access.projectId, access.workspaceId],
    );
    const pinnedAt = inserted.rows[0]!.pinned_at;
    await client.query('COMMIT');
    changed('notifySessions', ...inserted.rows[0]!.members);
    return {
      boardId,
      projectId: access.projectId,
      boardName: boardRow.name,
      projectName: projectRow.name,
      pinnedAt: new Date(pinnedAt).toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Unpins a board for the caller. Does not require current board access so a user
 * can always clear a stale pin, and never reveals whether a foreign board exists.
 */
export async function unpinBoard(pool: pg.Pool, userId: string, boardId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await lockUserPinQuota(client, userId);
    await assertUserExists(client, userId, true);
    if (!(await pinnedBoardsReady(client))) {
      throw HttpError.conflict('PINNED_BOARDS_UNAVAILABLE', 'Pinned boards are coming soon.');
    }
    const removed = await client.query<{ members: string[] }>(
      `DELETE FROM pinned_boards WHERE user_id = $1 AND board_id = $2
       RETURNING ${activeSessions('pinned_boards.user_id', 'members')}`, [userId, boardId]);
    await client.query('COMMIT');
    if (removed.rows[0]) changed('notifySessions', ...removed.rows[0].members);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
