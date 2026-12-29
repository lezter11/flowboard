import type pg from 'pg';
import { HttpError } from '../http/errors.ts';
import { schemaReady } from './schema-ready.ts';
import { writeLockedGrant } from './board-grants-foundation.ts';

export function invitationBoardsReady(client: pg.ClientBase | pg.Pool) {
  return schemaReady('invitation-boards', async () => {
    const result = await client.query(`SELECT EXISTS (
      SELECT FROM pg_attribute WHERE attrelid='project_invitations'::regclass
      AND attname='board_ids' AND NOT attisdropped) AS ready`);
    return result.rows[0]?.ready === true;
  });
}

type Board = { id: string; name: string };
type Selection = { boards: Board[]; otherBoards: number };

// Read a whole page in one statement. A receipt never supplies board names or authority.
export async function invitationBoards(client: pg.ClientBase | pg.Pool, projectId: string, actorId: string, ids: string[]) {
  const selections = new Map<string, Selection>();
  if (!ids.length || !await invitationBoardsReady(client)) return selections;
  const result = await client.query<{ invitation_id: string; id: string; name: string | null }>(
    `SELECT i.id AS invitation_id, b.id,
       CASE WHEN w.owner_id=$2 OR g.user_id IS NOT NULL THEN b.name END AS name
     FROM project_invitations i
     JOIN projects p ON p.id=i.project_id AND p.workspace_id=i.workspace_id
     JOIN workspaces w ON w.id=p.workspace_id
     JOIN boards b ON b.project_id=p.id AND b.workspace_id=p.workspace_id AND b.id=ANY(i.board_ids)
     LEFT JOIN board_grants g ON g.board_id=b.id AND g.project_id=p.id AND g.user_id=$2
     WHERE i.project_id=$1 AND i.id=ANY($3::text[]) AND NOT b.archived
     ORDER BY b.created_at,b.id`, [projectId, actorId, ids]);
  for (const row of result.rows) {
    const entry = selections.get(row.invitation_id) ?? { boards: [], otherBoards: 0 };
    if (row.name === null) entry.otherBoards++;
    else entry.boards.push({ id: row.id, name: row.name });
    selections.set(row.invitation_id, entry);
  }
  return selections;
}

export async function singleSelection(client: pg.ClientBase, projectId: string, actorId: string, id: string) {
  return (await invitationBoards(client, projectId, actorId, [id])).get(id) ?? { boards: [], otherBoards: 0 };
}

// Lock both users before project quota (leave/suspension take user first). Shared user locks
// are compatible across accepts. Quota serializes accepts/create/resend/leave per project.
// Then workspace, inviter membership, project lifecycle, invitation, recipient membership.
// Like direct grant writes and removal, lock grants before boards in ascending board ID,
// never picker order. No board holder must wait for an inviter membership or user lock.
export async function lockInvitationSource(client: pg.ClientBase, hash: string) {
  const result = await client.query<{ project_id: string; invited_by: string }>(
    'SELECT project_id, invited_by FROM project_invitations WHERE token_hash = $1', [hash]);
  const source = result.rows[0];
  if (!source) throw HttpError.badRequest('Invitation not found or no longer pending.', 'INVALID_INVITATION');
  const user = await client.query(
    "SELECT id FROM users WHERE id=$1 AND (to_jsonb(users)->>'suspended_at') IS NULL AND email NOT LIKE 'deleted-%@deleted.invalid' FOR SHARE",
    [source.invited_by]);
  return { ...source, active: !!user.rowCount };
}

export async function lockInviterRole(client: pg.ClientBase, projectId: string, userId: string): Promise<"owner" | "manager" | null> {
  const project = await client.query<{ owner_id: string }>(
    `SELECT w.owner_id FROM projects p JOIN workspaces w ON w.id=p.workspace_id
     WHERE p.id=$1 FOR SHARE OF w`, [projectId]);
  if (project.rows[0]?.owner_id === userId) return 'owner';
  const member = await client.query(
    `SELECT role FROM project_memberships WHERE project_id=$1 AND user_id=$2
     AND status='active' AND role='manager' FOR SHARE`, [projectId, userId]);
  return member.rowCount ? 'manager' : null;
}

export async function eligibleBoards(
  client: pg.ClientBase, projectId: string, inviterId: string, owner: boolean, ids: string[], accepting: boolean,
) {
  if (!ids.length) return [];
  let candidates = ids;
  if (!owner) {
    const grants = await client.query<{ board_id: string }>(
      `SELECT board_id FROM board_grants WHERE project_id=$1 AND user_id=$2
       AND board_id=ANY($3::text[]) ORDER BY board_id FOR SHARE`, [projectId, inviterId, ids]);
    candidates = grants.rows.map(row => row.board_id);
  }
  const boards = await client.query<Board>(
    `SELECT b.id,b.name FROM boards b JOIN projects p ON p.id=b.project_id AND p.workspace_id=b.workspace_id
     WHERE b.project_id=$1 AND b.id=ANY($2::text[]) AND NOT b.archived
     ORDER BY b.id FOR ${accepting ? 'UPDATE' : 'SHARE'} OF b`, [projectId, candidates]);
  return boards.rows;
}

export async function grantInvitationBoards(
  client: pg.ClientBase, invitation: { project_id: string; workspace_id: string; invited_by: string; board_ids: string[] | null },
  recipientId: string, role: 'owner' | 'manager' | null,
) {
  if (!role || !invitation.board_ids?.length) return null;
  const boards = await eligibleBoards(client, invitation.project_id, invitation.invited_by, role === 'owner', invitation.board_ids, true);
  for (const board of boards) {
    await writeLockedGrant(client, board.id, invitation.project_id, invitation.workspace_id, recipientId, invitation.invited_by, true);
  }
  // PostgreSQL preserves sub-millisecond creation order.
  return firstAccessibleBoard(client, invitation.project_id, recipientId, boards.map(board => board.id));
}

export async function firstAccessibleBoard(client: pg.ClientBase, projectId: string, userId: string, ids: string[]) {
  if (!ids.length) return null;
  const result = await client.query<{ id: string }>(
    `SELECT b.id FROM boards b JOIN board_grants g ON g.board_id=b.id AND g.project_id=b.project_id
     WHERE b.project_id=$1 AND g.user_id=$2 AND NOT b.archived AND b.id=ANY($3::text[])
     ORDER BY b.created_at,b.id LIMIT 1 FOR SHARE OF g`, [projectId, userId, ids]);
  return result.rows[0]?.id ?? null;
}
