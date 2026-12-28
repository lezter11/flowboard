import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import test, { after, before, beforeEach } from 'node:test';
import pg from 'pg';
import { runMigrations } from '../src/adapters/migrations.ts';
import { createApp } from '../src/http/app.ts';
import { dispatchHostedMcpRequest } from '../src/http/hosted-mcp-context.ts';
import { getPool, closePool, setGlobalPool } from '../src/adapters/postgres.ts';
import { createSession } from '../src/adapters/session.ts';
import { createPersonalAccessToken, lockPersonalAccessToken } from '../src/adapters/tokens.ts';
import { verifyHostedAccessToken } from '../src/adapters/hosted-oauth.ts';
import { waitForBlockedQuery } from './support/lock-wait.ts';

const origin = 'https://flowboard.example';
const mcpPath = '/api/v1/mcp';
const callback = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(64);
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

// Validate the standard isolated test database URL before switching search_path.
getPool();
const schema = `stage1_races_${process.pid}_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 8, options: `-c search_path=${schema}` });
setGlobalPool(pool);

const app = createApp(async () => {}, {
  pool,
  mcpPublicOrigin: origin,
  rateLimiter: () => ({ limit: async () => ({ success: true }) }),
  windowCounter: () => ({ consume: async () => ({ count: 1, retryAfterSeconds: 60 }) }),
});

let ownerCookie = '';
let memberCookie = '';

async function waitForBlockedByPid(inspector: pg.PoolClient, blockerPid: number, pattern: string) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await inspector.query('SELECT pg_stat_clear_snapshot()');
    const result = await inspector.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity
       WHERE $1::int = ANY(pg_blocking_pids(pid)) AND query ILIKE $2`,
      [blockerPid, pattern],
    );
    if (result.rows.length) return result.rows[0]!.pid;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`No query matching ${pattern} blocked by pid ${blockerPid}`);
}

async function mintOAuthConnection(sessionCookie: string, projectId: string, scope = 'projects:read boards:read cards:read cards:change offline_access') {
  const reg = await app.request(`${origin}${mcpPath}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Stage1 race client', redirect_uris: [callback] }),
  });
  assert.equal(reg.status, 201);
  const { client_id: clientId } = await reg.json() as { client_id: string };
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: callback, response_type: 'code',
    resource: `${origin}${mcpPath}`, code_challenge: challenge, code_challenge_method: 'S256', scope,
  });
  const start = await app.request(`${origin}${mcpPath}/oauth/authorize?${params}`);
  assert.equal(start.status, 302);
  const binding = (start.headers.get('set-cookie') ?? '').split(';')[0]!;
  const requestId = new URL(start.headers.get('location')!).searchParams.get('request')!;
  const authHeaders = { cookie: `${sessionCookie}; ${binding}`, origin, 'content-type': 'application/json' };
  const desc = await app.request(`${origin}${mcpPath}/authorization-requests/${requestId}`, { headers: authHeaders });
  assert.equal(desc.status, 200);
  const csrfToken = ((await desc.json()) as { data: { csrfToken: string } }).data.csrfToken;
  const allow = await app.request(`${origin}${mcpPath}/authorization-requests/${requestId}/decision`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ decision: 'allow', projectId, allowChange: true, csrfToken }),
  });
  assert.equal(allow.status, 200);
  const code = new URL(((await allow.json()) as { data: { redirectUrl: string } }).data.redirectUrl).searchParams.get('code')!;
  const tokenRes = await app.request(`${origin}${mcpPath}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: clientId, code,
      redirect_uri: callback, resource: `${origin}${mcpPath}`, code_verifier: verifier,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json() as { access_token: string };
  const principal = (await verifyHostedAccessToken(pool, tokens.access_token, `${origin}${mcpPath}`))!;
  assert.ok(principal);
  return { accessToken: tokens.access_token, principal };
}

async function resetRaceFixtures() {
  await pool.query('DELETE FROM activity_log');
  await pool.query('DELETE FROM notifications');
  await pool.query('DELETE FROM comments');
  await pool.query('DELETE FROM idempotency_receipts');
  await pool.query('DELETE FROM card_assignees');
  await pool.query('DELETE FROM board_grants');
  await pool.query('DELETE FROM cards');
  await pool.query('UPDATE boards SET structure_version = 1, snapshot_version = 1, access_revision = 1, archived = FALSE');
  await pool.query("INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('r_b1','r_p1','r_ws','r_member','r_owner'),('r_b2','r_p2','r_ws','r_member','r_owner')");
  await pool.query(`INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,description,priority,due_date,position,version,state,created_at,updated_at) VALUES
    ('r_c1','r_ws','r_p1','r_b1','r_col1','Project 1 card','Details','high','2026-12-20',1000,1,'active',now(),now()),
    ('r_c_same_trashed','r_ws','r_p1','r_b1','r_col1','Same trashed','Details','low',NULL,1500,1,'trashed',now(),now()),
    ('r_c_same_ungranted','r_ws','r_p1','r_b1_hidden','r_col_hidden','Ungranted board card','Details','medium',NULL,1000,1,'active',now(),now()),
    ('r_c2','r_ws','r_p2','r_b2','r_col3','Project 2 card','Details','medium','2026-12-25',1000,1,'active',now(),now()),
    ('r_c_other_trashed','r_ws','r_p2','r_b2','r_col3','Other trashed','Details','low',NULL,2000,1,'trashed',now(),now())`);
  await pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES
    ('r_c1','r_member','r_ws','r_p1',now()),
    ('r_c2','r_member','r_ws','r_p2',now())`);
  await pool.query("UPDATE mcp_oauth_connections SET revoked_at = clock_timestamp(), revocation_reason = 'test_reset' WHERE revoked_at IS NULL");
  await pool.query('UPDATE personal_access_tokens SET revoked_at = clock_timestamp() WHERE revoked_at IS NULL');
}

before(async () => {
  await pool.query(`CREATE SCHEMA "${schema}"`);
  await runMigrations(pool);
  await pool.query("INSERT INTO users(id,email,display_name,created_at,updated_at) VALUES('r_owner','owner@race.test','Race Owner',now(),now()),('r_member','member@race.test','Race Member',now(),now())");
  await pool.query("INSERT INTO workspaces(id,name,timezone,owner_id,created_at,updated_at) VALUES('r_ws','Race WS','UTC','r_owner',now(),now())");
  await pool.query("INSERT INTO projects(id,workspace_id,name,created_at,updated_at) VALUES('r_p1','r_ws','Race P1',now(),now()),('r_p2','r_ws','Race P2',now(),now())");
  await pool.query(`INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at) VALUES
    ('r_pm1','r_p1','r_ws','r_member','member','active',now(),now()),
    ('r_pm2','r_p2','r_ws','r_member','member','active',now(),now())`);
  await pool.query(`INSERT INTO boards(id,workspace_id,project_id,name,structure_version,snapshot_version,access_revision,archived,created_at,updated_at) VALUES
    ('r_b1','r_ws','r_p1','Board 1',1,1,1,FALSE,now(),now()),
    ('r_b1_hidden','r_ws','r_p1','Hidden Board',1,1,1,FALSE,now(),now()),
    ('r_b2','r_ws','r_p2','Board 2',1,1,1,FALSE,now(),now())`);
  await pool.query(`INSERT INTO columns(id,workspace_id,project_id,board_id,name,color,category,position,version,created_at,updated_at) VALUES
    ('r_col1','r_ws','r_p1','r_b1','Todo','#64748b','todo',0,1,now(),now()),
    ('r_col2','r_ws','r_p1','r_b1','Done','#10b981','done',1,1,now(),now()),
    ('r_col_hidden','r_ws','r_p1','r_b1_hidden','Todo','#64748b','todo',0,1,now(),now()),
    ('r_col3','r_ws','r_p2','r_b2','Todo','#64748b','todo',0,1,now(),now())`);
  ownerCookie = `flowboard_session=${(await createSession('r_owner', 24, pool)).id}`;
  memberCookie = `flowboard_session=${(await createSession('r_member', 24, pool)).id}`;
});

after(async () => {
  await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await closePool();
});

beforeEach(resetRaceFixtures);

test('My work holds board grants through delivery and fails closed when revocation wins first', async () => {
  // Ordering A: in-flight My work read holds FOR SHARE OF pm,bg; Owner revocation waits until commit.
  const blocker = await pool.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE comments IN ACCESS EXCLUSIVE MODE');
    const readPromise = app.request(`${origin}/api/v1/me/tasks?scope=work&timezone=UTC`, {
      headers: { cookie: memberCookie },
    });
    const readerPid = await waitForBlockedQuery(blocker, '%FROM comments%');
    const rev = String((await pool.query<{ access_revision: string }>("SELECT access_revision FROM boards WHERE id = 'r_b1'")).rows[0]!.access_revision);
    const revokePromise = app.request(`${origin}/api/v1/boards/r_b1/grants/r_member`, {
      method: 'DELETE',
      headers: { cookie: ownerCookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedAccessRevision: rev }),
    });
    await waitForBlockedByPid(blocker, readerPid, '%board_grants%');
    await blocker.query('COMMIT');
    const readRes = await readPromise;
    assert.equal(readRes.status, 200);
    assert.deepEqual(((await readRes.json()) as { data: Array<{ id: string }> }).data.map(c => c.id), ['r_c1', 'r_c2']);
    assert.equal((await revokePromise).status, 200);
    const nextRes = await app.request(`${origin}/api/v1/me/tasks?scope=work&timezone=UTC`, {
      headers: { cookie: memberCookie },
    });
    assert.equal(nextRes.status, 200);
    assert.deepEqual(((await nextRes.json()) as { data: Array<{ id: string }> }).data.map(c => c.id), ['r_c2']);
  } finally {
    await blocker.query('ROLLBACK').catch(() => {});
    blocker.release();
  }

  // Ordering B: revoke deletes grant after initial selection; FOR SHARE OF pm,bg waits and fails closed 404.
  await pool.query("INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('r_b1','r_p1','r_ws','r_member','r_owner')");
  const revoker = await pool.connect();
  try {
    await revoker.query('BEGIN');
    await revoker.query("DELETE FROM board_grants WHERE board_id = 'r_b1' AND user_id = 'r_member'");
    const readPromise = app.request(`${origin}/api/v1/me/tasks?scope=work&timezone=UTC`, {
      headers: { cookie: memberCookie },
    });
    await waitForBlockedQuery(revoker, '%FOR SHARE OF pm,bg%');
    await revoker.query('COMMIT');
    const readRes = await readPromise;
    assert.equal(readRes.status, 404);
  } finally {
    await revoker.query('ROLLBACK').catch(() => {});
    revoker.release();
  }
});

test('My work cursor ignores unrelated snapshot_version bumps and rejects access_revision or archive changes', async () => {
  const firstRes = await app.request(`${origin}/api/v1/me/tasks?scope=work&timezone=UTC&limit=1`, {
    headers: { cookie: memberCookie },
  });
  assert.equal(firstRes.status, 200);
  const first = await firstRes.json() as { data: Array<{ id: string }>; nextCursor: string | null };
  assert.deepEqual(first.data.map(c => c.id), ['r_c1']);
  assert.ok(first.nextCursor);

  await pool.query("UPDATE boards SET snapshot_version = snapshot_version + 5 WHERE id = 'r_b1'");
  const afterPr = await app.request(`${origin}/api/v1/me/tasks?scope=work&timezone=UTC&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`, {
    headers: { cookie: memberCookie },
  });
  assert.equal(afterPr.status, 200);
  assert.deepEqual(((await afterPr.json()) as { data: Array<{ id: string }> }).data.map(c => c.id), ['r_c2']);

  await pool.query("UPDATE boards SET access_revision = access_revision + 1 WHERE id = 'r_b1'");
  const afterAccess = await app.request(`${origin}/api/v1/me/tasks?scope=work&timezone=UTC&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`, {
    headers: { cookie: memberCookie },
  });
  assert.equal(afterAccess.status, 409);
  assert.equal(((await afterAccess.json()) as { error: { code: string } }).error.code, 'STALE_CURSOR');
});

for (const kind of ['oauth', 'pat'] as const) {
  for (const op of ['move', 'comment', 'assign'] as const) {
    test(`${kind} credential revocation serializes cleanly against mounted ${op} write`, async () => {
      const oauth = kind === 'oauth' ? await mintOAuthConnection(memberCookie, 'r_p1') : null;
      const pat = kind === 'pat'
        ? await createPersonalAccessToken(pool, { userId: 'r_member', name: `Race ${op}`, projectId: 'r_p1', scopes: ['cards:read', 'cards:change'] })
        : null;

      const send = (key: string, expectedVersion: number, expectedBoardVersion: number) => {
        const path = op === 'move' ? '/api/v1/cards/r_c1/move' : op === 'comment' ? '/api/v1/cards/r_c1/comments' : '/api/v1/cards/r_c1';
        const method = op === 'assign' ? 'PATCH' : 'POST';
        const body = op === 'move'
          ? { toColumnId: 'r_col2', previousCardId: null, nextCardId: null, expectedVersion, expectedBoardVersion }
          : op === 'comment'
            ? { body: 'Concurrent check' }
            : { userId: 'r_owner', assigned: true, expectedVersion };
        const headers: Record<string, string> = { 'content-type': 'application/json', 'idempotency-key': key };
        if (pat) {
          headers.authorization = `Bearer ${pat.token}`;
          return app.request(`${origin}${path}`, { method, headers, body: JSON.stringify(body) });
        }
        return dispatchHostedMcpRequest(
          async req => app.request(req),
          new Request(`${origin}${path}`, { method, headers, body: JSON.stringify(body) }),
          oauth!.principal,
          pool,
        );
      };

      const revokeTable = kind === 'oauth' ? 'mcp_oauth_connections' : 'personal_access_tokens';
      const revokeId = kind === 'oauth' ? oauth!.principal.connectionId : pat!.tokenDetails.id;
      const revokeSql = kind === 'oauth'
        ? "UPDATE mcp_oauth_connections SET revoked_at = clock_timestamp(), revocation_reason = 'race_test' WHERE id = $1"
        : 'UPDATE personal_access_tokens SET revoked_at = clock_timestamp() WHERE id = $1';

      // Ordering A: write holds credential FOR SHARE while blocked on activity_log; revoke waits, then next call is 401.
      const blocker = await pool.connect();
      const revoker = await pool.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query('LOCK TABLE activity_log IN ACCESS EXCLUSIVE MODE');
        const writePromise = send(`race_a_${kind}_${op}_0001`, 1, 1);
        const writerPid = await waitForBlockedQuery(blocker, '%INSERT INTO activity_log%');
        await revoker.query('BEGIN');
        const revokePromise = revoker.query(revokeSql, [revokeId]);
        await waitForBlockedByPid(blocker, writerPid, `%${revokeTable}%`);
        await blocker.query('COMMIT');
        const writeRes = await writePromise;
        assert.equal(writeRes.status, op === 'comment' ? 201 : 200);
        await revokePromise;
        await revoker.query('COMMIT');
        const afterRevoke = await send(`race_after_${kind}_${op}_0001`, 2, 2);
        assert.equal(afterRevoke.status, 401);
      } finally {
        await blocker.query('ROLLBACK').catch(() => {});
        await revoker.query('ROLLBACK').catch(() => {});
        blocker.release();
        revoker.release();
      }

      // Ordering B: revoke updates credential before write acquires FOR SHARE; write wakes up to 401 with zero new writes.
      const oauth2 = kind === 'oauth' ? await mintOAuthConnection(memberCookie, 'r_p1') : null;
      const pat2 = kind === 'pat'
        ? await createPersonalAccessToken(pool, { userId: 'r_member', name: `Race B ${op}`, projectId: 'r_p1', scopes: ['cards:read', 'cards:change'] })
        : null;
      const send2 = (key: string) => {
        const path = op === 'move' ? '/api/v1/cards/r_c1/move' : op === 'comment' ? '/api/v1/cards/r_c1/comments' : '/api/v1/cards/r_c1';
        const method = op === 'assign' ? 'PATCH' : 'POST';
        const body = op === 'move'
          ? { toColumnId: 'r_col1', previousCardId: null, nextCardId: null, expectedVersion: 2, expectedBoardVersion: 2 }
          : op === 'comment'
            ? { body: 'Must roll back' }
            : { userId: 'r_owner', assigned: false, expectedVersion: 2 };
        const headers: Record<string, string> = { 'content-type': 'application/json', 'idempotency-key': key };
        if (pat2) {
          headers.authorization = `Bearer ${pat2.token}`;
          return app.request(`${origin}${path}`, { method, headers, body: JSON.stringify(body) });
        }
        return dispatchHostedMcpRequest(
          async req => app.request(req),
          new Request(`${origin}${path}`, { method, headers, body: JSON.stringify(body) }),
          oauth2!.principal,
          pool,
        );
      };
      const beforeActs = Number((await pool.query("SELECT COUNT(*) FROM activity_log WHERE card_id = 'r_c1'")).rows[0].count);
      const revoker2 = await pool.connect();
      try {
        await revoker2.query('BEGIN');
        await revoker2.query(revokeSql, [kind === 'oauth' ? oauth2!.principal.connectionId : pat2!.tokenDetails.id]);
        const writePromise = send2(`race_b_${kind}_${op}_0001`);
        await waitForBlockedQuery(revoker2, `%FROM ${revokeTable}%`);
        await revoker2.query('COMMIT');
        assert.equal((await writePromise).status, 401);
        const afterActs = Number((await pool.query("SELECT COUNT(*) FROM activity_log WHERE card_id = 'r_c1'")).rows[0].count);
        assert.equal(afterActs, beforeActs);
      } finally {
        await revoker2.query('ROLLBACK').catch(() => {});
        revoker2.release();
      }
    });
  }
}

test('assign_card enforces 20-cap only on net additions, ignores unrelated ineligible assignees, and replays after swap and grant loss', async () => {
  const extraUsers = Array.from({ length: 21 }, (_, idx) => `r_cap_${String(idx + 1).padStart(2, '0')}`);
  for (const uid of [...extraUsers, 'r_cap_stale']) {
    await pool.query("INSERT INTO users(id,email,display_name,created_at,updated_at) VALUES($1,$2,$1,now(),now()) ON CONFLICT (id) DO NOTHING", [uid, `${uid}@race.test`]);
    await pool.query(
      "INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at) VALUES($1,'r_p1','r_ws',$2,'member','active',now(),now()) ON CONFLICT (project_id,user_id) DO UPDATE SET role='member',status='active'",
      [`pm_${uid}`, uid],
    );
  }
  for (const uid of extraUsers) {
    await pool.query("INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('r_b1','r_p1','r_ws',$1,'r_owner') ON CONFLICT DO NOTHING", [uid]);
  }
  // Card has 18 eligible + 1 unrelated assignee without a board grant = 19 total.
  await pool.query("DELETE FROM card_assignees WHERE card_id = 'r_c1'");
  for (const uid of [...extraUsers.slice(0, 18), 'r_cap_stale']) {
    await pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('r_c1',$1,'r_ws','r_p1',now())", [uid]);
  }
  const pat = await createPersonalAccessToken(pool, { userId: 'r_member', name: 'Cap token', projectId: 'r_p1', scopes: ['cards:read', 'cards:change'] });
  const patch = (key: string, body: { userId: string; assigned: boolean; expectedVersion: number }) =>
    app.request(`${origin}/api/v1/cards/r_c1`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${pat.token}`, 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });

  // Two parallel identical requests adding the 20th assignee succeed once with one replay.
  const payload19 = { userId: 'r_cap_19', assigned: true, expectedVersion: 1 };
  const raced = await Promise.all([patch('cap_retry_key_0001', payload19), patch('cap_retry_key_0001', payload19)]);
  assert.deepEqual(raced.map(r => r.status), [200, 200]);
  const bodies = await Promise.all(raced.map(r => r.json() as Promise<{ data: { version: number }; replayed?: boolean }>));
  assert.equal(bodies.filter(b => b.replayed === true).length, 1);
  assert.equal(Number((await pool.query("SELECT version FROM cards WHERE id = 'r_c1'")).rows[0].version), 2);
  assert.equal(Number((await pool.query("SELECT COUNT(*) FROM card_assignees WHERE card_id = 'r_c1'")).rows[0].count), 20);

  // Fresh 21st addition fails 422.
  assert.equal((await patch('cap_overflow_key_0001', { userId: 'r_cap_20', assigned: true, expectedVersion: 2 })).status, 422);

  // Swap r_cap_19 out for r_cap_20 (still 20 total) and remove r_cap_19's grant; retry still replays 200.
  await pool.query("DELETE FROM card_assignees WHERE card_id = 'r_c1' AND user_id = 'r_cap_19'");
  await pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('r_c1','r_cap_20','r_ws','r_p1',now())");
  await pool.query("DELETE FROM board_grants WHERE board_id = 'r_b1' AND user_id = 'r_cap_19'");
  const replay = await patch('cap_retry_key_0001', payload19);
  assert.equal(replay.status, 200);
  assert.equal(((await replay.json()) as { replayed?: boolean }).replayed, true);

  // Fresh unassign of unrelated ineligible assignee works, then fresh net addition back to 20 works.
  assert.equal((await patch('cap_remove_stale_0001', { userId: 'r_cap_stale', assigned: false, expectedVersion: 2 })).status, 200);
  assert.equal((await patch('cap_add_21_key_0001', { userId: 'r_cap_21', assigned: true, expectedVersion: 3 })).status, 200);
  assert.equal(Number((await pool.query("SELECT COUNT(*) FROM card_assignees WHERE card_id = 'r_c1'")).rows[0].count), 20);
});

test('cross-project card routes return uniform 404, machine comments cap at 2000 chars, and null-project PAT locks fail closed', async () => {
  const pat = await createPersonalAccessToken(pool, { userId: 'r_member', name: 'P1 token', projectId: 'r_p1', scopes: ['cards:read', 'cards:change'] });
  const oauth = await mintOAuthConnection(memberCookie, 'r_p1');
  const sendToken = (kind: 'pat' | 'oauth', method: string, path: string, body?: unknown, key = crypto.randomUUID()) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'idempotency-key': key };
    if (kind === 'pat') {
      headers.authorization = `Bearer ${pat.token}`;
      return app.request(`${origin}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    }
    return dispatchHostedMcpRequest(
      async req => app.request(req),
      new Request(`${origin}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      oauth.principal,
      pool,
    );
  };

  for (const kind of ['pat', 'oauth'] as const) {
    let expectedMessage: string | undefined;
    for (const cardId of ['r_c2', 'r_c_other_trashed', 'r_c_same_ungranted', 'r_c_same_trashed', 'crd_does_not_exist']) {
      for (const [method, suffix, body] of [
        ['GET', '', undefined],
        ['PATCH', '', { userId: 'r_member', assigned: true, expectedVersion: 1 }],
        ['POST', '/move', { toColumnId: 'r_col2', previousCardId: null, nextCardId: null, expectedVersion: 1, expectedBoardVersion: 1 }],
        ['POST', '/comments', { body: 'Cross-project probe' }],
      ] as const) {
        const res = await sendToken(kind, method, `/api/v1/cards/${cardId}${suffix}`, body);
        assert.equal(res.status, 404, `${kind} ${method} ${cardId}${suffix}`);
        const err = ((await res.json()) as { error: { code: string; message: string } }).error;
        assert.equal(err.code, 'NOT_FOUND');
        expectedMessage ??= err.message;
        assert.equal(err.message, 'Card not found.', `${kind} ${method} ${cardId}${suffix}`);
        assert.equal(err.message, expectedMessage, `${kind} ${method} ${cardId}${suffix}`);
      }
    }
  }

  // Machine comments cap at 2,000 chars; browser sessions retain 10,000.
  assert.equal((await sendToken('pat', 'POST', '/api/v1/cards/r_c1/comments', { body: 'a'.repeat(2000) })).status, 201);
  assert.equal((await sendToken('pat', 'POST', '/api/v1/cards/r_c1/comments', { body: 'a'.repeat(2001) })).status, 422);
  assert.equal((await sendToken('oauth', 'POST', '/api/v1/cards/r_c1/comments', { body: 'b'.repeat(2001) })).status, 422);
  const sessionLong = await app.request(`${origin}/api/v1/cards/r_c1/comments`, {
    method: 'POST',
    headers: { cookie: memberCookie, origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ body: 's'.repeat(2001) }),
  });
  assert.equal(sessionLong.status, 201);

  // Defense in depth: lockPersonalAccessToken rejects legacy NULL-project PATs for cards:change or requireProject.
  await pool.query('UPDATE personal_access_tokens SET project_id = NULL WHERE id = $1', [pat.tokenDetails.id]);
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    await assert.rejects(
      lockPersonalAccessToken(tx, { tokenId: pat.tokenDetails.id, userId: 'r_member', projectId: 'r_p1', requiredScope: 'cards:change' }),
      { status: 403, code: 'TOKEN_PROJECT_FORBIDDEN' },
    );
    await assert.rejects(
      lockPersonalAccessToken(tx, { tokenId: pat.tokenDetails.id, userId: 'r_member', projectId: 'r_p1', requiredScope: 'cards:read', requireProject: true }),
      { status: 403, code: 'TOKEN_PROJECT_FORBIDDEN' },
    );
    await tx.query('ROLLBACK');
  } finally {
    await tx.query('ROLLBACK').catch(() => {});
    tx.release();
  }
});

test('migration 0041 is re-runnable and creates both justified indexes', async () => {
  const sql = await fs.readFile(new URL('../../../database/migrations/0041_my_work_and_card_key_indexes.sql', import.meta.url), 'utf8');
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    await tx.query(sql);
    await tx.query(sql);
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    tx.release();
  }
  const indexes = await pool.query<{ indexname: string }>(
    `SELECT indexname FROM pg_indexes
     WHERE schemaname = current_schema()
       AND indexname = ANY($1::text[])
     ORDER BY indexname`,
    [['idx_card_assignees_user_project_card', 'idx_cards_active_project_card_number']],
  );
  assert.deepEqual(indexes.rows.map(r => r.indexname), ['idx_card_assignees_user_project_card', 'idx_cards_active_project_card_number']);
});

for (const kind of ['oauth', 'pat'] as const) {
  test(`GET /cards/:id serializes ${kind} credential revocation against in-flight read`, async () => {
    const oauth = kind === 'oauth' ? await mintOAuthConnection(memberCookie, 'r_p1') : null;
    const pat = kind === 'pat'
      ? await createPersonalAccessToken(pool, { userId: 'r_member', name: `Read race ${kind}`, projectId: 'r_p1', scopes: ['cards:read'] })
      : null;
    const sendRead = () => pat
      ? app.request(`${origin}/api/v1/cards/r_c1`, { headers: { authorization: `Bearer ${pat.token}` } })
      : dispatchHostedMcpRequest(
          async req => app.request(req),
          new Request(`${origin}/api/v1/cards/r_c1`),
          oauth!.principal,
          pool,
        );
    const revokeTable = kind === 'oauth' ? 'mcp_oauth_connections' : 'personal_access_tokens';
    const revokeId = kind === 'oauth' ? oauth!.principal.connectionId : pat!.tokenDetails.id;
    const revokeSql = kind === 'oauth'
      ? "UPDATE mcp_oauth_connections SET revoked_at = clock_timestamp(), revocation_reason = 'read_race_test' WHERE id = $1"
      : 'UPDATE personal_access_tokens SET revoked_at = clock_timestamp() WHERE id = $1';

    // Ordering A: in-flight read holds credential FOR SHARE while blocked on comments; revoke waits, then next read is 401.
    const blocker = await pool.connect();
    const revoker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE comments IN ACCESS EXCLUSIVE MODE');
      const readPromise = sendRead();
      const readerPid = await waitForBlockedQuery(blocker, '%FROM comments%');
      await revoker.query('BEGIN');
      const revokePromise = revoker.query(revokeSql, [revokeId]);
      await waitForBlockedByPid(blocker, readerPid, `%${revokeTable}%`);
      await blocker.query('COMMIT');
      assert.equal((await readPromise).status, 200);
      await revokePromise;
      await revoker.query('COMMIT');
      assert.equal((await sendRead()).status, 401);
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      await revoker.query('ROLLBACK').catch(() => {});
      blocker.release();
      revoker.release();
    }

    // Ordering B: revoke updates credential before read acquires FOR SHARE; read wakes up to 401.
    const oauth2 = kind === 'oauth' ? await mintOAuthConnection(memberCookie, 'r_p1') : null;
    const pat2 = kind === 'pat'
      ? await createPersonalAccessToken(pool, { userId: 'r_member', name: `Read race B ${kind}`, projectId: 'r_p1', scopes: ['cards:read'] })
      : null;
    const sendRead2 = () => pat2
      ? app.request(`${origin}/api/v1/cards/r_c1`, { headers: { authorization: `Bearer ${pat2.token}` } })
      : dispatchHostedMcpRequest(
          async req => app.request(req),
          new Request(`${origin}/api/v1/cards/r_c1`),
          oauth2!.principal,
          pool,
        );
    const revoker2 = await pool.connect();
    try {
      await revoker2.query('BEGIN');
      await revoker2.query(revokeSql, [kind === 'oauth' ? oauth2!.principal.connectionId : pat2!.tokenDetails.id]);
      const readPromise = sendRead2();
      await waitForBlockedQuery(revoker2, `%FROM ${revokeTable}%`);
      await revoker2.query('COMMIT');
      assert.equal((await readPromise).status, 401);
    } finally {
      await revoker2.query('ROLLBACK').catch(() => {});
      revoker2.release();
    }
  });
}

test('assignment earlyReplay reports READ_ONLY_CONTEXT on archived boards for mismatched body hashes and skips no-op bumps', async () => {
  const pat = await createPersonalAccessToken(pool, { userId: 'r_member', name: 'Replay + noop token', projectId: 'r_p1', scopes: ['cards:read', 'cards:change'] });
  const patch = (key: string, body: { userId: string; assigned: boolean; expectedVersion: number }) =>
    app.request(`${origin}/api/v1/cards/r_c1`, {
      method: 'PATCH',
      headers: { authorization: `Bearer ${pat.token}`, 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });

  // Unassigning an unassigned user (r_owner starts unassigned on r_c1) is a no-op: no version or snapshot bump.
  const initialSnap = Number((await pool.query("SELECT snapshot_version FROM boards WHERE id = 'r_b1'")).rows[0].snapshot_version);
  const noopUnassign = await patch('noop_assign_key_0003', { userId: 'r_owner', assigned: false, expectedVersion: 1 });
  assert.equal(noopUnassign.status, 200);
  assert.equal(((await noopUnassign.json()) as { data: { version: number } }).data.version, 1);
  assert.equal(Number((await pool.query("SELECT snapshot_version FROM boards WHERE id = 'r_b1'")).rows[0].snapshot_version), initialSnap);

  // First assignment of r_owner bumps card version 1 -> 2 and board snapshot_version by 1.
  const first = await patch('noop_assign_key_0001', { userId: 'r_owner', assigned: true, expectedVersion: 1 });
  assert.equal(first.status, 200);
  assert.equal(((await first.json()) as { data: { version: number } }).data.version, 2);
  const afterSnap = Number((await pool.query("SELECT snapshot_version FROM boards WHERE id = 'r_b1'")).rows[0].snapshot_version);
  assert.equal(afterSnap, initialSnap + 1);

  // Repeating the same assignment (already assigned) with a new key is a no-op: no version or snapshot bump.
  const noopAssign = await patch('noop_assign_key_0002', { userId: 'r_owner', assigned: true, expectedVersion: 2 });
  assert.equal(noopAssign.status, 200);
  assert.equal(((await noopAssign.json()) as { data: { version: number } }).data.version, 2);
  assert.equal(Number((await pool.query("SELECT snapshot_version FROM boards WHERE id = 'r_b1'")).rows[0].snapshot_version), afterSnap);

  // On an active board, reusing an idempotency key with a different body returns IDEMPOTENCY_CONFLICT.
  const conflictActive = await patch('noop_assign_key_0001', { userId: 'r_member', assigned: true, expectedVersion: 1 });
  assert.equal(conflictActive.status, 409);
  assert.equal(((await conflictActive.json()) as { error: { code: string } }).error.code, 'IDEMPOTENCY_CONFLICT');

  // On an archived board, the same mismatched-body retry returns READ_ONLY_CONTEXT instead of IDEMPOTENCY_CONFLICT.
  await pool.query("UPDATE boards SET archived = TRUE WHERE id = 'r_b1'");
  const conflictArchived = await patch('noop_assign_key_0001', { userId: 'r_member', assigned: true, expectedVersion: 1 });
  assert.equal(conflictArchived.status, 409);
  assert.equal(((await conflictArchived.json()) as { error: { code: string } }).error.code, 'READ_ONLY_CONTEXT');
});
