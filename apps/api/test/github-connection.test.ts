import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { cleanupGithubRecords } from '../src/adapters/github.ts';
import { runMigrations } from '../src/adapters/migrations.ts';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import worker from '../src/runtime/worker.ts';
import { importTestDatabaseUrl } from './support/import-database.ts';
import { githubFixture, prPayload, TEST_ORIGIN } from './support/github-fixture.ts';

test('only the Owner and a Project Manager can see or change the connection', async (t) => {
  const f = await githubFixture(t);
  const expected = { member: 403, viewer: 403, outsider: 404 } as const;
  const denyAll = async (id: string) => {
    for (const [actor, status] of Object.entries(expected)) {
      for (const [method, path, body] of [
        ['GET', '/projects/prj/github', undefined], ['POST', '/projects/prj/github', {}],
        ['POST', `/projects/prj/github/${id}/secret`, { expectedVersion: 1 }], ['DELETE', `/projects/prj/github/${id}`, undefined],
      ] as const) assert.equal((await f.request(method, path, actor, body)).status, status, `${actor} ${method} ${path}`);
    }
    assert.equal((await f.app.request(`${TEST_ORIGIN}/api/v1/projects/prj/github`)).status, 401);
    // The manager of one project is an outsider in the other.
    assert.equal((await f.request('GET', '/projects/prj2/github', 'manager')).status, 404);
  };
  await denyAll(`ghc_${crypto.randomUUID()}`);
  assert.deepEqual(await f.read(await f.request('GET', '/projects/prj/github', 'owner')), { available: true, exampleCardKey: await f.key('card'), connection: null });
  const c = await f.connect(['acme/website', 'acme/api']);
  await denyAll(c.connection.id);

  assert.equal(c.connection.webhookUrl, `${TEST_ORIGIN}/api/v1/webhooks/github/${c.connection.id}`);
  assert.deepEqual(c.connection.secretSetBy, { displayName: 'Retention manager', managesProject: true });
  assert.equal(c.connection.lastDelivery, null);
  // Shown once: no later answer, stored row, activity or receipt holds it.
  const later = await f.request('GET', '/projects/prj/github', 'manager');
  const text = await later.text();
  assert.equal(text.includes(c.secret) || text.includes('salt') || text.includes('secret_key'), false);
  for (const table of ['project_github_connections', 'activity_log', 'idempotency_receipts', 'notifications']) {
    const rows = JSON.stringify((await f.pool.query(`SELECT * FROM ${table}`)).rows);
    assert.equal(rows.includes(c.secret) || rows.includes(c.secret.slice(5)), false, table);
  }

  // Someone who has seen the secret and lost the role is pointed out.
  await f.pool.query("UPDATE project_memberships SET role='member' WHERE id='pm_manager'");
  assert.equal((await f.request('GET', '/projects/prj/github', 'manager')).status, 403);
  assert.equal((await f.read(await f.request('GET', '/projects/prj/github', 'owner'))).connection.secretSetBy.managesProject, false);
});

test('connect once, replace the secret by version, disconnect twice, connect again', async (t) => {
  const f = await githubFixture(t);
  const five = await Promise.all(Array.from({ length: 5 }, () => f.request('POST', '/projects/prj/github', 'manager', {})));
  assert.deepEqual(five.map((r) => r.status).sort(), [201, 409, 409, 409, 409], 'one secret is issued');
  const c = (await five.find((r) => r.status === 201)!.json() as any).data;
  assert.equal((await five.find((r) => r.status === 409)!.json() as any).error.code, 'GITHUB_ALREADY_CONNECTED');
  const path = `/projects/prj/github/${c.connection.id}`;

  const rotated = await Promise.all([1, 2].map(() => f.request('POST', `${path}/secret`, 'manager', { expectedVersion: 1 })));
  assert.deepEqual(rotated.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await rotated.find((r) => r.status === 409)!.json() as any).error.code, 'STALE_VERSION');
  assert.equal((await f.request('POST', `/projects/prj2/github/${c.connection.id}/secret`, 'owner', { expectedVersion: 2 })).status, 404, 'wrong project');
  assert.equal((await f.request('DELETE', `/projects/prj2/github/${c.connection.id}`, 'owner')).status, 404);

  for (const body of [{ expectedVersion: 0 }, {}, { expectedVersion: 2, secret: 'mine' }]) assert.equal((await f.request('POST', `${path}/secret`, 'manager', body)).status, 422);
  for (const repositories of [['nope'], ['a/b', 'A/B'], ['https://github.com/a/b'], ['a/..'], Array.from({ length: 21 }, (_, i) => `a/r${i}`)]) {
    assert.equal((await f.request('POST', '/projects/prj2/github', 'owner', { repositories })).status, 422, JSON.stringify(repositories));
  }

  await f.pool.query("UPDATE projects SET archived=TRUE WHERE id='prj'");
  assert.equal((await f.request('POST', `${path}/secret`, 'manager', { expectedVersion: 2 })).status, 409, 'archived is read-only');
  await f.read(await f.request('DELETE', path, 'manager'));
  await f.read(await f.request('DELETE', path, 'manager'));
  assert.equal((await f.request('POST', '/projects/prj/github', 'manager', {})).status, 409);
  await f.pool.query("UPDATE projects SET archived=FALSE WHERE id='prj'");
  const again = await f.connect();
  assert.notEqual(again.connection.id, c.connection.id);
  const log = (await f.pool.query("SELECT action,visibility_scope,safe_changes FROM activity_log WHERE action LIKE 'github%' ORDER BY created_at,id")).rows;
  assert.deepEqual(log.map((r) => r.action), ['github_connected', 'github_secret_replaced', 'github_disconnected', 'github_connected']);
  assert.ok(log.every((r) => r.visibility_scope === 'project' && JSON.stringify(r.safe_changes) === '{}'));
});

test('a card\'s pull requests need the same access as the card, and never a token', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect();
  await f.result(await f.deliver(c, prPayload({ title: await f.key('card') })));
  for (const actor of ['owner', 'manager', 'member', 'viewer']) assert.equal((await f.pulls('card', actor)).length, 1, actor);
  assert.equal((await f.request('GET', '/cards/card/pull-requests', 'outsider')).status, 404);
  assert.equal((await f.request('GET', '/cards/missing/pull-requests', 'owner')).status, 404);
  await f.pool.query("DELETE FROM board_grants WHERE user_id=$1", [f.actors.member!.user.id]);
  assert.equal((await f.request('GET', '/cards/card/pull-requests', 'member')).status, 404, 'board access removed');
  await f.pool.query("UPDATE project_memberships SET status='removed' WHERE id='pm_viewer'");
  assert.equal((await f.request('GET', '/cards/card/pull-requests', 'viewer')).status, 404, 'removed from the project');

  const pat = await createPersonalAccessToken(f.pool, { userId: f.actors.owner!.user.id, name: 'All scopes', projectId: 'prj', scopes: ['projects:read', 'boards:read', 'cards:read', 'cards:create'] });
  for (const [method, path] of [['GET', '/cards/card/pull-requests'], ['GET', '/projects/prj/github'], ['POST', '/projects/prj/github'], ['POST', `/projects/prj/github/${c.connection.id}/secret`], ['DELETE', `/projects/prj/github/${c.connection.id}`], ['POST', `/webhooks/github/${c.connection.id}`]] as const) {
    const response = await f.app.request(`${TEST_ORIGIN}/api/v1${path}`, { method, headers: { authorization: `Bearer ${pat.token}`, 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) });
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.equal((await response.json() as any).error.code, 'TOKEN_OPERATION_FORBIDDEN');
  }
});

test('a Worker without the needed configuration says "not available" instead of failing', async (t) => {
  const f = await githubFixture(t);
  for (const missing of ['CURSOR_SECRET', 'APP_ORIGIN'] as const) {
    const before = process.env[missing];
    delete process.env[missing];
    try {
      assert.deepEqual(await f.read(await f.request('GET', '/projects/prj/github', 'manager')), { available: false, connection: null });
      const refused = await f.request('POST', '/projects/prj/github', 'manager', {});
      assert.equal(refused.status, 409);
      assert.equal((await refused.json() as any).error.code, 'GITHUB_NOT_AVAILABLE');
    } finally { process.env[missing] = before; }
  }
});

test('deployed before migration 0033: calm answers, then it works without a new deploy', async (t) => {
  const f = await githubFixture(t, 32);
  assert.equal((await f.pool.query('SELECT MAX(version) AS v FROM schema_migrations')).rows[0].v, '0032');
  const errors: unknown[] = [], logs: string[] = [];
  // PostgreSQL's own error messages, seen on the wire, whatever the code does with them.
  const watched = new WeakSet<object>();
  f.pool.on('acquire', (client) => {
    if (watched.has(client)) return;
    watched.add(client);
    (client as any).connection.on('errorMessage', (message: { message: string }) => errors.push(message.message));
  });
  const consoleError = console.error;
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  const ghost = { connection: { id: `ghc_${crypto.randomUUID()}` }, secret: 'anything' };
  try {
    for (const actor of ['owner', 'manager']) assert.deepEqual(await f.read(await f.request('GET', '/projects/prj/github', actor)), { available: false, connection: null });
    assert.equal((await f.request('GET', '/projects/prj/github', 'member')).status, 403);
    assert.equal((await f.request('GET', '/projects/prj/github', 'outsider')).status, 404);
    const refused = await f.request('POST', '/projects/prj/github', 'manager', {});
    assert.equal(refused.status, 409);
    assert.equal((await refused.json() as any).error.code, 'GITHUB_NOT_AVAILABLE');
    assert.equal((await f.request('POST', `/projects/prj/github/${ghost.connection.id}/secret`, 'manager', { expectedVersion: 1 })).status, 409);
    assert.equal((await f.request('DELETE', `/projects/prj/github/${ghost.connection.id}`, 'manager')).status, 404);
    assert.deepEqual(await f.pulls('card'), []);
    assert.equal((await f.request('GET', '/cards/card/pull-requests', 'outsider')).status, 404);
    assert.equal((await f.deliver(ghost, prPayload())).status, 401);
    assert.equal((await f.deliver(ghost, {}, { event: 'ping' })).status, 401);
    assert.deepEqual(await cleanupGithubRecords(f.pool), { deliveries: 0, connections: 0, pullRequests: 0 });

    // Everything else, the scheduled job included, behaves as before.
    assert.equal((await f.request('GET', '/boards/brd', 'member')).status, 200);
    assert.equal((await f.request('GET', '/cards/card', 'member')).status, 200);
    assert.equal((await f.request('GET', '/cards/card/activity', 'member')).status, 200);
    assert.equal((await f.request('PATCH', '/cards/card', 'member', { expectedVersion: 1, title: 'Still works' })).status, 200);
    await f.pool.query("UPDATE cards SET state='trashed',deleted_at=NOW()-INTERVAL '2 days',deleted_by=$1,restore_until=NOW()-INTERVAL '1 day' WHERE id='private_card'", [f.actors.owner!.user.id]);
    const url = new URL(importTestDatabaseUrl());
    url.searchParams.set('options', `-c search_path=${f.schema}`);
    await worker.scheduled({}, { HYPERDRIVE: { connectionString: url.toString() }, IMAGES: { put: async () => { throw new Error('unexpected write'); }, get: async () => null, delete: async () => {} } } as never);
    assert.equal((await f.pool.query("SELECT state FROM cards WHERE id='private_card'")).rows[0].state, 'purged');
    // Page reads try the current schema first and fall back inside the same request (CLA-37), so the one
    // board read above costs one refused statement. Nothing else may touch the missing tables.
    assert.deepEqual(errors, ['relation "project_github_connections" does not exist']);
    assert.deepEqual(logs, [], 'nothing was logged as an error');
  } finally { console.error = consoleError; }
  await assert.rejects(f.pool.query('SELECT 1 FROM project_github_connections'));
  assert.equal(errors.length, 2, 'the watcher does see a missing table');

  // The same running app, after the migration.
  const { applied } = await runMigrations(f.pool);
  assert.deepEqual(applied.map((m) => m.version), ['0033', '0034', '0035', '0036', '0037', '0038', '0039', '0040', '0041', '0042', '0043', '0044', '0045', '0046', '0047', '0048']);
  const c = await f.connect();
  assert.equal(await f.result(await f.deliver(c, prPayload({ title: await f.key('card') }))), 'processed');
  assert.equal((await f.pulls('card')).length, 1);
});

test('retention removes old receipts, old connections and unseen pull requests, and keeps the rest', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), own = await f.key('card');
  await f.result(await f.deliver(c, prPayload({ title: own })));
  await f.result(await f.deliver(c, prPayload({ title: own, number: 13 })));
  await f.result(await f.deliver(c, prPayload({ title: 'No key now', number: 13, action: 'edited', at: '2026-12-26T10:30:00Z' })));
  assert.deepEqual(await cleanupGithubRecords(f.pool), { deliveries: 0, connections: 0, pullRequests: 0 });
  await f.pool.query("UPDATE github_webhook_deliveries SET received_at=NOW()-INTERVAL '31 days'");
  await f.pool.query("UPDATE github_pull_requests SET updated_at=NOW()-INTERVAL '31 days'");
  assert.deepEqual(await cleanupGithubRecords(f.pool, { batchSize: 1 }), { deliveries: 1, connections: 0, pullRequests: 1 });
  assert.deepEqual(await cleanupGithubRecords(f.pool), { deliveries: 1, connections: 0, pullRequests: 0 });
  assert.equal((await f.pulls('card')).length, 1);
  // Without its receipt, an old copy is still stopped by GitHub's own update time.
  await f.result(await f.deliver(c, prPayload({ title: own, action: 'closed', state: 'closed', at: '2026-12-26T12:00:00Z' })));
  assert.equal(await f.result(await f.deliver(c, prPayload({ title: own }))), 'ignored');
  await f.read(await f.request('DELETE', `/projects/prj/github/${c.connection.id}`, 'owner'));
  await f.pool.query("UPDATE project_github_connections SET disconnected_at=NOW()-INTERVAL '31 days'");
  assert.equal((await cleanupGithubRecords(f.pool)).connections, 1);
  assert.equal((await f.pulls('card'))[0].state, 'closed');
});

test('the database itself refuses cross-project rows and half-made connections', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect();
  await f.result(await f.deliver(c, prPayload({ title: await f.key('card') })));
  const pr = (await f.pool.query('SELECT id FROM github_pull_requests')).rows[0].id;
  const refused = (sql: string, values: unknown[], code: string) => assert.rejects(f.pool.query(sql, values), (e: any) => e.code === code);
  await refused("INSERT INTO card_pull_requests(card_id,pull_request_id,project_id,workspace_id) VALUES('sibling_card',$1,'prj','ws')", [pr], '23503');
  await refused("INSERT INTO card_pull_requests(card_id,pull_request_id,project_id,workspace_id) VALUES('sibling_card',$1,'prj2','ws')", [pr], '23503');
  await refused("UPDATE project_github_connections SET status='disconnected' WHERE id=$1", [c.connection.id], '23514');
  await refused("UPDATE github_pull_requests SET url='https://evil.example/' WHERE id=$1", [pr], '23514');
});

test('deliveries have their own limit per connection, after the signature check', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), title = await f.key('card');
  await f.pool.query(`INSERT INTO rate_limit_windows(bucket,client_key,window_start,request_count)
    SELECT 'github-webhook',$1,(floor(extract(epoch FROM now())/60)+i)*60,300 FROM generate_series(0,2) i`, [c.connection.id]);
  const limited = await f.deliver(c, prPayload({ title }));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  assert.equal(await f.count('github_webhook_deliveries'), 0, 'it can be sent again later');
  assert.equal((await f.deliver({ ...c, secret: 'wrong' }, prPayload({ title }))).status, 401);
});
