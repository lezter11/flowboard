import { Hono } from 'hono';
import {
  guideIdSchema, guideInputSchema, parseOrThrow, type GuideId, type GuidesResponse,
} from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { authMiddleware } from '../middleware/auth.ts';
import { HttpError } from '../errors.ts';

export const guideRoutes = new Hono();

// Probe on every request so a running Worker sees the upgrade immediately.
async function available(pool: ReturnType<typeof getPool>): Promise<boolean> {
  return (await pool.query("SELECT to_regclass('user_guides') IS NOT NULL AS ready")).rows[0].ready;
}

guideRoutes.get('/', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  const pool = getPool(c);
  const account = await pool.query<{ newcomer: boolean }>(
    "SELECT created_at >= TIMESTAMPTZ '2026-12-26 00:00:00+00' AS newcomer FROM users WHERE id=$1",
    [actor.id],
  );
  if (!account.rows[0]) throw HttpError.unauthorized();
  const ready = await available(pool);
  const seen = ready ? (await pool.query<{ guide_id: GuideId }>(
    'SELECT guide_id FROM user_guides WHERE user_id=$1 ORDER BY guide_id', [actor.id],
  )).rows.map(row => row.guide_id) : [];
  const data: GuidesResponse = {
    eligible: account.rows[0].newcomer ? 'welcome' : 'plan-and-link',
    available: ready,
    seen,
  };
  c.header('Cache-Control', 'private, no-store');
  return c.json({ data });
});

guideRoutes.put('/:guideId', authMiddleware, async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  const id = parseOrThrow(guideIdSchema, c.req.param('guideId'));
  const { outcome } = parseOrThrow(guideInputSchema, await c.req.json());
  const pool = getPool(c);
  const ready = await available(pool);
  if (ready) {
    await pool.query(
      `INSERT INTO user_guides(user_id,guide_id,outcome) VALUES ($1,$2,$3)
       ON CONFLICT (user_id,guide_id) DO NOTHING`, [actor.id, id, outcome],
    );
  }
  return c.json({ data: { available: ready } });
});
