import { Hono } from 'hono';
import { LIVE_HEADER, changeCheckQuerySchema, parseOrThrow } from '@flowboard/contracts';
import { readChanges } from '../../adapters/changes.ts';
import { getPool } from '../../adapters/postgres.ts';
import { limitsOf } from '../../services/limits.ts';
import { liveOn, type LiveBindings } from '../../services/live.ts';
import { HttpError } from '../errors.ts';
import { browserCookie } from '../middleware/auth.ts';

export const changesRoutes = new Hono<{ Bindings: LiveBindings & { CHANGE_CHECK?: string } }>();

changesRoutes.get('/changes', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  if (c.env?.CHANGE_CHECK === 'off') throw HttpError.notFound();
  // Global token policy rejects machine callers before this point.
  if (c.req.header('Authorization') !== undefined || c.get('authType') === 'token') {
    throw HttpError.forbidden();
  }
  const cookie = browserCookie(c);
  if (!cookie) throw HttpError.unauthorized('Invalid or missing authentication session.');
  const { boards, projects, feeds } = parseOrThrow(changeCheckQuerySchema, c.req.query());
  const data = await readChanges(getPool(c), cookie, boards, projects, limitsOf(c), feeds);
  if (!data) throw HttpError.unauthorized('Invalid or missing authentication session.');
  if (liveOn(c.env)) c.header(LIVE_HEADER, 'on');
  return c.json({ data: { ...data, boards: data.boards ?? {}, projectBoards: data.projectBoards ?? {} } });
});
