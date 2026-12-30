import { changed } from '../services/live.ts';
import { schemaReady } from './schema-ready.ts';
import type pg from 'pg';
import { HttpError } from '../http/errors.ts';
import { stagingKeyOf } from './images.ts';

export async function checkSampleRoom(client: pg.ClientBase, owner: string) {
  const available = await schemaReady('sample-projects', async () => {
    const schema = await client.query("SELECT 1 FROM pg_attribute WHERE attrelid='projects'::regclass AND attname='is_sample' AND NOT attisdropped");
    return Boolean(schema.rowCount);
  });
  if (!available) throw HttpError.conflict('SAMPLE_UNAVAILABLE', 'Practice projects are coming soon.');
  const existing = await client.query(
    'SELECT 1 FROM projects p JOIN workspaces w ON w.id=p.workspace_id WHERE w.owner_id=$1 AND p.is_sample LIMIT 1',
    [owner],
  );
  if (existing.rowCount) throw HttpError.conflict('SAMPLE_EXISTS', 'You already have a sample project.');
}

// Static names in dependency order. Project FKs reject concurrent inserts after
// the project lock. Lock cards too before collecting their storage keys.
const children = [
  'outbox', 'notifications', 'activity_log', 'card_import_duplicates', 'card_imports',
  'card_image_uploads', 'card_images', 'card_assignees', 'comments', 'cards',
  'github_pull_requests', 'project_github_connections', 'columns', 'board_grants',
  'boards', 'project_links', 'project_invitations', 'project_memberships',
] as const;

export async function removeSample(client: pg.ClientBase, owner: string, id: string, name: string) {
  await client.query('SELECT id FROM users WHERE id=$1 FOR KEY SHARE', [owner]);
  // Before 0047 only the legacy project FK can cascade into a connection.
  const hasGrants = await schemaReady('sample-grants', async () => {
    const grants = await client.query("SELECT to_regclass('mcp_oauth_connection_projects') AS relation");
    return Boolean(grants.rows[0].relation);
  });
  const affected = hasGrants
    ? 'SELECT connection_id FROM mcp_oauth_connection_projects WHERE project_id=$1'
    : 'SELECT id FROM mcp_oauth_connections WHERE project_id=$1';
  await client.query(`SELECT id FROM mcp_oauth_connections WHERE id IN (${affected}) ORDER BY id FOR UPDATE`, [id]);
  // Same lock order as every member's write: workspace (shared, so other projects keep working), memberships, board grants,
  // then the project. Taking the project first deadlocks against a write that already holds its membership row.
  const mine = await client.query(
    'SELECT 1 FROM workspaces w JOIN projects p ON p.workspace_id=w.id WHERE p.id=$1 AND w.owner_id=$2 FOR SHARE OF w',
    [id, owner],
  );
  if (!mine.rowCount) throw HttpError.notFound('Sample project not found.', 'NOT_FOUND');
  const members = await client.query<{ user_id: string; status: string }>(
    'SELECT user_id, status FROM project_memberships WHERE project_id=$1 ORDER BY user_id FOR UPDATE', [id]);
  changed('users', owner, ...members.rows.filter(row => row.status === 'active').map(row => row.user_id));
  await client.query('SELECT 1 FROM board_grants WHERE project_id=$1 ORDER BY board_id, user_id FOR UPDATE', [id]);
  const result = await client.query(
    `SELECT p.name FROM projects p WHERE p.id=$1 AND to_jsonb(p)->>'is_sample'='true' FOR UPDATE OF p`,
    [id],
  );
  if (!result.rowCount) throw HttpError.notFound('Sample project not found.', 'NOT_FOUND');
  if (result.rows[0].name !== name) throw HttpError.conflict('SAMPLE_NAME_MISMATCH', 'Check the project name.');

  await client.query('SELECT id FROM cards WHERE project_id=$1 ORDER BY id FOR UPDATE', [id]);
  await client.query(
    `INSERT INTO pending_storage_deletions (storage_key)
     SELECT storage_key FROM card_images WHERE project_id=$1 ON CONFLICT DO NOTHING`, [id],
  );
  const uploads = await client.query<{id:string; filename:string; staging_storage_key:string|null}>(
    'SELECT id, filename, staging_storage_key FROM card_image_uploads WHERE project_id=$1 FOR UPDATE', [id],
  );
  if (uploads.rows.length) {
    await client.query(
      'INSERT INTO pending_storage_deletions (storage_key) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING',
      [uploads.rows.map(upload => stagingKeyOf(upload))],
    );
  }
  // Keep creation retry protection, discarding the reference to the deleted resource.
  await client.query(`UPDATE idempotency_receipts SET response_body='{"data":{"success":false}}'
    WHERE actor_id=$1 AND scope_type='actor' AND response_body->'data'->>'id'=$2`, [owner,id]);
  // Invitation acceptance uses the invitee's actor scope. Match the exact
  // project in the minimal outcome, never the workspace shared by siblings.
  await client.query(`DELETE FROM idempotency_receipts WHERE scope_type='actor'
    AND response_body->'data'->>'projectId'=$1`, [id]);
  await client.query("DELETE FROM idempotency_receipts WHERE scope_type='project' AND scope_id=$1", [id]);
  for (const table of children) {
    await client.query(`DELETE FROM ${table} WHERE project_id=$1`, [id]);
  }
  const deleted = await client.query('DELETE FROM projects WHERE id=$1 AND is_sample', [id]);
  if (deleted.rowCount !== 1) throw HttpError.conflict('SAMPLE_CHANGED', 'Project changed. Try again.');
}
