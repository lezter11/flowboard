import { schemaReady } from '../../adapters/schema-ready.ts';
import { Hono } from 'hono';
import { z } from 'zod';
import { requireJson } from '../require-json.ts';
import { createCardInputSchema, parseOrThrow } from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { acquireWriteGrantLock, acquireWritableProjectContextLock } from '../../adapters/rbac.ts';
import { createRequestedCard } from '../../adapters/cards.ts';
import { HttpError, tooManyRequests, validationError } from '../errors.ts';
import { authMiddleware } from '../middleware/auth.ts';

export const requestForms = new Hono();
const missing = () => HttpError.notFound('Form unavailable.', 'NOT_FOUND');
const fields = createCardInputSchema.pick({title:true, description:true, dueDate:true}).strict();

const boardId = z.string().min(1).max(256).refine(value => !value.includes('\0'));
const token = z.string().length(72).refine(value => !value.includes('\0'));
const command = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['settings','replace','disable']), boardId }).strict(),
  z.object({ action: z.literal('history'), token }).strict(),
  z.object({ action: z.literal('submit'), token, input: fields }).strict(),
]);

requestForms.post('/api/v1/request-forms', authMiddleware, async c => {
  c.header('Cache-Control','private, no-store');
  const actor = c.get('actor');
  if (!actor || c.get('authType') !== 'session') throw HttpError.unauthorized();
  requireJson(c);
  const raw = await c.req.text();
  if (new TextEncoder().encode(raw).length > 16384) throw HttpError.payloadTooLarge();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw HttpError.badRequest('Request body must be valid JSON.');
  }
  const body = parseOrThrow(command, parsed);
  const { action } = body;
  const db = await getPool(c).connect();
  try {
    await db.query('BEGIN');
    const active = await db.query(
      `SELECT display_name FROM users WHERE id=$1 AND suspended_at IS NULL
       AND email NOT LIKE 'deleted-%@deleted.invalid' FOR SHARE`, [actor.id]);
    if (!active.rowCount) throw HttpError.unauthorized();
    const available = await schemaReady('request-forms', async () => {
      const ready = await db.query(`SELECT NOT EXISTS (
        SELECT FROM (VALUES ('request_forms'), ('board_requests')) AS tables(name)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS rights(privilege)
        WHERE has_table_privilege(to_regclass(name), privilege) IS NOT TRUE
      ) AS ready`);
      return ready.rows[0].ready === true;
    });
    if (!available) throw missing();
    if ('boardId' in body) {
      const { boardId } = body;
      const board = (await db.query('SELECT project_id FROM boards WHERE id=$1',[boardId])).rows[0];
      if (!board) throw missing();
      await acquireWriteGrantLock(db,board.project_id,actor.id,'manager',boardId);
      if (action === 'replace') await acquireWritableProjectContextLock(db,board.project_id,boardId);
      if (action === 'replace') {
        const link = crypto.randomUUID() + crypto.randomUUID();
        await db.query(`INSERT INTO request_forms(board_id,token) VALUES ($1,$2)
          ON CONFLICT(board_id) DO UPDATE SET token=excluded.token`,[boardId,link]);
      } else if (action === 'disable') {
        await db.query('UPDATE request_forms SET token=NULL WHERE board_id=$1',[boardId]);
      }
      const result = await db.query('SELECT token FROM request_forms WHERE board_id=$1',[boardId]);
      await db.query('COMMIT');
      return c.json({data:{token:result.rows[0]?.token ?? null}});
    }

    const { token } = body;
    const form = (await db.query(`SELECT b.id,b.project_id FROM request_forms f
      JOIN boards b ON b.id=f.board_id WHERE f.token=$1`,[token])).rows[0];
    if (!form) throw missing();
    if (action === 'submit') {
      await acquireWritableProjectContextLock(db,form.project_id,form.id);
      await db.query("SELECT pg_advisory_xact_lock(hashtext('fb:request-form'),hashtext($1))",[actor.id]);
    }
    const valid = await db.query(`SELECT 1 FROM request_forms WHERE board_id=$1 AND token=$2 ${action === 'submit' ? 'FOR UPDATE' : 'FOR SHARE'}`,[form.id,token]);
    if (!valid.rowCount) throw missing();
    if (body.action === 'submit') {
      const { input } = body;
      if (input.description.length > 4000 ||
          /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(input.title + input.description)) {
        throw validationError('Check the title, details and date.');
      }
      const limits = await db.query(`SELECT
        (SELECT count(*) FROM board_requests WHERE requester=$1 AND submitted_at > now()-interval '1 hour') >= 5
        OR (SELECT count(*) FROM board_requests WHERE board_id=$2 AND submitted_at > now()-interval '1 hour') >= 60 AS limited`,
        [actor.id,form.id]);
      if (limits.rows[0].limited) throw tooManyRequests();
      const name = String(active.rows[0].display_name).replace(/[\r\n]/g, ' ').slice(0, 200);
      const card = await createRequestedCard(db, form.id, actor.id, {
        ...input,
        description: 'Requested by ' + name + '\n\n' + input.description,
      });
      await db.query(`INSERT INTO board_requests(card_id,board_id,requester,original_title)
        VALUES ($1,$2,$3,$4)`,[card.id,form.id,actor.id,input.title]);
    }
    const history = await db.query(`SELECT r.original_title AS title,c.category FROM board_requests r
      JOIN cards k ON k.id=r.card_id AND k.state='active' AND k.board_id=r.board_id
      JOIN columns c ON c.id=k.column_id AND c.board_id=r.board_id
      WHERE r.requester=$1 AND r.board_id=$2 ORDER BY r.submitted_at DESC LIMIT 50`,[actor.id,form.id]);
    await db.query('COMMIT');
    return c.json({data:{requests:history.rows}});
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    if (error instanceof HttpError && error.status === 404) throw missing();
    throw error;
  } finally {
    db.release();
  }
});
