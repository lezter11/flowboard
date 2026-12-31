import type { ExecutionContext } from 'hono';
import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { createApp } from '../src/http/app.ts';
import { getPool, setGlobalPool } from '../src/adapters/postgres.ts';
import { withSchemaCache } from '../src/adapters/schema-ready.ts';
import { pinnedBoardsReady } from '../src/adapters/pinned-boards.ts';
import { getStorageDriver } from '../src/adapters/storage.ts';
import { imageVerifierStorage } from '../src/services/image-verifier.ts';
import worker, { type WorkerBindings } from '../src/runtime/worker.ts';

test('readiness retries errors and missing grants, caches only a successful Worker check per environment', async () => {
  let calls = 0;
  let migrated = false;
  const db = { async query() {
    calls++;
    if (calls === 1) throw new Error('transaction failed');
    return { rows: [{ ready: migrated }] };
  } } as unknown as pg.Pool;
  const one = {}, two = {};
  const check = (env: object) => withSchemaCache(env, () => pinnedBoardsReady(db));
  await assert.rejects(check(one), /transaction failed/);
  assert.equal(await check(one), false);
  migrated = true;
  assert.equal(await check(one), true);
  migrated = false;
  assert.equal(await check(one), true);
  assert.equal(await check(two), false);
  assert.equal(await pinnedBoardsReady(db), false);
  assert.equal(await pinnedBoardsReady(db), false);
  assert.equal(calls, 6);
});

test('Worker isolates slow, failed and successful session reads and leaves the Node fallback alone', async t => {
  const fallback = new pg.Pool();
  setGlobalPool(fallback);
  t.after(async () => { setGlobalPool(null); t.mock.restoreAll(); await fallback.end(); });
  let unblock!: () => void;
  let signalEntry!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  const entered = new Promise<void>(resolve => { signalEntry = resolve; });
  const seen: string[] = [];
  const closed: string[] = [];
  function database(pool: pg.Pool) {
    return new URL(pool.options.connectionString!).pathname.slice(1);
  }
  t.mock.method(pg.Pool.prototype, 'end', async function (this: pg.Pool) {
    closed.push(database(this));
  });
  t.mock.method(pg.Pool.prototype, 'query', async function (this: pg.Pool, sql: string) {
    const id = database(this);
    if (sql.includes('FROM sessions')) {
      if (id === 'slow') {
        signalEntry();
        await blocked;
      }
      if (id === 'broken') throw new Error('synthetic database error');
    }
    assert.equal(getPool(), this);
    await getStorageDriver().delete(id);
    assert.equal(Boolean(imageVerifierStorage.getStore()), id === 'slow');
    return { rows: sql.includes('FROM sessions') ? [{ id, display_name: id, email: id + '@example.org', avatar_url: null,
      session: 'revision', workspaces: [], projects: [], used: 0, location: null,
      names: { first_name: null, last_name: null, name_confirmed_at: null, google_linked: false, google_email_conflict: false } }] : [] };
  });
  function fetchSession(id: string, limit: number) {
    const env = {
      HYPERDRIVE: { connectionString: 'postgres://localhost/' + id },
      FB_LIMIT_OWNED_PROJECTS: String(limit),
      IMAGES: { delete: async (key: string) => { seen.push(id + '/' + key); } },
      ...(id === 'slow' ? { IMAGE_VERIFIER: {} } : {}),
    } as unknown as WorkerBindings;
    return worker.fetch(new Request('https://example.org/api/v1/session', { headers: { cookie: 'flowboard_session=synthetic' } }), env);
  }
  async function verify(response: Response, id: string, limit: number) {
    assert.equal(response.status, 200, await response.clone().text());
    const { data } = await response.json();
    assert.equal(data.actor.id, id);
    assert.equal(data.limits.ownedProjects.limit, limit);
  }
  const slow = fetchSession('slow', 11);
  await entered;
  try {
    assert.equal((await fetchSession('broken', 22)).status, 500);
    await verify(await fetchSession('fast', 33), 'fast', 33);
    assert.deepEqual(closed, ['broken', 'fast']);
  } finally {
    unblock();
  }
  await verify(await slow, 'slow', 11);
  assert.deepEqual(closed, ['broken', 'fast', 'slow']);
  assert.deepEqual(seen, ['fast/fast', 'slow/slow']);
  assert.equal(getPool(), fallback);
});

test('Worker errors keep their status and recheck readiness only for schema or grant changes', async t => {
  const env = { HYPERDRIVE: { connectionString: 'postgres://localhost/test' } } as WorkerBindings;
  let probes = 0;
  let fault: string | undefined;
  t.mock.method(pg.Pool.prototype, 'query', async (sql: string) => {
    if (sql.includes('FROM pinned_boards') && fault) throw Object.assign(new Error('database failure'), { code: fault });
    if (sql.includes('FROM sessions')) return { rows: [{ id: 'owner', session_id: 's', user_id: 'owner', display_name: 'Owner', email: 'owner@example.org',
      avatar_url: null, expires_at: new Date(Date.now() + 60000), session_created_at: new Date(), pins: 'revision', items: sql.includes('FROM pinned_boards') ? [] : null }] };
    if (sql.includes('has_table_privilege')) {
      probes++;
      return { rows: [{ ready: !fault }] };
    }
    return { rowCount: 1, rows: [] };
  });
  const pins = () => worker.fetch(new Request('https://example.org/api/v1/me/pinned-boards', {
    headers: { cookie: 'flowboard_session=synthetic' },
  }), env);
  for (const code of ['42501', '42P01', '42703', '40001']) {
    assert.equal((await (await pins()).json()).data.available, true);
    const before = probes;
    fault = code;
    const failed = await pins();
    if (code === '40001') {
      assert.equal(failed.status, 503);
      assert.equal(probes, before);
    } else {
      // A schema or grant change is recovered inside the same request.
      assert.equal(failed.status, 200);
      assert.equal((await failed.json()).data.available, false);
      assert.equal(probes, before + 2, 'once for the change marker, once for the list');
    }
    fault = undefined;
  }
});

test('timed-out MCP verification holds only its own Worker pool until settlement', { timeout: 5000 }, async t => {
  let unblock!: () => void;
  let signal!: (pool: pg.Pool) => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const entered = new Promise<pg.Pool>(resolve => { signal = resolve; });
  const closed: pg.Pool[] = [];
  t.mock.method(pg.Pool.prototype, 'end', async function (this: pg.Pool) { closed.push(this); });
  t.mock.method(pg.Pool.prototype, 'query', async function (this: pg.Pool, sql: string) {
    if (sql.includes('FROM mcp_oauth_access_tokens')) {
      signal(this);
      await gate;
      assert.equal(getPool(), this);
    }
    return { rows: [] };
  });
  const env = { APP_ORIGIN: 'https://example.org', HYPERDRIVE: { connectionString: 'postgres://localhost/test' } } as WorkerBindings;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil(work: Promise<unknown>) { pending.push(work); } } as ExecutionContext;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = worker.fetch(new Request(env.APP_ORIGIN + '/api/v1/mcp', {
    method: 'POST', headers: { authorization: 'Bearer flw_mcp_access_' + 'a'.repeat(64) },
  }), env, ctx);
  const held = await entered;
  try {
    t.mock.timers.tick(25_000);
    assert.equal((await slow).status, 504);
    const fast = await worker.fetch(new Request('https://example.org/api/v1/session'), env);
    assert.equal(fast.status, 401);
    assert.equal(closed.length, 1);
    assert.notEqual(closed[0], held);
  } finally {
    unblock();
    await Promise.all(pending);
  }
  assert.equal(closed.length, 2);
  assert.equal(closed[1], held);
});

test('mixed Worker and static bindings fail before the app installs a global pool', async () => {
  const pool = new pg.Pool();
  try {
    assert.throws(() => createApp(undefined, {
      pool,
      requestBindings: () => assert.fail('bindings must not run'),
    }), /requestBindings/);
  } finally {
    await pool.end();
  }
});
