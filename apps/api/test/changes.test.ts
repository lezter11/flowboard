import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { changeCheckResponseSchema } from '@flowboard/contracts';
import { dispatchHostedMcpRequest } from '../src/http/hosted-mcp-context.ts';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import { createSession } from '../src/adapters/session.ts';
import { runMigrations } from '../src/adapters/migrations.ts';
import { schemaReady, withSchemaCache } from '../src/adapters/schema-ready.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('one PostgreSQL statement includes sign-in, grant checks and all five reads', async t => {
  const f = await lifecycleFixture(t);
  const path = '/changes?boards=brd,unknown&projects=prj,missing';
  const statements: string[] = [];
  const original = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
    statements.push(String(args[0]));
    return Reflect.apply(original, this, args);
  });
  async function read(actor: string) {
    statements.length = 0;
    const res = await f.request('GET', path, actor);
    assert.equal(res.status, 200, await res.clone().text());
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    assert.equal(statements.length, 1);
    assert.doesNotMatch(statements[0]!, /\b(BEGIN|COMMIT)\b|;/i);
    return changeCheckResponseSchema.parse(await res.json()).data;
  }
  await f.pool.query("UPDATE workspaces SET timezone='Invalid/Zone' WHERE id='ws'");
  const invalid = await f.request('GET', path, 'owner');
  assert.equal(invalid.status, 503);
  assert.equal((await invalid.json() as {error: {code: string}}).error.code, 'CONFIG_ERROR');
  assert.equal(statements.filter(sql => sql.includes('SELECT tokens.*')).length, 1);
  await f.pool.query("UPDATE workspaces SET timezone='UTC' WHERE id='ws'");
  const first = await read('owner');
  assert.deepEqual(await read('owner'), first);
  assert.ok(first.boards.brd && first.projectBoards.prj);
  const outsider = await read('outsider');
  assert.deepEqual(outsider.boards, { brd: null, unknown: null });
  assert.deepEqual(outsider.projectBoards, { prj: null, missing: null });
  const viewer = await read('viewer');
  assert.ok(viewer.boards.brd);
  await f.pool.query("DELETE FROM board_grants WHERE board_id='brd' AND user_id=$1", [f.actors.viewer!.user.id]);
  const revoked = await read('viewer');
  assert.deepEqual(revoked.boards, outsider.boards);
  assert.ok(revoked.projectBoards.prj);
  await f.pool.query("UPDATE boards SET name='Private change' WHERE id='brd'");
  assert.deepEqual(await read('viewer'), revoked);
});

test('browser sessions, query limits and the Worker switch', async t => {
  const f = await lifecycleFixture(t);
  const owner = f.actors.owner!;
  const get = (cookie: string, extra = {}) => f.app.request('http://localhost/api/v1/changes', {
    headers: { cookie, ...extra },
  });
  assert.equal((await get('')).status, 401);
  const cookie = 'session=' + owner.session.id;
  assert.equal((await get(cookie)).status, 200);
  assert.equal((await get(cookie, { authorization: 'Bearer invalid' })).status, 401);
  const pat = await createPersonalAccessToken(f.pool, {
    userId: owner.user.id, name: 'Change check test', scopes: ['boards:read'], projectId: 'prj',
  });
  assert.equal((await get(cookie, { authorization: 'Bearer ' + pat.token })).status, 403);
  const mcp = await dispatchHostedMcpRequest(async () => assert.fail('Unexpected MCP dispatch'),
    new Request('http://localhost/api/v1/changes'), {
      actor: owner.user, connectionId: 'test', accessTokenId: 'test', scopes: ['boards:read'],
      resource: 'http://localhost/api/v1/mcp',
    }, f.pool);
  assert.equal(mcp.status, 403);
  const disabled = await f.app.request('http://localhost/api/v1/changes', { headers: { cookie } }, { CHANGE_CHECK: 'off' });
  assert.equal(disabled.status, 404);
  assert.equal((await disabled.json() as { error: { code: string } }).error.code, 'NOT_FOUND');
  for (const query of ['boards=bad!', 'projects=' + Array.from({ length: 26 }, (_, i) => i).join(','), 'other=x']) {
    assert.equal((await f.request('GET', '/changes?' + query)).status, 422);
  }
  const expired = await createSession(owner.user.id, -1, f.pool);
  assert.equal((await get('session=' + expired.id)).status, 401);
  const legacy = await createSession(owner.user.id, 1, f.pool, true);
  assert.equal((await get('session=' + legacy.id)).status, 200);
  await f.pool.query("UPDATE users SET google_subject='synthetic',google_issuer='https://accounts.google.com' WHERE id=$1", [owner.user.id]);
  assert.equal((await get('session=' + legacy.id)).status, 401);
  assert.equal((await get(cookie)).status, 200);
  await f.pool.query('UPDATE users SET suspended_at=now() WHERE id=$1', [owner.user.id]);
  assert.equal((await get(cookie)).status, 401);
});

test('change checks work across optional migrations and notice the upgrade', async t => {
  const f = await lifecycleFixture(t, 32);
  const before = await f.request('GET', '/changes?boards=brd');
  assert.equal(before.status, 200, await before.clone().text());
  const old = changeCheckResponseSchema.parse(await before.json()).data;
  assert.ok(old.boards.brd);
  await runMigrations(f.pool);
  const after = await f.request('GET', '/changes?boards=brd');
  const current = changeCheckResponseSchema.parse(await after.json()).data;
  assert.notEqual(current.pins, old.pins);
});

test('a schema failure clears remembered answers before the retry', async t => {
  const f = await lifecycleFixture(t);
  await withSchemaCache({}, async () => {
    await schemaReady('test-probe', async () => true);
    const original = f.pool.query.bind(f.pool);
    let retried = false;
    t.mock.method(f.pool, 'query', async (sql: string, params: unknown[]) => {
      if (!retried && sql.includes('SELECT tokens.*')) {
        retried = true;
        throw Object.assign(new Error('missing column'), { code: '42703' });
      }
      assert.equal(await schemaReady('test-probe', async () => false), false);
      return original(sql, params);
    });
    assert.equal((await f.request('GET', '/changes', 'owner')).status, 200);
    assert.ok(retried);
  });
});

test('the long lists are asked for by name, stay in the one statement and hide what the person cannot see', async t => {
  const f = await lifecycleFixture(t);
  const count: string[] = [];
  const original = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
    count.push(String(args[0]));
    return Reflect.apply(original, this, args);
  });
  const read = async (actor: string, feeds = 'tasks,activity') => {
    count.length = 0;
    const res = await f.request('GET', '/changes?feeds=' + feeds, actor);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(count.length, 1);
    return changeCheckResponseSchema.parse(await res.json()).data;
  };
  assert.deepEqual(Object.keys(await read('owner', '')).filter(key => key === 'tasks' || key === 'activity'), []);
  assert.deepEqual(Object.keys(await read('owner', 'tasks')).filter(key => key === 'tasks' || key === 'activity'), ['tasks']);
  assert.equal((await f.request('GET', '/changes?feeds=everything', 'owner')).status, 422);
  // The manager loses the board. Work on it must not move the manager's tokens any more, not even as a hint.
  await f.pool.query("DELETE FROM board_grants WHERE board_id='brd' AND user_id=$1", [f.actors.manager!.user.id]);
  const before = { manager: await read('manager'), owner: await read('owner') };
  await f.pool.query(`INSERT INTO activity_log(id,workspace_id,project_id,board_id,visibility_scope,card_id,actor_id,action,safe_changes,created_at)
    VALUES('act_hidden','ws','prj','brd','board',NULL,$1,'card_created','{}',NOW())`, [f.actors.owner!.user.id]);
  assert.equal((await read('manager')).activity, before.manager.activity);
  assert.notEqual((await read('owner')).activity, before.owner.activity);
  // Each row also says what its person may do, so a new role is a new answer even without a new row.
  const role = await read('owner');
  await f.pool.query("UPDATE project_memberships SET role='viewer' WHERE user_id=$1", [f.actors.member!.user.id]);
  assert.notEqual((await read('owner')).activity, role.activity);
  // A row that started earlier and was saved later is not the newest, and is still noticed.
  const now = await read('owner');
  await f.pool.query(`INSERT INTO activity_log(id,workspace_id,project_id,board_id,visibility_scope,card_id,actor_id,action,safe_changes,created_at)
    VALUES('act_late','ws','prj','brd','board',NULL,$1,'card_created','{}',NOW()-INTERVAL '3 seconds')`, [f.actors.owner!.user.id]);
  assert.notEqual((await read('owner')).activity, now.activity);
});
