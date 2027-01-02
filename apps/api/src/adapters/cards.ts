import { likeText } from '../services/like-text.ts';
import { visibleRecipient } from './notifications.ts';
import { changed, boardChanged, boardReaders } from '../services/live.ts';
import { schemaReady } from './schema-ready.ts';
import { validateLockedAssignees, type LockedAssignees } from '../services/assignee-locks.ts';
import { projectNameSuffixes, withNameSuffix } from '../services/person-suffix.ts';
import crypto from 'node:crypto';
import { notifyAssigned, reopenDueAlerts, settleDueAlerts, settleUnassigned } from '../services/card-notifications.ts';
import type pg from 'pg';
import {
  type Card,
  type CardDocumentLink,
  type CardSummary,
  type CreateCardInput,
  type UpdateCardInput,
  type MoveCardInput,
  type PlacementInput,
  type PlacementResult,
  type PersonDisplay,
  type Priority,
  type CardState,
  type MyTasksQuery,
  isValidGregorianDate,
  ValidationError,
} from '@flowboard/contracts';
import { HttpError, validationError } from '../http/errors.ts';
import { acquireSaveLock, assertSaveLock, type SaveLock, resolveProjectRole, acquireWriteGrantLock, acquireWritableProjectContextLock, getHistoricalPersonDisplay } from './rbac.ts';
import { getPool } from './postgres.ts';
import { lockBoardAccess } from './board-grants-foundation.ts';
import { getWorkspaceToday } from './boards.ts';
import { recordActivity, type ActivitySource } from './activity.ts';

interface RepeatRule {
  frequency: NonNullable<Card['repeat']>;
  zone: string;
  actor: string;
  day: number;
}

export interface CardRow {
  repeat_available?: boolean;
  repeat_rule?: RepeatRule | null;
  id: string;
  workspace_id: string;
  project_id: string;
  board_id: string;
  column_id: string;
  title: string;
  description: string | null;
  approval_available?: boolean;
  approval?: Card['approval'];
  document_links?: CardDocumentLink[];
  duplicate_of_card_id?: string | null;
  priority: Priority;
  due_date: string | null;
  position: string | number;
  version: number;
  state: CardState;
  deleted_at: Date | string | null;
  deleted_by: string | null;
  restore_until: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  // Present only on queries that compute the human key (e.g. WEB-101).
  card_key?: string;
}

export async function cardOptionalColumns(db: pg.ClientBase | pg.Pool): Promise<{ repeat: boolean; approval: boolean }> {
  let columns = { repeat: true, approval: true };
  await schemaReady('card-columns', async () => {
    const res = await db.query<{ repeat: boolean; approval: boolean }>(
      `SELECT
         bool_or(attname = 'repeat_rule') IS TRUE AS repeat,
         bool_or(attname = 'approval') IS TRUE AS approval
       FROM pg_attribute
       WHERE attrelid = to_regclass('cards') AND attname IN ('repeat_rule', 'approval') AND NOT attisdropped`,
    );
    columns = { repeat: res.rows[0]?.repeat === true, approval: res.rows[0]?.approval === true };
    return columns.repeat && columns.approval;
  });
  return columns;
}

// Human key: the stored project prefix plus the card's global sequence number. The expression
// is a correlated subquery so it works in SELECT and in INSERT ... RETURNING.
export const CARD_KEY_SQL = `(SELECT p.key_prefix FROM projects p WHERE p.id = cards.project_id) || '-' || cards.card_number::text AS card_key`;

async function requireCardBoardAccess(
  db: pg.ClientBase | pg.Pool, boardIds: string | string[], projectId: string, actorId: string,
): Promise<void> {
  const ids = [boardIds].flat();
  if (!ids.length) return;
  const access = await db.query<{ allowed: boolean }>(
    `SELECT COUNT(*) = cardinality($1::text[]) AS allowed FROM boards b JOIN projects p ON p.id = b.project_id
       JOIN workspaces w ON w.id = p.workspace_id
       WHERE b.id = ANY($1::text[]) AND b.project_id = $2
         AND (w.owner_id = $3 OR EXISTS (
           SELECT 1 FROM project_memberships pm JOIN board_grants bg
             ON bg.project_id = pm.project_id AND bg.user_id = pm.user_id
           WHERE pm.project_id = p.id AND pm.user_id = $3 AND pm.status = 'active'
             AND bg.board_id = b.id))`,
    [ids, projectId, actorId],
  );
  if (!access.rows[0]?.allowed) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
}

export function toCard(
  row: CardRow,
  assigneeIds: string[],
  commentCount: number,
  imageCount: number,
): Card {
  return {
    id: row.id,
    ...(row.card_key ? { key: row.card_key } : {}),
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    boardId: row.board_id,
    columnId: row.column_id,
    title: row.title,
    description: row.description ?? '',
    ...(row.duplicate_of_card_id ? { duplicateOfCardId: row.duplicate_of_card_id } : {}),
    ...(row.approval_available && { approval: row.approval }),
    ...(row.document_links !== undefined ? { documentLinks: row.document_links } : {}),
    priority: row.priority,
    ...(!row.repeat_available ? {} : {repeat: row.repeat_rule?.frequency ?? null}),
    dueDate: row.due_date,
    assigneeIds,
    position: Number(row.position),
    version: row.version,
    state: row.state,
    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
    deletedBy: row.deleted_by ?? null,
    restoreUntil: row.restore_until ? new Date(row.restore_until).toISOString() : null,
    commentCount,
    imageCount,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function toCardSummary(
  row: {
    card_key?: string;
    id: string;
    board_id: string;
    column_id: string;
    title: string;
    priority: Priority;
    due_date: string | null;
    position: string | number;
    version: number;
    created_at: Date | string;
    updated_at: Date | string;
  },
  assigneeIds: string[],
  commentCount: number,
  imageCount: number,
): CardSummary {
  return {
    ...(row.card_key ? { key: row.card_key } : {}),
    id: row.id,
    boardId: row.board_id,
    columnId: row.column_id,
    title: row.title,
    priority: row.priority,
    dueDate: row.due_date,
    assigneeIds,
    position: Number(row.position),
    version: row.version,
    commentCount,
    imageCount,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * Fetch counts of active comments and images for a list of card IDs.
 */
async function fetchCardCounts(
  clientOrPool: pg.ClientBase | pg.Pool,
  cardIds: string[],
): Promise<{
  commentCounts: Map<string, number>;
  imageCounts: Map<string, number>;
  assigneesMap: Map<string, string[]>;
}> {
  const commentCounts = new Map<string, number>();
  const imageCounts = new Map<string, number>();
  const assigneesMap = new Map<string, string[]>();

  if (cardIds.length === 0) {
    return { commentCounts, imageCounts, assigneesMap };
  }

  const commentsRes = await clientOrPool.query<{ card_id: string; count: string }>(
    `SELECT card_id, COUNT(*)::TEXT AS count
     FROM comments
     WHERE card_id = ANY($1::TEXT[]) AND deleted_at IS NULL
     GROUP BY card_id`,
    [cardIds],
  );

  const imagesRes = await clientOrPool.query<{ card_id: string; count: string }>(
    `SELECT card_id, COUNT(*)::TEXT AS count
     FROM card_images
     WHERE card_id = ANY($1::TEXT[])
     GROUP BY card_id`,
    [cardIds],
  );

  const assigneesRes = await clientOrPool.query<{ card_id: string; user_id: string }>(
    `SELECT card_id, user_id
     FROM card_assignees
     WHERE card_id = ANY($1::TEXT[])
     ORDER BY created_at ASC`,
    [cardIds],
  );

  for (const row of commentsRes.rows) {
    commentCounts.set(row.card_id, parseInt(row.count, 10));
  }
  for (const row of imagesRes.rows) {
    imageCounts.set(row.card_id, parseInt(row.count, 10));
  }
  for (const row of assigneesRes.rows) {
    const list = assigneesMap.get(row.card_id) ?? [];
    list.push(row.user_id);
    assigneesMap.set(row.card_id, list);
  }

  return { commentCounts, imageCounts, assigneesMap };
}

export interface CreateCardAdapterInput {
  title: string;
  columnId: string;
  description?: string | undefined;
  priority?: Priority | undefined;
  dueDate?: string | null | undefined;
  assigneeIds?: string[] | undefined;
  placement?: 'first' | undefined;
  expectedBoardVersion: number;
}

/**
 * CRD-01: Quick creation of a card in an authorized board column.
 */
export async function createCard(
  client: pg.ClientBase,
  boardId: string,
  input: CreateCardAdapterInput,
  actorId: string,
  source?: ActivitySource,
  lockedAssignees?: LockedAssignees,
  held?: SaveLock,
): Promise<Card> {
  const grant = held ?? await acquireSaveLock(client, undefined, actorId, 'member', boardId, input.assigneeIds);
  assertSaveLock(grant, client, grant.projectId, actorId, 'member', boardId);
  const assigneeSelection = lockedAssignees ?? grant.assignees;
  const board = { id: boardId, project_id: grant.projectId, workspace_id: grant.workspace_id,
    structure_version: grant.structure_version };

  // 3. Board structure version OCC check
  if (board.structure_version !== input.expectedBoardVersion) {
    throw HttpError.conflict('STALE_BOARD_VERSION', 'Stale board structure version.', {
      currentBoardVersion: board.structure_version,
      expectedBoardVersion: input.expectedBoardVersion,
    });
  }

  // 4. Validate target column belongs to this board
  const columnRes = await client.query<{ position: string | null }>(
    `SELECT (SELECT position::text FROM cards WHERE column_id=$1 AND state='active'
             ORDER BY cards.position ${input.placement === 'first' ? 'ASC' : 'DESC'} LIMIT 1) AS position
     FROM columns
     WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL`,
    [input.columnId, boardId],
  );

  if (columnRes.rows.length === 0) {
    throw validationError('Target column not found on this board.', {
      issues: [{ path: 'columnId', message: 'Target column not found on this board' }],
    });
  }

  // 5. Title validation (trimmed 1-200 chars)
  const trimmedTitle = input.title.trim();
  if (trimmedTitle.length < 1 || trimmedTitle.length > 200) {
    throw validationError('Title must be between 1 and 200 characters.', {
      issues: [{ path: 'title', message: 'Title must be between 1 and 200 characters' }],
    });
  }

  // 6. Gregorian date validation if provided
  if (input.dueDate !== null && input.dueDate !== undefined) {
    if (!isValidGregorianDate(input.dueDate)) {
      throw validationError('Due date must be a valid Gregorian calendar date in YYYY-MM-DD format.', {
        issues: [{ path: 'dueDate', message: 'Invalid calendar date' }],
      });
    }
  }

  // 7. Validate assignees
  const assigneeIds = input.assigneeIds ?? [];
  validateLockedAssignees(assigneeSelection, client, board.project_id, boardId, assigneeIds);

  return insertLockedCard(client, board, input, actorId, source, columnRes.rows[0]!.position);
}

// Both entry points hold the board lock. A form never accepts a column or assignees.
export async function createRequestedCard(client: pg.ClientBase, boardId: string, actorId: string,
  input: Pick<CreateCardAdapterInput, 'title' | 'description' | 'dueDate'>) {
  const { rows: [board] } = await client.query(
    `SELECT b.id,b.workspace_id,b.project_id,c.id AS column_id
     FROM boards b JOIN columns c ON c.board_id=b.id AND c.deleted_at IS NULL
     WHERE b.id=$1 AND NOT b.archived ORDER BY c.position,c.id LIMIT 1 FOR UPDATE OF b`, [boardId]);
  if (!board) throw HttpError.notFound('Form unavailable.', 'NOT_FOUND');
  return insertLockedCard(client, board, { title: input.title, description: input.description,
    dueDate: input.dueDate, columnId: board.column_id }, actorId);
}

async function insertLockedCard(client: pg.ClientBase,
  board: { id: string; workspace_id: string; project_id: string },
  input: Omit<CreateCardAdapterInput, 'expectedBoardVersion'>, actorId: string, source?: ActivitySource,
  edgeRank?: string | null) {
  const boardId = board.id;
  const trimmedTitle = input.title.trim();
  const assigneeIds = input.assigneeIds ?? [];

  // Allocate a rank while holding the board lock, just as card movement does.
  const placeFirst = input.placement === 'first';
  if (edgeRank === undefined) {
    const edge = await client.query<{ position: string }>(
      `SELECT position::text FROM cards WHERE column_id=$1 AND state='active'
       ORDER BY cards.position DESC LIMIT 1`, [input.columnId]);
    edgeRank = edge.rows[0]?.position ?? null;
  }
  const edgePosition = edgeRank === null ? null : BigInt(edgeRank);
  let position = 1000;
  if (edgePosition !== null && placeFirst) {
    if (edgePosition <= 1n || edgePosition > BigInt(Number.MAX_SAFE_INTEGER)) {
      await recompactColumnPositions(client, input.columnId);
      position = 500;
    } else {
      position = Number(edgePosition / 2n);
    }
  } else if (edgePosition !== null) {
    position = Number(edgePosition + 1000n);
  }

  // 9. Generate card ID and insert atomically into cards
  const cardId = 'crd_' + crypto.randomUUID();
  const description = input.description ?? '';
  const priority = input.priority ?? 'none';
  const dueDate = input.dueDate ?? null;

  const insertCardRes = await client.query<CardRow>(
    `WITH created AS (INSERT INTO cards (
       id, workspace_id, project_id, board_id, column_id,
       title, description, priority, due_date, position,
       version, state, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, $10,
       1, 'active', NOW(), NOW()
     )
     RETURNING 
       id, workspace_id, project_id, board_id, column_id,
       title, description, priority, to_char(due_date, 'YYYY-MM-DD') AS due_date, position,
       version, state, deleted_at, deleted_by, restore_until,
       created_at, updated_at,
       ${CARD_KEY_SQL}
     ), assigned AS (
       INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
       SELECT id,uid,workspace_id,project_id,NOW() FROM created CROSS JOIN unnest($11::text[]) AS ids(uid)
     ), revised AS (
       UPDATE boards SET structure_version=structure_version+1,snapshot_version=snapshot_version+1,updated_at=NOW()
       WHERE id=$4
     ) SELECT * FROM created`,
    [
      cardId,
      board.workspace_id,
      board.project_id,
      boardId,
      input.columnId,
      trimmedTitle,
      description,
      priority,
      dueDate,
      position,
      assigneeIds,
    ],
  );

  const cardRow = insertCardRes.rows[0]!;

  await notifyAssigned(client, { ...cardRow, title: trimmedTitle }, actorId, assigneeIds);

  // 12. Record activity log fact (AUD-01, AUD-02)
  await recordActivity(client, {
    workspaceId: board.workspace_id,
    projectId: board.project_id,
    boardId,
    cardId,
    actorId,
    action: 'card_created',
    source: source ?? { type: 'session' },
    safeChanges: {
      title: trimmedTitle,
      columnId: input.columnId,
      priority,
      dueDate,
      assigneeIds,
    },
  });

  return toCard(cardRow, assigneeIds, 0, 0);
}

/**
 * CRD-03: Read the current card and referenced identities while holding its
 * authorization locks. Call inside a READ COMMITTED transaction.
 */
export async function getCard(
  client: pg.ClientBase,
  cardId: string,
  actorId: string,
  includeDocumentLinks = true,
): Promise<{ card: Card; people: PersonDisplay[] }> {
  // First locate the board without reading any protected card fields.
  const lookup = await client.query<{ board_id: string }>(
    `SELECT board_id FROM cards WHERE id = $1 AND state = 'active'`,
    [cardId],
  );
  const boardId = lookup.rows[0]?.board_id;
  if (!boardId) throw HttpError.notFound('Card not found.', 'NOT_FOUND');

  // Acquire the workspace, membership and grant locks before the card lock,
  // in the same order as writers. Revocation conflicts with those read locks.
  const access = await lockBoardAccess(client, boardId, actorId).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) {
      throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    }
    throw error;
  });

  // A fresh statement after the authorization locks sees any edit that
  // committed before access was granted. Recheck ancestry and active state.
  const optCols = await cardOptionalColumns(client);
  const repeatSelect = optCols.repeat ? 'TRUE AS repeat_available, repeat_rule' : 'FALSE AS repeat_available, NULL::jsonb AS repeat_rule';
  const approvalSelect = includeDocumentLinks
    ? `, document_links, ${optCols.approval ? 'TRUE AS approval_available, approval' : 'FALSE AS approval_available, NULL::jsonb AS approval'}`
    : '';
  const cardRes = await client.query<CardRow>(
    `SELECT
       id, workspace_id, project_id, board_id, column_id,
       title, ${repeatSelect}, description, priority, to_char(due_date, 'YYYY-MM-DD') AS due_date, position,
       version, state, deleted_at, deleted_by, restore_until,
       created_at, updated_at,
       ${CARD_KEY_SQL}, duplicate_of_card_id${approvalSelect}
     FROM cards
     WHERE id = $1 AND board_id = $2 AND project_id = $3 AND workspace_id = $4 AND state = 'active'
     FOR SHARE`,
    [cardId, boardId, access.projectId, access.workspaceId],
  );
  const cardRow = cardRes.rows[0];
  if (!cardRow) throw HttpError.notFound('Card not found.', 'NOT_FOUND');

  // Keep this statement after FOR SHARE so it sees edits committed while waiting.
  const details = await client.query<{ assignees: string[]; comments: string; images: string }>(
    `SELECT ARRAY(SELECT user_id FROM card_assignees WHERE card_id = $1 ORDER BY created_at ASC) AS assignees,
            (SELECT COUNT(*) FROM comments WHERE card_id = $1 AND deleted_at IS NULL) AS comments,
            (SELECT COUNT(*) FROM card_images WHERE card_id = $1) AS images`,
    [cardId],
  );
  const assigneeIds = details.rows[0]!.assignees;
  const commentCount = Number(details.rows[0]!.comments);
  const imageCount = Number(details.rows[0]!.images);

  const people: PersonDisplay[] = [];
  for (const uid of assigneeIds) {
    const p = await getHistoricalPersonDisplay(client, cardRow.project_id, uid);
    if (p) {
      people.push(p);
    }
  }

  const card = toCard(cardRow, assigneeIds, commentCount, imageCount);
  if (card.duplicateOfCardId) {
    const original = await client.query<{ id: string; title: string }>(
      `SELECT id, title FROM cards WHERE id = $1 AND board_id = $2
         AND state = 'active' AND duplicate_of_card_id IS NULL`,
      [card.duplicateOfCardId, boardId],
    );
    if (original.rows[0]) card.duplicateOriginal = original.rows[0];
  }
  const createdBy = await getCardCreator(client, cardRow.id, cardRow.workspace_id, cardRow.project_id);

  return {
    card: createdBy === undefined ? card : { ...card, createdBy },
    people,
  };
}

/**
 * Who created a card, from its card_created activity fact. Returns null for cards with no such
 * fact (created before activity recording). activeInProject is true for the workspace owner or an
 * active project member. The caller has already passed the board-access check.
 */
export const creatorSql = `SELECT u.id, u.display_name, u.avatar_url,
       (EXISTS (SELECT 1 FROM workspaces w WHERE w.id = $2 AND w.owner_id = u.id)
        OR EXISTS (SELECT 1 FROM project_memberships pm
                   WHERE pm.project_id = $3 AND pm.user_id = u.id AND pm.status = 'active')) AS active
     FROM activity_log al
     JOIN users u ON u.id = al.actor_id
     WHERE al.card_id = $1 AND al.action = 'card_created'
     ORDER BY al.created_at ASC, al.id ASC
     LIMIT 1`;

async function getCardCreator(
  db: pg.ClientBase | pg.Pool,
  cardId: string,
  workspaceId: string,
  projectId: string,
): Promise<{
  id: string;
  displayName: string;
  avatarUrl: string | null;
  activeInProject: boolean;
  nameSuffix?: number;
} | null> {
  const res = await db.query<{ id: string; display_name: string; avatar_url: string | null; active: boolean }>(
    creatorSql,
    [cardId, workspaceId, projectId],
  );
  const row = res.rows[0];
  if (!row) return null;
  const creator = { id: row.id, displayName: row.display_name, avatarUrl: row.avatar_url, activeInProject: Boolean(row.active) };
  // Same-name number over the project's active members (B-23).
  return withNameSuffix(creator, await projectNameSuffixes(db, projectId));
}

/**
 * CRD-04, CRD-05, CRD-06: Edit card title, description, priority, dueDate, and assignees with OCC check.
 */
export async function updateCard(
  client: pg.ClientBase,
  cardId: string,
  input: UpdateCardInput,
  actorId: string,
  lockedAssignees?: LockedAssignees,
  source?: ActivitySource,
  held?: SaveLock,
): Promise<Card> {
  const minimum = input.duplicateOfCardId === undefined ? 'member' : 'manager';
  const grant = held ?? await acquireSaveLock(client, undefined, actorId, minimum, cardId, input.assigneeIds, undefined, 'card');
  const assigneeSelection = lockedAssignees ?? grant.assignees;
  // Use a fresh snapshot after the board lock. Older schemas omit repeat_rule.
  const repeatSelect = 'TRUE AS repeat_available, repeat_rule';
  const probeRepeat = `EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='cards'::regclass
    AND attname='repeat_rule' AND NOT attisdropped) AS repeat_available,
    to_jsonb(cards)->'repeat_rule' AS repeat_rule`;
  const lockCard = (known: boolean) => client.query<CardRow & { assignees: string[] }>(
    `SELECT
       id, workspace_id, project_id, board_id, column_id,
       title, ${known ? repeatSelect : probeRepeat},
       ARRAY(SELECT user_id FROM card_assignees WHERE card_id=$1 ORDER BY created_at ASC) AS assignees,
       description, document_links, duplicate_of_card_id, priority, to_char(due_date, 'YYYY-MM-DD') AS due_date, position,
       version, state, deleted_at, deleted_by, restore_until,
       created_at, updated_at
     FROM cards
     WHERE id = $1
     FOR UPDATE`,
    [cardId],
  );

  let probed: Awaited<ReturnType<typeof lockCard>> | undefined;
  await schemaReady('save-repeat', async () => {
    probed = await lockCard(false);
    return probed.rows[0]?.repeat_available === true;
  });
  const cardRes = probed ?? await lockCard(true);

  if (cardRes.rows.length === 0) {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  const card = cardRes.rows[0]!;
  assertSaveLock(grant, client, card.project_id, actorId, minimum, card.board_id);
  if (grant.cardId !== cardId || card.state !== 'active') {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  // 2. Role check via write grant lock

  // 3. OCC version check
  if (card.version !== input.expectedVersion) {
    throw HttpError.conflict('STALE_VERSION', 'Stale card version.', {
      currentVersion: card.version,
      expectedVersion: input.expectedVersion,
    });
  }

  if (input.duplicateOfCardId !== undefined) {
    return changeCardDuplicate(client, card, actorId, input.duplicateOfCardId);
  }

  // 4. Validate fields
  let nextTitle = card.title;
  if (input.title !== undefined) {
    const trimmed = input.title.trim();
    if (trimmed.length < 1 || trimmed.length > 200) {
      throw validationError('Title must be between 1 and 200 characters.', {
        issues: [{ path: 'title', message: 'Title must be between 1 and 200 characters' }],
      });
    }
    nextTitle = trimmed;
  }

  let nextDescription = card.description ?? '';
  if (input.description !== undefined) {
    nextDescription = input.description ?? '';
    if (nextDescription.length > 20000) {
      throw validationError('Description cannot exceed 20,000 characters.', {
        issues: [{ path: 'description', message: 'Description cannot exceed 20,000 characters' }],
      });
    }
  }

  const nextPriority = input.priority !== undefined ? input.priority : card.priority;

  let nextDueDate = card.due_date;
  if (input.dueDate !== undefined) {
    if (input.dueDate !== null && !isValidGregorianDate(input.dueDate)) {
      throw validationError('Due date must be a valid Gregorian calendar date in YYYY-MM-DD format.', {
        issues: [{ path: 'dueDate', message: 'Invalid calendar date' }],
      });
    }
    nextDueDate = input.dueDate;
  }

  // 5. Validate and sync assignees if provided
  const changes: Record<string, { old?: unknown; new?: unknown; added?: string[]; removed?: string[] }> = {};
  let nextAssigneeIds: string[];
  if (input.assigneeIds !== undefined) {
    validateLockedAssignees(assigneeSelection!, client, card.project_id, card.board_id, input.assigneeIds);
    nextAssigneeIds = input.assigneeIds;

    const oldAssigneeIds = card.assignees;

    const sortedOld = [...oldAssigneeIds].sort();
    const sortedNew = [...nextAssigneeIds].sort();
    if (sortedOld.length !== sortedNew.length || sortedOld.some((val, idx) => val !== sortedNew[idx])) {
      const added = nextAssigneeIds.filter((id) => !oldAssigneeIds.includes(id));
      const removed = oldAssigneeIds.filter((id) => !nextAssigneeIds.includes(id));
      changes.assignees = { added, removed };
      await notifyAssigned(client, { ...card, title: nextTitle }, actorId, added);
    }
  } else {
    nextAssigneeIds = card.assignees;
  }

  if (input.title !== undefined && nextTitle !== card.title) {
    changes.title = { old: card.title, new: nextTitle };
  }
  if (input.description !== undefined && nextDescription !== (card.description ?? '')) {
    changes.description = { old: card.description ?? '', new: nextDescription };
  }
  if (input.priority !== undefined && nextPriority !== card.priority) {
    changes.priority = { old: card.priority, new: nextPriority };
  }
  if (input.dueDate !== undefined && nextDueDate !== card.due_date) {
    changes.dueDate = { old: card.due_date, new: nextDueDate };
    await settleDueAlerts(client, cardId);
  }

  const previousLinks = card.document_links ?? [];
  let rule: RepeatRule | null | undefined;
  if (input.repeat || (card.repeat_rule && (input.repeat === null || nextDueDate !== card.due_date))) {
    if (!card.repeat_available) throw validationError('Repeat is not available yet.');
    const frequency = input.repeat === undefined ? card.repeat_rule?.frequency : input.repeat;
    rule = null;
    if (frequency && nextDueDate) {
      if (nextDueDate === '9999-12-31') {
        throw validationError('Choose an earlier due date to repeat this card.');
      }
      const zone = input.repeat ? input.repeatZone : card.repeat_rule?.zone;
      if (!zone || !/^[A-Za-z0-9_+/-]+$/.test(zone) ||
          !(await client.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [zone])).rowCount) {
        throw validationError('Choose a valid time zone.');
      }
      rule = { frequency, zone, actor: actorId,
        day: Number(nextDueDate.slice(-2)) };
    } else if (input.repeat) throw validationError('Set a due date to repeat this card.');
    changes.repeat = {old: card.repeat_rule?.frequency ?? null, new: rule?.frequency ?? null};
  }
  const nextLinks = input.documentLinks;
  if (nextLinks !== undefined && (
    previousLinks.length !== nextLinks.length
    || nextLinks.some((link, index) =>
      link.title !== previousLinks[index]?.title || link.url !== previousLinks[index]?.url)
  )) {
    changes.documentLinks = { old: previousLinks.length, new: nextLinks.length };
  }

  // Older databases lack repeat_rule, so only mention it when editing an available schedule.
  const schedule = rule === undefined ? [] : [rule];
  // 6. Update card row
  const updateRes = await client.query<CardRow & { recipients: string[]; readers: string[]; comments: number; images: number }>(
    `WITH revised AS (
       UPDATE boards SET snapshot_version=snapshot_version+1, updated_at=NOW()
       WHERE id=$7 RETURNING ${boardReaders('boardWrite', card.board_id)}
     ), settled AS (
       UPDATE notifications n SET read=TRUE
       WHERE card_id=$6 AND user_id=ANY($11::text[]) AND type IN ('assigned','due') AND read=FALSE
       RETURNING ${visibleRecipient()}
     ), removed AS (
       DELETE FROM card_assignees WHERE card_id=$6 AND $10::text[] IS NOT NULL RETURNING user_id
     ), assigned AS (
       INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
       SELECT $6,uid,$8,$9,NOW() FROM unnest($10::text[]) AS ids(uid)
       CROSS JOIN (SELECT count(*) FROM removed) AS completed
     )
     UPDATE cards
     SET title = $1,
         description = $2,
         priority = $3,
         due_date = $4,
         document_links = COALESCE($5::JSONB, document_links),
         ${schedule.length ? 'repeat_rule = $12,' : ''}
         version = version + 1,
         updated_at = NOW()
     WHERE id = $6
     RETURNING 
       id, workspace_id, project_id, board_id, column_id,
       title, ${card.repeat_available ? repeatSelect : 'FALSE AS repeat_available, NULL::jsonb AS repeat_rule'}, description, document_links, duplicate_of_card_id, priority, to_char(due_date, 'YYYY-MM-DD') AS due_date, position,
       version, state, deleted_at, deleted_by, restore_until,
       created_at, updated_at, (SELECT readers FROM revised) AS readers,
       ARRAY(SELECT unnest(recipient) FROM settled) AS recipients,
       (SELECT count(*)::int FROM comments WHERE card_id=$6 AND deleted_at IS NULL) AS comments,
       (SELECT count(*)::int FROM card_images WHERE card_id=$6) AS images`,
    [nextTitle, nextDescription, nextPriority, nextDueDate, nextLinks === undefined ? null : JSON.stringify(nextLinks), cardId,
      card.board_id, card.workspace_id, card.project_id, input.assigneeIds ?? null, changes.assignees?.removed ?? [], ...schedule],
  );

  const updated = updateRes.rows[0]!;
  changed('notifySessions', ...updated.recipients);
  boardChanged(card.board_id, updated.readers);
  // 8. Record activity log fact (AUD-01, AUD-02)
  if (Object.keys(changes).length > 0) {
    await recordActivity(client, {
      workspaceId: card.workspace_id,
      projectId: card.project_id,
      boardId: card.board_id,
      cardId,
      actorId,
      action: 'card_updated',
      source,
      safeChanges: changes,
    });
  }

  return toCard(updated, nextAssigneeIds, updated.comments, updated.images);
}

/**
 * Single-person assignment delta for machine credentials (cards:change).
 * Avoids copying or revalidating unrelated existing assignees and enforces the
 * 20-assignee cap only on net additions. Call inside a transaction that holds
 * the actor write grant lock, target lock (when assigned is true), and board
 * write context lock in standard order.
 */
export async function updateCardAssignment(
  client: pg.ClientBase,
  cardId: string,
  expectedContext: { projectId: string; boardId: string },
  input: { userId: string; assigned: boolean; expectedVersion: number },
  actorId: string,
  lockedTarget: LockedAssignees | undefined,
  source: ActivitySource | undefined,
): Promise<{ id: string; version: number }> {
  const cardRes = await client.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    board_id: string;
    column_id: string;
    title: string;
    version: number;
    state: CardState;
  }>(
    `SELECT id, workspace_id, project_id, board_id, column_id, title, version, state
     FROM cards
     WHERE id = $1
     FOR UPDATE`,
    [cardId],
  );
  const card = cardRes.rows[0];
  if (!card || card.state !== 'active' || card.project_id !== expectedContext.projectId || card.board_id !== expectedContext.boardId) {
    throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }
  if (card.version !== input.expectedVersion) {
    throw HttpError.conflict('STALE_VERSION', 'Stale card version.', {
      currentVersion: card.version,
      expectedVersion: input.expectedVersion,
    });
  }

  const changes: Record<string, { added: string[]; removed: string[] }> = {};
  if (input.assigned) {
    validateLockedAssignees(lockedTarget!, client, card.project_id, card.board_id, [input.userId]);
    const current = await client.query<{ count: number; present: boolean }>(
      `SELECT COUNT(*)::int AS count, COALESCE(bool_or(user_id = $2), FALSE) AS present
       FROM card_assignees WHERE card_id = $1`,
      [cardId, input.userId],
    );
    const { count = 0, present = false } = current.rows[0] ?? {};
    if (!present) {
      if (count >= 20) {
        throw validationError('At most 20 assignees can be assigned.', {
          issues: [{ path: 'assigneeIds', message: 'At most 20 assignees can be assigned' }],
        });
      }
      const inserted = await client.query(
        `INSERT INTO card_assignees (card_id, user_id, workspace_id, project_id, created_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (card_id, user_id) DO NOTHING`,
        [cardId, input.userId, card.workspace_id, card.project_id],
      );
      if (inserted.rowCount) {
        changes.assignees = { added: [input.userId], removed: [] };
        await notifyAssigned(client, card, actorId, [input.userId]);
      }
    }
  } else {
    const deleted = await client.query(
      'DELETE FROM card_assignees WHERE card_id = $1 AND user_id = $2',
      [cardId, input.userId],
    );
    if (deleted.rowCount) {
      changes.assignees = { added: [], removed: [input.userId] };
      await settleUnassigned(client, cardId, [input.userId]);
    }
  }

  // Skip version and snapshot churn on true no-ops while keeping lock, eligibility and OCC checks above.
  if (Object.keys(changes).length === 0) {
    return { id: card.id, version: card.version };
  }

  const updateRes = await client.query<{ id: string; version: number }>(
    `UPDATE cards
     SET version = version + 1, updated_at = NOW()
     WHERE id = $1
     RETURNING id, version`,
    [cardId],
  );
  await client.query(
    `UPDATE boards
     SET snapshot_version = snapshot_version + 1, updated_at = NOW()
     WHERE id = $1`,
    [card.board_id],
  );
  await recordActivity(client, {
    workspaceId: card.workspace_id,
    projectId: card.project_id,
    boardId: card.board_id,
    cardId,
    actorId,
    action: 'card_updated',
    source,
    safeChanges: changes,
  });
  return updateRes.rows[0]!;
}

/** The caller holds the board write lock and has verified the card version. */
async function changeCardDuplicate(
  client: pg.ClientBase,
  card: CardRow,
  actorId: string,
  originalId: string | null,
): Promise<Card> {
  if (originalId === (card.duplicate_of_card_id ?? null)) return (await getCard(client, card.id, actorId)).card;
  if (originalId !== null) {
    if (card.duplicate_of_card_id) {
      throw HttpError.conflict('Reopen the card before choosing another original.', 'DUPLICATE_ALREADY_MARKED');
    }
    const valid = await client.query<{ canonical: boolean; linked: boolean }>(
      `SELECT EXISTS (
        SELECT 1 FROM cards WHERE id = $1 AND board_id = $2 AND id <> $3
          AND state = 'active' AND duplicate_of_card_id IS NULL
      ) AS canonical, EXISTS (
        SELECT 1 FROM cards WHERE duplicate_of_card_id = $3 AND state IN ('active', 'trashed')
      ) AS linked`,
      [originalId, card.board_id, card.id],
    );
    if (!valid.rows[0]?.canonical) {
      throw HttpError.badRequest('Choose a different active original card on this board.', 'INVALID_DUPLICATE_ORIGINAL');
    }
    if (valid.rows[0].linked) {
      throw HttpError.conflict('Reopen this card’s linked duplicates before marking it.', 'DUPLICATE_HAS_LINKS');
    }
  }

  await client.query(
    `UPDATE cards SET duplicate_of_card_id = $1, version = version + 1, updated_at = NOW() WHERE id = $2`,
    [originalId, card.id],
  );
  await client.query(
    `UPDATE boards SET structure_version = structure_version + 1, snapshot_version = snapshot_version + 1,
       updated_at = NOW() WHERE id = $1`,
    [card.board_id],
  );
  await recordActivity(client, {
    workspaceId: card.workspace_id,
    projectId: card.project_id,
    boardId: card.board_id,
    cardId: card.id,
    actorId,
    action: originalId === null ? 'card_duplicate_reopened' : 'card_marked_duplicate',
    safeChanges: {},
  });
  return (await getCard(client, card.id, actorId)).card;
}

/**
 * Recompact positions in a column with spacing of 1000.
 */
async function recompactColumnPositions(client: pg.ClientBase, columnId: string) {
  await client.query(`WITH ranked AS (
    SELECT id,row_number() OVER (ORDER BY position,id)*1000 AS new_position
    FROM cards WHERE column_id=$1 AND state='active'
  )
    UPDATE cards c SET position=r.new_position FROM ranked r WHERE c.id=r.id`, [columnId]);
}

/**
 * CRD-07, CRD-10: Move card across or within columns with neighbor rank calculation and dual OCC checks.
 */
export async function moveCard(
  client: pg.ClientBase,
  cardId: string,
  input: MoveCardInput,
  actorId: string,
  metadata?: { undoOfActivityId: string } | { pullRequestNumber: number },
  source?: ActivitySource,
  held?: SaveLock,
): Promise<Card> {
  let scope: { project_id: string; board_id: string };
  if (!held) {
    // Pull request moves also enter this adapter directly.
    const { rows: [lookup] } = await client.query<{ project_id: string; board_id: string }>(
      'SELECT project_id, board_id FROM cards WHERE id = $1', [cardId],
    );
    if (!lookup) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    scope = lookup;
    await acquireWriteGrantLock(client, scope.project_id, actorId, 'member', scope.board_id);
    await acquireWritableProjectContextLock(client, scope.project_id, scope.board_id);
  } else {
    scope = { project_id: held.projectId, board_id: held.boardId };
  }

  // Read in a new snapshot after waiting for the board lock. Inline destination
  // so each edge or supplied neighbor can use its index, even on large boards.
  const { rows: [card] } = await client.query<{
    workspace_id: string; project_id: string; board_id: string; column_id: string;
    version: number; position: string; structure_version: number;
    from_title: string | null; to_title: string | null;
    category: string | null; from_category: string | null;
    from_previous: string | null; from_next: string | null;
    first_id: string | null; last_id: string | null; first_position: string; last_position: string;
    previous_position: string | null; next_position: string | null; adjacent: boolean;
  }>(
    `WITH destination AS NOT MATERIALIZED (
       SELECT id, position FROM cards
       WHERE column_id=$2 AND state='active' AND duplicate_of_card_id IS NULL AND id<>$1
     )
     SELECT c.workspace_id, c.project_id, c.board_id, c.column_id, c.version, c.position,
       b.structure_version, src.name AS from_title, dst.name AS to_title,
       src.category AS from_category, dst.category,
       (SELECT id FROM cards WHERE column_id=c.column_id AND state='active' AND duplicate_of_card_id IS NULL
         AND (position,id)<(c.position,c.id) ORDER BY position DESC,id DESC LIMIT 1) AS from_previous,
       (SELECT id FROM cards WHERE column_id=c.column_id AND state='active' AND duplicate_of_card_id IS NULL
         AND (position,id)>(c.position,c.id) ORDER BY position,id LIMIT 1) AS from_next,
       first_card.id AS first_id, first_card.position AS first_position,
       last_card.id AS last_id, last_card.position AS last_position,
       prev.position AS previous_position, nxt.position AS next_position,
       (prev.position,prev.id)<(nxt.position,nxt.id) AND NOT EXISTS (
         SELECT 1 FROM destination WHERE (position,id)>(prev.position,prev.id)
           AND (position,id)<(nxt.position,nxt.id)
       ) AS adjacent
     FROM cards c JOIN boards b ON b.id=c.board_id
     LEFT JOIN columns src ON src.id=c.column_id
     LEFT JOIN columns dst ON dst.id=$2 AND dst.board_id=c.board_id AND dst.deleted_at IS NULL
     LEFT JOIN destination prev ON prev.id=$3
     LEFT JOIN destination nxt ON nxt.id=$4
     LEFT JOIN (SELECT * FROM destination WHERE $3::text IS NULL ORDER BY position,id LIMIT 1) first_card ON TRUE
     LEFT JOIN (SELECT * FROM destination WHERE $4::text IS NULL ORDER BY position DESC,id DESC LIMIT 1) last_card ON TRUE
     WHERE c.id=$1 AND c.state='active' AND c.duplicate_of_card_id IS NULL
       AND c.project_id=$5 AND c.board_id=$6
     FOR UPDATE OF c`,
    [cardId, input.toColumnId, input.previousCardId, input.nextCardId, scope.project_id, scope.board_id],
  );
  if (!card) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  if (held) {
    assertSaveLock(held, client, card.project_id, actorId, 'member', card.board_id);
    if (held.cardId !== cardId) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
  }

  if (card.version !== input.expectedVersion) {
    throw HttpError.conflict('STALE_VERSION', 'Stale card version.', {
      currentVersion: card.version,
      expectedVersion: input.expectedVersion,
    });
  }

  if (card.structure_version !== input.expectedBoardVersion) {
    throw HttpError.conflict('STALE_BOARD_VERSION', 'Stale board structure version.', {
      currentBoardVersion: card.structure_version,
      expectedBoardVersion: input.expectedBoardVersion,
    });
  }

  if (card.category === null) {
    throw validationError('Destination column not found on this board.', {
      issues: [{ path: 'toColumnId', message: 'Destination column not found on this board' }],
    });
  }

  const invalid = (message: string, path = 'previousCardId') => validationError(message, { issues: [{ path, message }] });
  // Machine clients without a board snapshot append to the locked column.
  let { previousCardId, nextCardId } = input;
  if (source && source.type !== 'session' && previousCardId === null && nextCardId === null) {
    previousCardId = card.last_id;
  }
  let previous = card.previous_position;
  let next = card.next_position;
  if (previousCardId === null && nextCardId === null) {
    if (card.first_id) throw invalid('Neighbors cannot both be null in a non-empty column.');
  } else if (previousCardId === null) {
    if (card.first_id !== nextCardId) throw invalid('nextCardId must be the first card in destination column.', 'nextCardId');
    next = card.first_position;
  } else if (nextCardId === null) {
    if (card.last_id !== previousCardId) throw invalid('previousCardId must be the last card in destination column.');
    previous = card.last_position;
  } else {
    if (previous === null) throw invalid('Previous card not found in destination column.');
    if (next === null) throw invalid('Next card not found in destination column.', 'nextCardId');
    if (!card.adjacent) throw invalid('Supplied neighbors must be consecutive cards with no intervening cards.', 'nextCardId');
  }

  // A gap of one leaves no integer midpoint. Re-read precisely the validated
  // neighbors after compaction, keeping the original positions for undo.
  const needsCompaction = next === null
    ? previous !== null && BigInt(previous) + 1000n > BigInt(Number.MAX_SAFE_INTEGER)
    : BigInt(next) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(next) - BigInt(previous ?? 0) <= 1n;
  // Keep the ordinary midpoint in TypeScript. On the rare compaction
  // path the ranked rows and the moving card are disjoint. Only RETURNING
  // exposes the new ranks to the move in this same PostgreSQL snapshot.
  const calculatedPosition = needsCompaction ? null : next === null
    ? Number(BigInt(previous ?? 0) + 1000n)
    : Number((BigInt(previous ?? 0) + BigInt(next)) / 2n);

  const updateRes = await client.query<CardRow & { assignees: string[]; comments: number; images: number }>(
    `WITH ranked AS (
       SELECT id, row_number() OVER (ORDER BY position,id)*1000 AS new_position
       FROM cards WHERE $5::boolean AND column_id=$1 AND state='active' AND id<>$3
     ), compacted AS (
       UPDATE cards c SET position=r.new_position FROM ranked r WHERE c.id=r.id
       RETURNING c.id,c.position
     ), revised AS (
       UPDATE boards SET structure_version = structure_version + 1,
         snapshot_version = snapshot_version + 1, updated_at = NOW()
       WHERE id = $4
     )
     UPDATE cards
     SET column_id = $1,
         position = CASE WHEN NOT $5 THEN $2::bigint
           WHEN $7::text IS NULL THEN COALESCE((SELECT position FROM compacted WHERE id=$6),0)+1000
           ELSE (COALESCE((SELECT position FROM compacted WHERE id=$6),0)
             + (SELECT position FROM compacted WHERE id=$7))/2 END,
         version = version + 1,
         updated_at = NOW()
     WHERE id = $3
     RETURNING
       id, workspace_id, project_id, board_id, column_id,
       title, description, priority, to_char(due_date, 'YYYY-MM-DD') AS due_date, position,
       version, state, deleted_at, deleted_by, restore_until,
       created_at, updated_at,
       ARRAY(SELECT user_id FROM card_assignees WHERE card_id=$3 ORDER BY created_at) AS assignees,
       (SELECT count(*)::int FROM comments WHERE card_id=$3 AND deleted_at IS NULL) AS comments,
       (SELECT count(*)::int FROM card_images WHERE card_id=$3) AS images`,
    [input.toColumnId, calculatedPosition, cardId, card.board_id, needsCompaction, previousCardId, nextCardId],
  );
  if (card.category === 'done') await settleDueAlerts(client, cardId);
  else if (card.from_category === 'done') await reopenDueAlerts(client, cardId);

  const moveChanges = {
    fromColumnId: card.column_id,
    toColumnId: input.toColumnId,
    fromColumnTitle: card.from_title,
    toColumnTitle: card.to_title,
    fromPosition: Number(card.position),
    toPosition: Number(updateRes.rows[0]!.position),
    fromPreviousCardId: card.from_previous,
    fromNextCardId: card.from_next,
    ...metadata,
    ...(source?.type === 'github' ? { moveVersion: card.version + 1 } : {}),
  };
  await recordActivity(client, {
    workspaceId: card.workspace_id,
    projectId: card.project_id,
    boardId: card.board_id,
    cardId,
    actorId,
    action: 'card_moved',
    source,
    safeChanges: moveChanges,
  });

  const moved = updateRes.rows[0]!;
  return toCard(moved, moved.assignees, moved.comments, moved.images);
}

// CRD-08, CRD-09: Delegate to canonical board placement and card listing
export { getPlacement, listBoardCards as getBoardCards } from './boards.ts';

/**
 * Search active cards across a project (project-scoped discovery).
 */
export async function searchProjectCards(
  poolOrClient: pg.Pool | pg.ClientBase,
  projectId: string,
  query: {
    query?: string | undefined;
    titleQuery?: string | undefined;
    priority?: Priority | undefined;
    assigneeId?: string | undefined;
    columnId?: string | undefined;
    due?: 'overdue' | 'today' | 'upcoming' | 'none' | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  },
  actorId: string,
  authorizedBoardIds?: string[] | null,
): Promise<{ data: CardSummary[]; nextCursor: string | null; activeCardCount: number; matchingCardCount: number }> {
  // 1. Authorize: Project-only access and fetch workspace timezone
  const projRes = await poolOrClient.query<{ id: string; archived: boolean; timezone: string; key_prefix: string }>(
    `SELECT p.id, p.archived, p.key_prefix, w.timezone
     FROM projects p
     JOIN workspaces w ON w.id = p.workspace_id
     WHERE p.id = $1`,
    [projectId],
  );

  if (projRes.rows.length === 0 || projRes.rows[0]!.archived) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  const role = await resolveProjectRole(projectId, actorId, poolOrClient);
  if (!role) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  const timezone = projRes.rows[0]?.timezone ?? 'UTC';
  const asOfDate = getWorkspaceToday(timezone);
  const visibleBoards = await poolOrClient.query<{
    id: string; snapshot_version: number; access_revision: string;
  }>(
    `SELECT b.id, b.snapshot_version, b.access_revision::text FROM boards b
     JOIN projects p ON p.id = b.project_id JOIN workspaces w ON w.id = p.workspace_id
     WHERE b.project_id = $1 AND (w.owner_id = $2 OR EXISTS (
       SELECT 1 FROM project_memberships pm JOIN board_grants bg
         ON bg.project_id = pm.project_id AND bg.user_id = pm.user_id
       WHERE pm.project_id = p.id AND pm.user_id = $2 AND pm.status = 'active'
         AND bg.board_id = b.id))
       ${authorizedBoardIds ? 'AND b.id = ANY($3::text[])' : ''}
     ORDER BY b.id`,
    authorizedBoardIds ? [projectId, actorId, authorizedBoardIds] : [projectId, actorId],
  );
  // "WEB-101" also finds the card with that ID. It leads the first page, and no later page repeats it.
  const numbered = /^([a-z0-9]{1,16})-([1-9][0-9]{0,17})$/i.exec(query.query?.trim() ?? '');
  const cardNumber = numbered && numbered[1]!.toUpperCase() === projRes.rows[0]!.key_prefix.toUpperCase() ? numbered[2]! : null;
  const filterHash = crypto.createHash('sha256').update(JSON.stringify([
    projectId, actorId, query.titleQuery ?? query.query ?? '', query.priority ?? '',
    query.assigneeId ?? '', query.columnId ?? '', query.due ?? '', asOfDate,
    visibleBoards.rows.map((board) => [board.id, board.snapshot_version, board.access_revision]),
    // Raise this when a search starts to match or sort differently, so an older page cursor is refused instead of skipping cards.
    2, cardNumber,
  ])).digest('hex');

  const visible = `(w.owner_id = $2 OR EXISTS (
    SELECT 1 FROM project_memberships pm JOIN board_grants bg
      ON bg.project_id = pm.project_id AND bg.user_id = pm.user_id
    WHERE pm.project_id = c.project_id AND pm.user_id = $2
      AND pm.status = 'active' AND bg.board_id = c.board_id))`;
  const conditions: string[] = [`c.project_id = $1`, `c.state = 'active' AND c.duplicate_of_card_id IS NULL`, visible];
  const params: unknown[] = [projectId, actorId];
  if (authorizedBoardIds) {
    conditions.push('c.board_id = ANY($3::text[])');
    params.push(authorizedBoardIds);
  }
  let pIdx = params.length + 1;

  const searchQuery = query.titleQuery ?? query.query;
  let numberParam = '';
  if (searchQuery) {
    const text = `c.title ILIKE $${pIdx} OR c.description ILIKE $${pIdx}`;
    pIdx++;
    params.push(`%${likeText(searchQuery)}%`);
    if (cardNumber) { numberParam = `$${pIdx++}::bigint`; params.push(cardNumber); }
    conditions.push(cardNumber ? `(${text} OR c.card_number = ${numberParam})` : `(${text})`);
  }

  if (query.priority) {
    conditions.push(`c.priority = $${pIdx++}`);
    params.push(query.priority);
  }

  if (query.columnId) {
    conditions.push(`c.column_id = $${pIdx++}`);
    params.push(query.columnId);
  }

  if (query.assigneeId) {
    conditions.push(
      `EXISTS (SELECT 1 FROM card_assignees ca WHERE ca.card_id = c.id AND ca.user_id = $${pIdx++})`,
    );
    params.push(query.assigneeId);
  }

  if (query.due) {
    if (query.due === 'overdue') {
      // Overdue: due_date < workspace today AND column category is NOT 'done' (F-03)
      conditions.push(`c.due_date IS NOT NULL AND c.due_date < $${pIdx++}::date AND col.category != 'done'`);
      params.push(asOfDate);
    } else if (query.due === 'today') {
      conditions.push(`c.due_date = $${pIdx++}::date`);
      params.push(asOfDate);
    } else if (query.due === 'upcoming') {
      conditions.push(`c.due_date > $${pIdx++}::date`);
      params.push(asOfDate);
    } else if (query.due === 'none') {
      conditions.push(`c.due_date IS NULL`);
    }
  }

  // Active vs matching counts
  const countParams = [...params];
  const countSql = `
    SELECT 
      (SELECT COUNT(*)::INT FROM cards counted
       JOIN projects cp ON cp.id = counted.project_id
       JOIN workspaces cw ON cw.id = cp.workspace_id
       WHERE counted.project_id = $1 AND counted.state = 'active' AND counted.duplicate_of_card_id IS NULL
         AND (cw.owner_id = $2 OR EXISTS (
           SELECT 1 FROM project_memberships pm JOIN board_grants bg
             ON bg.project_id = pm.project_id AND bg.user_id = pm.user_id
           WHERE pm.project_id = counted.project_id AND pm.user_id = $2
             AND pm.status = 'active' AND bg.board_id = counted.board_id))
         ${authorizedBoardIds ? 'AND counted.board_id = ANY($3::text[])' : ''}) AS active_count,
      COUNT(*)::INT AS matching_count
    FROM cards c
    JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
    JOIN projects p ON p.id = c.project_id
    JOIN workspaces w ON w.id = p.workspace_id
    WHERE ${conditions.join(' AND ')}
  `;
  const countRes = await poolOrClient.query<{ active_count: number; matching_count: number }>(countSql, countParams);
  const activeCardCount = countRes.rows[0]?.active_count ?? 0;
  const matchingCardCount = countRes.rows[0]?.matching_count ?? 0;

  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const order = cardNumber ? `(c.card_number = ${numberParam}) DESC, c.position ASC, c.id ASC` : 'c.position ASC, c.id ASC';
  if (query.cursor) {
    let cursor: unknown;
    try { cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8')); } catch { /* invalid */ }
    const parsed = cursor as { hash?: unknown; position?: unknown; id?: unknown } | undefined;
    if (!parsed || parsed.hash !== filterHash || typeof parsed.position !== 'string' ||
        !/^-?\d+(?:\.\d+)?$/.test(parsed.position) || typeof parsed.id !== 'string') {
      throw HttpError.conflict('Stale or malformed pagination cursor.', 'STALE_CURSOR');
    }
    conditions.push(`(c.position > $${pIdx}::numeric OR (c.position = $${pIdx}::numeric AND c.id > $${pIdx + 1}))`);
    if (cardNumber) conditions.push(`c.card_number <> ${numberParam}`);
    params.push(parsed.position, parsed.id);
    pIdx += 2;
  }
  params.push(limit + 1);

  const sql = `
    SELECT 
      c.id, c.board_id, c.column_id, c.title, c.priority,
      p.key_prefix || '-' || c.card_number::text AS card_key,
      to_char(c.due_date, 'YYYY-MM-DD') AS due_date, c.position::TEXT,
      c.version, c.created_at, c.updated_at
    FROM cards c
    JOIN columns col ON col.id = c.column_id AND col.deleted_at IS NULL
    JOIN projects p ON p.id = c.project_id
    JOIN workspaces w ON w.id = p.workspace_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${order}
    LIMIT $${pIdx}
  `;

  const res = await poolOrClient.query<{
    id: string;
    board_id: string;
    column_id: string;
    title: string;
    card_key: string;
    priority: Priority;
    due_date: string | null;
    position: string;
    version: number;
    created_at: Date;
    updated_at: Date;
  }>(sql, params);

  const page = res.rows.slice(0, limit);
  const cardIds = page.map((r) => r.id);
  const { commentCounts, imageCounts, assigneesMap } = await fetchCardCounts(poolOrClient, cardIds);

  const summaries = page.map((r) =>
    toCardSummary(
      r,
      assigneesMap.get(r.id) ?? [],
      commentCounts.get(r.id) ?? 0,
      imageCounts.get(r.id) ?? 0,
    ),
  );

  if (!await resolveProjectRole(projectId, actorId, poolOrClient)) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }
  await requireCardBoardAccess(poolOrClient, [...new Set(page.map((row) => row.board_id))], projectId, actorId);

  const last = page.at(-1);
  // The card found by its ID stands outside the order, so a page of only that card continues from the very start.
  const from = last && cardNumber && last.card_key.endsWith(`-${cardNumber}`) ? { position: '-9999999999999999999', id: '' } : last;
  const nextCursor = res.rows.length > limit && from
    ? Buffer.from(JSON.stringify({ hash: filterHash, position: from.position, id: from.id })).toString('base64url')
    : null;
  return { data: summaries, nextCursor, activeCardCount, matchingCardCount };
}

/**
 * QRY-03: Retrieve actor assignments within one selected project.
 */
export async function getMyTasks(
  poolOrClient: pg.Pool | pg.ClientBase,
  actorId: string,
  options: Omit<MyTasksQuery, 'limit' | 'projectId'> & { projectId?: string | undefined; scope?: 'work'; timezone?: string; limit?: number | undefined; authorizedBoardIds?: string[] | null },
): Promise<{ data: (CardSummary & { projectName?: string; boardName?: string; columnTitle?: string })[]; nextCursor: string | null; asOfDate: string; timezone: string }> {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);

  const work = options.scope === 'work';
  let timezone = options.timezone;
  if (!work || options.projectId) {
    const project = await poolOrClient.query<{ timezone: string; archived: boolean }>(
      `SELECT w.timezone,p.archived FROM projects p JOIN workspaces w ON w.id=p.workspace_id
       WHERE p.id=$1 AND (w.owner_id=$2 OR EXISTS (SELECT 1 FROM project_memberships pm
         WHERE pm.project_id=p.id AND pm.user_id=$2 AND pm.status='active'))`, [options.projectId, actorId]);
    if (!project.rows[0] || project.rows[0].archived) throw HttpError.notFound('Project not found.', 'NOT_FOUND');
    if (!work) timezone = project.rows[0].timezone;
  }
  if (!timezone) throw HttpError.badRequest('Missing time zone.');
  const today = getWorkspaceToday(timezone);
  // Compute a fixed-size, order-independent digest over active readable boards.
  // My work excludes snapshot_version so unrelated card/PR updates do not churn cursors.
  const digestKey = `b.id || ':' || b.access_revision::text || CASE WHEN $3 THEN ':' || b.snapshot_version::text ELSE '' END`;
  const revisionParams: unknown[] = [options.projectId ?? null, actorId, !work, options.workspaceId ?? null];
  const visible = await poolOrClient.query<{
    board_count: string; h1: string; h2: string; h3: string; h4: string;
  }>(
    `SELECT
       COUNT(*)::text AS board_count,
       COALESCE(BIT_XOR(hashtextextended(${digestKey}, 0)), 0)::text AS h1,
       COALESCE(BIT_XOR(hashtextextended(${digestKey}, 1)), 0)::text AS h2,
       COALESCE(SUM(hashtextextended(${digestKey}, 2)::numeric), 0)::text AS h3,
       COALESCE(SUM(hashtextextended(${digestKey}, 3)::numeric), 0)::text AS h4
     FROM boards b
     JOIN projects p ON p.id = b.project_id AND p.workspace_id = b.workspace_id
     JOIN workspaces w ON w.id = b.workspace_id
     WHERE ($1::text IS NULL OR b.project_id = $1)
       AND ($4::text IS NULL OR w.id = $4)
       AND p.archived = FALSE AND b.archived = FALSE
       ${options.authorizedBoardIds ? 'AND b.id = ANY($5::text[])' : ''}
       AND (w.owner_id = $2 OR EXISTS (
         SELECT 1 FROM project_memberships pm JOIN board_grants bg
           ON bg.project_id = pm.project_id AND bg.user_id = pm.user_id
         WHERE pm.project_id = b.project_id AND pm.user_id = $2 AND pm.status = 'active' AND bg.board_id = b.id
       ))`,
    options.authorizedBoardIds ? [...revisionParams, options.authorizedBoardIds] : revisionParams,
  );
  const context = crypto.createHash('sha256').update(JSON.stringify([
    actorId, options.projectId, options.workspaceId ?? '', options.due ?? '', options.priority ?? '', limit, today, timezone, work,
    options.authorizedBoardIds ?? null, visible.rows,
  ])).digest('hex');
  let after: { due: string | null; id: string } | undefined;
  if (options.cursor) {
    try {
      const value = JSON.parse(Buffer.from(options.cursor,'base64url').toString('utf8'));
      if (value.v!==1 || value.context!==context || typeof value.id!=='string' || !value.id ||
          !(value.due===null || (typeof value.due==='string' && isValidGregorianDate(value.due)))) throw new Error('invalid');
      after={due:value.due,id:value.id};
    } catch { throw HttpError.conflict('Stale or malformed pagination cursor.', 'STALE_CURSOR'); }
  }
  if (options.authorizedBoardIds?.length === 0) {
    return { data: [], nextCursor: null, asOfDate: today, timezone };
  }

  const conditions = [
    `c.state = 'active' AND c.duplicate_of_card_id IS NULL`,
    `p.archived = FALSE AND b.archived = FALSE`,
    `ca.user_id = $1`,
    ...(options.projectId ? [`c.project_id = $2`, `ca.project_id = $2`] : [`($2::text IS NULL OR c.project_id = $2)`]),
    `(w.owner_id = $1 OR pm.id IS NOT NULL)`,
    `(w.owner_id = $1 OR EXISTS (
       SELECT 1 FROM board_grants bg WHERE bg.board_id = c.board_id
         AND bg.project_id = c.project_id AND bg.user_id = $1))`,
  ];
  const params: unknown[] = [actorId, options.projectId ?? null];
  let pIdx = 3;

  if (work) conditions.push("col.category <> 'done'");
  if (options.authorizedBoardIds) {
    conditions.push(`c.board_id = ANY($${pIdx++}::text[])`);
    params.push(options.authorizedBoardIds);
  }

  if (options?.workspaceId) {
    conditions.push(`w.id = $${pIdx++}`);
    params.push(options.workspaceId);
  }

  if (options.priority) { conditions.push(`c.priority=$${pIdx++}`); params.push(options.priority); }
  if (options.due === 'none') conditions.push('c.due_date IS NULL');
  else if (options.due) {
    const operator = options.due==='overdue'?'<':options.due==='today'?'=':'>';
    conditions.push(`c.due_date ${operator} $${pIdx++}::date`);params.push(today);
    if (!work && options.due==='overdue') conditions.push("col.category <> 'done'");
  }
  if (after) {
    if (after.due===null) { conditions.push(`c.due_date IS NULL AND c.id>$${pIdx++}`);params.push(after.id); }
    else {
      conditions.push(`(c.due_date>$${pIdx}::date OR c.due_date IS NULL OR (c.due_date=$${pIdx}::date AND c.id>$${pIdx+1}))`);
      params.push(after.due,after.id);pIdx+=2;
    }
  }
  params.push(limit+1);

  const res = await poolOrClient.query<{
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
    project_name: string;
    board_name: string;
    column_title: string;
    card_key: string;
  }>(
    `SELECT 
       c.id, c.board_id, c.column_id, c.title, c.priority,
       to_char(c.due_date, 'YYYY-MM-DD') AS due_date, c.position::TEXT,
       c.version, c.created_at, c.updated_at,
       p.name AS project_name, b.name AS board_name, col.name AS column_title,
       p.key_prefix || '-' || c.card_number::text AS card_key
     FROM cards c
     JOIN card_assignees ca ON ca.card_id = c.id AND ca.project_id = c.project_id
     JOIN projects p ON c.project_id = p.id
     JOIN boards b ON c.board_id = b.id AND b.project_id=p.id AND b.workspace_id=p.workspace_id
     JOIN columns col ON c.column_id = col.id AND col.board_id=b.id AND col.deleted_at IS NULL
     JOIN workspaces w ON p.workspace_id = w.id
     LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = $1 AND pm.status = 'active'
     WHERE ${conditions.join(' AND ')}
     ORDER BY c.due_date ASC NULLS LAST, c.id ASC
     LIMIT $${pIdx}`,
    params,
  );

  const pageRows=res.rows.slice(0,limit);
  // Lock and recheck the page before reading counts or other assignees by card ID.
  // A grant removed while selecting this page must fail closed before enrichment.
  const returnedBoardIds=[...new Set(pageRows.map(row=>row.board_id))];
  if(returnedBoardIds.length) {
    if (work && !options.projectId) {
      await poolOrClient.query(
        `SELECT w.id FROM workspaces w JOIN boards b ON b.workspace_id=w.id
         WHERE b.id=ANY($1::text[]) ORDER BY w.id,b.id FOR SHARE OF w`, [returnedBoardIds]);
      await poolOrClient.query(
        `SELECT pm.id FROM project_memberships pm JOIN boards b ON b.project_id=pm.project_id
         JOIN board_grants bg ON bg.board_id=b.id AND bg.project_id=b.project_id AND bg.user_id=pm.user_id
         WHERE b.id=ANY($1::text[]) AND pm.user_id=$2 AND pm.status='active'
         ORDER BY pm.project_id,b.id FOR SHARE OF pm,bg`, [returnedBoardIds,actorId]);
    }
    const allowed = await poolOrClient.query<{ id: string }>(
      `SELECT b.id FROM boards b JOIN projects p ON p.id = b.project_id
         JOIN workspaces w ON w.id = p.workspace_id
         WHERE b.id = ANY($1::text[]) AND ($3::text IS NULL OR b.project_id=$3) AND p.archived=FALSE AND b.archived=FALSE
         AND (w.owner_id = $2 OR EXISTS (
           SELECT 1 FROM project_memberships pm JOIN board_grants bg
             ON bg.project_id = p.id AND bg.board_id = b.id AND bg.user_id = pm.user_id
           WHERE pm.project_id = p.id AND pm.user_id = $2 AND pm.status = 'active'))
         ORDER BY p.id, b.id FOR SHARE OF p, b`,
      [returnedBoardIds, actorId, options.projectId ?? null],
    );
    if (allowed.rows.length!==returnedBoardIds.length) {
      throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    }
  }

  const cardIds = pageRows.map((r) => r.id);
  const { commentCounts, imageCounts, assigneesMap } = await fetchCardCounts(poolOrClient, cardIds);

  const summaries = pageRows.map((r) => ({
    ...toCardSummary(
      r,
      assigneesMap.get(r.id) ?? [],
      commentCounts.get(r.id) ?? 0,
      imageCounts.get(r.id) ?? 0,
    ),
    projectName: r.project_name,
    boardName: r.board_name,
    columnTitle: r.column_title,
  }));

  const last=pageRows.at(-1);
  const nextCursor=res.rows.length>limit && last
    ? Buffer.from(JSON.stringify({v:1,context,due:last.due_date,id:last.id})).toString('base64url') : null;
  return { data: summaries, nextCursor, asOfDate: today, timezone };
}
