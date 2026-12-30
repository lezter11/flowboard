import { LiveHub } from '../src/runtime/live-hub.ts';
import { liveAccess } from '../src/adapters/changes.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import { LIVE_CHANGED, LIVE_CLOSE_ACCESS, LIVE_CLOSE_TABS, LIVE_HEADER, LIVE_PING, LIVE_PONG, LIVE_TAB_HEADER } from '@flowboard/contracts';
import { createApp } from '../src/http/app.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { importTestDatabaseUrl } from './support/import-database.ts';
import { collectChanges, changed, decision, liveCheckpoint, liveCommitted, type LiveScope, type LiveBindings } from '../src/services/live.ts';

const origin = 'https://localhost';
const tab = '1234567890123456';
const url = origin + '/api/v1/live?boards=brd,unknown&tab=' + tab;

test('live handshake checks the browser before contacting the binding', async t => {
  const f = await lifecycleFixture(t);
  const calls: Array<{ boards: string[]; projects: string[]; session: string }> = [];
  const env = { APP_ORIGIN: origin, LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request: Request) { calls.push(JSON.parse(decodeURIComponent(request.headers.get('X-Viewer')!))); return new Response(null, { status: 202 }); },
  }) } };
  const cookie = 'flowboard_session=' + f.actors.manager!.session.id;
  const headers = { cookie, origin, upgrade: 'websocket' };
  const get = (h: Record<string, string>, bindings = env) => f.app.request(url, { headers: h }, bindings);
  for (const path of ['session', 'changes']) {
    const flag = async (value: string) => (await f.app.request(origin + '/api/v1/' + path, { headers: { cookie } }, { ...env, LIVE_UPDATES: value })).headers.get(LIVE_HEADER);
    assert.deepEqual([await flag('on'), await flag('off')], ['on', null], path);
  }
  assert.equal((await get(headers, { ...env, LIVE_UPDATES: 'off' })).status, 404);
  assert.equal((await f.app.request(url, { headers })).status, 404);
  assert.equal((await f.app.request(url.replace(tab, 'short'), { headers }, env)).status, 422);
  assert.equal((await get({ ...headers, authorization: 'Basic test' })).status, 403);
  assert.equal((await get({ cookie, origin })).status, 426);
  assert.equal((await get({ ...headers, origin: 'https://other.invalid' })).status, 403);
  assert.equal((await get({ cookie, upgrade: 'websocket' })).status, 403);
  assert.equal((await get({ ...headers, authorization: 'Bearer rejected' })).status, 403);
  assert.equal((await get({ ...headers, cookie: '' })).status, 401);
  assert.equal((await get({ ...headers, cookie: 'session=not-a-session' })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await get(headers)).status, 202);
  assert.equal(calls[0]!.session, createHash('sha256').update(f.actors.manager!.session.id).digest('hex'));
  assert.deepEqual(calls[0]!.boards, ['brd']);
  assert.deepEqual(calls[0]!.projects, ['prj']);
  assert.ok(!JSON.stringify(calls).includes(f.actors.manager!.session.id));
  assert.equal((await get({ ...headers, cookie: 'flowboard_session=' + f.actors.outsider!.session.id })).status, 202);
  assert.deepEqual(calls[1]!.boards, []);
  assert.deepEqual(calls[1]!.projects, []);
  await f.pool.query(`INSERT INTO projects(id,workspace_id,name,created_at,updated_at)
    SELECT repeat('x',100)||i, 'ws','Extra '||i,now(),now() FROM generate_series(1,90) i`);
  assert.equal((await get({ ...headers, cookie: 'flowboard_session=' + f.actors.owner!.session.id })).status, 413);
  await f.pool.query("UPDATE users SET suspended_at=now() WHERE id=$1", [f.actors.manager!.user.id]);
  assert.equal((await get(headers)).status, 401);
  await f.pool.query("UPDATE users SET suspended_at=null WHERE id=$1", [f.actors.manager!.user.id]);
  await f.pool.query("UPDATE sessions SET expires_at=now()-interval '1 minute'");
  assert.equal((await get(headers)).status, 401);
  assert.equal(calls.length, 2);
});

test('access changes take precedence over tab suppression and logout is per session', () => {
  const viewer = { user: 'u', session: 'one', boards: ['b'], projects: ['p'], tab, opened: 0, expires: 100 };
  const scope: LiveScope = { boards: ['b'], projects: [], users: [], sessions: ['two'], notifySessions: [], tab };
  assert.equal(decision(viewer, scope, 99), undefined);
  // An expired tab hears nothing. It is closed by its own next check, or when a message does concern it.
  assert.equal(decision(viewer, scope, 100), undefined);
  assert.equal(decision(viewer, { ...scope, notifySessions: ['one'] }, 100), LIVE_CLOSE_ACCESS);
  assert.equal(decision({ ...viewer, session: 'two' }, scope, 99), LIVE_CLOSE_ACCESS);
  assert.equal(decision(viewer, { ...scope, users: ['u'] }, 99), LIVE_CLOSE_ACCESS);
  assert.equal(decision({ ...viewer, tab: 'other', boards: [] }, scope, 99), undefined);
});

test('a broken socket cannot block another reader and the global cap refuses an upgrade', async t => {
  const viewer = { user: 'u', session: 's', boards: ['brd'], projects: [], tab, opened: 0, expires: Date.now() + 10000 };
  const received: Array<number | string> = [];
  const healthy = { deserializeAttachment: () => viewer, send: (value: string) => received.push(value), close: (code: number) => received.push(code) };
  const broken = { ...healthy, send: () => { throw Error('gone'); } };
  const expired = { ...healthy, deserializeAttachment: () => ({ ...viewer, expires: 0 }) };
  const sockets = [broken, expired, healthy];
  const tags: Array<string | undefined> = [];
  const state = { getWebSockets: (tag?: string) => { tags.push(tag); return tag === undefined || tag === 's:s' ? sockets : []; }, setWebSocketAutoResponse() {}, acceptWebSocket() { assert.fail(); } };
  const key = 'WebSocketRequestResponsePair';
  Object.defineProperty(globalThis, key, { value: class {}, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, key); });
  const hub = new LiveHub(state as unknown as ConstructorParameters<typeof LiveHub>[0]);
  const response = await hub.fetch(new Request('https://hub/publish', {
    method: 'POST', body: JSON.stringify({ boards: ['brd'], readers: { brd: ['s'] }, projects: [], users: [],
      sessions: [], notifySessions: [] }),
  }));
  assert.equal(response.status, 204);
  assert.deepEqual(received, [1011, LIVE_CLOSE_ACCESS, LIVE_CHANGED]);
  assert.deepEqual(tags, ['s:s'], 'only the people concerned are looked up');
  sockets.length = 5000;
  assert.equal((await hub.fetch(new Request('https://hub/connect', {
    headers: { 'X-Viewer': encodeURIComponent(JSON.stringify(viewer)) },
  }))).status, 503);
});

test('failed writes, rollback and disabled delivery stay silent', async () => {
  let calls = 0;
  const env = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch() { calls++; return new Response(null, { status: 204 }); },
  }) } };
  await assert.rejects(collectChanges(env, undefined, async () => { changed('boards', 'b'); throw Error('rollback'); }));
  await collectChanges(env, undefined, async () => { changed('users', 'u'); return new Response(null, { status: 409 }); });
  await collectChanges({ ...env, LIVE_UPDATES: 'true' }, undefined, async () => changed('boards', 'b'));
  assert.equal(calls, 0);
});

test('a mixed scheduled batch delivers only the earlier committed changes', async () => {
  const scopes: LiveScope[] = [];
  const env: LiveBindings = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request) {
      scopes.push(await request.json() as LiveScope);
      return new Response(null, { status: 204 });
    },
  }) } };
  await assert.rejects(collectChanges(env, undefined, async () => {
    changed('users', 'committed');
    liveCommitted();
    const discard = liveCheckpoint();
    changed('users', 'aborted');
    discard();
    throw Error('second item failed');
  }));
  assert.equal(scopes.length, 1);
  assert.deepEqual(scopes[0]!.users, ['committed']);
});

test('reconnecting or missing a revocation cannot reveal an old mention or a later private edit', async t => {
  const f = await lifecycleFixture(t);
  const manager = f.actors.manager!;
  const before = await liveAccess(f.pool, manager.session.id, ['brd']);
  assert.ok(before);
  const comment = await f.post();
  const revision = (await f.pool.query("SELECT access_revision FROM boards WHERE id='brd'")).rows[0].access_revision;
  const remove = await f.request('DELETE', '/boards/brd/grants/' + manager.user.id, 'owner', {
    expectedAccessRevision: String(revision),
  });
  assert.equal(remove.status, 200);
  const after = await liveAccess(f.pool, manager.session.id, ['brd']);
  assert.ok(after);
  assert.deepEqual(after.boards, []);
  const scopes: LiveScope[] = [];
  const env = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request: Request) {
      scopes.push(await request.json() as LiveScope);
      return new Response(null, { status: 204 });
    },
  }) } };
  const edit = await collectChanges(env, undefined, async () =>
    f.request('PATCH', '/comments/' + comment.id, 'member', {
      body: 'Private update', mentions: [], expectedVersion: comment.version,
    }));
  assert.equal(edit.status, 200, await edit.text());
  assert.equal(scopes.length, 1);
  const scope = scopes[0]!;
  assert.deepEqual(scope.boards, ['brd']);
  assert.ok(!scope.notifySessions.includes(before.session));
  for (const viewer of [before, after]) {
    assert.equal(decision({ ...viewer, tab, opened: 0 }, scope, Date.now()), undefined);
  }
  const failure = await collectChanges(env, undefined, async () =>
    f.request('PATCH', '/comments/' + comment.id, 'member', {
      body: 'Stale edit', mentions: [], expectedVersion: comment.version,
    }));
  assert.equal(failure.status, 409);
  assert.equal(scopes.length, 1);
});

test('a removed member and a logged-out browser miss subsequent project hints even when the close was lost', async t => {
  const f = await lifecycleFixture(t);
  const owner = await liveAccess(f.pool, f.actors.owner!.session.id, ['brd']);
  const removed = await liveAccess(f.pool, f.actors.manager!.session.id, ['brd']);
  const signedOut = await liveAccess(f.pool, f.actors.member!.session.id, ['brd']);
  assert.ok(owner && removed && signedOut);
  assert.equal((await f.request('DELETE', '/projects/prj/members/' + removed.user)).status, 200);
  assert.equal((await f.request('POST', '/session/logout', 'member')).status, 204);
  const recorded: LiveScope[] = [];
  const env: LiveBindings = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request) {
      recorded.push(await request.json() as LiveScope);
      return new Response(null, { status: 204 });
    },
  }) } };
  const response = await collectChanges(env, undefined, async () =>
    f.request('PATCH', '/projects/prj', 'owner', { name: 'Private project', expectedVersion: 1 }));
  assert.equal(response.status, 200, await response.text());
  assert.equal(recorded.length, 1);
  const action = (viewer: typeof owner) => decision({ ...viewer, tab, opened: 0 }, recorded.at(-1)!, Date.now());
  assert.equal(action(owner), LIVE_CHANGED);
  assert.equal(action(removed), undefined);
  assert.equal(action(signedOut), undefined);
  const version = Number((await f.pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version);
  const rename = await collectChanges(env, undefined, async () =>
    f.request('PATCH', '/boards/brd', 'owner', { name: 'Private board', expectedVersion: version }));
  assert.equal(rename.status, 200, await rename.text());
  assert.equal(recorded.length, 2);
  assert.equal(action(owner), LIVE_CHANGED);
  assert.equal(action(removed), undefined);
  assert.equal(action(signedOut), undefined);
  const assigned = await collectChanges(env, undefined, async () =>
    f.request('PATCH', '/cards/card', 'owner', { assigneeIds: [signedOut.user], expectedVersion: 1 }));
  assert.equal(assigned.status, 200, await assigned.text());
  assert.equal(recorded.length, 3);
  assert.equal(action(owner), LIVE_CHANGED);
  assert.equal(action(removed), undefined);
  assert.equal(action(signedOut), undefined);
});

test('logout and logout everywhere publish the stored digest or the person after commit', async t => {
  const f = await lifecycleFixture(t);
  const person = f.actors.manager!;
  const digest = createHash('sha256').update(person.session.id).digest('hex');
  const scopes: LiveScope[] = [];
  const env: LiveBindings = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request) {
      const scope = await request.json() as LiveScope;
      const rows = await f.pool.query('SELECT id FROM sessions WHERE id=$1', [digest]);
      assert.equal(rows.rowCount, 0);
      scopes.push(scope);
      return new Response(null, { status: 204 });
    },
  }) } };
  const logout = (path: string, actor: string) => collectChanges(env, undefined, async () =>
    f.request('POST', '/session/' + path, actor));
  assert.equal((await logout('logout', 'manager')).status, 204);
  assert.deepEqual(scopes[0]?.sessions, [digest]);
  assert.deepEqual(scopes[0]?.users, []);
  assert.equal((await logout('logout-everywhere', 'member')).status, 204);
  assert.deepEqual(scopes[1]?.users, [f.actors.member!.user.id]);
  assert.equal(scopes.length, 2);
});

test('a failed delivery is retried once in the background and does not change the response', async () => {
  const work: Promise<void>[] = [];
  let attempts = 0;
  const env = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch() {
      if (++attempts === 1) throw new Error('temporary error');
      return new Response(null, { status: 204 });
    },
  }) } };
  const response = await collectChanges(env, undefined, async () => {
    changed('boards', 'brd');
    changed('users', 'actor');
    return new Response(null, { status: 201 });
  }, { waitUntil: job => work.push(job) });
  assert.equal(response.status, 201);
  assert.equal(work.length, 1);
  await Promise.all(work);
  assert.equal(attempts, 2);
});

test('built Pages Functions → API service binding → sleeping hub', { timeout: 60000 }, async t => {
  const f = await lifecycleFixture(t);
  const dir = await mkdtemp(join(tmpdir(), 'flowboard-live-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const local = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const uri = new URL(importTestDatabaseUrl());
  uri.searchParams.set('options', '-c search_path=' + f.schema);
  const pages = join(dir, 'pages');
  execFileSync(process.execPath, [local('../../../node_modules/wrangler/bin/wrangler.js'), 'pages', 'functions', 'build',
    local('../../web/functions'), '--outdir=' + pages], { cwd: dir, env: { ...process.env, WRANGLER_LOG_PATH: join(dir, 'build.log') } });
  const config = async (name: string, main: string, settings: object) => {
    const configPath = join(dir, name + '.json');
    await writeFile(configPath, JSON.stringify({ name, main, compatibility_date: '2026-10-19',
      compatibility_flags: ['nodejs_compat'], ...settings }));
    return { configPath };
  };
  const harness = createTestHarness({ workers: [
    await config('live-pages', join(pages, 'index.js'), { services: [{ binding: 'API', service: 'live-api' }] }),
    await config('live-api', local('../src/runtime/worker.ts'), {
      vars: { DATABASE_URL: uri.href, APP_ORIGIN: origin, CORS_ORIGIN: origin, LIVE_UPDATES: 'on' },
      ratelimits: [{ name: 'FB_RL_WRITES', namespace_id: '1002', simple: { limit: 6000, period: 60 } }],
      durable_objects: { bindings: [{ name: 'LIVE_HUB', class_name: 'LiveHub' }] },
      exports: { LiveHub: { type: 'durable-object', storage: 'sqlite' } },
    }),
  ] });
  t.after(() => harness.close());
  await harness.listen();
  const pagesWorker = harness.getWorker('live-pages');
  const cookie = (actor: string) => 'flowboard_session=' + f.actors[actor]!.session.id;
  const connect = async (actor: string, id: string) => {
    const response = await pagesWorker.fetch(url.replace(tab, id), {
      headers: { origin, cookie: cookie(actor), upgrade: 'websocket' },
    });
    if (response.status === 101) assert.match(response.headers.get('x-request-id')!, /^[0-9a-f-]{36}$/);
    assert.equal(response.status, 101, response.status === 101 ? '' : response.headers.get('content-type') + ' ' + await response.text());
    const socket = (response as unknown as { webSocket: WebSocket & { accept(): void } }).webSocket;
    socket.accept();
    return socket;
  };
  const manager = await connect('manager', tab);
  const outsider = await connect('outsider', tab + 'b');
  const privateHints: string[] = [];
  outsider.addEventListener('message', e => privateHints.push(e.data));
  const owner = await connect('owner', tab + 'a');
  const messages: string[] = [];
  owner.addEventListener('message', e => messages.push(e.data));
  const write = async (path: string, method: string, body: object) => {
    const response = await pagesWorker.fetch(origin + '/api/v1' + path, {
      method, headers: { cookie: cookie('owner'), origin, 'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(), [LIVE_TAB_HEADER]: tab + 'a' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.text());
  };
  const next = async (type: string) => (await once(manager, type, { signal: AbortSignal.timeout(5000) }))[0];
  const pong = next('message');
  manager.send(LIVE_PING);
  assert.equal((await pong).data, LIVE_PONG);
  const hint = next('message');
  await write('/cards/card', 'PATCH', { title: 'Updated', expectedVersion: 1 });
  assert.equal((await hint).data, LIVE_CHANGED);
  const closed = next('close');
  const revision = (await f.pool.query("SELECT access_revision FROM boards WHERE id='brd'")).rows[0].access_revision;
  await write('/boards/brd/grants/' + f.actors.manager!.user.id, 'DELETE', { expectedAccessRevision: String(revision) });
  assert.equal((await closed).code, LIVE_CLOSE_ACCESS);
  assert.deepEqual(messages, []);
  assert.deepEqual(privateHints, []);
  // The twenty-first tab replaces the oldest one for that person only.
  // Drive each side of the local service binding so its close frame is drained.
  const active = once(outsider, 'message', { signal: AbortSignal.timeout(5000) });
  outsider.send(LIVE_PING);
  assert.equal((await active)[0].data, LIVE_PONG);
  const oldestClosed = once(outsider, 'close', { signal: AbortSignal.timeout(5000) });
  const extras = [];
  for (let i = 0; i < 20; i++) extras.push(await connect('outsider', tab + '-' + i));
  const barrier = once(extras[0]!, 'message', { signal: AbortSignal.timeout(5000) });
  extras[0]!.send(LIVE_PING);
  assert.equal((await barrier)[0].data, LIVE_PONG);
  outsider.send(LIVE_PING);
  assert.equal((await oldestClosed)[0].code, LIVE_CLOSE_TABS);
  for (const socket of extras) socket.close(1000);
  owner.close(1000);
});

test('a save that finishes after its timed-out answer still tells people', async () => {
  const scopes: LiveScope[] = [];
  const waits: Promise<unknown>[] = [];
  const env: LiveBindings = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request) { scopes.push(await request.json() as LiveScope); return new Response(null, { status: 204 }); },
  }) } };
  const pending: Promise<void>[] = [];
  let commit = () => {};
  const answer = await collectChanges(env, undefined, async () => {
    pending.push(new Promise<void>(resolve => { commit = resolve; }).then(() => changed('users', 'late')));
    return new Response(null, { status: 504 });
  }, { waitUntil: work => { waits.push(work); } }, pending);
  assert.equal(answer.status, 504);
  assert.equal(scopes.length, 0);
  commit();
  await Promise.all(waits);
  assert.deepEqual(scopes.map(scope => scope.users), [['late']]);
});

test('access removed while the connection opens discards that connection', async t => {
  const f = await lifecycleFixture(t);
  const socket = { accepted: 0, codes: [] as number[], accept() { this.accepted++; }, close(code: number) { this.codes.push(code); } };
  const env = { APP_ORIGIN: origin, LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch() {
      await f.pool.query('DELETE FROM board_grants WHERE user_id=$1', [f.actors.manager!.user.id]);
      return { status: 101, webSocket: socket } as unknown as Response;
    },
  }) } };
  const response = await f.app.request(url, { headers: { origin, upgrade: 'websocket', cookie: 'flowboard_session=' + f.actors.manager!.session.id } }, env);
  assert.equal(response.status, 403);
  assert.deepEqual([socket.accepted, socket.codes], [1, [1008]]);
});

test('connecting is limited per sign-in before the database, and refusals carry a reference', async t => {
  const f = await lifecycleFixture(t);
  const keys: string[] = [];
  const env = { APP_ORIGIN: origin, LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({ async fetch() { return assert.fail(); } }) },
    FB_RL_LIVE: { async limit({ key }: { key: string }) { keys.push(key); return { success: false }; } } };
  const id = f.actors.manager!.session.id;
  const response = await f.app.request(url, { headers: { origin, upgrade: 'websocket', cookie: 'flowboard_session=' + id, 'x-request-id': 'reference-1' } }, env);
  assert.equal(response.status, 429);
  assert.deepEqual(['retry-after', 'cache-control', 'x-request-id'].map(name => response.headers.get(name)), ['60', 'no-store', 'reference-1']);
  assert.deepEqual(keys, [createHash('sha256').update(id).digest('hex')]);
});

test('deleting a sample project reconnects its owner and members', async t => {
  const f = await lifecycleFixture(t);
  const made = await f.request('POST', '/projects', 'owner', { name: 'Sample', isSample: true });
  assert.equal(made.status, 201, await made.clone().text());
  const { id, workspaceId } = (await made.json() as { data: { id: string; workspaceId: string } }).data;
  await f.pool.query(`INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,version,created_at,updated_at)
    VALUES('sample-member',$1,$2,$3,'member','active',1,now(),now())`, [id, workspaceId, f.actors.manager!.user.id]);
  const scopes: LiveScope[] = [];
  const env: LiveBindings = { LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    async fetch(request) { scopes.push(await request.json() as LiveScope); return new Response(null, { status: 204 }); },
  }) } };
  const response = await collectChanges(env, undefined, async () => f.request('DELETE', '/projects/' + id, 'owner', { name: 'Sample' }));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(scopes.length, 1);
  assert.ok(scopes[0]!.users.includes(f.actors.owner!.user.id) && scopes[0]!.users.includes(f.actors.manager!.user.id));
  assert.ok(!scopes[0]!.users.includes(f.actors.outsider!.user.id));
});

test('connection limits stop a caller who changes the cookie each time, and a broken limiter is logged', async t => {
  const f = await lifecycleFixture(t);
  const logged = t.mock.method(console, 'error', () => {});
  let connects = 0;
  const hub = { getByName: () => ({ async fetch() { connects++; return new Response(null, { status: 202 }); } }) };
  const env = { APP_ORIGIN: origin, LIVE_UPDATES: 'on', LIVE_HUB: hub, FB_RL_LIVE: { async limit() { throw Error('down'); } } };
  const headers = (cookie: string) => ({ origin, upgrade: 'websocket', cookie: 'flowboard_session=' + cookie, 'cf-connecting-ip': '203.0.113.9' });
  assert.equal((await f.app.request(url, { headers: headers(f.actors.manager!.session.id) }, env)).status, 202);
  assert.match(String(logged.mock.calls.at(-1)!.arguments[0]), /rate_limit_error.*FB_RL_LIVE/);
  assert.equal(connects, 1);

  const seen: string[] = [];
  const flooded = createApp(undefined, { pool: f.pool, rateLimiter: (_c, binding) => ({ async limit(key) { seen.push(binding + ' ' + key); return { success: false }; } }) });
  const queries = t.mock.method(f.pool, 'query');
  for (const cookie of ['random-1', 'random-2']) assert.equal((await flooded.request(url, { headers: headers(cookie) }, env)).status, 429);
  assert.equal(queries.mock.callCount(), 0, 'refused before the database');
  assert.equal(new Set(seen).size, 1, 'counted by address, not by cookie');
  assert.match(seen[0]!, /^FB_RL_WRITES /);
});

test('a stalled connection is answered in time and closed if it arrives later', async t => {
  const f = await lifecycleFixture(t);
  t.mock.method(console, 'error', () => {});
  const socket = { codes: [] as number[], accept() {}, close(code: number) { this.codes.push(code); } };
  let arrive = (_response: Response) => {}, asked = () => {};
  const reached = new Promise<void>(resolve => { asked = resolve; });
  const env = { APP_ORIGIN: origin, LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
    fetch: () => new Promise<Response>(resolve => { arrive = resolve; asked(); }),
  }) } };
  const original = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms?: number) => original(run, ms === 10_000 ? 300 : ms));
  const pending = f.app.request(url, { headers: { origin, upgrade: 'websocket', cookie: 'flowboard_session=' + f.actors.manager!.session.id } }, env);
  await reached;
  assert.equal((await pending).status, 504);
  arrive({ status: 101, webSocket: socket } as unknown as Response);
  for (let i = 0; i < 100 && !socket.codes.length; i++) await new Promise(resolve => original(resolve, 10));
  assert.deepEqual(socket.codes, [1008]);
});

test('a broken socket cannot stop the twenty-first tab from connecting', async t => {
  const pair = 'WebSocketRequestResponsePair', sockets = 'WebSocketPair';
  Object.defineProperty(globalThis, pair, { value: class {}, configurable: true });
  Object.defineProperty(globalThis, sockets, { value: class { 0 = {}; 1 = { serializeAttachment() {} }; *[Symbol.iterator]() { yield this[0]; yield this[1]; } }, configurable: true });
  t.after(() => { Reflect.deleteProperty(globalThis, pair); Reflect.deleteProperty(globalThis, sockets); });
  const viewer = { user: 'u', session: 's', boards: [], projects: [], tab, opened: 5, expires: Date.now() + 10_000 };
  const closed: string[] = [];
  const open = (name: string, opened: number) => ({ deserializeAttachment: () => ({ ...viewer, opened }), close: () => { closed.push(name); } });
  const broken = { deserializeAttachment() { throw Error('gone'); }, close() { closed.push('broken'); throw Error('gone'); } };
  const mine = [...Array.from({ length: 19 }, (_, i) => open('tab ' + i, i + 1)), broken];
  const accepted: string[][] = [];
  const hub = new LiveHub({ getWebSockets: (tag?: string) => tag === undefined || tag === 'u:u' ? mine : [], setWebSocketAutoResponse() {},
    acceptWebSocket: (_socket: unknown, tags: string[]) => { accepted.push(tags); } } as unknown as ConstructorParameters<typeof LiveHub>[0]);
  // Node cannot build a 101 answer; everything before it is what this checks.
  await assert.rejects(hub.fetch(new Request('https://hub/connect', { headers: { 'X-Viewer': encodeURIComponent(JSON.stringify(viewer)) } })), RangeError);
  assert.deepEqual(closed, ['broken']);
  assert.deepEqual(accepted, [['u:u', 's:s']]);
});
