import { routeAuthFixture } from './support/route-auth-fixture.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { guidesResponseSchema, guideReceiptResponseSchema } from '@flowboard/contracts';
import { runMigrations } from '../src/adapters/migrations.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('guide receipts across migration 0034, browser identities and concurrent retries', async (t) => {
  const f = await lifecycleFixture(t, 33);
  const path = '/me/guides';
  const get = async (actor = 'owner') => {
    const response = await f.request('GET', path, actor);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return guidesResponseSchema.parse(await response.json()).data;
  };
  const put = async (actor = 'owner') => {
    const response = await f.request('PUT', path + '/welcome', actor, { outcome: 'completed' });
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    return guideReceiptResponseSchema.parse(await response.json()).data.available;
  };
  await f.pool.query("UPDATE users SET created_at='2026-12-25 23:59:59+00' WHERE id=$1", [f.actors.owner!.user.id]);
  await f.pool.query("UPDATE users SET created_at='2026-12-26 00:00:00+00' WHERE id=$1", [f.actors.viewer!.user.id]);
  assert.deepEqual(await get(), { available: false, eligible: 'plan-and-link', seen: [] });
  assert.equal(await put(), false);
  assert.equal((await get('viewer')).eligible, 'welcome');
  const { applied } = await runMigrations(f.pool);
  assert.deepEqual(applied.map(m => m.version), ['0034', '0035', '0036', '0037', '0038', '0039', '0040', '0041', '0042', '0043', '0044', '0045', '0046', '0047', '0048']);
  // The harness owns the table. Evaluate each missing grant as the built-in
  // read-only role, without changing cluster roles or shared permissions.
  for (const right of ['SELECT', 'INSERT']) {
    const query = f.pool.query.bind(f.pool);
    const probe = t.mock.method(f.pool, 'query', (sql: string, ...args: unknown[]) => {
      if (typeof sql === 'string' && sql.includes('has_table_privilege')) {
        sql = sql.replace("has_table_privilege(to_regclass('user_guides'), '" + right + "')",
          "has_table_privilege('pg_monitor', to_regclass('user_guides'), '" + right + "')");
      }
      return Reflect.apply(query, f.pool, [sql, ...args]);
    });
    try {
      assert.deepEqual(await get(), { available: false, eligible: 'plan-and-link', seen: [] });
      assert.equal(await put(), false);
    } finally {
      probe.mock.restore();
    }
  }
  assert.deepEqual(await get(), { available: true, eligible: 'plan-and-link', seen: [] });

  for (const [id, body] of [
    ['unknown', { outcome: 'completed' }],
    ['welcome', { outcome: 'invalid' }],
    ['welcome', { outcome: 'completed', userId: f.actors.viewer!.user.id }],
  ] as const) {
    const res = await f.request('PUT', path + '/' + id, 'owner', body);
    assert.equal(res.status, 422);
  }
  const url = 'http://localhost/api/v1/me/guides/welcome';
  const cookie = 'flowboard_session=' + f.actors.owner!.session.id;
  const denied = await f.app.request(url, {
    method: 'PUT', headers: { cookie, origin: 'https://foreign.example', 'content-type': 'application/json' },
    body: JSON.stringify({ outcome: 'completed' }),
  });
  assert.equal(denied.status, 403);
  assert.deepEqual((await get()).seen, []);
  const malformed = await f.app.request(url, {
    method: 'PUT', headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' }, body: '{',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, 'MALFORMED_REQUEST');
  // Simulate deletion between session validation and the guide-specific account read.
  const query = f.pool.query.bind(f.pool);
  const missing = t.mock.method(f.pool, 'query', (sql: unknown, ...args: unknown[]) => {
    if (typeof sql === 'string' && sql.includes('AS newcomer FROM users')) return Promise.resolve({ rows: [] });
    return Reflect.apply(query, f.pool, [sql, ...args]);
  });
  try {
    assert.equal((await f.request('GET', path, 'owner')).status, 401);
  } finally {
    missing.mock.restore();
  }
  // Simulate authentication succeeding just before the account disappears.
  const deleted = t.mock.method(f.pool, 'query', (sql: string, ...args: unknown[]) => {
    if (typeof sql === 'string' && sql.includes('INSERT INTO user_guides')) {
      return Reflect.apply(query, f.pool, [sql, ['00000000-0000-4000-8000-000000000000', 'welcome', 'completed']]);
    }
    return Reflect.apply(query, f.pool, [sql, ...args]);
  });
  try {
    assert.equal((await f.request('PUT', path + '/welcome', 'owner', { outcome: 'completed' })).status, 401);
  } finally {
    deleted.mock.restore();
  }
  const results = await Promise.all(Array.from({ length: 8 }, () => put()));
  assert.deepEqual(results, Array(8).fill(true));
  assert.deepEqual((await get()).seen, ['welcome']);
  assert.deepEqual((await get('viewer')).seen, []);
  assert.equal((await f.request('PUT', path + '/welcome', 'viewer', { outcome: 'skipped' })).status, 200);
  assert.equal((await f.request('PUT', path + '/welcome', 'owner', { outcome: 'dismissed' })).status, 200);
  assert.equal((await f.request('PUT', path + '/plan-and-link', 'viewer', { outcome: 'dismissed' })).status, 200);
  assert.deepEqual((await get('viewer')).seen, ['plan-and-link', 'welcome']);
  assert.deepEqual((await get()).seen, ['welcome']);
  const records = await f.pool.query("SELECT user_id, outcome FROM user_guides WHERE guide_id='welcome' ORDER BY outcome");
  assert.deepEqual(records.rows, [
    { user_id: f.actors.owner!.user.id, outcome: 'completed' },
    { user_id: f.actors.viewer!.user.id, outcome: 'skipped' },
  ]);
});

test('guide reads and writes require a live browser session', async t => {
  const f = await routeAuthFixture(t);
  const credentials: Record<string,string>[] = [
    {}, { cookie: 'flowboard_session=' + f.actors.expired!.session.id },
    { authorization: 'Bearer ' + f.pat.token },
    { authorization: 'Bearer ' + (await f.hosted()).accessToken },
  ];
  for (const headers of credentials) {
    for (const method of ['GET', 'PUT']) {
      const url = 'http://localhost/api/v1/me/guides' + (method === 'PUT' ? '/welcome' : '');
      const response = await f.app.request(url, {
        method, headers: { ...headers, origin: 'http://localhost', 'content-type': 'application/json' },
        body: method === 'PUT' ? JSON.stringify({ outcome: 'completed' }) : null,
      });
      assert.equal(response.status, headers.authorization === "Bearer " + f.pat.token ? 403 : 401, method);
    }
  }
});
