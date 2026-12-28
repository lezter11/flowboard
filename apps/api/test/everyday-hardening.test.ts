import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../src/http/app.ts';
import { processOutboxLease } from '../src/adapters/notifications.ts';
import { getHistoricalPersonDisplay, getHistoricalPersonDisplays } from '../src/adapters/rbac.ts';
import { purgeExpiredRecords } from '../src/services/record-retention.ts';
import { personBucketFor, WINDOW_BUCKETS, type WindowBucket } from '../src/services/rate-limit.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('only writes and heavy reads count against a person', () => {
  assert.equal(personBucketFor('POST', '/api/v1/boards/b/cards'), 'person-write');
  assert.equal(personBucketFor('GET', '/api/v1/projects/p/cards/search'), 'person-read');
  assert.equal(personBucketFor('GET', '/api/v1/cards/c/activity'), 'person-read');
  assert.equal(personBucketFor('GET', '/api/v1/boards/b'), null);
  assert.equal(personBucketFor('POST', '/health/ready'), null);
});

test('everyday limits, cleanup, mail retries and names on PostgreSQL', async (t) => {
  const f = await lifecycleFixture(t);
  const owner = f.actors.owner!; const viewer = f.actors.viewer!;

  await t.test('one person is stopped at the limit, others are not, and a broken counter lets work through', async () => {
    const counts = new Map<string, number>(); let broken = false;
    const counter = { consume: async (bucket: WindowBucket, key: string) => {
      if (broken) throw new Error('counter down');
      const name = bucket + key; const count = (counts.get(name) ?? 0) + 1; counts.set(name, count); return { count, retryAfterSeconds: 9 };
    } };
    const app = createApp(async () => {}, { pool: f.pool, rateLimitBindingsRequired: true, windowCounter: () => counter, rateLimiter: () => ({ limit: async () => ({ success: true }) }) });
    const read = (session: string) => app.request('http://localhost/api/v1/me/tasks?projectId=' + 'prj', { headers: { cookie: 'flowboard_session=' + session, 'cf-connecting-ip': '192.0.2.1' } });
    t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'error', () => {});
    counts.set('person-read' + owner.user.id, WINDOW_BUCKETS['person-read'].limit - 1);
    assert.equal((await read(owner.session.id)).status, 200, 'the last allowed request');
    const refused = await read(owner.session.id);
    assert.equal(refused.status, 429); assert.equal(refused.headers.get('Retry-After'), '9');
    assert.equal((await read(viewer.session.id)).status, 200, 'same address, another person');
    assert.equal(counts.get('person-read' + viewer.user.id), 1, 'counted once per request');
    broken = true;
    assert.equal((await read(owner.session.id)).status, 200);
  });

  await t.test('only expired receipts and sessions are removed', async () => {
    const receipt = (id: string, expires: string) => f.pool.query(`INSERT INTO idempotency_receipts(id,actor_id,scope_type,scope_id,idempotency_key,method_path_hash,body_hash,status_code,response_body,expires_at,created_at)
      VALUES($1,$2,'actor',$2,$1,'m','b',200,'{}',NOW()+$3::interval,NOW())`, [id, owner.user.id, expires]);
    const old = randomUUID(); const live = randomUUID();
    await receipt(old, '-2 days'); await receipt(live, '1 hour');
    await f.pool.query(`INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,NOW()-INTERVAL '2 days')`, [old, owner.user.id]);
    const removed = await purgeExpiredRecords(f.pool);
    assert.ok(removed.receipts >= 1 && removed.sessions >= 1);
    assert.deepEqual((await f.pool.query('SELECT id FROM idempotency_receipts WHERE id = ANY($1)', [[old, live]])).rows, [{ id: live }]);
    assert.equal((await f.pool.query('SELECT 1 FROM sessions WHERE id=$1', [old])).rowCount, 0);
    assert.equal((await f.request('GET', '/session', 'owner')).status, 200, 'people stay signed in');
    assert.deepEqual(await purgeExpiredRecords(f.pool), { receipts: 0, sessions: 0 });
  });

  await t.test('jobs other than email still retry within seconds', async () => {
    const id = randomUUID();
    await f.pool.query(`INSERT INTO outbox(id,workspace_id,project_id,event_type,payload,status,retry_count,next_retry_at,created_at) VALUES($1,$2,$3,'comment.created','{"forceFailure":true}','pending',0,NOW(),NOW())`, [id, 'ws', 'prj']);
    await processOutboxLease(f.pool);
    const wait = async () => Number((await f.pool.query('SELECT extract(epoch FROM next_retry_at-NOW()) AS s FROM outbox WHERE id=$1', [id])).rows[0].s);
    assert.ok(await wait() < 5);
  });

  await t.test('names for many people match the one-by-one answer, and strangers are left out', async () => {
    const ids = Object.values(f.actors).map((actor) => actor!.user.id);
    const many = await getHistoricalPersonDisplays(f.pool, 'prj', [...ids, 'usr_nobody']);
    for (const id of ids) assert.deepEqual(many.get(id) ?? null, await getHistoricalPersonDisplay(f.pool, 'prj', id));
    assert.equal(many.get(owner.user.id)?.scopedRole, 'owner');
    assert.equal(many.get(viewer.user.id)?.assignable, false);
    assert.equal(many.has('usr_nobody'), false);
    let queries = 0; const query = f.pool.query.bind(f.pool);
    const spy = t.mock.method(f.pool, 'query', (...args: unknown[]) => { queries += 1; return Reflect.apply(query, f.pool, args); });
    await getHistoricalPersonDisplays(f.pool, 'prj', ids); spy.mock.restore();
    assert.ok(queries <= 2, `${queries} reads`);
  });

  await t.test('sign out everywhere ends every browser session of that person and nobody else', async () => {
    const second = 'second-device-' + randomUUID();
    await f.pool.query(`INSERT INTO sessions(id,user_id,expires_at,created_at) VALUES($1,$2,NOW()+interval '1 day',NOW())`, [second, owner.user.id]);
    const count = async (id: string) => Number((await f.pool.query('SELECT count(*) AS n FROM sessions WHERE user_id=$1', [id])).rows[0].n);
    const others = await count(viewer.user.id);
    assert.equal((await f.app.request('/api/v1/session/logout-everywhere', { method: 'POST' })).status, 401);
    assert.ok(await count(owner.user.id) >= 2);
    const done = await f.request('POST', '/session/logout-everywhere', 'owner');
    assert.equal(done.status, 204);
    assert.match(done.headers.get('set-cookie') ?? '', /flowboard_session=;/);
    assert.equal(await count(owner.user.id), 0);
    assert.equal(await count(viewer.user.id), others);
    assert.equal((await f.request('GET', '/session', 'owner')).status, 401);
  });
});

import { fixedWindow } from './support/fixed-window.ts';


test('500 distinct sessions from one IP can open the app, read tasks and save independently', async t => {
  const { pool } = await lifecycleFixture(t);
  const app = createApp(undefined, { pool, ...fixedWindow(), rateLimitBindingsRequired: true });
  const users: { id: string; cookie: string }[] = [];
  const shared = { 'cf-connecting-ip': '192.0.2.50', origin: 'http://localhost', 'content-type': 'application/json' };
  for (let i = 0; i < 500; i++) {
    const start = await app.request('http://localhost/api/v1/auth/google/start', { headers: shared },
      { GOOGLE_CLIENT_ID: 'office-test.example' });
    assert.equal(start.status, 302);
    // Issue the session locally without contacting an external identity provider.
    const login = await app.request('http://localhost/api/v1/session/dev-login', {
      method: 'POST', headers: shared,
      body: JSON.stringify({ email: `office-${i}@flowboard.example`, displayName: 'Office Member' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    users.push({ cookie, id: ((await login.json()) as any).data.actor.id });
  }
  assert.equal(new Set(users.map(u => u.id)).size, 500);
  await pool.query(`INSERT INTO project_memberships
    (id,project_id,workspace_id,user_id,role,status,created_at,updated_at)
    SELECT 'office_'||id,'prj','ws',id,'member','active',now(),now() FROM users WHERE id=ANY($1)`,
    [users.map(u => u.id)]);
  function request(index: number, path: string, method = 'GET') {
    return app.request('http://localhost/api/v1/' + path, {
      method,
      headers: { ...shared, cookie: users[index]!.cookie },
      ...(method === 'PATCH' ? { body: JSON.stringify({ displayName: 'Office Member ' + index }) } : {}),
    });
  }
  const save = (index: number) => request(index, 'session/profile', 'PATCH');
  for (let i = 0; i < users.length; i++) {
    const session = await request(i, 'session');
    assert.equal(session.status, 200);
    assert.equal(((await session.json()) as any).data.actor.id, users[i]!.id);
    assert.equal((await request(i, 'me/tasks?projectId=prj')).status, 200);
    assert.equal((await save(i)).status, 200);
  }
  for (let n = 1; n < WINDOW_BUCKETS['person-write'].limit; n++) assert.equal((await save(0)).status, 200);
  assert.equal((await save(0)).status, 429);
  assert.equal((await save(1)).status, 200);
});
