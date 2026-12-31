import { pageAuth } from '../middleware/page.ts';
import { schemaReady } from '../../adapters/schema-ready.ts';
import { Hono } from 'hono';
import {
  guideIdSchema, guideInputSchema, parseOrThrow, type GuideId, type GuidesResponse,
} from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { authMiddleware } from '../middleware/auth.ts';
import { HttpError } from '../errors.ts';

export const guideRoutes = new Hono();

const guideAccess = `COALESCE(
      has_table_privilege(to_regclass('user_guides'), 'SELECT') AND
      has_table_privilege(to_regclass('user_guides'), 'INSERT'), false)`;

// Retry until ready so a running Worker sees the upgrade immediately.
async function available(pool: ReturnType<typeof getPool>): Promise<boolean> {
  return schemaReady('guides', async () => {
    return (await pool.query(`SELECT ${guideAccess} AS ready`)).rows[0].ready;
  });
}

guideRoutes.get('/', pageAuth(async (c, probe) => ({
  select: `(SELECT account.newcomer FROM (SELECT created_at >= TIMESTAMPTZ '2026-12-26 00:00:00+00' AS newcomer FROM users WHERE id=viewer.id) account) AS newcomer,
    ${!probe || await available(getPool(c)) ? `CASE WHEN ${guideAccess} THEN ARRAY(SELECT guide_id FROM user_guides WHERE user_id=viewer.id ORDER BY guide_id) END` : 'NULL'} AS seen`
})), async (c) => {
  const actor = c.get('actor');
  if (!actor) throw HttpError.unauthorized();
  const pool = getPool(c);
  const page = c.get("snapshot");
  const account = page ? {rows:[{newcomer:page.newcomer}]} : await pool.query<{ newcomer: boolean }>(
    "SELECT created_at >= TIMESTAMPTZ '2026-12-26 00:00:00+00' AS newcomer FROM users WHERE id=$1",
    [actor.id],
  );
  if (!account.rows[0]) throw HttpError.unauthorized();
  const ready = page ? !!page.seen : await available(pool);
  const seen = page ? (page.seen ?? []) as GuideId[] : ready ? (await pool.query<{ guide_id: GuideId }>(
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
  // Lock the parent through the write so deletion cannot race the foreign key.
  const account = ready ? await pool.query(
      `WITH account AS (SELECT id FROM users WHERE id=$1 FOR KEY SHARE),
       receipt AS (
         INSERT INTO user_guides(user_id,guide_id,outcome)
         SELECT id,$2,$3 FROM account
         ON CONFLICT (user_id,guide_id) DO NOTHING
       )
       SELECT id FROM account`, [actor.id, id, outcome],
    ) : await pool.query('SELECT 1 FROM users WHERE id=$1', [actor.id]);
  if (!account.rows[0]) throw HttpError.unauthorized();
  return c.json({ data: { available: ready } });
});
