import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { runMigrations } from '../src/adapters/migrations.ts';
import worker, { type WorkerBindings } from '../src/runtime/worker.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { importTestDatabaseUrl } from './support/import-database.ts';

function bindings(schema: string, limit = 3) {
  const url = new URL(importTestDatabaseUrl());
  url.searchParams.set('options', '-c search_path=' + schema);
  return { HYPERDRIVE: { connectionString: url.href }, FB_LIMIT_OWNED_PROJECTS: String(limit) } as WorkerBindings;
}

function read(env: WorkerBindings, token: string, path: string) {
  return worker.fetch(new Request('https://example.org/api/v1/' + path, {
    headers: { cookie: 'flowboard_session=' + token },
  }), env);
}

test('mounted Worker owner reads stay within warm pg budgets including auth, BEGIN and COMMIT', async t => {
  const f = await lifecycleFixture(t);
  const token = f.actors.owner!.session.id;
  const query = pg.Client.prototype.query;
  const counter = t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
    return Reflect.apply(query, this, args);
  });
  for (const [path, budget] of [
    ['session', 4], ['boards/brd', 9], ['cards/card', 8], ['projects/prj/boards', 7],
    ['notifications', 5], ['me/pinned-boards', 3], ['me/guides', 3],
  ] as const) {
    const env = bindings(f.schema);
    const node = await f.request('GET', '/' + path);
    assert.equal(node.status, 200, await node.clone().text());
    const expected = await node.json();
    let cold = 0;
    for (const warm of [false, true]) {
      counter.mock.resetCalls();
      const response = await read(env, token, path);
      assert.equal(response.status, 200, await response.clone().text());
      const count = counter.mock.callCount();
      t.diagnostic(path + (warm ? ' warm ' : ' cold ') + count);
      assert.deepEqual(await response.json(), expected, path);
      if (!warm) cold = count;
      else {
        assert.ok(count > 0 && count <= budget, path + ' used ' + count);
        if (['boards/brd', 'cards/card', 'me/pinned-boards', 'me/guides'].includes(path)) {
          assert.ok(count < cold, path + ' did not skip a readiness check');
        }
      }
    }
  }
});

test('overlapping Worker sessions keep schema, credentials and limits local even when one SQL statement fails', async t => {
  const a = await lifecycleFixture(t);
  const b = await lifecycleFixture(t);
  const first = bindings(a.schema, 12);
  const second = bindings(b.schema, 23);
  const tokenA = a.actors.owner!.session.id;
  const tokenB = b.actors.owner!.session.id;
  const lock = await a.pool.connect();
  await lock.query('BEGIN');
  try {
    await lock.query('LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE');
    const slow = read(first, tokenA, 'session');
    const deadline = Date.now() + 5000;
    while (!(await a.pool.query("SELECT 1 FROM pg_locks WHERE relation='sessions'::regclass AND NOT granted")).rowCount) {
      assert.ok(Date.now() < deadline, 'first Worker did not reach the session lock');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await b.pool.query('ALTER TABLE sessions RENAME TO unavailable_sessions');
    assert.equal((await read(second, tokenB, 'session')).status, 500);
    await b.pool.query('ALTER TABLE unavailable_sessions RENAME TO sessions');
    assert.equal((await read(second, tokenA, 'session')).status, 401);
    const fast = await read(second, tokenB, 'session');
    assert.equal(fast.status, 200);
    const fastData = (await fast.json()).data;
    assert.equal(fastData.actor.id, b.actors.owner!.user.id);
    assert.equal(fastData.limits.ownedProjects.limit, 23);
    await lock.query('COMMIT');
    const resumed = await slow;
    assert.equal(resumed.status, 200);
    const data = (await resumed.json()).data;
    assert.equal(data.actor.id, a.actors.owner!.user.id);
    assert.equal(data.limits.ownedProjects.limit, 12);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
});

test('Worker observes migration 0037 without sharing a positive with an older schema', async t => {
  const old = await lifecycleFixture(t, 36);
  const other = await lifecycleFixture(t, 36);
  async function available(f: typeof old, env: WorkerBindings) {
    const response = await read(env, f.actors.owner!.session.id, 'me/pinned-boards');
    assert.equal(response.status, 200);
    return (await response.json()).data.available;
  }
  const env = bindings(old.schema);
  const second = bindings(other.schema);
  assert.equal(await available(old, env), false);
  await runMigrations(old.pool);
  assert.equal(await available(old, env), true);
  assert.equal(await available(other, second), false);
});

test('a missing pinned_boards table invalidates a warm Worker answer until restored', async t => {
  const f = await lifecycleFixture(t);
  const env = bindings(f.schema);
  const pins = () => read(env, f.actors.owner!.session.id, 'me/pinned-boards');
  async function check(available: boolean) {
    const response = await pins();
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).data.available, available);
  }
  await check(true);
  await f.pool.query('ALTER TABLE pinned_boards RENAME TO hidden_pins');
  try {
    assert.equal((await pins()).status, 500);
    await check(false);
  } finally {
    await f.pool.query('ALTER TABLE hidden_pins RENAME TO pinned_boards');
  }
  await check(true);
});

test('a warm Worker recovers by itself when the invitation boards column goes away and comes back', async t => {
  const f = await lifecycleFixture(t);
  const env = { ...bindings(f.schema), CURSOR_SECRET: 'synthetic-worker-cursor-secret-20261229' } as WorkerBindings;
  const list = () => read(env, f.actors.owner!.session.id, 'projects/prj/invitations');
  await f.pool.query(`INSERT INTO project_invitations(id,project_id,workspace_id,email,role,token_hash,invited_by,status,expires_at,created_at,updated_at,board_ids)
    SELECT 'inv','prj',workspace_id,'new@example.invalid','member',repeat('a',64),$1,'pending',now()+interval '1 day',now(),now(),ARRAY['brd'] FROM projects WHERE id='prj'`, [f.actors.owner!.user.id]);
  const boards = async () => {
    const response = await list();
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).data[0].boards.map((board: { id: string }) => board.id);
  };
  assert.deepEqual(await boards(), ['brd']);
  await f.pool.query('ALTER TABLE project_invitations RENAME COLUMN board_ids TO hidden_ids');
  assert.equal((await list()).status, 500);
  assert.deepEqual(await boards(), []);
  await f.pool.query('ALTER TABLE project_invitations RENAME COLUMN hidden_ids TO board_ids');
  assert.deepEqual(await boards(), ['brd']);
});
