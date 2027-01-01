import { schemaReady } from './schema-ready.ts';
import { selectedAssignees, validateAssigneeIds, type LockedAssignees } from '../services/assignee-locks.ts';
import { boardAssigneeIds } from '../services/board-assignees.ts';
import { computeNameSuffixes, suffixSql, projectNameSuffixes, withNameSuffix } from '../services/person-suffix.ts';
import type pg from 'pg';
import { readableDefaultBoardJoin } from './default-board.ts';
import { getPool } from './postgres.ts';
import { HttpError } from '../http/errors.ts';
import type {
  Role,
  ProjectRole,
  SessionWorkspaceSummary,
  SessionProjectSummary,
  PersonDisplay,
  ProjectPeoplePurpose,
  ProjectAccessSummary,
} from '@flowboard/contracts';

export type ResourceType =
  | 'board'
  | 'column'
  | 'card'
  | 'comment'
  | 'image'
  | 'upload'
  | 'import';

export interface VerifyAncestryResource {
  id: string;
  type?: ResourceType;
}

export async function resolveWorkspaceRole(
  workspaceId: string,
  userId: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<'owner' | null> {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<{ owner_id: string }>(
    'SELECT owner_id FROM workspaces WHERE id = $1',
    [workspaceId],
  );

  if (res.rows.length === 0) {
    return null;
  }

  return res.rows[0]?.owner_id === userId ? 'owner' : null;
}

export async function resolveProjectRole(
  projectId: string,
  userId: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<Role | null> {
  const pool = clientOrPool ?? getPool();

  // 1. Check workspace owner inheritance (Owner has owner rights in all owned projects)
  const prjRes = await pool.query<{ id: string; owner_id: string }>(
    `SELECT p.id, w.owner_id
     FROM projects p
     JOIN workspaces w ON p.workspace_id = w.id
     WHERE p.id = $1`,
    [projectId],
  );

  if (prjRes.rows.length === 0) {
    return null;
  }

  if (prjRes.rows[0]?.owner_id === userId) {
    return 'owner';
  }

  // 2. Check explicit active project membership
  const memberRes = await pool.query<{ role: ProjectRole }>(
    `SELECT role
     FROM project_memberships
     WHERE project_id = $1 AND user_id = $2 AND status = 'active'`,
    [projectId, userId],
  );

  if (memberRes.rows.length === 0) {
    return null;
  }

  const role = memberRes.rows[0]?.role;
  return role ?? null;
}

export const workspaceSql = `SELECT id, name, timezone, version, created_at, updated_at
     FROM workspaces
     WHERE owner_id = $1
     ORDER BY name ASC`;

export async function getOwnedWorkspaces(
  userId: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionWorkspaceSummary[]> {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<{
    id: string;
    name: string;
    timezone: string;
    version: number;
    created_at: Date;
    updated_at: Date;
  }>(
    workspaceSql,
    [userId],
  );

  return workspaceRows(res.rows);
}

export function workspaceRows(rows: {
    id: string;
    name: string;
    timezone: string;
    version: number;
    created_at: Date;
    updated_at: Date;
  }[]) {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

export const projectSql = `SELECT 
       p.id,
       p.workspace_id,
       p.name,
       p.description,
       (to_jsonb(p)->>'is_sample')::boolean AS is_sample,
       p.archived,
       p.version,
       p.created_at,
       p.updated_at,
       dbd.id AS default_board_id,
       CASE 
         WHEN w.owner_id = $1 THEN 'owner'
         ELSE pm.role
       END AS role
     FROM projects p
     JOIN workspaces w ON p.workspace_id = w.id
     LEFT JOIN project_memberships pm 
       ON pm.project_id = p.id AND pm.user_id = $1 AND pm.status = 'active'
     ${readableDefaultBoardJoin('$1')}
     WHERE w.owner_id = $1 OR (pm.user_id = $1 AND pm.status = 'active')
     ORDER BY p.name ASC`;

export async function getAccessibleProjects(
  userId: string,
  clientOrPool?: pg.Pool | pg.ClientBase,
): Promise<SessionProjectSummary[]> {
  const pool = clientOrPool ?? getPool();
  const res = await pool.query<{
    id: string;
    workspace_id: string;
    name: string;
    description: string | null;
    is_sample: boolean | null;
    archived: boolean;
    version: number;
    created_at: Date;
    updated_at: Date;
    role: Role;
    default_board_id: string | null;
  }>(
    projectSql,
    [userId],
  );

  return projectRows(res.rows);
}

export function projectRows(rows: {
    id: string;
    workspace_id: string;
    name: string;
    description: string | null;
    is_sample: boolean | null;
    archived: boolean;
    version: number;
    created_at: Date;
    updated_at: Date;
    role: Role;
    default_board_id: string | null;
  }[]) {
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    isOwned: row.role === 'owner',
    name: row.name,
    description: row.description ?? null,
    defaultBoardId: row.default_board_id,
    role: row.role,
    ...(row.is_sample ? { isSample: true } : {}),
    isArchived: Boolean(row.archived),
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

// ============================================================================
// RBAC-02: Project Ancestry Enforcement
// ============================================================================

const RESOURCE_TABLE_MAP: Record<ResourceType, { table: string; workspaceCol: string; projectCol: string }> = {
  board: { table: 'boards', workspaceCol: 'workspace_id', projectCol: 'project_id' },
  column: { table: 'columns', workspaceCol: 'workspace_id', projectCol: 'project_id' },
  card: { table: 'cards', workspaceCol: 'workspace_id', projectCol: 'project_id' },
  comment: { table: 'comments', workspaceCol: 'workspace_id', projectCol: 'project_id' },
  image: { table: 'card_images', workspaceCol: 'workspace_id', projectCol: 'project_id' },
  upload: { table: 'card_image_uploads', workspaceCol: 'workspace_id', projectCol: 'project_id' },
  import: { table: 'card_imports', workspaceCol: 'workspace_id', projectCol: 'project_id' },
};

function inferResourceType(resourceId: string): ResourceType | undefined {
  if (resourceId.startsWith('brd_') || resourceId.startsWith('board_')) return 'board';
  if (resourceId.startsWith('col_')) return 'column';
  if (resourceId.startsWith('card_') || resourceId.startsWith('crd_')) return 'card';
  if (resourceId.startsWith('cmt_') || resourceId.startsWith('comment_')) return 'comment';
  if (resourceId.startsWith('img_')) return 'image';
  if (resourceId.startsWith('upl_')) return 'upload';
  if (resourceId.startsWith('imp_')) return 'import';
  return undefined;
}

/**
 * Ensures project belongs strictly to workspace.
 * If resource is specified, verifies that the resource strictly belongs to the given project and workspace.
 * Returns 404 NOT_FOUND on any mismatch or missing record to prevent metadata leakage across sibling projects.
 */
export async function verifyProjectAncestry(
  clientOrPool: pg.Pool | pg.ClientBase,
  workspaceId: string,
  projectId: string,
  resource?: string | VerifyAncestryResource,
): Promise<{ projectId: string; workspaceId: string; resourceId?: string; resourceType?: ResourceType }> {
  const pool = clientOrPool ?? getPool();

  // 1. Verify project strictly belongs to workspace
  const prjRes = await pool.query<{ id: string; workspace_id: string }>(
    `SELECT id, workspace_id
     FROM projects
     WHERE id = $1 AND workspace_id = $2`,
    [projectId, workspaceId],
  );

  if (prjRes.rows.length === 0) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  // 2. If no resource passed, ancestry check is satisfied
  if (!resource) {
    return { projectId, workspaceId };
  }

  const resourceId = typeof resource === 'string' ? resource : resource.id;
  const explicitType = typeof resource === 'string' ? undefined : resource.type;
  const resourceType = explicitType ?? inferResourceType(resourceId);

  if (resourceType) {
    const mapping = RESOURCE_TABLE_MAP[resourceType];
    const res = await pool.query<{ workspace_id: string; project_id: string }>(
      `SELECT ${mapping.workspaceCol} AS workspace_id, ${mapping.projectCol} AS project_id
       FROM ${mapping.table}
       WHERE id = $1`,
      [resourceId],
    );

    if (res.rows.length === 0) {
      throw HttpError.notFound('Resource not found.', 'NOT_FOUND');
    }

    const row = res.rows[0]!;
    if (row.workspace_id !== workspaceId || row.project_id !== projectId) {
      throw HttpError.notFound('Resource not found.', 'NOT_FOUND');
    }

    return { projectId, workspaceId, resourceId, resourceType };
  }

  // Unknown prefix: search across candidate entity tables via UNION ALL
  const unionRes = await pool.query<{ res_type: ResourceType; workspace_id: string; project_id: string }>(
    `SELECT 'board'::TEXT AS res_type, workspace_id, project_id FROM boards WHERE id = $1
     UNION ALL
     SELECT 'column'::TEXT AS res_type, workspace_id, project_id FROM columns WHERE id = $1
     UNION ALL
     SELECT 'card'::TEXT AS res_type, workspace_id, project_id FROM cards WHERE id = $1
     UNION ALL
     SELECT 'comment'::TEXT AS res_type, workspace_id, project_id FROM comments WHERE id = $1
     UNION ALL
     SELECT 'image'::TEXT AS res_type, workspace_id, project_id FROM card_images WHERE id = $1
     UNION ALL
     SELECT 'upload'::TEXT AS res_type, workspace_id, project_id FROM card_image_uploads WHERE id = $1
     UNION ALL
     SELECT 'import'::TEXT AS res_type, workspace_id, project_id FROM card_imports WHERE id = $1`,
    [resourceId],
  );

  if (unionRes.rows.length === 0) {
    throw HttpError.notFound('Resource not found.', 'NOT_FOUND');
  }

  const foundRow = unionRes.rows[0]!;
  if (foundRow.workspace_id !== workspaceId || foundRow.project_id !== projectId) {
    throw HttpError.notFound('Resource not found.', 'NOT_FOUND');
  }

  return {
    projectId,
    workspaceId,
    resourceId,
    resourceType: foundRow.res_type,
  };
}

// ============================================================================
// RBAC-03: Revocation Versus Writes Lock Protocol
// ============================================================================

/**
 * Within an active write transaction, queries membership row with FOR SHARE lock.
 * If user is workspace owner, verifies workspace ownership.
 * If member has status 'removed', immediately aborts with 404 NOT_FOUND.
 * Ensures no in-flight write can commit after a preceding role revocation has won.
 */
export async function acquireWriteGrantLock(
  client: pg.ClientBase,
  projectId: string,
  userId: string,
  minRole: 'manager' | 'member' = 'member',
  boardId?: string,
): Promise<{ role: Role; isOwner: boolean; ownerId: string }> {
  // 1. Verify project exists and check workspace owner
  const prjRes = await client.query<{ id: string; workspace_id: string; owner_id: string }>(
    `SELECT p.id, p.workspace_id, w.owner_id
     FROM projects p
     JOIN workspaces w ON p.workspace_id = w.id
     WHERE p.id = $1
     FOR SHARE OF w`,
    [projectId],
  );

  if (prjRes.rows.length === 0) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  const projectRow = prjRes.rows[0]!;
  if (boardId) {
    const boardRes = await client.query<{ id: string }>(
      `SELECT id FROM boards
       WHERE id = $1 AND project_id = $2 AND workspace_id = $3`,
      [boardId, projectId, projectRow.workspace_id],
    );
    if (!boardRes.rows[0]) {
      throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    }
  }
  if (projectRow.owner_id === userId) {
    return { role: 'owner', isOwner: true, ownerId: projectRow.owner_id };
  }

  // 2. Lock membership row in FOR SHARE mode to serialize against concurrent role revocations
  const memberRes = await client.query<{ role: ProjectRole; status: 'active' | 'removed' }>(
    `SELECT role, status
     FROM project_memberships
     WHERE project_id = $1 AND user_id = $2
     FOR SHARE`,
    [projectId, userId],
  );

  if (memberRes.rows.length === 0) {
    throw HttpError.notFound('Project not found or access revoked.', 'NOT_FOUND');
  }

  const member = memberRes.rows[0]!;
  if (member.status === 'removed') {
    throw HttpError.notFound('Project not found or access revoked.', 'NOT_FOUND');
  }

  // 3. A board-scoped write always requires an explicit grant. Missing grant
  // schema is a deployment failure, never permission to fall back to the
  // broader project role.
  if (boardId) {
    const grantRes = await client.query<{ board_id: string }>(
      `SELECT board_id FROM board_grants
       WHERE board_id = $1 AND project_id = $2 AND workspace_id = $3 AND user_id = $4
       FOR SHARE`,
      [boardId, projectId, projectRow.workspace_id, userId],
    );
    if (!grantRes.rows[0]) {
      throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    }
  }

  // Check the action's role only after checking board visibility, so a user
  // with no board grant gets the same private 404 for every board operation.
  if (member.role === 'viewer') {
    throw HttpError.forbidden('Viewers cannot perform write operations.', 'FORBIDDEN');
  }

  if (minRole === 'manager' && member.role !== 'manager') {
    throw HttpError.forbidden('Only a manager or the owner can do this.', 'FORBIDDEN');
  }

  return { role: member.role, isOwner: false, ownerId: projectRow.owner_id };
}

export interface SaveLock {
  client: pg.ClientBase;
  actorId: string;
  projectId: string;
  boardId: string;
  role: 'owner' | 'manager' | 'member';
  assignees: LockedAssignees;
  workspace_id: string;
  structure_version: number;
  projectArchived: boolean;
  boardArchived: boolean;
  cardId: string | null;
  currentState: string | null;
}

type SaveResource = 'board' | 'card' | 'activeCard' | 'commentCard' | 'comment';

const cardScope = `SELECT board_id, project_id, id AS card_id FROM cards WHERE id=$1`;
const saveScope = {
  board: `SELECT id AS board_id, project_id, NULL::text AS card_id
          FROM boards WHERE id=$1`,
  card: cardScope,
  activeCard: `${cardScope} AND state='active'`,
  commentCard: cardScope,
  comment: `SELECT cd.board_id, c.project_id, cd.id AS card_id
            FROM comments c JOIN cards cd ON cd.id=c.card_id WHERE c.id=$1`,
};

// Each lock consumes the previous stage. The aggregates fully drain the sorted
// recipient locks even for an owner, who has no membership or grant to lock.
// Only use the locked rows for authority. The initial scope is a snapshot:
// read the current card again after any board/advisory wait.
export async function acquireSaveLock(
  client: pg.ClientBase, projectId: string | undefined, actorId: string, minimum: 'manager' | 'member',
  resourceId: string, assigneeIds: string[] = [], receiptKey?: string, resource: SaveResource = 'board',
): Promise<SaveLock> {
  const lockCard = resource === 'comment' || resource === 'commentCard';
  // Match checkOrReplayReceipt's JSON.stringify([actorId, 'project', projectId, key]).
  // Array JSON has no spaces, even when PostgreSQL produces it. Receipt reads
  // require a new statement snapshot after this lock returns.
  // An archived project or board refuses the save, so it never waits for the key: reopening may hold it.
  const lock = (probe: boolean) => client.query<{
    activity_ready: boolean;
    project_id: string; board_id: string; workspace_id: string; owner_id: string; current_state: string | null;
    card_id: string | null;
    memberships: { user_id: string; role: ProjectRole; status: string }[];
    grants: { user_id: string }[]; project_archived: boolean; board_archived: boolean;
    structure_version: number;
  }>(`WITH scope AS MATERIALIZED (${saveScope[resource]}),
    ownership AS MATERIALIZED (
      SELECT s.*, w.owner_id, w.id AS workspace_id
      FROM scope s JOIN projects p ON p.id=s.project_id JOIN workspaces w ON w.id=p.workspace_id
      WHERE ($2::text IS NULL OR s.project_id=$2)
      FOR SHARE OF w
    ), members AS MATERIALIZED (
      SELECT o.*,
        (SELECT coalesce(json_agg(m),'[]') FROM (
          SELECT user_id,role,status FROM project_memberships
          WHERE project_id=o.project_id AND user_id=ANY($3::text[]) ORDER BY user_id FOR SHARE
        ) m) AS memberships FROM ownership o
    ), granted AS MATERIALIZED (
      SELECT m.*, (SELECT coalesce(json_agg(g),'[]') FROM (
        SELECT user_id FROM board_grants
        WHERE project_id=m.project_id AND board_id=m.board_id AND workspace_id=m.workspace_id
          AND user_id=ANY($3::text[]) ORDER BY user_id FOR SHARE
      ) g) AS grants FROM members m
    ), project_lock AS MATERIALIZED (
      SELECT a.*, p.archived AS project_archived FROM granted a
      JOIN projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
      FOR SHARE OF p
    ), board_lock AS MATERIALIZED (
      SELECT p.*, b.archived AS board_archived, b.structure_version
      FROM project_lock p JOIN boards b ON b.id=p.board_id AND b.project_id=p.project_id
        AND b.workspace_id=p.workspace_id FOR UPDATE OF b
    ), card_lock AS MATERIALIZED (
      SELECT l.*, CASE WHEN $6::boolean THEN (
        SELECT c.state FROM cards c WHERE c.id=l.card_id AND c.board_id=l.board_id
          AND c.project_id=l.project_id FOR SHARE OF c
      ) END AS current_state FROM board_lock l
    )
    SELECT l.*, CASE WHEN $7::boolean THEN EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('activity_log')
        AND attname='visibility_scope' AND NOT attisdropped
    ) ELSE TRUE END AS activity_ready, CASE WHEN $5::text IS NOT NULL
      AND NOT l.project_archived AND NOT l.board_archived THEN
      pg_advisory_xact_lock(hashtext(array_to_json(ARRAY[$4::text,'project',l.project_id,$5])::text))
    END FROM card_lock l`, [resourceId, projectId, [...new Set([actorId, ...assigneeIds])], actorId, receiptKey, lockCard, probe]);
  // Piggyback the first rolling-upgrade probe on the lock. On a warm
  // isolate the CASE skips the catalog and recordActivity reuses the answer.
  let probed: Awaited<ReturnType<typeof lock>> | undefined;
  await schemaReady('activity', async () => {
    probed = await lock(true);
    return probed.rows[0]?.activity_ready === true;
  });
  const { rows: [row] } = probed ?? await lock(false);
  if (!row) {
    if (resource === 'comment') throw HttpError.notFound('Comment not found.', 'NOT_FOUND');
    if (resource !== 'board') throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }
  const role = row.owner_id === actorId ? 'owner' : row.memberships.find(m => m.user_id === actorId && m.status === 'active')?.role;
  if (!role) throw HttpError.notFound('Project not found or access revoked.', 'NOT_FOUND');
  if (role !== 'owner' && !row.grants.some(g => g.user_id === actorId)) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  if (role === 'viewer') throw HttpError.forbidden('Viewers cannot perform write operations.', 'FORBIDDEN');
  if (minimum === 'manager' && role === 'member') throw HttpError.forbidden('Only a manager or the owner can do this.', 'FORBIDDEN');
  validateAssigneeIds(assigneeIds);
  return {
    client, projectId: row.project_id, actorId, boardId: row.board_id, role,
    assignees: selectedAssignees(client, row.project_id, row.board_id, assigneeIds, row.owner_id, row.memberships, row.grants),
    workspace_id: row.workspace_id, structure_version: row.structure_version,
    projectArchived: row.project_archived, boardArchived: row.board_archived,
    cardId: row.card_id, currentState: row.current_state,
  };
}

export function assertWritableSave(grant: SaveLock) {
  if (grant.projectArchived) {
    throw HttpError.conflict('READ_ONLY_CONTEXT', 'Cannot write in an archived project.', {
      reason: 'project_archived', contextId: grant.projectId,
    });
  }
  if (grant.boardArchived) {
    throw HttpError.conflict('READ_ONLY_CONTEXT', 'Cannot write on an archived board.', {
      reason: 'board_archived', contextId: grant.boardId,
    });
  }
}

export function assertSaveLock(
  grant: SaveLock, client: pg.ClientBase, projectId: string, actorId: string, minimum: 'manager' | 'member', boardId: string,
) {
  if (grant.client !== client || grant.projectId !== projectId || grant.actorId !== actorId || grant.boardId !== boardId ||
      (minimum === 'manager' && grant.role === 'member')) {
    throw new Error('Save lock does not match its transaction and request');
  }
  assertWritableSave(grant);
}

/**
 * Locks the project and optional board context and rejects writes to archived
 * data. The row locks make a future archive transition wait for this mutation
 * (or make this mutation observe the committed archive state first).
 * The board row is locked FOR UPDATE up front: card create/move later update the
 * board version, and taking a shared lock first made two parallel writers
 * deadlock while upgrading it. Writes on one board therefore queue, in a fixed
 * project-then-board order.
 */
export async function acquireWritableProjectContextLock(
  client: pg.ClientBase,
  projectId: string,
  boardId?: string,
): Promise<void> {
  if (boardId) {
    const contextRes = await client.query<{
      project_archived: boolean;
      board_archived: boolean;
    }>(
      `SELECT p.archived AS project_archived, b.archived AS board_archived
       FROM projects p
       JOIN boards b ON b.project_id = p.id
       WHERE p.id = $1 AND b.id = $2
       FOR SHARE OF p
       FOR UPDATE OF b`,
      [projectId, boardId],
    );
    if (!contextRes.rows[0]) {
      throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    }
    if (contextRes.rows[0].project_archived) {
      throw HttpError.conflict('READ_ONLY_CONTEXT', 'Cannot write in an archived project.', {
        reason: 'project_archived',
        contextId: projectId,
      });
    }
    if (contextRes.rows[0].board_archived) {
      throw HttpError.conflict('READ_ONLY_CONTEXT', 'Cannot write on an archived board.', {
        reason: 'board_archived',
        contextId: boardId,
      });
    }
    return;
  }

  const projectRes = await client.query<{ archived: boolean }>(
    'SELECT archived FROM projects WHERE id = $1 FOR SHARE',
    [projectId],
  );
  if (!projectRes.rows[0]) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }
  if (projectRes.rows[0].archived) {
    throw HttpError.conflict('READ_ONLY_CONTEXT', 'Cannot write in an archived project.', {
      reason: 'project_archived',
      contextId: projectId,
    });
  }
}

// ============================================================================
// RBAC-04: Picker and Notification Privacy
// ============================================================================

/**
 * Retrieves eligible people for a project with strict sibling isolation.
 * Purpose 'assignee' returns only active workspace owner and active managers/members.
 * Purpose 'mention' returns active workspace owner and active managers/members/viewers.
 * Purpose 'display' returns all active project identities, to the Owner/current Manager only.
 * Removed members are never returned in picker queries; sibling project members are never returned.
 * Caller-supplied clients must be in an explicit transaction through response assembly.
 */
export async function getProjectPeople(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  purpose: ProjectPeoplePurpose = 'display',
  query?: string,
  cursor?: string,
  limit = 50,
  boardId?: string,
  actorId?: string,
): Promise<{ data: PersonDisplay[]; nextCursor: string | null }> {
  const pool = clientOrPool ?? getPool();

  if (purpose === 'display') {
    if (!actorId) throw HttpError.unauthorized('An authenticated directory actor is required.');
    // Direct Pool callers need the same transaction lifetime as mounted routes. Otherwise
    // a Manager demotion could commit between the role check and roster assembly.
    if (typeof (pool as pg.Pool).connect === 'function' && typeof (pool as pg.Pool).totalCount === 'number') {
      const client = await (pool as pg.Pool).connect();
      try {
        await client.query('BEGIN');
        const result = await getProjectPeople(client, projectId, purpose, query, cursor, limit, boardId, actorId);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    }
    const context = await pool.query<{ owner_id: string }>(
      `SELECT w.owner_id FROM projects p JOIN workspaces w ON w.id=p.workspace_id
       WHERE p.id=$1 FOR SHARE OF w`, [projectId],
    );
    if (!context.rows[0]) throw HttpError.notFound('Project not found.', 'NOT_FOUND');
    if (context.rows[0].owner_id !== actorId) {
      const membership = await pool.query<{ role: string; status: string }>(
        'SELECT role,status FROM project_memberships WHERE project_id=$1 AND user_id=$2 FOR SHARE',
        [projectId, actorId],
      );
      if (membership.rows[0]?.status !== 'active') throw HttpError.notFound('Project not found.', 'NOT_FOUND');
      if (membership.rows[0].role !== 'manager') {
        throw HttpError.forbidden('Only the Owner or a Project Manager can view the full People directory.', 'FORBIDDEN');
      }
    }
  }

  let boardEligibleIds: Set<string> | null = null;
  let boardAssignees: Set<string> | null = null;
  if (boardId) {
    const board = await pool.query<{ owner_id: string }>(
      `SELECT w.owner_id FROM boards b
       JOIN projects p ON p.id = b.project_id AND p.workspace_id = b.workspace_id
       JOIN workspaces w ON w.id = p.workspace_id
       WHERE b.id = $1 AND b.project_id = $2 AND b.archived = FALSE`,
      [boardId, projectId],
    );
    if (!board.rows[0]) throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    const grants = await pool.query<{ user_id: string }>(
      `SELECT bg.user_id FROM board_grants bg
       JOIN project_memberships pm ON pm.project_id = bg.project_id
         AND pm.user_id = bg.user_id AND pm.status = 'active'
       WHERE bg.board_id = $1 AND bg.project_id = $2`,
      [boardId, projectId],
    );
    boardEligibleIds = new Set([board.rows[0].owner_id, ...grants.rows.map((row) => row.user_id)]);
    // Assignable on this board follows the same rule the card validator uses (B-24).
    boardAssignees = await boardAssigneeIds(pool, projectId, boardId);
    if (actorId && !boardEligibleIds.has(actorId)) {
      throw HttpError.notFound('Board not found.', 'NOT_FOUND');
    }
  }

  const res = await pool.query<DirectoryRow>(directorySql, [projectId]);
  return formatPeople(res.rows, await projectNameSuffixes(pool, projectId), purpose, query, cursor, limit, boardEligibleIds, boardAssignees);
}

type DirectoryRow = {
    id: string;
    display_name: string;
    avatar_url: string | null;
    scoped_role: Role;
    status: 'active' | 'removed';
  };

const directorySql = `WITH project_context AS (
       SELECT p.id AS project_id, p.workspace_id, w.owner_id AS workspace_owner_id
       FROM projects p
       JOIN workspaces w ON p.workspace_id = w.id
       WHERE p.id = $1
     ),
     all_candidates AS (
       -- 1. Workspace Owner (has permanent owner privileges in this project)
       SELECT 
         u.id,
         u.display_name,
         u.avatar_url,
         'owner'::TEXT AS scoped_role,
         'active'::TEXT AS status,
         1 AS priority
       FROM project_context pc
       JOIN users u ON pc.workspace_owner_id = u.id
       
       UNION ALL
       
       -- 2. Explicit Project Members
       SELECT 
         u.id,
         u.display_name,
         u.avatar_url,
         pm.role::TEXT AS scoped_role,
         pm.status::TEXT AS status,
         2 AS priority
       FROM project_memberships pm
       JOIN users u ON pm.user_id = u.id
       WHERE pm.project_id = $1 AND pm.status = 'active'
     ),
     deduped AS (
       SELECT DISTINCT ON (id)
         id,
         display_name,
         avatar_url,
         scoped_role,
         status
       FROM all_candidates
       ORDER BY id, priority ASC
     )
     SELECT id, display_name, avatar_url, scoped_role, status
     FROM deduped
     ORDER BY display_name ASC, id ASC`;

export function peoplePage(projectId: string, boardId?: string, cardId?: string) {
  return {
    values: [projectId,boardId ?? null,cardId ?? null],
    select: `(SELECT row_to_json(directory) FROM (
      SELECT a.id, a.owner_id, CASE WHEN a.owner_id=viewer.id THEN 'owner' ELSE a.role END AS role,
        CASE WHEN $8::text IS NULL THEN $7::text ELSE (
          SELECT board_id FROM cards WHERE id=$8 AND project_id=a.id AND state='active'
        ) END AS target
      FROM accessible a WHERE a.id=$6
    ) ctx CROSS JOIN LATERAL (
      SELECT ctx.role, ctx.target,
        (SELECT archived FROM readable WHERE id=ctx.target AND project_id=ctx.id) AS archived,
        ARRAY(SELECT user_id FROM board_grants WHERE board_id=ctx.target AND project_id=ctx.id
          UNION SELECT ctx.owner_id) AS eligible,
        ARRAY(SELECT row_to_json(item) FROM (${directorySql.replaceAll('$1','ctx.id')}) item) AS candidates,
        ARRAY(SELECT row_to_json(item) FROM (${suffixSql.replaceAll('$1','ctx.id')}) item) AS names
    ) directory) AS directory`
  };
}

export function directoryResult(data: {
  role: Role; target: string | null; archived: boolean | null; eligible: string[];
  candidates: DirectoryRow[]; names: Parameters<typeof computeNameSuffixes>[0];
} | null, purpose: ProjectPeoplePurpose = 'display', query?: string, cursor?: string, limit = 50, cardId?: string) {
  if (!data) throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  if (purpose === 'display' && data.role !== 'owner' && data.role !== 'manager') {
    throw HttpError.forbidden('Only the Owner or a Project Manager can view the full People directory.', 'FORBIDDEN');
  }
  if (purpose === 'mention' && !data.target) {
    if (cardId) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    return { data: [], nextCursor: null };
  }
  if (data.target && data.archived !== false) {
    if (cardId && data.archived === null) throw HttpError.notFound('Card not found.', 'NOT_FOUND');
    throw HttpError.notFound('Board not found.', 'NOT_FOUND');
  }
  return formatPeople(data.candidates, computeNameSuffixes(data.names), purpose, query, cursor, limit,
    data.target ? new Set(data.eligible) : null, null);
}

function formatPeople(rows: DirectoryRow[], suffixes: Map<string,number>, purpose: ProjectPeoplePurpose,
  query: string | undefined, cursor: string | undefined, limit: number,
  boardEligibleIds: Set<string> | null, boardAssignees: Set<string> | null) {
  let people: PersonDisplay[] = rows.map((row) => {
    const isActive = row.status === 'active';
    const role = row.scoped_role;
    const isWritableRole = role === 'owner' || role === 'manager' || role === 'member';
    const hasBoardAccess = !boardEligibleIds || boardEligibleIds.has(row.id);

    return {
      id: row.id,
      displayName: row.display_name,
      avatarUrl: row.avatar_url ?? null,
      activeInProject: isActive,
      scopedRole: role,
      assignable: isActive && isWritableRole && hasBoardAccess && (boardAssignees ? boardAssignees.has(row.id) : true),
      mentionable: isActive && hasBoardAccess,
    };
  });

  // Same-name numbers come from every active member of the project, not from this page (B-23).

  people = people.map((p) => withNameSuffix(p, suffixes));

  // Filter based on purpose
  if (purpose === 'assignee') {
    people = people.filter((p) => p.assignable === true);
  } else if (purpose === 'mention') {
    people = people.filter((p) => p.mentionable === true);
  } else {
    // default 'display'
    people = people.filter((p) => p.activeInProject === true);
  }

  // Filter by search query if provided
  if (query && query.trim().length > 0) {
    const q = query.trim().toLowerCase();
    people = people.filter((p) => p.displayName.toLowerCase().includes(q));
  }

  // Cursor-based pagination
  let startIndex = 0;
  if (cursor) {
    const cursorIdx = people.findIndex((p) => p.id === cursor);
    if (cursorIdx !== -1) {
      startIndex = cursorIdx + 1;
    }
  }

  const paginated = people.slice(startIndex, startIndex + limit);
  const nextCursor = startIndex + limit < people.length ? paginated[paginated.length - 1]?.id ?? null : null;

  return { data: paginated, nextCursor };
}

export async function getEligibleAssignees(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  query?: string,
  boardId?: string,
): Promise<PersonDisplay[]> {
  const { data } = await getProjectPeople(clientOrPool, projectId, 'assignee', query, undefined, 1001, boardId);
  return data;
}

export async function getEligibleMentionees(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  query?: string,
  boardId?: string,
  selectedUserIds?: readonly string[],
): Promise<PersonDisplay[]> {
  if (!selectedUserIds) {
    const { data } = await getProjectPeople(clientOrPool, projectId, 'mention', query, undefined, 1001, boardId);
    return data;
  }
  const ids = [...new Set(selectedUserIds)];
  if (ids.length === 0) return [];
  if (ids.length > 20) throw HttpError.badRequest('At most20 selected mention identities are allowed.', 'VALIDATION_ERROR');
  // Called under the comment's existing project/board write locks. Do not take
  // target row locks after the board: grant/member revocation locks them first.
  // Eligibility is a bounded lookup of submitted IDs, independent of picker pages.
  const result = await clientOrPool.query<{
    id: string; display_name: string; avatar_url: string | null; scoped_role: Role;
  }>(
    `WITH context AS (
       SELECT p.id, p.workspace_id, w.owner_id FROM projects p
       JOIN workspaces w ON w.id=p.workspace_id WHERE p.id=$1
         AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM boards b
           WHERE b.id=$3 AND b.project_id=p.id AND b.workspace_id=p.workspace_id AND b.archived=FALSE))
     )
     SELECT u.id,u.display_name,u.avatar_url,'owner'::text AS scoped_role
     FROM context x JOIN users u ON u.id=x.owner_id WHERE u.id=ANY($2::text[])
     UNION ALL
     SELECT u.id,u.display_name,u.avatar_url,pm.role::text AS scoped_role
     FROM context x JOIN project_memberships pm ON pm.project_id=x.id
     JOIN users u ON u.id=pm.user_id
     WHERE pm.status='active' AND pm.user_id<>x.owner_id AND u.id=ANY($2::text[])
       AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM board_grants bg
         WHERE bg.board_id=$3 AND bg.project_id=x.id AND bg.workspace_id=x.workspace_id AND bg.user_id=u.id))`,
    [projectId, ids, boardId ?? null],
  );
  // Canonical Unicode duplicate-name numbering needs the project's active names.
  // This names-only work remains project-cap bounded; the profile lookup above is<=20.
  const suffixes = await projectNameSuffixes(clientOrPool, projectId);
  return result.rows.map((person) => withNameSuffix<PersonDisplay>({
    id: person.id, displayName: person.display_name, avatarUrl: person.avatar_url,
    activeInProject: true, scopedRole: person.scoped_role,
    assignable: person.scoped_role !== 'viewer', mentionable: true,
  }, suffixes));
}

/**
 * One person as they appear in a project (comments, activity, trash, card detail). Carries the same-name
 * number for the project (B-23), so every producer agrees with the people list and the board snapshot.
 */
export async function getHistoricalPersonDisplay(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  userId: string,
): Promise<PersonDisplay | null> {
  return (await getHistoricalPersonDisplays(clientOrPool, projectId, [userId])).get(userId) ?? null;
}

/** The project's owner and its present or past members, by id. Two reads, however many people are asked for. */
export async function getHistoricalPersonDisplays(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  userIds: readonly string[],
): Promise<Map<string, PersonDisplay>> {
  const found = new Map<string, PersonDisplay>();
  if (userIds.length === 0) return found;
  const pool = clientOrPool ?? getPool();
  const { rows } = await pool.query<HistoricalRow>(historicalSql, [projectId, userIds]);
  if (!rows.length) return found;
  return historicalPeople(rows, await projectNameSuffixes(pool, projectId));
}

type HistoricalRow = {
    id: string;
    display_name: string;
    avatar_url: string | null;
    is_owner: boolean;
    role: ProjectRole | null;
    status: 'active' | 'removed' | null;
  };

export const historicalSql = `SELECT u.id, u.display_name, u.avatar_url, w.owner_id = u.id AS is_owner, pm.role, pm.status
     FROM projects p
     JOIN workspaces w ON w.id = p.workspace_id
     JOIN users u ON u.id = ANY($2::text[])
     LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = u.id
     WHERE p.id = $1 AND (w.owner_id = u.id OR pm.user_id IS NOT NULL)`;

export function historicalPeople(rows: HistoricalRow[], suffixes: Map<string,number>) {
  const found = new Map<string, PersonDisplay>();
  for (const row of rows) {
    const isActive = row.is_owner || row.status === 'active';
    const role = row.is_owner ? 'owner' as const : row.role!;
    found.set(row.id, withNameSuffix({
      id: row.id,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      activeInProject: isActive,
      scopedRole: role,
      assignable: isActive && role !== 'viewer',
      mentionable: isActive,
    }, suffixes));
  }
  return found;
}

// ============================================================================
// RBAC-05: Project Inheritance Disclosure
// ============================================================================

export async function getProjectAccessSummary(
  clientOrPool: pg.Pool | pg.ClientBase,
  projectId: string,
  actorId: string,
  authorizedBoardIds?: string[] | null,
): Promise<ProjectAccessSummary> {
  const pool = clientOrPool ?? getPool();

  const prjRes = await pool.query<{
    project_id: string;
    project_name: string;
    workspace_id: string;
    workspace_name: string;
    workspace_owner_id: string;
    workspace_owner_name: string;
    workspace_owner_avatar: string | null;
  }>(
    `SELECT 
       p.id AS project_id,
       p.name AS project_name,
       p.workspace_id,
       w.name AS workspace_name,
       w.owner_id AS workspace_owner_id,
       u.display_name AS workspace_owner_name,
       u.avatar_url AS workspace_owner_avatar
     FROM projects p
     JOIN workspaces w ON p.workspace_id = w.id
     JOIN users u ON w.owner_id = u.id
     WHERE p.id = $1`,
    [projectId],
  );

  if (prjRes.rows.length === 0) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  const projectRow = prjRes.rows[0]!;

  // Verify actor has access to this project
  const actorRole = await resolveProjectRole(projectId, actorId, pool);
  if (!actorRole) {
    throw HttpError.notFound('Project not found.', 'NOT_FOUND');
  }

  // Count only boards visible to this actor. A project member may have no
  // board grants, and the total number of hidden boards is private.
  const boardCountRes = await pool.query<{ board_count: string }>(
    `SELECT COUNT(*)::INT AS board_count
     FROM boards b
     WHERE b.project_id = $1 AND b.archived = FALSE
       AND ($4::text[] IS NULL OR b.id = ANY($4::text[]))
       AND ($3::boolean OR EXISTS (
         SELECT 1 FROM board_grants bg
         JOIN project_memberships pm ON pm.project_id = bg.project_id
           AND pm.user_id = bg.user_id AND pm.status = 'active'
         WHERE bg.board_id = b.id AND bg.project_id = b.project_id
           AND bg.workspace_id = b.workspace_id AND bg.user_id = $2
       ))`,
    [projectId, actorId, actorRole === 'owner', authorizedBoardIds ?? null],
  );

  // Active memberships summary
  const memberStatsRes = await pool.query<{ role: string; count: number }>(
    `SELECT role, COUNT(*)::INT AS count
     FROM project_memberships
     WHERE project_id = $1 AND status = 'active'
     GROUP BY role`,
    [projectId],
  );

  const roleCounts: Record<string, number> = { manager: 0, member: 0, viewer: 0 };
  for (const r of memberStatsRes.rows) {
    roleCounts[r.role] = Number(r.count);
  }

  return {
    projectId: projectRow.project_id,
    projectName: projectRow.project_name,
    workspaceId: projectRow.workspace_id,
    workspaceName: projectRow.workspace_name,
    workspaceOwner: {
      id: projectRow.workspace_owner_id,
      displayName: projectRow.workspace_owner_name,
      avatarUrl: projectRow.workspace_owner_avatar,
      role: 'owner',
      inherited: true,
      disclosure: 'Workspace owner holds full administrative authority across all boards in this project.',
    },
    actor: {
      id: actorId,
      role: actorRole,
      inheritedFrom: actorRole === 'owner' ? 'workspace_owner' : 'project_membership',
    },
    boardInheritance: {
      model: 'explicit_board_grants',
      allBoardsInherit: false,
      hasBoardOnlyExceptions: true,
      boardCount: Number(boardCountRes.rows[0]?.board_count ?? 0),
      disclosure: 'Project membership alone does not grant board access. This count includes only boards you can open; the workspace Owner can open all boards.',
    },
    memberSummary: {
      activeManagers: roleCounts['manager'] ?? 0,
      activeMembers: roleCounts['member'] ?? 0,
      activeViewers: roleCounts['viewer'] ?? 0,
      totalActiveMembers: (roleCounts['manager'] ?? 0) + (roleCounts['member'] ?? 0) + (roleCounts['viewer'] ?? 0),
    },
  };
}

