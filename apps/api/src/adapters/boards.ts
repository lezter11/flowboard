import { likeText } from '../services/like-text.ts';
import { accessSql } from './changes.ts';
import { activeSessions, boardReaders, changed } from '../services/live.ts';
import { schemaReady } from './schema-ready.ts';
import { githubTablesReady } from './github.ts';
import { boardTemplate, type BoardTemplateId } from '@flowboard/contracts';
import { computeNameSuffixes, suffixSql, projectNameSuffixes, withNameSuffix } from '../services/person-suffix.ts';
import crypto from 'node:crypto';
import type pg from 'pg';
import { HttpError } from '../http/errors.ts';
import {
  type Board,
  type BoardSnapshotData,
  type BoardSnapshotQuery,
  type Column,
  type CreateColumnInput,
  type UpdateColumnInput,
  type PlacementResult,
  type CardSummary,
  type ColumnTone,
  type CardListResponse,
  type PersonDisplay,
  type BoardCardsQuery,
  type Role,
  type Priority,
} from '@flowboard/contracts';
import { acquireWriteGrantLock, resolveProjectRole } from './rbac.ts';
import { lockBoardAccess } from './board-grants-foundation.ts';
import { recordActivity } from './activity.ts';
import { getPool } from './postgres.ts';
import { checklistCountsLateral, checklistField, descriptionExcerpt } from '../services/checklist-sql.ts';

async function requireBoardRead(client: pg.Pool | pg.ClientBase, boardId: string, projectId: string, actorId: string): Promise<Role> {
  const role = await resolveProjectRole(projectId, actorId, client);
  if (!role) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  if (role !== 'owner') {
    const grant = await client.query(
      'SELECT 1 FROM board_grants WHERE board_id = $1 AND project_id = $2 AND user_id = $3',
      [boardId, projectId, actorId],
    );
    if (!grant.rows[0]) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }
  return role;
}

export function calendarError() {
  return HttpError.serviceUnavailable('Workspace calendar configuration is unavailable.', 'CONFIG_ERROR');
}

export function getWorkspaceToday(timezone = 'UTC'): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(new Date());
  } catch {
    throw calendarError();
  }
}

export interface CardCursorPayload {
  aId?: string;
  aRev?: string;
  bId: string;
  fH: string;
  /** Snapshot revision invalidates pages when displayed card data or counts change. */
  sV: number;
  /** Structure revision invalidates pages when canonical ordering changes. */
  oV: number;
  position: number;
  id: string;
}

export function computeCardFilterHash(filters: {
  columnId?: string | undefined;
  query?: string | undefined;
  titleQuery?: string | undefined;
  priority?: Priority | undefined;
  assigneeId?: string | undefined;
  due?: string | undefined;
  asOfDate?: string | undefined;
  duplicates?: 'only' | undefined;
  dueFrom?: string | undefined;
  dueTo?: string | undefined;
}): string {
  const norm = [
    filters.columnId ?? '',
    (filters.titleQuery ?? filters.query ?? '').trim(),
    filters.priority ?? '',
    filters.assigneeId ?? '',
    filters.due ?? '',
    filters.asOfDate ?? '',
    ...(filters.duplicates ? [filters.duplicates] : []),
    ...(filters.dueFrom || filters.dueTo ? [`${filters.dueFrom ?? ''}..${filters.dueTo ?? ''}`] : []),
  ].join('|');
  return crypto.createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

export function encodeCardCursor(card: {
  actorId?: string;
  accessRevision?: string;
  boardId: string;
  filterHash: string;
  snapshotVersion: number;
  structureVersion: number;
  position: number;
  id: string;
}): string {
  return Buffer.from(
    JSON.stringify({
      aId: card.actorId,
      aRev: card.accessRevision,
      bId: card.boardId,
      fH: card.filterHash,
      sV: card.snapshotVersion,
      oV: card.structureVersion,
      position: card.position,
      id: card.id,
    }),
  ).toString('base64url');
}

export function decodeCardCursor(cursor?: string): CardCursorPayload | null {
  if (!cursor || cursor.length > 4096) return null;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.bId === 'string' &&
      typeof parsed.fH === 'string' &&
      Number.isSafeInteger(parsed.sV) && parsed.sV >= 0 &&
      Number.isSafeInteger(parsed.oV) && parsed.oV >= 0 &&
      Number.isSafeInteger(parsed.position) && parsed.position >= 0 &&
      typeof parsed.id === 'string' && parsed.id.length > 0
    ) {
      return parsed as CardCursorPayload;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * BRD-01: Create board with atomic default columns.
 * Workspace owner and project manager can create boards.
 * Atomically inserts exactly 5 default columns in order (new boards only; existing boards are
 * never changed):
 * 1. "Not started" (category: 'todo', color: '#64748b', position: 0)
 * 2. "In progress" (category: 'active', color: '#0ea5e9', position: 1)
 * 3. "Testing" (category: 'active', color: '#f59e0b', position: 2)
 * 4. "Blocked" (category: 'active', color: '#ef4444', position: 3)
 * 5. "Completed" (category: 'done', color: '#10b981', position: 4)
 */
export async function createBoard(
  client: pg.ClientBase,
  projectId: string,
  name: string,
  actorId: string,
  description: string | null = null,
  template?: BoardTemplateId,
): Promise<Board> {
  // 1. Verify owner or manager role via grant lock
  await acquireWriteGrantLock(client, projectId, actorId, 'manager');

  // 2. Fetch project workspace_id
  const prjRes = await client.query<{ id: string; workspace_id: string; readers: string[] }>(
    `SELECT p.id, p.workspace_id, ${activeSessions('w.owner_id', 'readers')}
     FROM projects p JOIN workspaces w ON w.id=p.workspace_id WHERE p.id = $1`,
    [projectId],
  );
  if (prjRes.rows.length === 0 || !prjRes.rows[0]) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }
  const workspaceId = prjRes.rows[0].workspace_id;

  const boardId = 'brd_' + crypto.randomUUID();
  const nowIso = new Date().toISOString();

  // 3. Insert board
  const boardRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    name: string;
    description: string | null;
    structure_version: number;
    snapshot_version: number;
    archived: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO boards (
       id, workspace_id, project_id, name, description,
       structure_version, snapshot_version, archived,
       created_at, updated_at, created_by
     ) VALUES ($1, $2, $3, $4, $5, 1, 1, FALSE, $6, $6, $7)
     RETURNING id, workspace_id, project_id, name, description, structure_version, snapshot_version, archived, created_at, updated_at`,
    [boardId, workspaceId, projectId, name.trim(), description, nowIso, actorId],
  );

  const bRow = boardRes.rows[0];
  if (!bRow) {
    throw new Error('Failed to insert board.');
  }

  // 4. Atomically insert the template's columns (the standard five unless another was chosen)
  const defaultCols = boardTemplate(template).columns.map((col, position) => ({ ...col, position }));

  for (const col of defaultCols) {
    const colId = 'col_' + crypto.randomUUID();
    await client.query(
      `INSERT INTO columns (
         id, workspace_id, project_id, board_id,
         name, color, category, position, version,
         created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $9)`,
      [colId, workspaceId, projectId, boardId, col.name, col.color, col.category, col.position, nowIso],
    );
  }

  changed('notifySessions', ...prjRes.rows[0].readers);
  // Board-scoped: only people who can read the new board see this row.
  await recordActivity(client, {
    workspaceId,
    projectId,
    boardId,
    visibilityScope: 'board',
    actorId,
    action: 'board_created',
    safeChanges: { name: bRow.name },
  });

  return {
    id: bRow.id,
    workspaceId: bRow.workspace_id,
    projectId: bRow.project_id,
    name: bRow.name,
    description: bRow.description,
    isArchived: Boolean(bRow.archived),
    structureVersion: bRow.structure_version,
    snapshotVersion: bRow.snapshot_version,
    createdAt: new Date(bRow.created_at).toISOString(),
    updatedAt: new Date(bRow.updated_at).toISOString(),
  };
}

/**
 * BRD-02: List boards for a project.
 * Non-members receive 404 NOT_FOUND. Returns active boards.
 */
export async function listProjectBoards(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  actorId: string,
  authorizedBoardIds?: string[] | null,
  includeArchived = false,
): Promise<{ data: Board[]; nextCursor: string | null }> {
  const pool = clientOrPool ?? getPool();

  // 1. Verify actor has project access
  const role = await resolveProjectRole(projectId, actorId, pool);
  if (!role) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  if (includeArchived && role !== 'owner' && role !== 'manager') throw HttpError.forbidden('Only the owner or a project manager may discover archived boards.');

  let res: pg.QueryResult<{
    id: string;
    workspace_id: string;
    project_id: string;
    name: string;
    description: string | null;
    structure_version: number;
    snapshot_version: number;
    archived: boolean;
    created_at: Date;
    updated_at: Date;
  }>;

  if (role !== 'owner') {
    res = await pool.query(
      `SELECT b.id, b.workspace_id, b.project_id, b.name, b.description, b.structure_version, b.snapshot_version, b.archived, b.created_at, b.updated_at
       FROM boards b
       JOIN board_grants bg ON bg.board_id = b.id AND bg.project_id = b.project_id AND bg.user_id = $2
       WHERE b.project_id = $1 AND ($4::boolean OR b.archived = FALSE)
         AND ($3::text[] IS NULL OR b.id = ANY($3::text[]))
       ORDER BY b.created_at ASC, b.id ASC`,
      [projectId, actorId, authorizedBoardIds ?? null, includeArchived],
    );
  } else {
    res = await pool.query(
      `SELECT id, workspace_id, project_id, name, description, structure_version, snapshot_version, archived, created_at, updated_at
       FROM boards
       WHERE project_id = $1 AND ($2::boolean OR archived = FALSE)
       ORDER BY created_at ASC, id ASC`,
      [projectId, includeArchived],
    );
  }

  return boardList(res.rows);
}

export function boardList(rows: {
    id: string;
    workspace_id: string;
    project_id: string;
    name: string;
    description: string | null;
    structure_version: number;
    snapshot_version: number;
    archived: boolean;
    created_at: Date;
    updated_at: Date;
  }[]) {
  const boards: Board[] = rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    name: row.name,
    description: row.description,
    isArchived: Boolean(row.archived),
    structureVersion: row.structure_version,
    snapshotVersion: row.snapshot_version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));

  return {
    data: boards,
    nextCursor: null,
  };
}

/**
 * BRD-02: Update board name and/or description with OCC.
 * Owner only: a Project Manager with a board grant gets 403; a user with no board grant gets 404
 * (the board boundary is checked first, so a grantless user cannot learn the board exists).
 * Verifies expectedVersion === snapshot_version. At least one field must be present.
 */
export async function updateBoard(
  client: pg.ClientBase,
  boardId: string,
  input: { name?: string | undefined; description?: string | null | undefined },
  expectedVersion: number,
  actorId: string,
): Promise<Board> {
  await lockBoardAccess(client, boardId, actorId);
  // 1. Lock board row
  const bRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    name: string;
    structure_version: number;
    snapshot_version: number;
    archived: boolean;
  }>(
    `SELECT id, workspace_id, project_id, name, structure_version, snapshot_version, archived
     FROM boards
     WHERE id = $1
     FOR UPDATE`,
    [boardId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }

  const boardRow = bRes.rows[0];

  // 2. Board visibility and manager-or-higher role, then the owner-only rule for name and description.
  const grant = await acquireWriteGrantLock(client, boardRow.project_id, actorId, 'manager', boardId);
  if (!grant.isOwner) {
    throw HttpError.forbidden(
      'Only the project owner can change a board name or description.',
      'FORBIDDEN',
    );
  }

  // 3. Concurrency check (OCC on snapshot_version)
  if (boardRow.snapshot_version !== expectedVersion) {
    throw HttpError.conflict('Stale board snapshot version.', 'STALE_VERSION');
  }

  // 4. Update board. Each field changes only when the caller sent it; null clears the description.
  const updateRes = await client.query<{
    readers: string[];
    id: string;
    workspace_id: string;
    project_id: string;
    name: string;
    description: string | null;
    structure_version: number;
    snapshot_version: number;
    archived: boolean;
    created_at: Date;
    updated_at: Date;
  }>(
    `UPDATE boards
     SET name = CASE WHEN $1::boolean THEN $2 ELSE name END,
         description = CASE WHEN $3::boolean THEN $4 ELSE description END,
         snapshot_version = snapshot_version + 1,
         updated_at = NOW()
     WHERE id = $5
     RETURNING id, workspace_id, project_id, name, description, structure_version, snapshot_version, archived, created_at, updated_at, ${boardReaders('boards')}`,
    [
      input.name !== undefined,
      input.name?.trim() ?? null,
      input.description !== undefined,
      input.description ?? null,
      boardId,
    ],
  );

  const row = updateRes.rows[0];
  if (!row) {
    throw new Error('Failed to update board.');
  }

  changed('notifySessions', ...row.readers);
  // One row per field the caller sent. Description text is never copied into the log.
  if (input.name !== undefined) {
    await recordActivity(client, {
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      boardId,
      visibilityScope: 'board',
      actorId,
      action: 'board_renamed',
      safeChanges: { name: row.name },
    });
  }
  if (input.description !== undefined) {
    await recordActivity(client, {
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      boardId,
      visibilityScope: 'board',
      actorId,
      action: 'board_described',
      safeChanges: { cleared: input.description === null },
    });
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    name: row.name,
    description: row.description,
    isArchived: Boolean(row.archived),
    structureVersion: row.structure_version,
    snapshotVersion: row.snapshot_version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * BRD-04: Add column to board.
 * Owner or manager only. Max 12 columns. Unique case-insensitive trimmed name.
 */
export async function addColumn(
  client: pg.ClientBase,
  boardId: string,
  input: CreateColumnInput,
  actorId: string,
): Promise<Column> {
  await lockBoardAccess(client, boardId, actorId);
  // 1. Lock board row
  const bRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    structure_version: number;
    snapshot_version: number;
  }>(
    `SELECT id, workspace_id, project_id, structure_version, snapshot_version
     FROM boards
     WHERE id = $1
     FOR UPDATE`,
    [boardId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }

  const boardRow = bRes.rows[0];

  // 2. Authorization
  await acquireWriteGrantLock(client, boardRow.project_id, actorId, 'manager', boardId);

  // 3. Concurrency check (structure_version)
  if (boardRow.structure_version !== input.expectedBoardVersion) {
    throw HttpError.conflict('Stale board structure version.', 'STALE_VERSION');
  }

  // 4. Bound check: max 12 columns
  const countRes = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM columns WHERE board_id = $1 AND deleted_at IS NULL`,
    [boardId],
  );
  if (parseInt(countRes.rows[0]?.count ?? '0', 10) >= 12) {
    throw HttpError.badRequest('A board cannot have more than 12 columns.', 'COLUMN_LIMIT_EXCEEDED');
  }

  // 5. Duplicate name check (case-insensitive, trimmed)
  const trimmedName = input.name.trim();
  const dupRes = await client.query<{ id: string }>(
    `SELECT id FROM columns WHERE board_id = $1 AND deleted_at IS NULL AND LOWER(TRIM(name)) = LOWER($2)`,
    [boardId, trimmedName],
  );
  if (dupRes.rows.length > 0) {
    throw HttpError.conflict('A column with this name already exists on the board.', 'DUPLICATE_COLUMN_NAME');
  }

  // 6. Next position = max(position) + 1
  const posRes = await client.query<{ next_pos: number }>(
    `SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM columns WHERE board_id = $1 AND deleted_at IS NULL`,
    [boardId],
  );
  const nextPos = posRes.rows[0]?.next_pos ?? 0;

  // 7. Insert column
  const colId = 'col_' + crypto.randomUUID();
  const nowIso = new Date().toISOString();

  const insertRes = await client.query<{
    id: string;
    board_id: string;
    name: string;
    category: 'todo' | 'active' | 'done';
    color: string;
    position: number;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO columns (
       id, workspace_id, project_id, board_id,
       name, color, category, position, version,
       created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $9)
     RETURNING id, board_id, name, category, color, position, created_at, updated_at`,
    [colId, boardRow.workspace_id, boardRow.project_id, boardId, trimmedName, input.color.trim(), input.category, nextPos, nowIso],
  );

  const colRow = insertRes.rows[0];
  if (!colRow) {
    throw new Error('Failed to insert column.');
  }

  // 8. Update board versions
  await client.query(
    `UPDATE boards
     SET structure_version = structure_version + 1,
         snapshot_version = snapshot_version + 1,
         updated_at = NOW()
     WHERE id = $1`,
    [boardId],
  );

  await recordActivity(client, {
    workspaceId: boardRow.workspace_id,
    projectId: boardRow.project_id,
    boardId,
    visibilityScope: 'board',
    actorId,
    action: 'column_added',
    safeChanges: { columnId: colRow.id, name: trimmedName, category: input.category },
  });

  return {
    id: colRow.id,
    boardId: colRow.board_id,
    name: colRow.name,
    category: colRow.category,
    color: colRow.color,
    position: colRow.position,
    activeCardCount: 0,
    matchingCardCount: 0,
    createdAt: new Date(colRow.created_at).toISOString(),
    updatedAt: new Date(colRow.updated_at).toISOString(),
  };
}

/**
 * BRD-04: Update column.
 * Owner or manager only. Case-insensitive duplicate name check.
 */
export async function updateColumn(
  client: pg.ClientBase,
  boardId: string,
  columnId: string,
  input: UpdateColumnInput,
  actorId: string,
): Promise<Column> {
  await lockBoardAccess(client, boardId, actorId);
  // 1. Lock board row
  const bRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    structure_version: number;
    snapshot_version: number;
  }>(
    `SELECT id, workspace_id, project_id, structure_version, snapshot_version
     FROM boards
     WHERE id = $1
     FOR UPDATE`,
    [boardId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }

  const boardRow = bRes.rows[0];

  // 2. Authorization
  await acquireWriteGrantLock(client, boardRow.project_id, actorId, 'manager', boardId);

  // 3. Concurrency check
  if (boardRow.structure_version !== input.expectedBoardVersion) {
    throw HttpError.conflict('Stale board structure version.', 'STALE_VERSION');
  }

  // 4. Lock column
  const colRes = await client.query<{
    id: string;
    name: string;
    color: string;
    category: 'todo' | 'active' | 'done';
    position: number;
  }>(
    `SELECT id, name, color, category, position
     FROM columns
     WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL
     FOR UPDATE`,
    [columnId, boardId],
  );

  if (colRes.rows.length === 0 || !colRes.rows[0]) {
    throw HttpError.notFound('Column not found.', 'NOT_FOUND');
  }

  const existingCol = colRes.rows[0];

  // 5. Duplicate name check if renaming
  let newName = existingCol.name;
  if (input.name !== undefined) {
    newName = input.name.trim();
    const dupRes = await client.query<{ id: string }>(
      `SELECT id FROM columns
       WHERE board_id = $1 AND deleted_at IS NULL AND LOWER(TRIM(name)) = LOWER($2) AND id != $3`,
      [boardId, newName, columnId],
    );
    if (dupRes.rows.length > 0) {
      throw HttpError.conflict('A column with this name already exists on the board.', 'DUPLICATE_COLUMN_NAME');
    }
  }

  const newColor = input.color !== undefined ? input.color.trim() : existingCol.color;
  const newCategory = input.category !== undefined ? input.category : existingCol.category;

  // 6. Update column
  const updateRes = await client.query<{
    id: string;
    board_id: string;
    name: string;
    category: 'todo' | 'active' | 'done';
    color: string;
    position: number;
    created_at: Date;
    updated_at: Date;
  }>(
    `UPDATE columns
     SET name = $1, color = $2, category = $3, version = version + 1, updated_at = NOW()
     WHERE id = $4 AND board_id = $5
     RETURNING id, board_id, name, category, color, position, created_at, updated_at`,
    [newName, newColor, newCategory, columnId, boardId],
  );

  const row = updateRes.rows[0];
  if (!row) {
    throw new Error('Failed to update column.');
  }

  // 7. Update board versions
  await client.query(
    `UPDATE boards
     SET structure_version = structure_version + 1,
         snapshot_version = snapshot_version + 1,
         updated_at = NOW()
     WHERE id = $1`,
    [boardId],
  );

  // One row per field the caller changed (rename, recolour, recategorise).
  const columnEvent = { workspaceId: boardRow.workspace_id, projectId: boardRow.project_id, boardId, actorId };
  if (input.name !== undefined) {
    await recordActivity(client, {
      ...columnEvent, visibilityScope: 'board', action: 'column_renamed', safeChanges: { columnId, name: newName },
    });
  }
  if (input.color !== undefined) {
    await recordActivity(client, {
      ...columnEvent, visibilityScope: 'board', action: 'column_recoloured', safeChanges: { columnId, color: newColor },
    });
  }
  if (input.category !== undefined) {
    await recordActivity(client, {
      ...columnEvent, visibilityScope: 'board', action: 'column_recategorised', safeChanges: { columnId, category: newCategory },
    });
  }

  // 8. Query active card count for column
  const cardCountRes = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM cards WHERE column_id = $1 AND state = 'active' AND duplicate_of_card_id IS NULL`,
    [columnId],
  );
  const cardCount = parseInt(cardCountRes.rows[0]?.count ?? '0', 10);

  return {
    id: row.id,
    boardId: row.board_id,
    name: row.name,
    category: row.category,
    color: row.color,
    position: row.position,
    activeCardCount: cardCount,
    matchingCardCount: cardCount,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * BRD-05: Reorder columns atomically.
 * columnIds must match exact set of columns on the board.
 */
export async function reorderColumns(
  client: pg.ClientBase,
  boardId: string,
  columnIds: string[],
  expectedBoardVersion: number,
  actorId: string,
): Promise<{ id: string; structureVersion: number; snapshotVersion: number }> {
  await lockBoardAccess(client, boardId, actorId);
  // 1. Lock board row
  const bRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    structure_version: number;
    snapshot_version: number;
  }>(
    `SELECT id, workspace_id, project_id, structure_version, snapshot_version
     FROM boards
     WHERE id = $1
     FOR UPDATE`,
    [boardId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }

  const boardRow = bRes.rows[0];

  // 2. Authorization
  await acquireWriteGrantLock(client, boardRow.project_id, actorId, 'manager', boardId);

  // 3. Concurrency check
  if (boardRow.structure_version !== expectedBoardVersion) {
    throw HttpError.conflict('Stale board structure version.', 'STALE_VERSION');
  }

  // 4. Exact column set validation
  const colsRes = await client.query<{ id: string }>(
    `SELECT id FROM columns WHERE board_id = $1 AND deleted_at IS NULL`,
    [boardId],
  );

  const existingIds = new Set(colsRes.rows.map((r) => r.id));
  const uniqueInputIds = new Set(columnIds);

  if (
    columnIds.length !== existingIds.size ||
    uniqueInputIds.size !== columnIds.length ||
    columnIds.some((id) => !existingIds.has(id))
  ) {
    throw HttpError.badRequest(
      'Provided columnIds must match the exact set of columns on the board.',
      'INVALID_COLUMN_ORDER',
    );
  }

  // 5. Update positions sequentially
  for (let i = 0; i < columnIds.length; i++) {
    await client.query(
      `UPDATE columns SET position = $1, updated_at = NOW() WHERE id = $2 AND board_id = $3`,
      [i, columnIds[i], boardId],
    );
  }

  // 6. Update board versions
  const bUpdate = await client.query<{ structure_version: number; snapshot_version: number }>(
    `UPDATE boards
     SET structure_version = structure_version + 1,
         snapshot_version = snapshot_version + 1,
         updated_at = NOW()
     WHERE id = $1
     RETURNING structure_version, snapshot_version`,
    [boardId],
  );

  const updatedBoard = bUpdate.rows[0]!;

  await recordActivity(client, {
    workspaceId: boardRow.workspace_id,
    projectId: boardRow.project_id,
    boardId,
    visibilityScope: 'board',
    actorId,
    action: 'columns_reordered',
    safeChanges: { columnIds },
  });

  return {
    id: boardId,
    structureVersion: updatedBoard.structure_version,
    snapshotVersion: updatedBoard.snapshot_version,
  };
}

/**
 * BRD-06: Delete empty column.
 * Reject if only 1 column remains on the board.
 * Reject if column contains active cards.
 * Reject if column contains restorable cards in trash (restore_until > NOW()).
 */
export async function deleteColumn(
  client: pg.ClientBase,
  boardId: string,
  columnId: string,
  expectedBoardVersion: number,
  actorId: string,
): Promise<{ id: string; structureVersion: number; snapshotVersion: number }> {
  await lockBoardAccess(client, boardId, actorId);
  // 1. Lock board row
  const bRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    structure_version: number;
    snapshot_version: number;
  }>(
    `SELECT id, workspace_id, project_id, structure_version, snapshot_version
     FROM boards
     WHERE id = $1
     FOR UPDATE`,
    [boardId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }

  const boardRow = bRes.rows[0];

  // 2. Authorization
  await acquireWriteGrantLock(client, boardRow.project_id, actorId, 'manager', boardId);

  // 3. Concurrency check
  if (boardRow.structure_version !== expectedBoardVersion) {
    throw HttpError.conflict('Stale board structure version.', 'STALE_VERSION');
  }

  // 4. Lock column
  const colRes = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM columns WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL FOR UPDATE`,
    [columnId, boardId],
  );

  if (colRes.rows.length === 0 || !colRes.rows[0]) {
    throw HttpError.notFound('Column not found.', 'NOT_FOUND');
  }
  const deletedColumnName = colRes.rows[0].name;

  // 5. Final column check
  const totalColsRes = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM columns WHERE board_id = $1 AND deleted_at IS NULL`,
    [boardId],
  );
  if (parseInt(totalColsRes.rows[0]?.count ?? '0', 10) <= 1) {
    throw HttpError.badRequest('Cannot delete the final column of a board.', 'FINAL_COLUMN_CANNOT_BE_DELETED');
  }

  // 6. Active cards check
  const activeCardsRes = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM cards WHERE column_id = $1 AND state = 'active'`,
    [columnId],
  );
  if (parseInt(activeCardsRes.rows[0]?.count ?? '0', 10) > 0) {
    throw HttpError.conflict('Column contains active cards and cannot be deleted.', 'COLUMN_HAS_ACTIVE_CARDS');
  }

  // 7. Restorable cards in trash check (restore_until > NOW())
  const restorableCardsRes = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM cards WHERE column_id = $1 AND state = 'trashed' AND restore_until > NOW()`,
    [columnId],
  );
  if (parseInt(restorableCardsRes.rows[0]?.count ?? '0', 10) > 0) {
    throw HttpError.conflict('Column contains restorable cards and cannot be deleted.', 'COLUMN_HAS_RESTORABLE_CARDS');
  }

  // Retain column identity for expired/purged cards, imports and historical actions.
  // Live reads exclude this row; a recreated name gets a distinct ID.
  await client.query(`UPDATE columns SET deleted_at=NOW(),deleted_by=$3,updated_at=NOW()
    WHERE id=$1 AND board_id=$2 AND deleted_at IS NULL`, [columnId,boardId,actorId]);

  // 9. Recompact remaining columns to position 0..N-1
  const remainingColsRes = await client.query<{ id: string }>(
    `SELECT id FROM columns WHERE board_id = $1 AND deleted_at IS NULL ORDER BY position ASC, id ASC`,
    [boardId],
  );
  for (let i = 0; i < remainingColsRes.rows.length; i++) {
    await client.query(
      `UPDATE columns SET position = $1, updated_at = NOW() WHERE id = $2 AND board_id = $3`,
      [i, remainingColsRes.rows[i]!.id, boardId],
    );
  }

  // 10. Update board versions
  const bUpdate = await client.query<{ structure_version: number; snapshot_version: number }>(
    `UPDATE boards
     SET structure_version = structure_version + 1,
         snapshot_version = snapshot_version + 1,
         updated_at = NOW()
     WHERE id = $1
     RETURNING structure_version, snapshot_version`,
    [boardId],
  );

  const updatedBoard = bUpdate.rows[0]!;

  await recordActivity(client, {
    workspaceId: boardRow.workspace_id,
    projectId: boardRow.project_id,
    boardId,
    visibilityScope: 'board',
    actorId,
    action: 'column_deleted',
    safeChanges: { columnId, name: deletedColumnName },
  });

  return {
    id: columnId,
    structureVersion: updatedBoard.structure_version,
    snapshotVersion: updatedBoard.snapshot_version,
  };
}

/**
 * BRD-05/CRD-07: Get card placement neighbor calculation.
 * Computes previousCardId and nextCardId for first, last, before, after placement.
 */
export async function getPlacement(
  clientOrPool: pg.Pool | pg.ClientBase,
  boardId: string,
  columnId: string,
  movingCardId: string,
  at: 'first' | 'last' | 'before' | 'after',
  anchorCardId?: string,
  actorId?: string,
): Promise<PlacementResult> {
  const pool = clientOrPool ?? getPool();

  // 1. Verify board and column exist
  const bRes = await pool.query<{
    id: string;
    project_id: string;
    workspace_id: string;
    structure_version: number;
  }>(
    `SELECT b.id, b.project_id, b.workspace_id, b.structure_version
     FROM boards b
     JOIN columns c ON c.board_id = b.id AND c.id = $2 AND c.deleted_at IS NULL
     WHERE b.id = $1`,
    [boardId, columnId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board or column not found.', 'NOT_FOUND');
  }

  const boardRow = bRes.rows[0];

  // 2. Check actor authorization if actorId provided
  if (actorId) {
    await requireBoardRead(pool, boardId, boardRow.project_id, actorId);
  }

  // 3. Verify movingCardId exists, is active, and belongs to this board (F-02)
  const movingCardRes = await pool.query<{
    id: string;
    board_id: string;
    project_id: string;
    workspace_id: string;
    state: string;
    duplicate_of_card_id: string | null;
  }>(
    `SELECT id, board_id, project_id, workspace_id, state, duplicate_of_card_id FROM cards WHERE id = $1`,
    [movingCardId],
  );

  if (movingCardRes.rows.length === 0 || movingCardRes.rows[0]?.state !== 'active' || movingCardRes.rows[0].duplicate_of_card_id) {
    throw HttpError.notFound('Moving card not found.', 'NOT_FOUND');
  }
  if (
    movingCardRes.rows[0].board_id !== boardId ||
    movingCardRes.rows[0].project_id !== boardRow.project_id ||
    movingCardRes.rows[0].workspace_id !== boardRow.workspace_id
  ) {
    throw HttpError.badRequest('Moving card does not belong to this board and project.', 'INVALID_MOVING_CARD');
  }

  if (anchorCardId && anchorCardId === movingCardId) {
    throw HttpError.badRequest('Anchor card cannot be the moving card.', 'INVALID_ANCHOR_CARD');
  }

  // Point/keyset neighbor reads stay bounded even on a large or filtered destination.
  let previousCardId: string | null = null;
  let nextCardId: string | null = null;
  if (at === 'first' || at === 'last') {
    const order = at === 'first' ? 'ASC' : 'DESC';
    const edge = await pool.query<{id:string}>(`SELECT id FROM cards
      WHERE column_id=$1 AND state='active' AND duplicate_of_card_id IS NULL AND id<>$2
      ORDER BY position ${order},id ${order} LIMIT 1`,[columnId,movingCardId]);
    if (at === 'first') nextCardId=edge.rows[0]?.id??null;
    else previousCardId=edge.rows[0]?.id??null;
  } else {
    if (!anchorCardId) throw HttpError.badRequest('anchorCardId is required for relative placement','VALIDATION_ERROR');
    const anchor=await pool.query<{id:string;position:string}>(`SELECT id,position::text FROM cards
      WHERE id=$1 AND column_id=$2 AND state='active' AND duplicate_of_card_id IS NULL AND id<>$3 LIMIT 1`,[anchorCardId,columnId,movingCardId]);
    if (!anchor.rows[0]) throw HttpError.badRequest('Anchor card not found in destination column.','ANCHOR_CARD_NOT_FOUND');
    const comparison=at==='before'?'<':'>';
    const order=at==='before'?'DESC':'ASC';
    const neighbor=await pool.query<{id:string}>(`SELECT id FROM cards
      WHERE column_id=$1 AND state='active' AND duplicate_of_card_id IS NULL AND id<>$2 AND (position,id) ${comparison} ($3::bigint,$4::text)
      ORDER BY position ${order},id ${order} LIMIT 1`,[columnId,movingCardId,anchor.rows[0].position,anchorCardId]);
    if(at==='before'){previousCardId=neighbor.rows[0]?.id??null;nextCardId=anchorCardId;}
    else{previousCardId=anchorCardId;nextCardId=neighbor.rows[0]?.id??null;}
  }

  return {
    movingCardId,
    toColumnId: columnId,
    previousCardId,
    nextCardId,
    structureVersion: boardRow.structure_version,
  };
}

/**
 * Builds SQL filter clause for active cards.
 */
function buildCardFilterClauses(
  filters: {
    columnId?: string | undefined;
    titleQuery?: string | undefined;
    priority?: Priority | undefined;
    assigneeId?: string | undefined;
    due?: string | undefined;
    dueFrom?: string | undefined;
    dueTo?: string | undefined;
  },
  asOfDate: string | null,
  paramStartIndex: number,
): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  let paramIdx = paramStartIndex;

  if (filters.columnId) {
    clauses.push(`c.column_id = $${paramIdx++}`);
    params.push(filters.columnId);
  }

  if (filters.titleQuery && filters.titleQuery.trim().length > 0) {
    clauses.push(`c.title ILIKE '%' || $${paramIdx++} || '%'`);
    params.push(likeText(filters.titleQuery.trim()));
  }

  if (filters.priority) {
    clauses.push(`c.priority = $${paramIdx++}`);
    params.push(filters.priority);
  }

  if (filters.assigneeId) {
    clauses.push(`EXISTS (SELECT 1 FROM card_assignees ca WHERE ca.card_id = c.id AND ca.user_id = $${paramIdx++})`);
    params.push(filters.assigneeId);
  }

  if (filters.due) {
    const date = asOfDate === null ? 'target.today' : `$${paramIdx}::date`;
    if (filters.due !== 'none' && asOfDate !== null) {
      params.push(asOfDate);
      paramIdx++;
    }
    if (filters.due === 'overdue') {
      clauses.push(`c.due_date IS NOT NULL AND c.due_date < ${date} AND col.category != 'done'`);
    } else if (filters.due === 'today') {
      clauses.push(`c.due_date = ${date}`);
    } else if (filters.due === 'upcoming') {
      clauses.push(`c.due_date > ${date}`);
    } else if (filters.due === 'none') {
      clauses.push(`c.due_date IS NULL`);
    }
  }
  if (filters.dueFrom) {
    clauses.push(`c.due_date >= $${paramIdx++}::date`);
    params.push(filters.dueFrom);
  }
  if (filters.dueTo) {
    clauses.push(`c.due_date <= $${paramIdx++}::date`);
    params.push(filters.dueTo);
  }

  return {
    sql: clauses.length > 0 ? ' AND ' + clauses.join(' AND ') : '',
    params,
  };
}

// Correlate each lookup to a card after pagination. Separate aggregates avoid
// multiplying counts when a card has both comments and images.
// Only inspect links for the authorized page. Match the drawer's newest-first order.
async function pullSummary(db: pg.Pool | pg.ClientBase, alias: 'f' | 'page', probe = true): Promise<string> {
  if (probe && !(await githubTablesReady(db))) return 'NULL AS pull_request';
  return `(SELECT json_build_object('state', pr.state, 'count', count(*) OVER ())
    FROM card_pull_requests cp JOIN github_pull_requests pr
      ON pr.id = cp.pull_request_id AND pr.project_id = cp.project_id AND pr.workspace_id = cp.workspace_id
    WHERE cp.card_id = ${alias}.id AND cp.project_id = ${alias}.project_id AND cp.workspace_id = ${alias}.workspace_id
    ORDER BY pr.github_updated_at DESC, pr.id LIMIT 1) AS pull_request`;
}

export async function approvalColumnReady(db: pg.Pool | pg.ClientBase): Promise<boolean> {
  return schemaReady('boards', async () => {
    const res = await db.query<{ ready: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_attribute
         WHERE attrelid = to_regclass('cards') AND attname = 'approval' AND NOT attisdropped
       ) AS ready`,
    );
    return res.rows[0]?.ready === true;
  });
}

function pageCardDetails(alias: 'f' | 'page', hasApproval: boolean): string {
  return `
    ${hasApproval ? `${alias}.approval` : 'NULL::jsonb AS approval'},
    (SELECT COUNT(*)::int FROM comments
     WHERE card_id = ${alias}.id AND deleted_at IS NULL) AS comment_count,
    (SELECT COUNT(*)::int FROM card_images WHERE card_id = ${alias}.id) AS image_count,
    ARRAY(SELECT user_id FROM card_assignees
          WHERE card_id = ${alias}.id ORDER BY user_id ASC) AS assignee_ids`;
}

/** The access predicate and every collection use the same statement snapshot. */
export async function boardPage(pool: pg.Pool, boardId: string, query: BoardSnapshotQuery | undefined, probe: boolean) {
    const cardLimit = Math.max(1, Math.min(query?.cardLimitPerColumn ?? 10, 15));
    const today = "target.today";

    const filterClauses = buildCardFilterClauses(
      {
        titleQuery: query?.titleQuery,
        priority: query?.priority,
        assigneeId: query?.assigneeId,
        due: query?.due,
      },
      null,
      7,
    );

    const hasApproval = !probe || await approvalColumnReady(pool);
    const cardsParamStart = 7 + filterClauses.params.length;
    const select = `(SELECT row_to_json(snapshot) FROM (
      SELECT b.*, (statement_timestamp() AT TIME ZONE w.timezone)::date AS today
      FROM readable b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=$6
    ) target CROSS JOIN LATERAL (
      SELECT to_char(target.today,'YYYY-MM-DD') AS today,
    ARRAY(SELECT row_to_json(item) FROM (SELECT b.id, b.workspace_id, b.project_id, b.name, b.description,
              b.structure_version, b.snapshot_version, b.archived,
              b.created_at, b.updated_at, b.access_revision::text, w.timezone
       FROM readable b
       JOIN workspaces w ON w.id = b.workspace_id
       WHERE b.id = $6) item) AS "bRes",
    ARRAY(SELECT row_to_json(item) FROM (SELECT col.id, col.board_id, col.name, col.category, col.color, col.tone, col.position,
              COUNT(c.id) AS active,
              COUNT(c.id) FILTER (WHERE TRUE ${filterClauses.sql}) AS matching,
              COUNT(*) FILTER (WHERE c.board_id = target.id AND col.category <> 'done'
                AND c.due_date < ${today}) AS overdue,
              COUNT(*) FILTER (WHERE c.board_id = target.id AND col.category <> 'done'
                AND c.due_date BETWEEN ${today} AND (${today} + 7)) AS due_soon
       FROM columns col
       LEFT JOIN cards c ON c.column_id = col.id AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
       WHERE col.board_id = target.id AND col.deleted_at IS NULL
       GROUP BY col.id
       ORDER BY col.position ASC) item) AS "colsRes",
    ARRAY(SELECT row_to_json(item) FROM (WITH filtered_cards AS (
         SELECT
           c.id,
           c.board_id,
           c.column_id,
           c.title,
           c.project_id, c.workspace_id, p.key_prefix || '-' || c.card_number::text AS card_key,
           ${descriptionExcerpt('c.description')} AS description_excerpt,
           c.description,
           c.priority,
           TO_CHAR(c.due_date, 'YYYY-MM-DD') AS due_date,
           c.position,
           c.version,
           c.created_at,
           c.updated_at,
           ${hasApproval ? 'c.approval,' : ''}
           ROW_NUMBER() OVER (PARTITION BY c.column_id ORDER BY c.position ASC, c.id ASC) AS row_num
         FROM cards c
         JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
         JOIN projects p ON p.id = c.project_id
         WHERE c.board_id = target.id AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
           ${filterClauses.sql}
       )
       SELECT f.id, f.board_id, f.column_id, f.title, f.card_key, f.description_excerpt, f.priority, f.due_date, f.position::text, f.version,
              f.created_at, f.updated_at, ${pageCardDetails('f', hasApproval)}, ${await pullSummary(pool, 'f', probe)}, f.row_num,
              checklist.checklist_total, checklist.checklist_done
       FROM (SELECT * FROM filtered_cards WHERE row_num <= $${cardsParamStart}) f
       ${checklistCountsLateral('f.description')}
       ORDER BY f.column_id, f.row_num ASC) item) AS "cardsQueryRes",
    ARRAY(SELECT row_to_json(item) FROM (SELECT DISTINCT
         u.id,
         u.display_name,
         u.avatar_url,
         CASE
           WHEN w.owner_id = u.id THEN TRUE
           WHEN pm.status = 'active' THEN TRUE
           ELSE FALSE
         END AS active_in_project,
         CASE
           WHEN w.owner_id = u.id THEN 'owner'
           WHEN pm.id IS NOT NULL THEN pm.role
           ELSE NULL
         END AS scoped_role,
         CASE
           WHEN w.owner_id = u.id THEN TRUE
           WHEN pm.status = 'active' AND pm.role IN ('manager', 'member') THEN TRUE
           ELSE FALSE
         END AS assignable,
         CASE
           WHEN w.owner_id = u.id THEN TRUE
           WHEN pm.status = 'active' THEN TRUE
           ELSE FALSE
         END AS mentionable
       FROM card_assignees ca
       JOIN cards c ON c.id = ca.card_id
       JOIN users u ON u.id = ca.user_id
       JOIN projects p ON p.id = c.project_id
       JOIN workspaces w ON w.id = p.workspace_id
       LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = u.id
       WHERE c.board_id = target.id AND c.state = 'active' AND c.duplicate_of_card_id IS NULL
       ORDER BY u.display_name ASC, u.id ASC) item) AS "peopleRes",
    ARRAY(SELECT row_to_json(person) FROM (${suffixSql.replaceAll('$1','target.project_id')}) person) AS names
    ) snapshot) AS board`;
    return { select, values: [boardId, ...filterClauses.params, cardLimit], board: boardId, scope: 'boards' as const };
}

type BoardRows = {
  today: string;
  bRes: {
      id: string;
      workspace_id: string;
      project_id: string;
      name: string;
      structure_version: number;
      snapshot_version: number;
      archived: boolean;
      created_at: Date;
      updated_at: Date;
      access_revision: string;
      timezone: string;
      description: string | null;
    }[];
  colsRes: {
      id: string;
      board_id: string;
      name: string;
      category: 'todo' | 'active' | 'done';
      color: string;
      tone: ColumnTone | null;
      position: number;
      active: string;
      matching: string;
      overdue: string;
      due_soon: string;
    }[];
  cardsQueryRes: {
      id: string;
      board_id: string;
      column_id: string;
      title: string;
      priority: Priority;
      due_date: string | null;
      position: string;
      version: number;
      created_at: Date;
      updated_at: Date;
      comment_count: number;
      image_count: number;
      assignee_ids: string[];
      card_key: string;
      approval: CardSummary['approval'];
      pull_request: CardSummary['pullRequest'] | null;
      description_excerpt: string;
      checklist_total: number;
      checklist_done: number;
      row_num: string;
    }[];
  peopleRes: {
      id: string;
      display_name: string;
      avatar_url: string | null;
      active_in_project: boolean;
      scoped_role: Role | null;
      assignable: boolean;
      mentionable: boolean;
    }[];
  names: Parameters<typeof computeNameSuffixes>[0];
};

export function boardFromPage(data: BoardRows | null, actorId: string, query?: BoardSnapshotQuery): BoardSnapshotData {
    if (!data) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    const bRow = data.bRes[0]!;
    const boardId = bRow.id;
    // The same date the counts and filters used, so a read across midnight cannot mix two days.
    const asOfDate = data.today;
    const columnsList = data.colsRes;
    const dueCounts = { overdue: 0, dueSoon: 0 };
    // Group cards by column_id
    const cardsByCol = new Map<string, typeof data.cardsQueryRes>();
    for (const cardRow of data.cardsQueryRes) {
      let list = cardsByCol.get(cardRow.column_id);
      if (!list) {
        list = [];
        cardsByCol.set(cardRow.column_id, list);
      }
      list.push(cardRow);
    }

    const peopleRaw: PersonDisplay[] = data.peopleRes.map((r) => ({
      id: r.id,
      displayName: r.display_name,
      avatarUrl: r.avatar_url,
      activeInProject: Boolean(r.active_in_project),
      ...(r.scoped_role ? { scopedRole: r.scoped_role } : {}),
      assignable: Boolean(r.assignable),
      mentionable: Boolean(r.mentionable),
    }));
    // Same-name numbers over the whole project, so the snapshot agrees with the people endpoint (B-23).
    const suffixes = computeNameSuffixes(data.names);
    const people: PersonDisplay[] = peopleRaw.map((p) => withNameSuffix(p, suffixes));

    // Assemble column summaries
    let totalActiveCount = 0;
    let totalMatchingCount = 0;

    const columnSummaries = columnsList.map((col) => {
      const activeCount = Number(col.active);
      const matchingCount = Number(col.matching);
      dueCounts.overdue += Number(col.overdue);
      dueCounts.dueSoon += Number(col.due_soon);
      totalActiveCount += activeCount;
      totalMatchingCount += matchingCount;

      const visibleCards = cardsByCol.get(col.id) ?? [];
      const hasMore = matchingCount > visibleCards.length;

      const cardSummaries: CardSummary[] = visibleCards.map((c) => ({
        id: c.id,
        boardId: c.board_id,
        columnId: c.column_id,
        title: c.title,
        priority: c.priority,
        dueDate: c.due_date,
        assigneeIds: c.assignee_ids,
        position: Number(c.position),
        version: c.version,
        commentCount: c.comment_count,
        imageCount: c.image_count,
        key: c.card_key,
        ...(c.approval && { approval: c.approval }),
        ...(c.pull_request && { pullRequest: c.pull_request }),
        descriptionExcerpt: c.description_excerpt,
        ...checklistField(c),
        createdAt: new Date(c.created_at).toISOString(),
        updatedAt: new Date(c.updated_at).toISOString(),
      }));

      const colFilterHash = computeCardFilterHash({
        columnId: col.id,
        titleQuery: query?.titleQuery,
        priority: query?.priority,
        assigneeId: query?.assigneeId,
        due: query?.due,
        asOfDate,
      });

      const nextCursor =
        hasMore && visibleCards.length > 0
          ? encodeCardCursor({
              boardId,
              actorId, accessRevision: bRow.access_revision,
              filterHash: colFilterHash,
              snapshotVersion: bRow.snapshot_version,
              structureVersion: bRow.structure_version,
              position: Number(visibleCards[visibleCards.length - 1]!.position),
              id: visibleCards[visibleCards.length - 1]!.id,
            })
          : null;

      return {
        id: col.id,
        name: col.name,
        category: col.category,
        color: col.color,
        tone: col.tone,
        position: col.position,
        activeCardCount: activeCount,
        matchingCardCount: matchingCount,
        cards: cardSummaries,
        nextCursor,
      };
    });

    return {
      board: {
        id: bRow.id,
        workspaceId: bRow.workspace_id,
        projectId: bRow.project_id,
        name: bRow.name,
        description: bRow.description,
        isArchived: Boolean(bRow.archived),
        structureVersion: bRow.structure_version,
        snapshotVersion: bRow.snapshot_version,
        createdAt: new Date(bRow.created_at).toISOString(),
        updatedAt: new Date(bRow.updated_at).toISOString(),
      },
      filters: {
        titleQuery: query?.titleQuery ?? null,
        priority: query?.priority ?? null,
        assigneeId: query?.assigneeId ?? null,
        due: query?.due ?? null,
      },
      asOfDate,
      totals: {
        activeCardCount: totalActiveCount,
        matchingCardCount: totalMatchingCount,
        overdueCount: dueCounts.overdue,
        dueSoonCount: dueCounts.dueSoon,
      },
      columns: columnSummaries,
      people,
    };
}
 
export async function getBoardSnapshot(
  pool: pg.Pool,
  boardId: string,
  actorId: string,
  query?: BoardSnapshotQuery,
): Promise<BoardSnapshotData> {
  const page = await boardPage(pool, boardId, query, true);
  const result = await pool.query(`SELECT payload.* FROM (SELECT $1::text AS id) viewer CROSS JOIN LATERAL (
    ${accessSql} SELECT ${page.select} WHERE $2::text[] IS NULL AND $3::text[] IS NULL AND $4::text IS NULL AND $5::boolean IS NULL
  ) payload`, [actorId, null, null, null, null, ...page.values]);
  return boardFromPage(result.rows[0].board, actorId, query);
}

/**
 * BRD-07: List cards in canonical position order with cursor pagination.
 */
export async function listBoardCards(
  clientOrPool: pg.Pool | pg.ClientBase,
  boardId: string,
  query: BoardCardsQuery,
  actorId: string,
): Promise<CardListResponse> {
  const pool = clientOrPool ?? getPool();

  // 1. Verify board exists and actor has access
  const bRes = await pool.query<{
    id: string;
    project_id: string;
    workspace_id: string;
    structure_version: number;
    snapshot_version: number;
    access_revision: string;
    timezone: string;
  }>(
    `SELECT b.id, b.project_id, b.workspace_id, b.structure_version, b.snapshot_version, b.access_revision::text, w.timezone
     FROM boards b
     JOIN workspaces w ON w.id = b.workspace_id
     WHERE b.id = $1`,
    [boardId],
  );

  if (bRes.rows.length === 0 || !bRes.rows[0]) {
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }

  const bRow = bRes.rows[0];

  await requireBoardRead(pool, boardId, bRow.project_id, actorId);

  if (query.columnId && !(await pool.query('SELECT id FROM columns WHERE id=$1 AND board_id=$2 AND deleted_at IS NULL',[query.columnId,boardId])).rows[0]) throw HttpError.notFound('Column not found.','NOT_FOUND');

  const asOfDate = getWorkspaceToday(bRow.timezone);
  const limit = Math.max(1, Math.min(query.limit ?? 50, 100));

  const currentFilterHash = computeCardFilterHash({
    columnId: query.columnId,
    query: query.query,
    priority: query.priority,
    assigneeId: query.assigneeId,
    due: query.due,
    duplicates: query.duplicates,
    dueFrom: query.dueFrom,
    dueTo: query.dueTo,
    asOfDate,
  });

  const filterClauses = buildCardFilterClauses(
    {
      columnId: query.columnId,
      titleQuery: query.query,
      priority: query.priority,
      assigneeId: query.assigneeId,
      due: query.due,
      dueFrom: query.dueFrom,
      dueTo: query.dueTo,
    },
    asOfDate,
    2,
  );

  const queryParams: unknown[] = [boardId, ...filterClauses.params];

  // 2. Decode cursor
  let cursorCondition = '';
  if (query.cursor) {
    const cursorPayload = decodeCardCursor(query.cursor);
    if (
      !cursorPayload ||
      cursorPayload.aId !== actorId ||
      cursorPayload.aRev !== bRow.access_revision ||
      cursorPayload.bId !== boardId ||
      cursorPayload.fH !== currentFilterHash ||
      cursorPayload.sV !== bRow.snapshot_version ||
      cursorPayload.oV !== bRow.structure_version
    ) {
      throw HttpError.conflict('Stale or malformed pagination cursor.', 'STALE_CURSOR');
    }

    const curPosIdx = queryParams.length + 1;
    const curIdIdx = queryParams.length + 2;
    cursorCondition = ` AND (c.position > $${curPosIdx} OR (c.position = $${curPosIdx} AND c.id > $${curIdIdx}))`;
    queryParams.push(cursorPayload.position, cursorPayload.id);
  }

  const limitParamIdx = queryParams.length + 1;
  queryParams.push(limit + 1);

  // The page is chosen first; checklist lines are counted only for its cards.
  const hasApproval = await approvalColumnReady(pool);
  const sql = `
    WITH page AS (SELECT
      c.id,
      c.board_id,
      c.column_id,
      c.title,
      c.project_id, c.workspace_id, p.key_prefix || '-' || c.card_number::text AS card_key,
      ${descriptionExcerpt('c.description')} AS description_excerpt,
      c.description,
      c.priority,
      TO_CHAR(c.due_date, 'YYYY-MM-DD') AS due_date,
      c.position,
      c.version,
      c.created_at,
      c.updated_at${hasApproval ? ',\n      c.approval' : ''}
    FROM cards c
    JOIN projects p ON p.id=c.project_id
    JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
    WHERE c.board_id = $1 AND c.state = 'active'
      AND c.duplicate_of_card_id IS ${query.duplicates === 'only' ? 'NOT ' : ''}NULL
      ${filterClauses.sql}
      ${cursorCondition}
    ORDER BY c.position ASC, c.id ASC
    LIMIT $${limitParamIdx})
    SELECT page.id, page.board_id, page.column_id, page.title, page.card_key, page.description_excerpt, page.priority, page.due_date, page.position,
      page.version, page.created_at, page.updated_at, ${pageCardDetails('page', hasApproval)}, ${await pullSummary(pool, 'page')},
      checklist.checklist_total, checklist.checklist_done
    FROM page
    ${checklistCountsLateral('page.description')}
    ORDER BY page.position ASC, page.id ASC
  `;

  const res = await pool.query<{
    id: string;
    board_id: string;
    column_id: string;
    title: string;
    card_key: string;
    approval: CardSummary['approval'];
    pull_request: CardSummary['pullRequest'] | null;
    description_excerpt: string;
    checklist_total: number;
    checklist_done: number;
    priority: Priority;
    due_date: string | null;
    position: string;
    version: number;
    created_at: Date;
    updated_at: Date;
    comment_count: number;
    image_count: number;
    assignee_ids: string[];
  }>(sql, queryParams);

  const hasMore = res.rows.length > limit;
  const pageRows = hasMore ? res.rows.slice(0, limit) : res.rows;

  const cards: CardSummary[] = pageRows.map((c) => ({
    id: c.id,
    boardId: c.board_id,
    columnId: c.column_id,
    title: c.title,
    key: c.card_key,
    ...(c.approval && { approval: c.approval }),
    ...(c.pull_request && { pullRequest: c.pull_request }),
    descriptionExcerpt: c.description_excerpt,
    ...checklistField(c),
    priority: c.priority,
    dueDate: c.due_date,
    assigneeIds: c.assignee_ids,
    position: Number(c.position),
    version: c.version,
    commentCount: c.comment_count,
    imageCount: c.image_count,
    createdAt: new Date(c.created_at).toISOString(),
    updatedAt: new Date(c.updated_at).toISOString(),
  }));

  const nextCursor =
    hasMore && pageRows.length > 0
      ? encodeCardCursor({
          boardId,
          actorId, accessRevision:bRow.access_revision,
          filterHash: currentFilterHash,
          snapshotVersion: bRow.snapshot_version,
          structureVersion: bRow.structure_version,
          position: Number(pageRows[pageRows.length - 1]!.position),
          id: pageRows[pageRows.length - 1]!.id,
        })
      : null;

  return {
    data: cards,
    nextCursor,
  };
}
