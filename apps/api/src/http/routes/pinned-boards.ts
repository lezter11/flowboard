import { MAX_PINNED_BOARDS } from '@flowboard/contracts';
import { pinListSql, pinRows, pinnedBoardsReady } from '../../adapters/pinned-boards.ts';
import { pageAuth } from '../middleware/page.ts';
import { Hono } from 'hono';
import { pinBoardResponseSchema, pinnedBoardsResponseSchema } from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { listPinnedBoards, pinBoard, unpinBoard } from '../../adapters/pinned-boards.ts';
import { authMiddleware } from '../middleware/auth.ts';
import { HttpError } from '../errors.ts';

export const pinnedBoardsRoutes = new Hono();

pinnedBoardsRoutes.get('/', pageAuth(async (c, probe) => {
  const ready = !probe || await pinnedBoardsReady(getPool(c));
  return { scope: 'pins', select: ready
    ? `CASE WHEN rights.can_pin THEN ARRAY(SELECT row_to_json(pin) FROM (${pinListSql.replaceAll('$1','viewer.id').replace('$2','$6')}) pin) END AS items`
    : 'NULL AS items', values: ready ? [MAX_PINNED_BOARDS] : [] };
}), async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  const page = c.get("snapshot");
  const data = page ? (page.items ? pinRows(page.items as Parameters<typeof pinRows>[0]) : {available:false,boards:[]}) : await listPinnedBoards(getPool(c), actor.id);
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
