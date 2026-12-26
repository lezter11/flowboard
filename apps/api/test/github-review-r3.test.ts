import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createApp } from '../src/http/app.ts';
import { isOldNews } from '../src/adapters/github.ts';
import { MemoryStorageDriver } from '../src/adapters/storage.ts';
import { SharpImageVerifier } from '../src/services/image-verifier-node.ts';
import { cardNumbersIn, readPullRequestEvent, startOf } from '../src/services/github-webhook.ts';
import { softBindingsFor, softKeyFor } from '../src/services/rate-limit.ts';
import { githubFixture, prPayload, TEST_ORIGIN } from './support/github-fixture.ts';
import { imageFixture } from './support/image-fixtures.ts';

// Regression tests for the findings in independent review R3 (26 December 2026).

type Fixture = Awaited<ReturnType<typeof githubFixture>>;
interface Pause { match: RegExp; reached: () => void; go: Promise<void> }
const pauses = new WeakMap<object, { next: Pause | null }>();
/** Holds the next transaction that is about to run a matching statement, at exactly that point. */
function pauseBefore(f: Fixture, match: RegExp) {
  let reached!: () => void, release!: () => void;
  const atPoint = new Promise<void>((r) => { reached = r; }), go = new Promise<void>((r) => { release = r; });
  let slot = pauses.get(f.pool);
  if (!slot) {
    const own = slot = { next: null as Pause | null };
    pauses.set(f.pool, own);
    const connect = f.pool.connect.bind(f.pool) as any, wrapped = new WeakSet<object>();
    (f.pool as any).connect = (...callback: any[]) => callback.length ? connect(...callback) : connect().then((client: any) => {
      if (wrapped.has(client)) return client;
      wrapped.add(client);
      const query = client.query.bind(client);
      client.query = (...args: any[]) => {
        const text = typeof args[0] === 'string' ? args[0] : args[0]?.text ?? '', pause = own.next;
        if (!pause || !pause.match.test(text)) return query(...args);
        own.next = null; pause.reached();
        return pause.go.then(() => query(...args));
      };
      return client;
    });
  }
  slot.next = { match, reached, go };
  return { atPoint, release };
}
async function someoneWaits(f: Fixture) {
  for (let i = 0; i < 100; i++) {
    if ((await f.pool.query("SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'", [f.schema])).rowCount) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}
const versions = async (f: Fixture) => (await f.pool.query<{ card: number; board: number }>(
  "SELECT c.version AS card, b.structure_version AS board FROM cards c JOIN boards b ON b.id=c.board_id WHERE c.id='card'")).rows[0]!;
const status = async (response: Response) => [response.status, response.ok ? '' : await response.text()];

test('M1: restoring a card and a delivery for it, at the same moment, both succeed', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), key = await f.key('card');
  const before = await versions(f);
  assert.equal((await f.request('POST', '/cards/card/delete', 'manager', { expectedVersion: before.card, expectedBoardVersion: before.board })).status, 200);
  const now = await versions(f);
  // The delivery shares the project row and is about to ask for the board.
  const pause = pauseBefore(f, /SELECT id FROM boards WHERE id = ANY/);
  const delivery = f.deliver(c, prPayload({ branch: key }));
  await pause.atPoint;
  const restore = f.request('POST', '/cards/card/restore', 'manager', { expectedVersion: now.card, expectedBoardVersion: now.board });
  const first = await Promise.race([Promise.resolve(restore).then(() => 'restored'), someoneWaits(f).then((waits) => waits ? 'waits' : 'idle')]);
  assert.equal(first, 'restored', 'restore needs nothing the delivery holds');
  pause.release();
  assert.deepEqual(await status(await restore), [200, '']);
  assert.equal(await f.result(await delivery), 'processed');
  assert.equal((await f.pulls('card')).length, 1);
});

test('M1: finalizing an image and a delivery for the same card both succeed, in either order', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), key = await f.key('card');
  const png = imageFixture('png').bytes, sha256 = crypto.createHash('sha256').update(png).digest('hex');
  const app = createApp(async () => {}, {
    pool: f.pool, storage: new MemoryStorageDriver(), imageVerifier: new SharpImageVerifier(),
    rateLimiter: () => ({ limit: async () => ({ success: true }) }), windowCounter: () => ({ consume: async () => ({ count: 1, retryAfterSeconds: 60 }) }),
  });
  const send = (method: string, path: string, type: string, body: BodyInit) => app.request(`http://localhost/api/v1${path}`, {
    method, body, headers: { cookie: `flowboard_session=${f.actors.member!.session.id}`, origin: 'http://localhost', 'content-type': type, 'idempotency-key': crypto.randomUUID() } });
  for (const [number, point] of [[1, /SELECT id FROM boards WHERE id = ANY/], [2, /SELECT id FROM cards WHERE id = ANY/], [3, /UPDATE card_image_uploads\s+SET state = 'finalized'/]] as const) {
    const upload = (await (await send('POST', '/cards/card/image-uploads', 'application/json', JSON.stringify({ filename: `${number}.png`, byteLength: png.length, contentType: 'image/png', sha256 }))).json() as any).data;
    assert.equal((await send('PUT', `/image-uploads/${upload.id}/content`, 'image/png', new Uint8Array(png).buffer)).status, 200);
    const pause = pauseBefore(f, point);
    const finalize = () => send('POST', `/image-uploads/${upload.id}/finalize`, 'application/json', '{}'), deliver = () => f.deliver(c, prPayload({ branch: key, number }));
    const first = number === 3 ? finalize() : deliver();
    await pause.atPoint;
    const second = number === 3 ? deliver() : finalize();
    await Promise.race([second, someoneWaits(f)]);
    pause.release();
    for (const response of await Promise.all([first, second])) assert.deepEqual(await status(response), [200, ''], `case ${number}`);
  }
  assert.equal((await f.pulls('card')).length, 3);
});

test('M1: a real deadlock and a busy board are tried again, a few times only', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), key = await f.key('card');
  // Someone who takes the card first and the board second: PostgreSQL has to end one of the two.
  const other = await f.pool.connect();
  try {
    await other.query('BEGIN');
    await other.query("SET LOCAL deadlock_timeout='10s'");
    await other.query("SELECT id FROM cards WHERE id='card' FOR UPDATE");
    const delivery = f.deliver(c, prPayload({ branch: key }));
    assert.equal(await someoneWaits(f), true);
    await other.query("UPDATE boards SET snapshot_version=snapshot_version+1 WHERE id='brd'");
    await other.query('COMMIT');
    assert.equal(await f.result(await delivery), 'processed', 'the delivery lost once and then went through');
  } finally { other.release(); }

  const holder = await f.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query("SELECT id FROM boards WHERE id='brd' FOR UPDATE");
    const delivery = f.deliver(c, prPayload({ branch: key, number: 2 }));
    await new Promise((r) => setTimeout(r, 1_900));
    await holder.query('COMMIT');
    assert.equal(await f.result(await delivery), 'processed', 'longer than one wait for a lock');

    await holder.query('BEGIN');
    await holder.query("SELECT id FROM boards WHERE id='brd' FOR UPDATE");
    const started = performance.now();
    assert.equal((await f.deliver(c, prPayload({ branch: key, number: 3 }))).status, 503);
    assert.ok(performance.now() - started < 5_000, 'it gives up well before GitHub does');
  } finally { await holder.query('ROLLBACK').catch(() => {}); holder.release(); }
});

test('M2: noise on webhook addresses never uses up a real connection\'s allowance, and nothing else escapes the write limit', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), key = await f.key('card');
  const used = new Map<string, number>(), limits: Record<string, number> = { FB_RL_WRITES: 60, FB_RL_WEBHOOKS: 300 };
  const app = createApp(async () => {}, { pool: f.pool, rateLimiter: (_c, binding) => ({ limit: async (key) => {
    const slot = `${binding} ${key}`, count = (used.get(slot) ?? 0) + 1;
    used.set(slot, count);
    return { success: count <= limits[binding]! };
  } }) });
  const github = { 'cf-connecting-ip': '192.0.2.10' };
  const post = (id: string, headers: Record<string, string> = {}) => app.request(`${TEST_ORIGIN}/api/v1/webhooks/github/${id}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'x-github-event': 'push', ...github, ...headers } });
  const madeUp = `ghc_${crypto.randomUUID()}`;
  const noise: number[] = [];
  for (let i = 0; i < 301; i++) noise.push((await post(madeUp)).status);
  assert.deepEqual([...new Set(noise.slice(0, 300))], [202]);
  assert.equal(noise[300], 429, 'one address has a limit of its own');
  for (let i = 0; i < 61; i++) await post('not-a-connection');
  assert.equal((await post('not-a-connection')).status, 429, 'an odd address counts as an ordinary write');

  // Same sender, real connection: untouched.
  const body = JSON.stringify(prPayload({ branch: key }));
  const signed = await app.request(`${TEST_ORIGIN}/api/v1/webhooks/github/${c.connection.id}`, { method: 'POST', body, headers: {
    ...github, 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-github-delivery': crypto.randomUUID(),
    'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', c.secret).update(body).digest('hex') } });
  assert.equal(signed.status, 200, await signed.clone().text());

  const ip = new Headers(github);
  assert.equal(softKeyFor('FB_RL_WRITES', '/api/v1/projects', ip), '192.0.2.10');
  assert.equal(softKeyFor('FB_RL_WEBHOOKS', `/api/v1/webhooks/github/${madeUp}`, ip), `${madeUp}:192.0.2.10`);
  assert.deepEqual(softBindingsFor('POST', `/api/v1/webhooks/github/${madeUp}`), ['FB_RL_WEBHOOKS']);
  for (const [method, path] of [
    ['POST', '/api/v1/projects'], ['DELETE', `/api/v1/webhooks/github/${madeUp}`], ['POST', `/api/v1/webhooks/github/${madeUp}/`], ['POST', `/api/v1/webhooks/github/${madeUp}/x`],
    ['POST', `/api/v1/projects/prj/github/${madeUp}/secret`], ['POST', `/api/v1/webhooks/github/${madeUp.toUpperCase()}`], ['POST', `/api/v1/x/../webhooks/github/${madeUp}`], ['POST', '/api/v1/webhooks/github/ghc_%2e'],
  ] as const) assert.deepEqual(softBindingsFor(method, path), ['FB_RL_WRITES'], `${method} ${path}`);
});

test('M2: a missing webhook binding is logged and lets the request through, like the other one', async () => {
  const logged: string[] = [], original = console.error;
  console.error = (line: string) => { logged.push(line); };
  try {
    const app = createApp(async () => {}, { rateLimiter: () => undefined, rateLimitBindingsRequired: true });
    const response = await app.request(`/api/v1/webhooks/github/ghc_${crypto.randomUUID()}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'x-github-event': 'push' } });
    assert.equal(response.status, 202);
  } finally { console.error = original; }
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ level: 'error', event: 'rate_limit_binding_absent', binding: 'FB_RL_WEBHOOKS' }]);
});

test('L1: an edit from the same second does not reopen a closed pull request; a real reopen does', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), branch = await f.key('card'), at = '2026-12-26T10:00:00Z';
  const state = async () => (await f.pulls('card'))[0].state;
  await f.result(await f.deliver(c, prPayload({ branch, at })));
  await f.result(await f.deliver(c, prPayload({ branch, at, action: 'closed', state: 'closed' })));
  assert.equal(await f.result(await f.deliver(c, prPayload({ branch, at, action: 'edited', title: 'Late edit' }))), 'ignored');
  assert.equal(await state(), 'closed');
  assert.equal(await f.result(await f.deliver(c, prPayload({ branch, at, action: 'reopened' }))), 'processed');
  assert.equal(await state(), 'open');
  await f.result(await f.deliver(c, prPayload({ branch, at, action: 'closed', state: 'closed', merged: true })));
  assert.equal(await f.result(await f.deliver(c, prPayload({ branch, at: '2026-12-26T11:00:00Z', action: 'reopened' }))), 'ignored');
  assert.equal(await state(), 'merged');
  const known = { state: 'closed' as const, github_updated_at: new Date(at) };
  assert.equal(isOldNews({ action: 'edited', state: 'closed', updatedAt: new Date(at) }, known), false, 'an edit of a closed one still counts');
  assert.equal(isOldNews({ action: 'edited', state: 'open', updatedAt: new Date('2026-12-26T10:00:01Z') }, known), false, 'a later one does too');
});

test('L2: an ignored delivery works when it is sent again after the reason is gone', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(['acme/website']), branch = await f.key('card');
  const twice = async (number: number, blockSql: string, clearSql: string) => {
    const payload = prPayload({ branch, number }), delivery = crypto.randomUUID();
    await f.pool.query(blockSql);
    assert.equal(await f.result(await f.deliver(c, payload, { delivery })), 'ignored', blockSql);
    await f.pool.query(clearSql);
    assert.equal(await f.result(await f.deliver(c, payload, { delivery })), 'processed', clearSql);
    assert.equal(await f.result(await f.deliver(c, payload, { delivery })), 'duplicate');
  };
  await twice(1, "UPDATE projects SET archived=TRUE WHERE id='prj'", "UPDATE projects SET archived=FALSE WHERE id='prj'");
  await twice(2, "UPDATE boards SET archived=TRUE WHERE id='brd'", "UPDATE boards SET archived=FALSE WHERE id='brd'");
  await twice(3, "UPDATE project_github_connections SET repositories='{acme/other}'", "UPDATE project_github_connections SET repositories='{acme/website}'");
  assert.equal((await f.pulls('card')).length, 3);
  assert.equal((await f.history('card')).length, 3);
});

test('L4: a key cut in half at the limit is not read as a shorter key', () => {
  const numbers = (body: string) => cardNumbersIn((readPullRequestEvent(prPayload({ body })) as any).keySources, 'WEB');
  assert.deepEqual(numbers('x'.repeat(19_992) + ' WEB-1234'), []);
  assert.deepEqual(numbers('x'.repeat(19_991) + ' WEB-1234 more'), ['1234'], 'whole, right before the limit');
  assert.deepEqual(numbers('x'.repeat(19_991) + ' WEB-12345'), []);
  assert.deepEqual(numbers(`WEB-7 ${'x'.repeat(19_986)} WEB-1234567`), ['7']);
  assert.deepEqual(numbers('WEB-1234'), ['1234'], 'nothing was cut');
  assert.equal(startOf('a'.repeat(50), 10), '');
  const started = performance.now();
  startOf(`${'a'.repeat(900_000)} `, 899_999);
  assert.ok(performance.now() - started < 1_000);
});

test('L5: the person filter leaves out what GitHub did', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), manager = f.actors.manager!.user.id;
  await f.result(await f.deliver(c, prPayload({ branch: await f.key('card') })));
  const actions = async (path: string) => (await f.read<any[]>(await f.request('GET', path, 'owner'))).map((row) => row.action).sort();
  for (const scope of ['/projects/prj/activity', '/workspaces/ws/activity']) {
    assert.deepEqual(await actions(`${scope}?actorId=${manager}`), ['github_connected'], scope);
    assert.deepEqual(await actions(scope), ['github_connected', 'pull_request_opened'], `${scope} without the filter`);
  }
});

test('L6: a linked fork pull request keeps its news after the repository becomes public, but reaches no new card', async (t: TestContext) => {
  const f = await githubFixture(t);
  const c = await f.connect(), own = await f.key('card'), other = await f.key('private_card');
  await f.result(await f.deliver(c, prPayload({ branch: own, headRepositoryId: 999 })));
  await f.result(await f.deliver(c, prPayload({ branch: own, title: other, headRepositoryId: 999, private: false, action: 'closed', state: 'closed', merged: true, at: '2026-12-26T11:00:00Z' })));
  assert.equal((await f.pulls('card'))[0].state, 'merged');
  assert.deepEqual(await f.pulls('private_card', 'owner'), []);
  assert.equal(await f.result(await f.deliver(c, prPayload({ number: 13, branch: own, headRepositoryId: 999, private: false }))), 'ignored');
});
