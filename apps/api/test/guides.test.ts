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
  assert.deepEqual(applied.map(m => m.version), ['0034']);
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
  // Reproduce a refused PostgreSQL connection without stopping a shared server.
  const unavailable = t.mock.method(f.pool, 'query', () => {
    throw Object.assign(new Error('database system is in recovery mode'), { code: '57P03' });
  });
  try {
    const refused = await f.request('PUT', path + '/welcome', 'owner', { outcome: 'completed' });
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get('Retry-After'), '1');
    const payload = await refused.json();
    assert.equal(payload.error.code, 'SERVICE_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(payload), /57P03|recovery mode/);
  } finally {
    unavailable.mock.restore();
  }
  assert.deepEqual((await get()).seen, []);
  for (let round = 0; round < 100; round++) {
    await f.pool.query('DELETE FROM user_guides WHERE user_id=$1', [f.actors.owner!.user.id]);
    const results = await Promise.all(Array.from({ length: 8 }, () => put()));
    assert.deepEqual(results, Array(8).fill(true));
    assert.deepEqual((await get()).seen, ['welcome']);
  }
  assert.deepEqual((await get('viewer')).seen, []);
  assert.equal((await f.request('PUT', path + '/welcome', 'viewer', { outcome: 'skipped' })).status, 200);
  assert.equal((await f.request('PUT', path + '/welcome', 'owner', { outcome: 'dismissed' })).status, 200);
  const records = await f.pool.query('SELECT user_id, outcome FROM user_guides ORDER BY outcome');
  assert.deepEqual(records.rows, [
    { user_id: f.actors.owner!.user.id, outcome: 'completed' },
    { user_id: f.actors.viewer!.user.id, outcome: 'skipped' },
  ]);
});
