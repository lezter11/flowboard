import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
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
      return { rows: [{ session_id: 's', user_id: id, display_name: id, email: id + '@example.org',
        avatar_url: null, expires_at: new Date(Date.now() + 60000), session_created_at: new Date() }] };
    }
    assert.equal(getPool(), this);
    await getStorageDriver().delete(id);
    assert.equal(Boolean(imageVerifierStorage.getStore()), id === 'slow');
    return { rows: [] };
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
  assert.deepEqual(seen, [...Array(3).fill('fast/fast'), ...Array(3).fill('slow/slow')]);
  assert.equal(getPool(), fallback);
});
