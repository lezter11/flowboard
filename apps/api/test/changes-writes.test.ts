import { collectChanges, decision, type LiveScope } from '../src/services/live.ts';
import { liveAccess } from '../src/adapters/changes.ts';
import { LIVE_CLOSE_ACCESS } from '@flowboard/contracts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import test from 'node:test';
import pg from 'pg';
import { signInWithGoogle } from '../src/adapters/google-identity.ts';
import { changeCheckResponseSchema } from '@flowboard/contracts';
import { createApp } from '../src/http/app.ts';
import { MemoryStorageDriver } from '../src/adapters/storage.ts';
import { SharpImageVerifier } from '../src/services/image-verifier-node.ts';
import { githubFixture, prPayload } from './support/github-fixture.ts';
import { imageFixture } from './support/image-fixtures.ts';
import { workbook } from './support/import-workbook.ts';

type Fixture = Awaited<ReturnType<typeof githubFixture>>;
const paths = {
  session: '/session', notifications: '/notifications', pins: '/me/pinned-boards',
  project: '/projects/prj/boards', board: '/boards/brd',
  tasks: '/me/tasks?scope=work&timezone=UTC', activity: '/projects/prj/activity',
};
type Resource = keyof typeof paths;

async function observe(f: Fixture) {
  const response = await f.request('GET', '/changes?boards=brd,absent&projects=prj,absent&feeds=tasks,activity', 'manager');
  assert.equal(response.status, 200, await response.clone().text());
  const { data } = changeCheckResponseSchema.parse(await response.json());
  assert.equal(data.boards.absent, null);
  assert.equal(data.projectBoards.absent, null);
  const tokens = { session: data.session, notifications: data.notifications, pins: data.pins,
    project: data.projectBoards.prj, board: data.boards.brd, tasks: data.tasks, activity: data.activity };
  const answers = new Map<Resource, unknown>();
  for (const key of Object.keys(paths) as Resource[]) {
    const normal = await f.request('GET', paths[key], 'manager');
    if (key === 'activity' && (normal.status === 403 || normal.status === 404)) {
      // No longer a manager. The session token closes the page, and this token still moves with the loss.
      answers.set(key, null);
    } else if (normal.status === 404) {
      assert.ok(key === 'board' || key === 'project');
      assert.equal(tokens[key], null, paths[key]);
      answers.set(key, null);
    } else {
      assert.equal(normal.status, 200, await normal.clone().text());
      assert.ok(tokens[key], paths[key]);
      answers.set(key, await normal.json());
    }
  }
  return { tokens, answers };
}

async function track(f: Fixture) {
  let before = await observe(f);
  return async function check<T>(label: string, write: () => Promise<T>, expected?: Resource) {
    const manager = f.actors.manager!;
    const viewer = await liveAccess(f.pool, manager.session.id, ['brd']);
    assert.ok(viewer);
    const scopes: LiveScope[] = [];
    const result = await collectChanges({ LIVE_UPDATES: 'on', LIVE_HUB: { getByName: () => ({
      async fetch(request) {
        scopes.push(await request.json() as LiveScope);
        return new Response(null, { status: 204 });
      },
    }) } }, undefined, write);
    const after = await observe(f);
    for (const [key, answer] of after.answers) {
      const changed = !isDeepStrictEqual(before.answers.get(key), answer);
      if (key === expected) assert.ok(changed, label + ' did not change ' + paths[key]);
      if (changed) assert.notEqual(before.tokens[key], after.tokens[key], label + ' missed ' + paths[key]);
    }
    if (!isDeepStrictEqual(before.tokens, after.tokens) && label !== 'midnight') {
      assert.equal(scopes.length, 1, label + ' publish count');
      const scope = scopes[0]!;
      const tab = { ...viewer, tab: '1234567890123456', opened: Date.now() };
      const action = decision(tab, scope, Date.now());
      assert.ok(action, label + ' missed viewer');
      if (/grant|role|remove member/.test(label)) {
        assert.equal(action, LIVE_CLOSE_ACCESS, label);
        assert.deepEqual(scope.users, [manager.user.id], label);
        assert.deepEqual(scope.sessions, [], label);
      }
      assert.equal(decision({ ...tab, user: 'outsider', projects: [], boards: [], session: 'outsider' }, scope, Date.now()), undefined);
      if (!scope.projects.length) {
        assert.equal(decision({ ...tab, user: 'no-grant', boards: [], session: 'no-grant' }, scope, Date.now()), undefined, label);
      }
    }
    before = after;
    return result;
  };
}

function writer(f: Fixture) {
  return async (method: string, path: string, body?: object, actor = 'owner') => {
    const response = await f.request(method, path, actor, body);
    assert.ok(response.ok, method + ' ' + path + ': ' + await response.clone().text());
    if (response.status !== 204) return (await response.json() as { data: { id: string; version: number } }).data;
    return undefined;
  };
}

test('a write that changes a visible answer moves its token', async t => {
  const f = await githubFixture(t);
  const write = writer(f);
  const check = await track(f);
  const manager = f.actors.manager!.user.id;
  const boardVersion = async () => ({ expectedBoardVersion: await f.version() });
  const edit = async (body: object) => {
    const card = await f.read<{ version: number }>(await f.request('GET', '/cards/card'));
    return write('PATCH', '/cards/card', { expectedVersion: card.version, ...body });
  };
  const created = await check('create', async () => write('POST', '/boards/brd/cards', {
    title: 'New task', columnId: 'col', ...await boardVersion(),
  }), 'board');
  assert.ok(created);
  await check('edit', () => edit({ title: 'Edited task' }), 'board');
  await check('checklist', () => edit({ description: '- [x] Done\n- [ ] Next' }), 'board');
  await check('assignment', () => edit({ assigneeIds: [manager] }), 'notifications');
  await check('read all', () => write('POST', '/notifications/mark-all-read', undefined, 'manager'), 'notifications');
  const comment = await check('comment added', () => f.post(), 'board');
  await check('comment edited', () => write('PATCH', '/comments/' + comment.id, {
    body: 'Updated comment', mentions: [], expectedVersion: comment.version,
  }, 'member'));
  await check('comment deleted', () => write('DELETE', '/comments/' + comment.id, { expectedVersion: comment.version + 1 }, 'member'), 'board');
  await check('mention', () => f.post('Read this'), 'notifications');
  const inbox = await f.read<{ id: string }[]>(await f.request('GET', '/notifications', 'manager'));
  await check('read one', () => write('PATCH', '/notifications/' + inbox[0]!.id + '/read', undefined, 'manager'), 'notifications');
  await check('person renamed', () => write('PATCH', '/session/profile', { displayName: 'Updated manager' }, 'manager'), 'session');
  await check('name confirmed', () => write('PATCH', '/session/name', { firstName: 'Jo', lastName: 'Cole' }, 'manager'), 'session');
  const account = f.actors.manager!.user;
  const profile = {
    email: account.email, displayName: account.displayName, subject: 'synthetic-manager',
    firstName: 'Jo', lastName: 'Cole', avatarUrl: null,
  };
  const signIn = async (avatarUrl: string | null) => {
    const client = await f.pool.connect();
    try {
      await client.query('BEGIN');
      await signInWithGoogle(client, { ...profile, avatarUrl }, null);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  await check('link Google account', () => signIn(null), 'session');
  await check('change avatar', () => signIn('https://example.invalid/person.png'), 'board');
  await check('last location', () => write('PUT', '/session/last-location', { projectId: 'prj', boardId: 'brd' }, 'manager'), 'session');
  const version = async () => Number((await f.pool.query("SELECT version FROM cards WHERE id='card'")).rows[0].version);
  for (const action of ['move', 'delete', 'restore']) {
    await check(action, async () => write('POST', '/cards/card/' + action, {
      expectedVersion: await version(), ...await boardVersion(),
      ...(action === 'move' ? { toColumnId: 'col', previousCardId: null, nextCardId: created.id } : {}),
    }), 'board');
  }
  await check('approval', async () => write('POST', '/cards/card/approval', {
    expectedVersion: await version(), action: 'request', approverId: f.actors.viewer!.user.id,
  }), 'board');
  await check('duplicate', () => edit({ duplicateOfCardId: created.id }), 'board');
  const columns = '/boards/brd/columns';
  const column = await check('add column', async () => write('POST', columns, {
    name: 'Check', category: 'todo', color: 'blue', ...await boardVersion(),
  }), 'board');
  assert.ok(column);
  await check('rename column', async () => write('PATCH', columns + '/' + column.id, { name: 'Review', ...await boardVersion() }), 'board');
  await check('reorder columns', async () => write('POST', columns + '/reorder', {
    columnIds: [column.id, 'col', 'col2'], ...await boardVersion(),
  }), 'board');
  await check('delete column', async () => write('DELETE', columns + '/' + column.id, await boardVersion()), 'board');
});

test('changes follow access, project settings, pins and archive state', async t => {
  const f = await githubFixture(t);
  const check = await track(f);
  const write = writer(f);
  const manager = f.actors.manager!.user.id;
  const snapshot = async () => Number((await f.pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version);
  const grant = async (method: string) => write(method, '/boards/brd/grants/' + manager, {
    expectedAccessRevision: String((await f.pool.query("SELECT access_revision FROM boards WHERE id='brd'")).rows[0].access_revision),
  });
  const pin = (method: string) => write(method, '/me/pinned-boards/brd', undefined, 'manager');
  await check('pin', () => pin('PUT'), 'pins');
  await check('rename board', async () => write('PATCH', '/boards/brd', { name: 'Renamed board', expectedVersion: await snapshot() }), 'pins');
  await check('unpin', () => pin('DELETE'), 'pins');
  await check('rename project', () => write('PATCH', '/projects/prj', { name: 'Renamed project', expectedVersion: 1 }), 'session');
  await check('default board', () => write('PATCH', '/projects/prj', { defaultBoardId: 'brd', expectedVersion: 2 }), 'session');
  await check('revoke grant', () => grant('DELETE'), 'board');
  await check('restore grant', () => grant('PUT'), 'board');
  for (const action of ['archive', 'reopen']) {
    await check(action, async () => write('POST', '/boards/brd/' + action, { expectedVersion: await snapshot() }), 'project');
  }
  const path = '/projects/prj/members/' + manager;
  await check('change role', () => write('PATCH', path, { role: 'member', status: 'active', expectedVersion: 1 }), 'session');
  await check('remove member', () => write('DELETE', path), 'session');
});

test('import, images and local pull request deliveries change the board', async t => {
  const f = await githubFixture(t);
  const check = await track(f);
  const headers = { cookie: 'flowboard_session=' + f.actors.owner!.session.id, origin: 'http://localhost' };
  const preview = await f.read<{ id: string; version: number; previewDigest: string }>(
    await f.app.request('http://localhost/api/v1/boards/brd/imports?defaultColumnId=col', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' },
      body: new Uint8Array(workbook([{ title: 'Imported task', externalId: 'IMPORT-1' }])).buffer,
    }), 201);
  await check('commit import', () => writer(f)('POST', '/imports/' + preview.id + '/commit', {
    expectedVersion: preview.version, previewDigest: preview.previewDigest, defaultColumnId: 'col',
  }), 'board');

  const app = createApp(undefined, { pool: f.pool, storage: new MemoryStorageDriver(), imageVerifier: new SharpImageVerifier() });
  const image = imageFixture('png');
  const upload = async (method: string, path: string, body?: object) => app.request('http://localhost/api/v1' + path, {
    method, headers: { ...headers, 'idempotency-key': crypto.randomUUID(),
      'content-type': method === 'PUT' ? 'application/octet-stream' : 'application/json' },
    body: method === 'PUT' ? new Uint8Array(image.bytes).buffer : JSON.stringify(body),
  });
  const stage = await f.read<{ id: string }>(await upload('POST', '/cards/card/image-uploads', {
    filename: 'picture.png', byteLength: image.bytes.length, contentType: image.contentType,
    sha256: crypto.createHash('sha256').update(image.bytes).digest('hex'),
  }), 201);
  const path = '/image-uploads/' + stage.id;
  await f.read(await upload('PUT', path + '/content'));
  const attached = await check('attach image', async () =>
    f.read<{ id: string; version: number }>(await upload('POST', path + '/finalize')), 'board');
  await check('delete image', async () => f.read(await upload('DELETE', '/images/' + attached.id, { expectedVersion: attached.version })), 'board');

  const connection = await check('connect GitHub', () => f.connect());
  const title = await f.key('card');
  await check('open pull request', async () => f.result(await f.deliver(connection, prPayload({ title }))), 'board');
  await check('merge pull request', async () => f.result(await f.deliver(connection, prPayload({
    title, action: 'closed', state: 'closed', merged: true, at: '2026-12-26T10:02:00Z',
  }))), 'board');
  await check('replace GitHub secret', async () => f.read(await f.request('POST', '/projects/prj/github/' + connection.connection.id + '/secret', 'manager', { expectedVersion: 1 })));
  await check('disconnect GitHub', () => writer(f)('DELETE', '/projects/prj/github/' + connection.connection.id));
});

test('the board changes at local midnight even when nobody writes', async t => {
  const f = await githubFixture(t);
  // Give the normal GET and its SQL clock the same two instants, a second apart.
  const before = Date.parse('2026-12-30T18:29:59Z');
  t.mock.timers.enable({ apis: ['Date'], now: before });
  const query = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
    if (typeof args[0] === 'string') {
      args[0] = args[0].replace(/statement_timestamp\(\)/gi, "TIMESTAMPTZ '" + new Date().toISOString() + "'");
    }
    return Reflect.apply(query, this, args);
  });
  const check = await track(f);
  await check('workspace time zone', () => writer(f)('PATCH', '/workspaces/ws', { timezone: 'Asia/Kolkata', expectedVersion: 1 }));
  await check('midnight', async () => t.mock.timers.tick(1000), 'board');
});

test('moving, deleting, restoring and archiving move the tokens of every list that shows the card', async t => {
  const f = await githubFixture(t);
  const write = writer(f);
  // The card is the manager's own work, so My work, Activity and the board all show it.
  const card = async () => (await f.pool.query("SELECT version FROM cards WHERE id='card'")).rows[0].version as number;
  await write('PATCH', '/cards/card', { expectedVersion: await card(), assigneeIds: [f.actors.manager!.user.id] });
  const check = await track(f);
  const both = async () => ({ expectedVersion: await card(), expectedBoardVersion: await f.version() });
  await check('move card', async () => write('POST', '/cards/card/move', { toColumnId: 'col2', previousCardId: null, nextCardId: null, ...await both() }), 'tasks');
  await check('trash card', async () => write('POST', '/cards/card/delete', await both()), 'tasks');
  await check('restore card', async () => write('POST', '/cards/card/restore', { toColumnId: 'col', ...await both() }), 'tasks');
  const snapshot = async () => ({ expectedVersion: Number((await f.pool.query("SELECT snapshot_version FROM boards WHERE id='brd'")).rows[0].snapshot_version) });
  await check('archive board', async () => write('POST', '/boards/brd/archive', await snapshot()), 'tasks');
  await check('reopen board', async () => write('POST', '/boards/brd/reopen', await snapshot()), 'tasks');
});
