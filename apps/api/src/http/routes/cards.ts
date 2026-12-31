import { cardContext, cardDetails } from '../../adapters/card-reader.ts';
import { Hono } from 'hono';
import { approvalRoutes } from './approval.ts';
import {
  createCardInputSchema,
  updateCardInputSchema,
  machineAssignmentInputSchema,
  moveCardInputSchema,
  moveUndoInputSchema,
  cardsQuerySchema,
  myTasksQuerySchema,
  myWorkQuerySchema,
  idempotencyKeySchema,
  parseOrThrow,
} from '@flowboard/contracts';
import { acquireSaveLock, assertWritableSave } from '../../adapters/rbac.ts';
import { getPool } from '../../adapters/postgres.ts';
import { lockProjectBoardReadScope, lockTaskReader } from '../../adapters/board-grants-foundation.ts';
import { lookupReceipt, saveReceipt, receiptLookupSql, parseReceipt, type ReceiptRow } from '../../adapters/idempotency.ts';
import { cacheSaveSchema, lockCardSave, lockMachineCredential, lockMachineWrite } from './machine-write.ts';
import {
  createCard,
  getCard,
  updateCard,
  updateCardAssignment,
  moveCard,
  searchProjectCards,
  getMyTasks,
} from '../../adapters/cards.ts';
import { HttpError } from '../errors.ts';
import { authMiddleware, requireTokenScope } from '../middleware/auth.ts';

export const cardsRoutes = new Hono();
cardsRoutes.route('/api/v1/cards', approvalRoutes);

/** Keep card-scoped 404 responses identical across missing, cross-project and ungranted boards. */
async function withCardNotFound<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) {
      throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    }
    throw error;
  }
}

function requireIdempotencyKey(keyHeader: string | undefined): string {
  if (!keyHeader || !idempotencyKeySchema.safeParse(keyHeader).success) {
    throw HttpError.badRequest(
      'Missing or invalid Idempotency-Key header.',
      'IDEMPOTENCY_KEY_REQUIRED',
    );
  }
  return keyHeader;
}

// 1. POST /api/v1/boards/:boardId/cards: Quick card creation (CRD-01, CRD-11)
cardsRoutes.post('/api/v1/boards/:boardId/cards', authMiddleware, cacheSaveSchema, requireTokenScope('cards:create'), async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const boardId = c.req.param('boardId');
  const idempotencyKey = requireIdempotencyKey(c.req.header('idempotency-key'));

  const rawBody = await c.req.json();
  const input = parseOrThrow(createCardInputSchema, rawBody);
  if (c.get('authType') === 'token' && input.assigneeIds.length) {
    throw HttpError.forbidden('Assign one person separately with cards:change.');
  }

  const pool = getPool();

  const tokenProjectId = c.get('tokenProjectId');
  let machineProject: string | undefined;
  if (c.get('authType') === 'token') {
    const { rows: [board] } = await pool.query('SELECT project_id FROM boards WHERE id=$1', [boardId]);
    if (!board || (tokenProjectId && tokenProjectId !== board.project_id)) {
      throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    }
    machineProject = board.project_id;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tokenId = c.get('tokenId');
    const { receiptKey, source } = await lockMachineWrite(c, client, machineProject, idempotencyKey, 'cards:create', { hideProjectMismatch: true });
    // A machine operation survives client/process retries. Its receipt is bound
    // to the credential, and excludes only the transient optimistic revision.
    // The caller's raw key is never persisted for token-authenticated writes.
    const { expectedBoardVersion: _revision, ...semanticInput } = input;
    const receiptBody = tokenId
      ? { ...semanticInput, assigneeIds: [...semanticInput.assigneeIds].sort() }
      : rawBody;

    let held;
    try {
      held = await acquireSaveLock(client, machineProject, actor.id, 'member', boardId, input.assigneeIds, receiptKey);
    } catch (error) {
      if (tokenId && error instanceof HttpError && error.status === 404) throw HttpError.notFound('Board not found.');
      throw error;
    }
    assertWritableSave(held);
    const { projectId } = held;
    const methodPath = `/api/v1/boards/${boardId}/cards`;
    const replay = await lookupReceipt(client, actor.id, projectId, receiptKey, methodPath, receiptBody);

    if (replay) {
      await client.query('ROLLBACK');
      return c.json(
        { ...(replay.responseBody as object), replayed: true },
        replay.statusCode as any,
      );
    }

    const card = await createCard(client, boardId, input, actor.id, source, held.assignees, held);
    const responseBody = { data: card };

    await saveReceipt(
      client,
      actor.id,
      'project',
      projectId,
      receiptKey,
      methodPath,
      receiptBody,
      201,
      responseBody,
    );

    await client.query('COMMIT');
    return c.json(responseBody, 201);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// 2. GET /api/v1/cards/:cardId: Full card entity + referenced PersonDisplay records (CRD-03)
cardsRoutes.get('/api/v1/cards/:cardId', cardContext, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const cardId = c.req.param('cardId');
  if (c.get('snapshot')) {
    const { card, people } = await cardDetails(c);
    return c.json({ data: { ...card, people }, people }, 200);
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    if (c.get('authType') === 'token') {
      const target = await client.query<{ project_id: string }>(
        `SELECT project_id FROM cards WHERE id = $1 AND state = 'active'`,
        [cardId],
      );
      if (!target.rows[0]) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
      await lockMachineCredential(c, client, target.rows[0].project_id, 'cards:read', { hideProjectMismatch: true });
    }
    // Drive resource keys are available to board members through a browser session.
    const { card, people } = await getCard(client, cardId, actor.id, c.get('authType') === 'session');
    const response = c.json({ data: { ...card, people }, people }, 200);
    await client.query('COMMIT');
    return response;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});

// 3. PATCH /api/v1/cards/:cardId: Update card fields, including Drive document links (CRD-04, CRD-05, CRD-06, CRD-10, CRD-11)
cardsRoutes.patch('/api/v1/cards/:cardId', authMiddleware, cacheSaveSchema, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const cardId = c.req.param('cardId');
  const idempotencyKey = requireIdempotencyKey(c.req.header('idempotency-key'));

  const rawBody = await c.req.json();
  const assignment = c.get('authType') === 'token'
    ? parseOrThrow(machineAssignmentInputSchema, rawBody)
    : undefined;
  const sessionEdit = assignment ? undefined : parseOrThrow(updateCardInputSchema, rawBody);
  const duplicateChange = sessionEdit?.duplicateOfCardId !== undefined;
  if (duplicateChange && c.get('authType') !== 'session') {
    throw HttpError.forbidden('Use a browser session to change duplicate resolution.');
  }
  const minimumRole = duplicateChange ? 'manager' : 'member';
  const receiptBody = assignment ?? sessionEdit!;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const methodPath = `/api/v1/cards/${cardId}`;
    const targets = assignment ? (assignment.assigned ? [assignment.userId] : []) : sessionEdit!.assigneeIds;
    const { receiptKey, source, projectId, boardId, held } = await withCardNotFound(() =>
      lockCardSave(c, client, actor.id, cardId, idempotencyKey, minimumRole, targets));
    const replay = await lookupReceipt(client, actor.id, projectId, receiptKey, methodPath, receiptBody);
    if (assignment) {
      const lockedTarget = assignment.assigned ? held.assignees : undefined;
      if (replay) {
        await client.query('ROLLBACK');
        return c.json(
          { ...(replay.responseBody as object), replayed: true },
          replay.statusCode as any,
        );
      }
      const updated = await updateCardAssignment(
        client,
        cardId,
        { projectId, boardId },
        assignment,
        actor.id,
        lockedTarget,
        source,
      );
      const responseBody = { data: updated };
      const saved = await saveReceipt(
        client,
        actor.id,
        'project',
        projectId,
        receiptKey,
        methodPath,
        receiptBody,
        200,
        responseBody,
      );
      await client.query('COMMIT');
      if (saved?.replayed) {
        return c.json(
          { ...(saved.responseBody as object), replayed: true },
          saved.statusCode as any,
        );
      }
      return c.json(responseBody, 200);
    }

    const lockedAssignees = sessionEdit!.assigneeIds === undefined ? undefined : held.assignees;
    if (replay) {
      if (duplicateChange) {
        // Receipts contain only the card ID. Rebuild from current access and lifecycle state.
        const { card } = await getCard(client, cardId, actor.id);
        await client.query('COMMIT');
        return c.json({ data: card, replayed: true }, 200);
      }
      await client.query('ROLLBACK');
      return c.json(
        { ...(replay.responseBody as object), replayed: true },
        replay.statusCode as any,
      );
    }

    const updated = await updateCard(client, cardId, sessionEdit!, actor.id, lockedAssignees, source, held);
    const responseBody = { data: updated };

    const saved = await saveReceipt(
      client,
      actor.id,
      'project',
      projectId,
      receiptKey,
      methodPath,
      receiptBody,
      200,
      duplicateChange ? { data: { id: updated.id } } : responseBody,
    );

    if (saved?.replayed && duplicateChange) {
      const { card } = await getCard(client, cardId, actor.id);
      await client.query('COMMIT');
      return c.json({ data: card, replayed: true }, saved.statusCode as any);
    }

    await client.query('COMMIT');
    if (saved?.replayed) {
      return c.json(
        { ...(saved.responseBody as object), replayed: true },
        saved.statusCode as any,
      );
    }
    return c.json(responseBody, 200);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// 4. POST /api/v1/cards/:cardId/move: Move card within or across columns (CRD-07, CRD-10, CRD-11)
cardsRoutes.post('/api/v1/cards/:cardId/move', authMiddleware, cacheSaveSchema, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const cardId = c.req.param('cardId');
  const idempotencyKey = requireIdempotencyKey(c.req.header('idempotency-key'));

  const rawBody = await c.req.json();
  const input = parseOrThrow(moveCardInputSchema, rawBody);

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { receiptKey, source, projectId, held } = await withCardNotFound(() =>
      lockCardSave(c, client, actor.id, cardId, idempotencyKey));
    const methodPath = `/api/v1/cards/${cardId}/move`;
    const replay = await lookupReceipt(client, actor.id, projectId, receiptKey, methodPath, input);

    if (replay) {
      await client.query('ROLLBACK');
      return c.json(
        { ...(replay.responseBody as object), replayed: true },
        replay.statusCode as any,
      );
    }

    const moved = await moveCard(client, cardId, input, actor.id, undefined, source, held);
    // A change-only credential is not entitled to the card description or people.
    const responseBody = { data: c.get('authType') === 'token' ? { id: moved.id, version: moved.version } : moved };

    const saved = await saveReceipt(
      client,
      actor.id,
      'project',
      projectId,
      receiptKey,
      methodPath,
      input,
      200,
      responseBody,
    );

    await client.query('COMMIT');
    if (saved?.replayed) {
      return c.json(
        { ...(saved.responseBody as object), replayed: true },
        saved.statusCode as any,
      );
    }
    return c.json(responseBody, 200);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

// 4b. POST /api/v1/cards/:cardId/move-undo: Revert last move (CRD-12)
cardsRoutes.post('/api/v1/cards/:cardId/move-undo', authMiddleware, cacheSaveSchema, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const cardId = c.req.param('cardId');
  const idempotencyKey = requireIdempotencyKey(c.req.header('idempotency-key'));

  const rawBody = await c.req.json();
  const input = parseOrThrow(
    moveUndoInputSchema,
    rawBody,
  );

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { held } = await withCardNotFound(() => lockCardSave(c, client, actor.id, cardId, idempotencyKey));
    const { projectId, boardId } = held;
    const methodPath = `/api/v1/cards/${cardId}/move-undo`;
    // Re-read the version and the move fact together after any board lock wait.
    const { rows: [undo] } = await client.query<{
      receipt: ReceiptRow | null;
      version: number;
      id: string;
      available: boolean;
      safe_changes: {
        fromColumnId: string;
        fromPreviousCardId: string | null;
        fromNextCardId: string | null;
        undoOfActivityId?: string;
      } | null;
    }>(`WITH receipt AS (${receiptLookupSql})
        SELECT (SELECT row_to_json(r) FROM receipt r) AS receipt, c.version, fact.id, fact.safe_changes,
          EXISTS(SELECT FROM columns WHERE id=fact.safe_changes->>'fromColumnId'
            AND board_id=c.board_id AND deleted_at IS NULL) AS available
        FROM cards c LEFT JOIN LATERAL (
          SELECT id,safe_changes FROM activity_log
          WHERE card_id=c.id AND action='card_moved'
          ORDER BY created_at DESC,id DESC LIMIT 1
        ) fact ON true WHERE c.id=$4`, [actor.id, projectId, idempotencyKey, cardId]);
    const replay = parseReceipt(undo?.receipt ?? undefined, methodPath, rawBody);
    if (replay) {
      await client.query('ROLLBACK');
      return c.json(
        { ...(replay.responseBody as object), replayed: true },
        replay.statusCode as any,
      );
    }

    // OCC Check: If intervening work occurred, fail with 409 STALE_VERSION
    if (undo?.version !== input.expectedVersion) {
      await client.query('ROLLBACK');
      throw HttpError.conflict('STALE_VERSION', 'Cannot undo move: card has been modified by intervening work.');
    }

    if (!undo.safe_changes?.fromColumnId) {
      await client.query('ROLLBACK');
      throw HttpError.conflict('NO_PREVIOUS_MOVE', 'Cannot undo: no prior move recorded for this card.');
    }

    const { fromColumnId } = undo.safe_changes;
    if(undo.safe_changes.undoOfActivityId || !Object.hasOwn(undo.safe_changes,'fromPreviousCardId') ||
      !Object.hasOwn(undo.safe_changes,'fromNextCardId')){
      throw HttpError.conflict('NO_PREVIOUS_MOVE','This move was already undone or lacks a safe original position.');
    }

    // Verify destination column still exists and is on the same board
    if (!undo.available) {
      await client.query('ROLLBACK');
      throw HttpError.conflict('DESTINATION_COLUMN_MISSING', 'Previous column no longer exists.');
    }

    // Perform the move back using moveCard logic
    let moved;
    try { moved = await moveCard(
      client,
      cardId,
      {
        toColumnId: fromColumnId,
        previousCardId: undo.safe_changes.fromPreviousCardId,
        nextCardId: undo.safe_changes.fromNextCardId,
        expectedVersion: input.expectedVersion,
        expectedBoardVersion: input.expectedBoardVersion,
      },
      actor.id,
      {undoOfActivityId:undo.id}, undefined, held,
    ); } catch(error) {
      if(error instanceof HttpError && error.status===422)throw HttpError.conflict('STALE_BOARD_VERSION','The original card position changed. Refresh and move the card manually.');
      throw error;
    }

    const responsePayload = { data: moved };
    const saved = await saveReceipt(
      client,
      actor.id,
      'project',
      projectId,
      idempotencyKey,
      methodPath,
      rawBody,
      200,
      responsePayload,
    );

    await client.query('COMMIT');
    if (saved?.replayed) {
      return c.json(
        { ...(saved.responseBody as object), replayed: true },
        saved.statusCode as any,
      );
    }
    return c.json({ ...responsePayload, replayed: false }, 200);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// 5. GET /api/v1/projects/:projectId/cards/search: Search active cards across a project (project-scoped)
cardsRoutes.get('/api/v1/projects/:projectId/cards/search', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const projectId = c.req.param('projectId');
  const query = c.req.query();

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (c.get('authType') === 'token') await lockMachineCredential(c, client, projectId, 'cards:read');
    const boardIds = await lockProjectBoardReadScope(client, projectId, actor.id);
    const parsed = parseOrThrow(cardsQuerySchema, query);
    const result = await searchProjectCards(client, projectId, parsed, actor.id, boardIds);
    await client.query('COMMIT');
    return c.json(result, 200);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});

// QRY-03: cross-project reads require explicit personal scope.
cardsRoutes.get('/api/v1/me/tasks', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const query = c.req.query('scope') === 'work'
    ? parseOrThrow(myWorkQuerySchema, c.req.query())
    : parseOrThrow(myTasksQuerySchema, c.req.query());
  const { projectId } = query;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '3000ms'");
    if (c.get('authType') === 'token') {
      if (!projectId) {
        throw HttpError.forbidden('Choose a project when issuing this token.', 'TOKEN_PROJECT_FORBIDDEN');
      }
      await lockMachineCredential(c, client, projectId, 'cards:read', { requireProject: true });
    }
    if (!projectId) await lockTaskReader(client, actor.id);
    const boardIds = projectId ? await lockProjectBoardReadScope(client, projectId, actor.id) : null;
    const result = await getMyTasks(client, actor.id, { ...query, authorizedBoardIds: boardIds });
    await client.query('COMMIT');
    return c.json(result, 200);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});

// 9. GET /api/v1/workspaces/:workspaceId/my-tasks?projectId=: Retrieve actor's active assignments within one project (QRY-03)
cardsRoutes.get('/api/v1/workspaces/:workspaceId/my-tasks', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) {
    throw HttpError.unauthorized('Invalid or missing authentication session.');
  }

  const workspaceId = c.req.param('workspaceId');
  const query = parseOrThrow(myTasksQuerySchema.omit({ workspaceId: true }), c.req.query());
  const { projectId } = query;

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '3000ms'");
    const boardIds = await lockProjectBoardReadScope(client, projectId, actor.id);
    const result = await getMyTasks(client, actor.id, { ...query, workspaceId, authorizedBoardIds: boardIds });
    await client.query('COMMIT');
    return c.json(result, 200);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});
