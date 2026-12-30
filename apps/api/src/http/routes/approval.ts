import { activeSessions, changed } from '../../services/live.ts';
import { requireJson } from '../require-json.ts';
import { projectNameSuffixes, withNameSuffix } from '../../services/person-suffix.ts';
import { Hono, type Handler } from 'hono';
import { z } from 'zod';
import { approvalInputSchema, parseOrThrow, type Card } from '@flowboard/contracts';
import { getPool } from '../../adapters/postgres.ts';
import { lockBoardAccess } from '../../adapters/board-grants-foundation.ts';
import { acquireWritableProjectContextLock } from '../../adapters/rbac.ts';
import { recordActivity } from '../../adapters/activity.ts';
import { authMiddleware } from '../middleware/auth.ts';
import { HttpError } from '../errors.ts';

export const approvalRoutes = new Hono();

const messages = {
  pending: 'Please review this card.',
  approved: 'Your card was approved.',
  changes: 'Changes were requested on your card.',
};

const handleApproval: Handler = async (c) => {
  const actor = c.get('actor');
  if (!actor || c.get('authType') !== 'session') throw HttpError.unauthorized();
  const list = c.req.method === 'GET';
  if (!list) requireJson(c);
  const nameFilter = list
    ? parseOrThrow(z.object({ q: z.string().max(100).refine(value => !value.includes('\0')).optional() }), c.req.query()).q?.trim() || null
    : null;
  const input = list ? null : parseOrThrow(approvalInputSchema, await c.req.json());
  const cardId = c.req.param('cardId');
  const db = await getPool(c).connect();
  try {
    await db.query('BEGIN');
    const hint = (await db.query("SELECT board_id, to_jsonb(cards)->'approval'->>'requesterId' AS requester FROM cards WHERE id=$1 AND state='active'", [cardId])).rows[0];
    const boardId = hint?.board_id;
    if (!boardId) throw HttpError.notFound();
    // Check caller access without locks before locking target user or membership rows;
    // lockBoardAccess re-checks under locks below.
    const callerAccess = await db.query(
      `SELECT 1 FROM boards b JOIN projects p ON p.id=b.project_id AND p.workspace_id=b.workspace_id
       JOIN workspaces w ON w.id=p.workspace_id
       WHERE b.id=$1 AND (w.owner_id=$2 OR EXISTS (
         SELECT 1 FROM project_memberships m JOIN board_grants g
           ON g.project_id=m.project_id AND g.workspace_id=m.workspace_id AND g.user_id=m.user_id
         WHERE m.project_id=p.id AND m.user_id=$2 AND m.status='active' AND g.board_id=b.id))`,
      [boardId, actor.id]);
    if (!callerAccess.rowCount) throw HttpError.notFound();
    // A decision notifies the original requester. Discover them without locking the card,
    // then verify the recipient and expected version again under the card lock.
    const target = input?.action === 'request' ? input.approverId : input ? hint.requester : null;
    const active = await db.query(
      `SELECT id FROM users WHERE id=ANY($1::text[]) AND suspended_at IS NULL
       AND email NOT LIKE 'deleted-%@deleted.invalid' ORDER BY id FOR SHARE`,
      [[actor.id, target]]);
    const enabled = new Set(active.rows.map(row => row.id));
    if (!enabled.has(actor.id)) throw HttpError.unauthorized();
    if (input?.action === 'request') {
      await db.query(`SELECT w.id FROM boards b JOIN workspaces w ON w.id=b.workspace_id WHERE b.id=$1 FOR SHARE OF w`, [boardId]);
      await db.query(`SELECT m.user_id FROM project_memberships m JOIN boards b ON b.project_id=m.project_id
        WHERE b.id=$1 AND m.user_id=ANY($2::text[]) ORDER BY m.user_id FOR SHARE OF m`, [boardId, [actor.id, target]]);
    }
    const access = await lockBoardAccess(db, boardId, actor.id);
    if (access.role === 'viewer' && (!input || input.action === 'request')) throw HttpError.forbidden();
    // Lock the selected person's grant before taking the board write lock, in grant-revocation order.
    if (input?.action === 'request') {
      if (input.approverId === actor.id) throw HttpError.badRequest('Choose another person.');
      if (!enabled.has(target)) throw HttpError.notFound();
      await lockBoardAccess(db, boardId, input.approverId);
    }
    if (input) await acquireWritableProjectContextLock(db, access.projectId, boardId);
    const card = (await db.query(
      `SELECT title, version, to_jsonb(cards) ? 'approval' AS available, to_jsonb(cards)->'approval' AS approval FROM cards
       WHERE id=$1 AND board_id=$2 AND project_id=$3 AND workspace_id=$4
         AND state='active' AND duplicate_of_card_id IS NULL ${list ? 'FOR SHARE' : 'FOR UPDATE'}`,
      [cardId, boardId, access.projectId, access.workspaceId])).rows[0];
    if (!card) throw HttpError.notFound();
    if (!card.available) throw HttpError.conflict('APPROVAL_UNAVAILABLE', 'Approvals are coming soon.');
    if (!input) {
      const people = await db.query(
        `SELECT u.id, u.display_name AS name FROM users u JOIN workspaces w ON w.id=$1
         WHERE u.suspended_at IS NULL AND u.email NOT LIKE 'deleted-%@deleted.invalid' AND u.id<>$2 AND (u.id=w.owner_id OR EXISTS (
           SELECT 1 FROM project_memberships m JOIN board_grants g ON g.project_id=m.project_id AND g.user_id=m.user_id
           WHERE m.project_id=$3 AND m.status='active' AND m.user_id=u.id AND g.board_id=$4))
           AND ($5::text IS NULL OR strpos(lower(u.display_name), lower($5)) > 0)
         ORDER BY u.display_name,u.id LIMIT 500`, [access.workspaceId, actor.id, access.projectId, boardId, nameFilter]);
      const suffixes = await projectNameSuffixes(db, access.projectId);
      await db.query('COMMIT');
      return c.json({ data: people.rows.map(person => withNameSuffix(person, suffixes)) });
    }
    const current: Card['approval'] = card.approval;
    if (card.version !== input.expectedVersion) {
      throw HttpError.conflict('VERSION_CONFLICT', 'This card changed. Reopen it to review the latest version.');
    }
    if (input.action !== 'request' && current?.approverId !== actor.id) throw HttpError.forbidden();
    if (input.action !== 'request' && current?.status !== 'pending') {
      throw HttpError.conflict('VERSION_CONFLICT', 'This card changed. Reopen it to review the latest version.');
    }
    const status = input.action === 'request' ? 'pending' : input.action;
    const approverId = input.action === 'request' ? input.approverId : actor.id;
    const requesterId = input.action === 'request' ? actor.id : current!.requesterId;
    const recipient = status === 'pending' ? approverId : requesterId;
    if (recipient !== target) throw HttpError.conflict('VERSION_CONFLICT', 'Reopen this card.');
    await db.query('UPDATE cards SET approval=$2, version=version+1, updated_at=now() WHERE id=$1',
      [cardId, { status, approverId, requesterId }]);
    await db.query('UPDATE boards SET snapshot_version=snapshot_version+1 WHERE id=$1', [boardId]);
    await recordActivity(db, { workspaceId: access.workspaceId, projectId: access.projectId, boardId,
      cardId, actorId: actor.id, action: 'card_updated', safeChanges: { approval: status, approverId } });
    if (enabled.has(recipient)) {
      const alert = await db.query<{ recipient: string[] }>(
        `INSERT INTO notifications (id,workspace_id,project_id,user_id,type,title,body,link,read,created_at,card_id)
         SELECT $1,$2,$3,$4,'system',$5,$6,$7,false,now(),$8 FROM workspaces w
         WHERE w.id=$2 AND (w.owner_id=$4 OR EXISTS (
           SELECT 1 FROM project_memberships m JOIN board_grants g ON g.project_id=m.project_id AND g.user_id=m.user_id
           WHERE m.project_id=$3 AND m.user_id=$4 AND m.status='active' AND g.board_id=$9))
           RETURNING ${activeSessions('user_id', 'recipient')}`,
        ['ntf_' + crypto.randomUUID(), access.workspaceId, access.projectId, recipient, card.title,
          messages[status], `/projects/${access.projectId}/boards/${boardId}?cardId=${cardId}`, cardId, boardId]);
      if (alert.rowCount) changed('notifySessions', ...alert.rows[0]!.recipient);
    }
    await db.query('COMMIT');
    return c.json({ data: { success: true } });
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    if (error instanceof HttpError && error.status === 404) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    throw error;
  } finally {
    db.release();
  }
};

approvalRoutes.get('/:cardId/approvers', authMiddleware, handleApproval);
approvalRoutes.post('/:cardId/approval', authMiddleware, handleApproval);
