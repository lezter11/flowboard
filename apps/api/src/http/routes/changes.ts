import { Hono } from 'hono';
import { changeCheckQuerySchema, parseOrThrow } from '@flowboard/contracts';
import { readChanges } from '../../adapters/changes.ts';
import { getPool } from '../../adapters/postgres.ts';
import { limitsOf } from '../../services/limits.ts';
import { HttpError } from '../errors.ts';
import { browserCookie } from '../middleware/auth.ts';

export const changesRoutes = new Hono<{ Bindings: { CHANGE_CHECK?: string } }>();

changesRoutes.get('/changes', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  if (c.env?.CHANGE_CHECK === 'off') throw HttpError.notFound();
  // Global token policy rejects machine callers before this point.
  if (c.req.header('Authorization') !== undefined || c.get('authType') === 'token') {
    throw HttpError.forbidden();
  }
  const cookie = browserCookie(c);
  if (!cookie) throw HttpError.unauthorized('Invalid or missing authentication session.');
  const { boards, projects } = parseOrThrow(changeCheckQuerySchema, c.req.query());
  const data = await readChanges(getPool(c), cookie, boards, projects, limitsOf(c));
  if (!data) throw HttpError.unauthorized('Invalid or missing authentication session.');
  return c.json({ data: { ...data, boards: data.boards ?? {}, projectBoards: data.projectBoards ?? {} } });
});
