import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { acquireSaveLock, assertWritableSave } from '../src/adapters/rbac.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { waitForBlockedQuery } from './support/lock-wait.ts';

test('save locks observe the winning membership, board grant and archive and queue competing saves', async t => {
  const f = await lifecycleFixture(t);
  const actor = f.actors.member!.user.id;
  const first = await f.pool.connect();
  const second = await f.pool.connect();
  const save = () => acquireSaveLock(second, undefined, actor, 'member', 'card', [], 'retry', 'card');
  async function race(change: string, expected: number) {
    await first.query('BEGIN');
    await first.query(change, [actor]);
    await second.query('BEGIN');
    const result = save().then(lock => { assertWritableSave(lock); return 200; }).catch(error => error.status);
    await waitForBlockedQuery(first, '%board_grants%');
    await first.query('COMMIT');
    assert.equal(await result, expected);
    await second.query('ROLLBACK');
  }
  try {
    await race("UPDATE project_memberships SET status='removed' WHERE user_id=$1", 404);
    await first.query("UPDATE project_memberships SET status='active' WHERE user_id=$1", [actor]);
    await first.query("INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('brd','prj','ws',$1,$2) ON CONFLICT DO NOTHING", [actor,f.actors.owner!.user.id]);
    await race("UPDATE project_memberships SET role='viewer' WHERE user_id=$1", 403);
    await first.query("UPDATE project_memberships SET role='member' WHERE user_id=$1", [actor]);
    await race('DELETE FROM board_grants WHERE user_id=$1', 404);
    await first.query('BEGIN');
    await first.query('SELECT id FROM workspaces FOR UPDATE');
    await first.query("INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by) VALUES('brd','prj','ws',$1,$2)", [actor,f.actors.owner!.user.id]);
    await second.query('BEGIN');
    const grant = save().catch(error => error.status);
    await waitForBlockedQuery(first, '%board_grants%');
    await first.query('COMMIT');
    assert.equal(await grant, 404);
    await second.query('ROLLBACK');
    await race("UPDATE projects SET archived=true WHERE id='prj' AND $1::text IS NOT NULL", 409);
    await first.query("UPDATE projects SET archived=false WHERE id='prj'");
    await race("UPDATE boards SET archived=true WHERE id='brd' AND $1::text IS NOT NULL", 409);
    await first.query("UPDATE boards SET archived=false WHERE id='brd'");
    for (const query of ["UPDATE project_memberships SET status='removed' WHERE user_id=$1",
      'DELETE FROM board_grants WHERE user_id=$1', "UPDATE boards SET archived=true WHERE id='brd'"]) {
      await first.query('BEGIN');
      await acquireSaveLock(first, 'prj', actor, 'member', 'brd');
      await second.query('BEGIN');
      const waiting = second.query(query, query.includes('$1') ? [actor] : []);
      await waitForBlockedQuery(first, '%');
      await first.query('COMMIT');
      await waiting;
      await second.query('ROLLBACK');
    }
    // The key must match checkOrReplayReceipt exactly. Even when the key is
    // held elsewhere, the actor, board and card locks must already be held.
    await first.query('BEGIN');
    await first.query('SELECT pg_advisory_xact_lock(hashtext($1))', [JSON.stringify([actor, 'project', 'prj', 'retry'])]);
    await second.query('BEGIN');
    const pending = acquireSaveLock(second, undefined, actor, 'member', 'card', [], 'retry', 'commentCard');
    await waitForBlockedQuery(first, '%board_grants%');
    for (const probe of [
      'SELECT id FROM cards FOR UPDATE NOWAIT', 'SELECT id FROM boards FOR UPDATE NOWAIT',
      'SELECT user_id FROM board_grants FOR UPDATE NOWAIT', 'SELECT id FROM project_memberships FOR UPDATE NOWAIT',
      'SELECT id FROM projects FOR UPDATE NOWAIT', 'SELECT id FROM workspaces FOR UPDATE NOWAIT',
    ]) {
      await first.query('SAVEPOINT probe');
      await assert.rejects(first.query(probe), { code: '55P03' });
      await first.query('ROLLBACK TO probe');
    }
    await first.query('COMMIT');
    assert.equal((await pending).currentState, 'active');
    await second.query('ROLLBACK');
    await first.query('BEGIN');
    await acquireSaveLock(first, 'prj', actor, 'member', 'brd');
    await first.query("UPDATE boards SET structure_version=structure_version+1 WHERE id='brd'");
    await second.query('BEGIN');
    const waiting = save();
    await waitForBlockedQuery(first, '%board_grants%');
    await first.query('COMMIT');
    assert.equal((await waiting).structure_version, 2);
  } finally {
    await first.query('ROLLBACK');
    await second.query('ROLLBACK');
    first.release();
    second.release();
  }
});

test('saves racing removals, role changes, archiving and board access never deadlock or fail', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query(`INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at)
    VALUES('card2','ws','prj','brd','col','Second','medium',2000,'active',NOW(),NOW())`);
  const member = f.actors.member!.user.id;
  const failures: string[] = [];
  const query = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
    // A small random delay before each step of a transaction, like a real network. Without it a fast computer hides the races.
    const result = typeof args.at(-1) === 'function' ? Reflect.apply(query, this, args)
      : new Promise(resolve => setTimeout(resolve, Math.random() * 5)).then(() => Reflect.apply(query, this, args) as Promise<unknown>);
    result?.catch?.((error: { code?: string }) => { if (error.code === '40P01') failures.push(String(args[0]).slice(0, 200)); });
    return result;
  });
  const row = async (table: 'cards' | 'boards', id: string) =>
    (await f.pool.query(`SELECT * FROM ${table} WHERE id=$1`, [id])).rows[0];
  const seen = new Map<string, Set<number>>();
  async function call(name: string, method: string, path: string, actor: string, body?: object) {
    const response = await f.request(method, path, actor, body);
    assert.ok(response.status < 500, `${name} ${response.status} ${await response.clone().text()}`);
    seen.set(name, (seen.get(name) ?? new Set()).add(response.status));
  }
  const save = async (actor: string, id: string, round: number) => {
    await call('edit', 'PATCH', `/cards/${id}`, actor, { expectedVersion: Number((await row('cards', id)).version), title: `T${round}`, assigneeIds: [member] });
    await call('move', 'POST', `/cards/${id}/move`, actor, { expectedVersion: Number((await row('cards', id)).version), expectedBoardVersion: await f.version(),
      toColumnId: round % 2 ? 'col' : 'col2', previousCardId: null, nextCardId: null });
    await call('comment', 'POST', `/cards/${id}/comments`, actor, { body: `Round ${round}` });
  };
  for (let round = 0; round < 40; round++) {
    await Promise.all([
      save('member', 'card', round), save('member', 'card2', round), save('manager', 'card', round), save('owner', 'card2', round),
      (async () => {
        const project = async () => (await f.pool.query("SELECT version,archived FROM projects WHERE id='prj'")).rows[0];
        await call('rename', 'PATCH', '/projects/prj', 'manager', { name: `Name ${round}`, expectedVersion: (await project()).version });
        if (round % 8 !== 7) return;
        await call('archive project', 'POST', '/projects/prj/archive', 'owner', { expectedVersion: (await project()).version });
        await call('reopen project', 'POST', '/projects/prj/reopen', 'owner', { expectedVersion: (await project()).version });
      })(),
      (async () => {
        const version = Number((await f.pool.query("SELECT version FROM project_memberships WHERE user_id=$1", [member])).rows[0].version);
        await call('role', 'PATCH', `/projects/prj/members/${member}`, 'owner', { role: round % 2 ? 'member' : 'viewer', status: 'active', expectedVersion: version });
      })(),
      (async () => {
        // Saves keep moving the version, so try until this round's change lands.
        const name = round % 2 ? 'reopen' : 'archive';
        for (let tries = 0; tries < 20 && (await row('boards', 'brd')).archived === (name === 'reopen'); tries++) {
          await call(name, 'POST', `/boards/brd/${name}`, 'owner', { expectedVersion: Number((await row('boards', 'brd')).snapshot_version) });
        }
      })(),
      (async () => call('grant', round % 2 ? 'PUT' : 'DELETE', `/boards/brd/grants/${member}`, 'owner', { expectedAccessRevision: String((await row('boards', 'brd')).access_revision) }))(),
    ]);
  }
  assert.deepEqual(failures, []);
  t.diagnostic(JSON.stringify([...seen].map(([name, codes]) => [name, [...codes].sort()])));
  for (const name of ['edit', 'move', 'comment', 'role', 'grant', 'archive', 'reopen', 'rename', 'archive project', 'reopen project']) assert.ok([...seen.get(name)!].some(code => code < 300), `${name} succeeded at least once`);
});

test('a project change waiting for its retry key never blocks someone who needs to read the project', async t => {
  const f = await lifecycleFixture(t);
  const first = await f.pool.connect();
  try {
    for (const [name, method, path, body] of [
      ['rename', 'PATCH', '/projects/prj', { name: 'Renamed', expectedVersion: 1 }],
      ['archive', 'POST', '/projects/prj/archive', { expectedVersion: 2 }],
      ['reopen', 'POST', '/projects/prj/reopen', { expectedVersion: 3 }],
    ] as const) {
      const key = crypto.randomUUID();
      // A repeated member change takes its key first and then reads the project.
      await first.query('BEGIN');
      await first.query('SELECT pg_advisory_xact_lock(hashtext($1))', [JSON.stringify([f.actors.owner!.user.id, 'project', 'prj', key])]);
      const waiting = f.request(method, path, 'owner', body, key);
      await waitForBlockedQuery(first, '%pg_advisory_xact_lock%');
      // Waiting here would leave the two requests waiting for each other. NOWAIT fails instead.
      await first.query("SELECT 1 FROM projects WHERE id='prj' FOR SHARE NOWAIT");
      await first.query('COMMIT');
      const response = await waiting;
      assert.equal(response.status, 200, `${name} ${await response.clone().text()}`);
    }
  } finally {
    await first.query('ROLLBACK');
    first.release();
  }
});

test('a save on an archived project or board is refused without waiting for its retry key', async t => {
  const f = await lifecycleFixture(t);
  const first = await f.pool.connect();
  const version = Number((await f.pool.query("SELECT version FROM cards WHERE id='card'")).rows[0].version);
  try {
    for (const place of ['projects', 'boards']) {
      await f.pool.query(`UPDATE ${place} SET archived=TRUE`);
      for (const [name, method, path, body] of [
        ['create', 'POST', '/boards/brd/cards', { title: 'New', columnId: 'col', expectedBoardVersion: await f.version() }],
        ['edit', 'PATCH', '/cards/card', { title: 'Changed', expectedVersion: version }],
        ['move', 'POST', '/cards/card/move', { expectedVersion: version, expectedBoardVersion: await f.version(), toColumnId: 'col2', previousCardId: null, nextCardId: null }],
        ['comment', 'POST', '/cards/card/comments', { body: 'Hello' }],
      ] as const) {
        const key = crypto.randomUUID();
        // Reopening a project holds its key before it locks the project. A save waiting here would close the circle.
        await first.query('BEGIN');
        await first.query('SELECT pg_advisory_xact_lock(hashtext($1))', [JSON.stringify([f.actors.owner!.user.id, 'project', 'prj', key])]);
        const response = await Promise.race([
          f.request(method, path, 'owner', body, key),
          new Promise<null>(resolve => setTimeout(resolve, 2000, null)),
        ]);
        await first.query('COMMIT');
        assert.ok(response, `${name} waited for the key with archived ${place}`);
        assert.equal(response.status, 409, `${name} ${await response.clone().text()}`);
        assert.equal((await response.json() as { error: { code: string } }).error.code, 'READ_ONLY_CONTEXT', name);
      }
      await f.pool.query(`UPDATE ${place} SET archived=FALSE`);
    }
  } finally {
    await first.query('ROLLBACK');
    first.release();
  }
});

test('a member change never waits for a board access change that already holds the project', async t => {
  const f = await lifecycleFixture(t);
  const member = f.actors.member!.user.id;
  const first = await f.pool.connect();
  try {
    for (const [method, body] of [
      ['PATCH', { role: 'viewer', status: 'active', expectedVersion: 1 }], ['DELETE', { expectedVersion: 2 }],
    ] as const) {
      // An access change takes the project first and the member second. Waiting here would close the circle.
      await first.query('BEGIN');
      await first.query("SELECT id FROM projects WHERE id='prj' FOR SHARE");
      const response = await Promise.race([
        f.request(method, `/projects/prj/members/${member}`, 'owner', body),
        new Promise<null>(resolve => setTimeout(resolve, 2000, null)),
      ]);
      await first.query('COMMIT');
      assert.ok(response, `${method} waited for the project`);
      assert.equal(response.status, 200, await response.clone().text());
    }
  } finally {
    await first.query('ROLLBACK');
    first.release();
  }
});
