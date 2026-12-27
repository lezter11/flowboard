import { Hono } from 'hono';
import { pinBoardResponseSchema, pinnedBoardsResponseSchema } from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { listPinnedBoards, pinBoard, unpinBoard } from '../../adapters/pinned-boards.ts';
import { authMiddleware } from '../middleware/auth.ts';
import { HttpError } from '../errors.ts';

export const pinnedBoardsRoutes = new Hono();

pinnedBoardsRoutes.get('/', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  const data = await listPinnedBoards(getPool(c), actor.id);
  c.header('Cache-Control', 'private, no-store');
  return c.json(pinnedBoardsResponseSchema.parse({ data }), 200);
});

pinnedBoardsRoutes.put('/:boardId', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  const data = await pinBoard(getPool(c), actor.id, c.req.param('boardId'));
  c.header('Cache-Control', 'private, no-store');
  return c.json(pinBoardResponseSchema.parse({ data }), 200);
});

pinnedBoardsRoutes.delete('/:boardId', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  await unpinBoard(getPool(c), actor.id, c.req.param('boardId'));
  c.header('Cache-Control', 'private, no-store');
  return c.body(null, 204);
});
