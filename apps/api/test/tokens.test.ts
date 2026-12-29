import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { runMigrations } from '../src/adapters/migrations.ts';
import { createApp } from '../src/http/app.ts';
import { getPool, closePool } from '../src/adapters/postgres.ts';
import { createSession } from '../src/adapters/session.ts';

test('Personal Access Tokens & Scoped Bearer Authentication Suite', async (t) => {
  const pool = getPool();
  const app = createApp();

  let aliceCookie = '';
  let aliceUserId = '';
  let projectId = '';
  let otherProjectId = '';
  let boardId = '';
  let otherBoardId = '';
  let columnId = '';

  before(async () => {
    await runMigrations(pool);
    const client = await pool.connect();
    try {
      await client.query('TRUNCATE workspaces, users, sessions, personal_access_tokens CASCADE;');

      // 1. Create Alice
      const userRes = await client.query<{ id: string }>(
        `INSERT INTO users (id, email, display_name, created_at, updated_at)
         VALUES ('usr_alice', 'alice@flowboard.example', 'Alice Owner', NOW(), NOW())
         RETURNING id`,
      );
      aliceUserId = userRes.rows[0]!.id;

      // 2. Create Workspace
      await client.query(
        `INSERT INTO workspaces (id, name, timezone, owner_id, version, created_at, updated_at)
         VALUES ('ws_alice', 'Alice Workspace', 'UTC', $1, 1, NOW(), NOW())`,
        [aliceUserId],
      );

      // 3. Create Project 1
      const projRes = await client.query<{ id: string }>(
        `INSERT INTO projects (id, workspace_id, name, version, created_at, updated_at)
         VALUES ('proj_1', 'ws_alice', 'Core Platform', 1, NOW(), NOW())
         RETURNING id`,
      );
      projectId = projRes.rows[0]!.id;

      // A real Owner inherits access: deliberately no redundant project membership.

      // 4. Create Project 2
      const otherProjRes = await client.query<{ id: string }>(
        `INSERT INTO projects (id, workspace_id, name, version, created_at, updated_at)
         VALUES ('proj_2', 'ws_alice', 'Secret Finance', 1, NOW(), NOW())
         RETURNING id`,
      );
      otherProjectId = otherProjRes.rows[0]!.id;

      // 5. Create Board in Project 1
      const boardRes = await client.query<{ id: string }>(
        `INSERT INTO boards (id, workspace_id, project_id, name, structure_version, snapshot_version, created_at, updated_at)
         VALUES ('board_1', 'ws_alice', $1, 'Sprint Board', 1, 1, NOW(), NOW())
         RETURNING id`,
        [projectId],
      );
      boardId = boardRes.rows[0]!.id;

      // Column in Board 1
      const colRes = await client.query<{ id: string }>(
        `INSERT INTO columns (id, workspace_id, project_id, board_id, name, color, category, position, version, created_at, updated_at)
         VALUES ('col_todo', 'ws_alice', $1, $2, 'To Do', '#3b82f6', 'todo', 0, 1, NOW(), NOW())
         RETURNING id`,
        [projectId, boardId],
      );
      columnId = colRes.rows[0]!.id;

      // Board in Project 2
      const otherBoardRes = await client.query<{ id: string }>(
        `INSERT INTO boards (id, workspace_id, project_id, name, structure_version, snapshot_version, created_at, updated_at)
         VALUES ('board_2', 'ws_alice', $1, 'Finance Board', 1, 1, NOW(), NOW())
         RETURNING id`,
        [otherProjectId],
      );
      otherBoardId = otherBoardRes.rows[0]!.id;

      // Alice session for cookie testing
      const session = await createSession(aliceUserId, 24 * 7, client);
      aliceCookie = `flowboard_session=${session.id}`;
    } finally {
      client.release();
    }
  });

  after(async () => {
    await closePool();
  });

  let fullScopeToken = '';
  let readOnlyToken = '';
  let projectRestrictedToken = '';
  let tokenId = '';

  await t.test('1. POST /api/v1/tokens: mint token with session cookie', async () => {
    const res = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: aliceCookie,
      },
      body: JSON.stringify({
        name: 'Full Agent Token', projectId,
        scopes: ['cards:create', 'cards:read', 'boards:read', 'projects:read'],
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.ok(body.data.token.startsWith('flw_pat_'));
    assert.equal(body.data.tokenDetails.name, 'Full Agent Token');
    assert.deepEqual(body.data.tokenDetails.scopes, ['cards:create', 'cards:read', 'boards:read', 'projects:read']);

    fullScopeToken = body.data.token;
    tokenId = body.data.tokenDetails.id;
    assert.equal(body.data.tokenDetails.projectId, projectId);
    // Simulate a token minted before project scoping was mandatory.
    await pool.query('UPDATE personal_access_tokens SET project_id = NULL WHERE id = $1', [tokenId]);
  });

  await t.test('2. POST /api/v1/tokens: mint read-only token', async () => {
    const res = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: aliceCookie,
      },
      body: JSON.stringify({
        name: 'Read Only Token', projectId,
        scopes: ['boards:read', 'projects:read'],
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    readOnlyToken = body.data.token;
  });

  await t.test('3. POST /api/v1/tokens: mint project-restricted token', async () => {
    const res = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: aliceCookie,
      },
      body: JSON.stringify({
        name: 'Project 1 Token',
        scopes: ['cards:create', 'boards:read', 'projects:read'],
        projectId: projectId,
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    projectRestrictedToken = body.data.token;
  });

  await t.test('4. GET /api/v1/tokens: list user tokens', async () => {
    const res = await app.request('/api/v1/tokens', {
      method: 'GET',
      headers: { Cookie: aliceCookie },
    });

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.length, 3);
  });

  await t.test('5. GET /api/v1/projects: accessible with Bearer token', async () => {
    const res = await app.request('/api/v1/projects', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${fullScopeToken}`,
      },
    });

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.data.length >= 2);
  });

  await t.test('6. GET /api/v1/projects: project-restricted token sees only its assigned project', async () => {
    const res = await app.request('/api/v1/projects', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${projectRestrictedToken}`,
      },
    });

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.length, 1);
    assert.equal(body.data[0].id, projectId);
  });

  await t.test('7. POST /api/v1/boards/:boardId/cards: successfully creates card with cards:create token', async () => {
    const res = await app.request(`/api/v1/boards/${boardId}/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullScopeToken}`,
        'Idempotency-Key': 'key_card_creation_test_01',
      },
      body: JSON.stringify({
        title: 'Claude automated task',
        columnId: columnId,
        description: 'Created via Claude MCP server',
        expectedBoardVersion: 1,
      }),
    });

    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.data.title, 'Claude automated task');
  });

  await t.test('8. POST /api/v1/boards/:boardId/cards: fails 403 when token lacks cards:create scope', async () => {
    const res = await app.request(`/api/v1/boards/${boardId}/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${readOnlyToken}`,
        'Idempotency-Key': 'key_card_creation_test_02',
      },
      body: JSON.stringify({
        title: 'Should fail',
        columnId: columnId,
        expectedBoardVersion: 2,
      }),
    });

    assert.equal(res.status, 403);
  });

  await t.test('9. POST /api/v1/boards/:boardId/cards: fails 404 when token is restricted to a different project', async () => {
    const res = await app.request(`/api/v1/boards/${otherBoardId}/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${projectRestrictedToken}`,
        'Idempotency-Key': 'key_card_creation_test_03',
      },
      body: JSON.stringify({
        title: 'Cross-project write attempt',
        columnId: columnId,
        expectedBoardVersion: 1,
      }),
    });

    assert.equal(res.status, 404);
    assert.equal((await res.json()).error.code, 'NOT_FOUND');
  });

  await t.test('10. DELETE /api/v1/tokens/:tokenId: revokes token', async () => {
    const res = await app.request(`/api/v1/tokens/${tokenId}`, {
      method: 'DELETE',
      headers: { Cookie: aliceCookie },
    });

    assert.equal(res.status, 200);
  });

  await t.test('11. POST /api/v1/boards/:boardId/cards: fails 401 with revoked token', async () => {
    const res = await app.request(`/api/v1/boards/${boardId}/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullScopeToken}`,
        'Idempotency-Key': 'key_card_creation_test_04',
      },
      body: JSON.stringify({
        title: 'Revoked write attempt',
        columnId: columnId,
        expectedBoardVersion: 2,
      }),
    });

    assert.equal(res.status, 401);
  });

  await t.test('12. POST /api/v1/tokens: a token cannot mint another token', async () => {
    const res = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${readOnlyToken}`,
      },
      body: JSON.stringify({
        name: 'Nested Token', projectId,
        scopes: ['cards:create'],
      }),
    });

    assert.equal(res.status, 403);
  });

  await t.test('13. cards:change PAT can move, comment, assign and read cards with provenance and replay safety', async () => {
    await pool.query(
      `INSERT INTO columns (id, workspace_id, project_id, board_id, name, color, category, position, version, created_at, updated_at)
       VALUES ('col_done', 'ws_alice', $1, $2, 'Done', '#10b981', 'done', 1, 1, NOW(), NOW())`,
      [projectId, boardId],
    );
    await pool.query(
      `INSERT INTO cards (id, workspace_id, project_id, board_id, column_id, title, description, document_links, priority, position, version, state, created_at, updated_at)
       VALUES ('card_chg', 'ws_alice', $1, $2, $3, 'Change target', 'Details', '[{"title":"Doc","url":"https://example.com/doc"}]'::jsonb, 'medium', 500, 1, 'active', NOW(), NOW())`,
      [projectId, boardId, columnId],
    );
    const mintRes = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ name: 'Change Token', projectId, scopes: ['cards:read', 'cards:change'] }),
    });
    assert.equal(mintRes.status, 201);
    const changeToken = (await mintRes.json()).data.token as string;
    const changeTokenId = (await pool.query<{ id: string }>(
      "SELECT id FROM personal_access_tokens WHERE name = 'Change Token'",
    )).rows[0]!.id;

    const detail = await app.request('/api/v1/cards/card_chg', {
      headers: { Authorization: `Bearer ${changeToken}` },
    });
    assert.equal(detail.status, 200);
    const detailBody = await detail.json();
    assert.equal(Object.hasOwn(detailBody.data, 'documentLinks'), false);

    const assignKey = 'assign_retry_key_0001';
    const assignBody = JSON.stringify({ userId: aliceUserId, assigned: true, expectedVersion: 1 });
    const assigned = await app.request('/api/v1/cards/card_chg', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': assignKey },
      body: assignBody,
    });
    assert.equal(assigned.status, 200);
    assert.equal((await assigned.json()).data.version, 2);
    const assignReplay = await app.request('/api/v1/cards/card_chg', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': assignKey },
      body: assignBody,
    });
    assert.equal(assignReplay.status, 200);
    assert.equal((await assignReplay.json()).replayed, true);

    const tasks = await app.request(`/api/v1/me/tasks?projectId=${projectId}&limit=10`, {
      headers: { Authorization: `Bearer ${changeToken}` },
    });
    assert.equal(tasks.status, 200);
    assert.ok((await tasks.json()).data.some((c: { id: string }) => c.id === 'card_chg'));

    const commentKey = 'comment_retry_key_0001';
    const commentRes = await app.request('/api/v1/cards/card_chg/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': commentKey },
      body: JSON.stringify({ body: 'Working on this.' }),
    });
    assert.equal(commentRes.status, 201);
    const boardVersion = (await pool.query<{ structure_version: number }>(
      'SELECT structure_version FROM boards WHERE id = $1', [boardId],
    )).rows[0]!.structure_version;
    const moveRes = await app.request('/api/v1/cards/card_chg/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': 'move_retry_key_0001' },
      body: JSON.stringify({ toColumnId: 'col_done', previousCardId: null, nextCardId: null, expectedVersion: 2, expectedBoardVersion: boardVersion }),
    });
    assert.equal(moveRes.status, 200);
    assert.equal((await moveRes.json()).data.version, 3);

    const acts = await pool.query<{ safe_changes: { source?: { type?: string; credentialId?: string } } }>(
      "SELECT safe_changes FROM activity_log WHERE card_id = 'card_chg' ORDER BY created_at, id",
    );
    assert.equal(acts.rows.length, 3);
    for (const row of acts.rows) {
      assert.equal(row.safe_changes.source?.type, 'personal_access_token');
      assert.equal(row.safe_changes.source?.credentialId, changeTokenId);
    }

    const stale = await app.request('/api/v1/cards/card_chg/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': 'move_stale_key_0001' },
      body: JSON.stringify({ toColumnId: columnId, previousCardId: null, nextCardId: null, expectedVersion: 1, expectedBoardVersion: boardVersion + 1 }),
    });
    assert.equal(stale.status, 409);

    // Narrow scope checks: field edits, duplicates, mentions, assignees on create, and delete stay forbidden.
    assert.equal((await app.request('/api/v1/cards/card_chg', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': 'patch_title_key_0001' },
      body: JSON.stringify({ title: 'Blocked', expectedVersion: 3 }),
    })).status, 422);
    assert.equal((await app.request('/api/v1/cards/card_chg/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': 'comment_men_key_0001' },
      body: JSON.stringify({ body: '@Alice', mentions: [{ userId: aliceUserId, start: 0, end: 6 }] }),
    })).status, 403);
    assert.equal((await app.request('/api/v1/cards/card_chg/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${changeToken}`, 'Idempotency-Key': 'delete_card_key_0001' },
      body: JSON.stringify({ expectedVersion: 3 }),
    })).status, 403);
  });

  await t.test('14. cards:change denies missing scope, legacy project-less tokens and create-with-assignees', async () => {
    for (const [method, path, body] of [
      ['POST', '/api/v1/cards/card_chg/move', { toColumnId: columnId, previousCardId: null, nextCardId: null, expectedVersion: 3, expectedBoardVersion: 3 }],
      ['POST', '/api/v1/cards/card_chg/comments', { body: 'No scope' }],
      ['PATCH', '/api/v1/cards/card_chg', { userId: aliceUserId, assigned: false, expectedVersion: 3 }],
    ] as const) {
      const res = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${projectRestrictedToken}`, 'Idempotency-Key': `no_scope_key_${method}` },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error.code, 'TOKEN_SCOPE_REQUIRED');
    }

    const withAssignee = await app.request(`/api/v1/boards/${boardId}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${projectRestrictedToken}`, 'Idempotency-Key': 'create_assignee_key_01' },
      body: JSON.stringify({ title: 'No assign', columnId, assigneeIds: [aliceUserId], expectedBoardVersion: 3 }),
    });
    assert.equal(withAssignee.status, 403);

    const legacyMint = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
      body: JSON.stringify({ name: 'Legacy Token', projectId, scopes: ['cards:read', 'cards:change'] }),
    });
    const legacy = (await legacyMint.json()).data;
    await pool.query('UPDATE personal_access_tokens SET project_id = NULL WHERE id = $1', [legacy.tokenDetails.id]);
    assert.equal((await app.request(`/api/v1/me/tasks?projectId=${projectId}`, {
      headers: { Authorization: `Bearer ${legacy.token}` },
    })).status, 403);
    assert.equal((await app.request('/api/v1/cards/card_chg/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${legacy.token}`, 'Idempotency-Key': 'legacy_comment_key_01' },
      body: JSON.stringify({ body: 'Blocked' }),
    })).status, 403);
  });

  await t.test('15. cards:change rechecks role and board grant on every call', async () => {
    await pool.query(
      `INSERT INTO users (id, email, display_name, created_at, updated_at)
       VALUES ('usr_pat_viewer', 'pat-viewer@flowboard.example', 'PAT Viewer', NOW(), NOW())`,
    );
    await pool.query(
      `INSERT INTO project_memberships (id, project_id, workspace_id, user_id, role, status, created_at, updated_at)
       VALUES ('pm_pat_viewer', $1, 'ws_alice', 'usr_pat_viewer', 'viewer', 'active', NOW(), NOW())`,
      [projectId],
    );
    await pool.query(
      `INSERT INTO board_grants (board_id, project_id, workspace_id, user_id, granted_by)
       VALUES ($1, $2, 'ws_alice', 'usr_pat_viewer', $3)`,
      [boardId, projectId, aliceUserId],
    );
    const viewerSession = await createSession('usr_pat_viewer', 24, pool);
    const mintRes = await app.request('/api/v1/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `flowboard_session=${viewerSession.id}` },
      body: JSON.stringify({ name: 'Viewer Change Token', projectId, scopes: ['cards:read', 'cards:change'] }),
    });
    const viewerToken = (await mintRes.json()).data.token as string;
    assert.equal((await app.request('/api/v1/cards/card_chg', {
      headers: { Authorization: `Bearer ${viewerToken}` },
    })).status, 200);
    assert.equal((await app.request('/api/v1/cards/card_chg/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}`, 'Idempotency-Key': 'viewer_comment_key_01' },
      body: JSON.stringify({ body: 'Blocked' }),
    })).status, 403);

    await pool.query("UPDATE project_memberships SET role = 'member' WHERE id = 'pm_pat_viewer'");
    await pool.query("DELETE FROM board_grants WHERE board_id = $1 AND user_id = 'usr_pat_viewer'", [boardId]);
    assert.equal((await app.request('/api/v1/cards/card_chg/comments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}`, 'Idempotency-Key': 'no_grant_comment_key1' },
      body: JSON.stringify({ body: 'Blocked' }),
    })).status, 404);
  });
});
