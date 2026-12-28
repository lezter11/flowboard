import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error The operator command is a plain JavaScript module.
import { removeAccount } from '../../../scripts/lib/account-removal.mjs';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('approval follows the selected board viewer and serializes competing decisions', async t => {
  const f = await lifecycleFixture(t, false, true);
  const path = '/cards/card/approval';
  const approverId = f.actors.viewer!.user.id;
  const ask = { action: 'request', approverId, expectedVersion: 1 };
  const decide = { action: 'approved', expectedVersion: 2 };
  assert.equal((await f.request('POST', path, 'viewer', ask)).status, 403);
  assert.equal((await f.request('POST', path, 'member', { ...ask, approverId: f.actors.outsider!.user.id })).status, 404);
  const listed = await f.request('GET', '/cards/card/approvers', 'member');
  assert.equal(listed.status, 200);
  const choices = (await listed.json() as {data: {id: string}[]}).data.map(person => person.id);
  assert.ok(choices.includes(approverId));
  assert.ok(!choices.includes(f.actors.outsider!.user.id));
  const sent = await f.request('POST', path, 'member', ask);
  assert.equal(sent.status, 200, await sent.clone().text());
  assert.equal((await f.request('POST', path, 'owner', decide)).status, 403);
  const results = await Promise.all(['approved', 'changes'].map(action =>
    f.request('POST', path, 'viewer', { ...decide, action })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal((await f.pool.query("SELECT id FROM notifications WHERE card_id='card' AND type='system'")).rowCount, 2);
  assert.equal((await f.pool.query("SELECT id FROM activity_log WHERE card_id='card' AND safe_changes ? 'approval'")).rowCount, 2);
  await f.pool.query("UPDATE cards SET column_id='col', version=version+1 WHERE id='card'");
  assert.ok((await f.pool.query("SELECT approval FROM cards WHERE id='card'")).rows[0].approval);
  await f.pool.query("UPDATE cards SET title='Revised',version=version+1 WHERE id='card'");
  const revised = await f.pool.query("SELECT approval FROM cards WHERE id='card'");
  assert.equal(revised.rows[0].approval, null);
  assert.equal((await f.request('POST', path, 'manager', { ...ask, expectedVersion: 5 })).status, 200);
  await f.pool.query("DELETE FROM board_grants WHERE board_id='brd' AND user_id=$1", [approverId]);
  assert.equal((await f.request('POST', path, 'viewer', { ...decide, expectedVersion: 6 })).status, 404);
});

test('before approval rollout card reads work and requests fail calmly', async t => {
  const f = await lifecycleFixture(t, 41);
  const card = await f.request('GET', '/cards/card');
  assert.equal(card.status, 200);
  assert.equal((await card.json() as {data: {approval?: unknown}}).data.approval, undefined);
  assert.equal((await f.request('POST', '/cards/card/approval', 'owner',
    { action: 'request', approverId: f.actors.viewer!.user.id, expectedVersion: 1 })).status, 409);
});

test('approval waits for account suspension before taking a membership lock', async t => {
  const f = await lifecycleFixture(t);
  const viewer = f.actors.viewer!.user;
  const operator = await f.pool.connect();
  try {
    // Pause the real removal immediately after its user lock. The waiting HTTP
    // connection must leave the membership free for the operator to update.
    let signalLocked!: () => void;
    let releaseLock!: () => void;
    const locked = new Promise<void>(resolve => { signalLocked = resolve; });
    const resume = new Promise<void>(resolve => { releaseLock = resolve; });
    const removal = removeAccount({
      async query(sql: string, args: unknown[]) {
        const result = await operator.query(sql, args);
        if (sql.includes('FROM users WHERE id = $1 FOR UPDATE')) {
          signalLocked();
          await resume;
        }
        return result;
      },
    }, viewer.email, { suspend: true });
    await Promise.race([locked, removal.then(() => assert.fail('missing user lock'))]);
    const request = f.request('POST', '/cards/card/approval', 'member',
      { action:'request', approverId:viewer.id, expectedVersion:1 });
    try {
      for (let i = 0; i < 100; i++) {
        await operator.query('SELECT pg_stat_clear_snapshot()');
        const blocked = await operator.query(`SELECT 1 FROM pg_stat_activity
          WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid)) AND query LIKE '%FROM users%FOR SHARE%'`);
        if (blocked.rowCount) break;
        if (i === 99) assert.fail('approval never waited on the user');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    } finally {
      releaseLock();
      await removal;
    }
    assert.equal((await request).status, 404);
    assert.equal((await f.pool.query("SELECT approval FROM cards WHERE id='card'")).rows[0].approval, null);
  } finally {
    operator.release();
  }
});

test('board snapshot and card list include approval metadata', async t => {
  const f = await lifecycleFixture(t, false, true);
  const approverId = f.actors.viewer!.user.id;
  const requesterId = f.actors.member!.user.id;
  const sent = await f.request('POST', '/cards/card/approval', 'member', {
    action: 'request', approverId, expectedVersion: 1,
  });
  assert.equal(sent.status, 200);
  const expected = { status: 'pending', approverId, requesterId };
  const snapshotRes = await f.request('GET', '/boards/brd', 'member');
  assert.equal(snapshotRes.status, 200);
  const snapshot = (await snapshotRes.json()) as { data: { columns: { cards: { id: string; approval?: unknown }[] }[] } };
  const snapCard = snapshot.data.columns.flatMap(col => col.cards).find(card => card.id === 'card');
  assert.deepEqual(snapCard?.approval, expected);
  const listRes = await f.request('GET', '/boards/brd/cards', 'member');
  assert.equal(listRes.status, 200);
  const list = (await listRes.json()) as { data: { id: string; approval?: unknown }[] };
  assert.deepEqual(list.data.find(card => card.id === 'card')?.approval, expected);
});

test('approvers include B-23 nameSuffix and support name filtering', async t => {
  const f = await lifecycleFixture(t, false, true);
  const managerId = f.actors.manager!.user.id;
  const viewerId = f.actors.viewer!.user.id;
  await f.pool.query("UPDATE users SET display_name='Sam Lee' WHERE id=ANY($1::text[])", [[managerId, viewerId]]);
  await f.pool.query("UPDATE project_memberships SET created_at=NOW()-INTERVAL '1 hour' WHERE project_id='prj' AND user_id=$1", [managerId]);
  const full = await f.request('GET', '/cards/card/approvers', 'member');
  assert.equal(full.status, 200);
  const people = ((await full.json()) as { data: { id: string; name: string; nameSuffix?: number }[] }).data;
  assert.equal(people.find(p => p.id === managerId)?.nameSuffix, undefined);
  assert.equal(people.find(p => p.id === viewerId)?.nameSuffix, 2);
  const filtered = await f.request('GET', '/cards/card/approvers?q=sam', 'member');
  assert.equal(filtered.status, 200);
  const matches = ((await filtered.json()) as { data: { id: string; name: string; nameSuffix?: number }[] }).data;
  assert.equal(matches.length, 2);
  assert.equal(matches.find(p => p.id === managerId)?.nameSuffix, undefined);
  assert.equal(matches.find(p => p.id === viewerId)?.nameSuffix, 2);
  const empty = await f.request('GET', '/cards/card/approvers?q=nobody-here', 'member');
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { data: [] });
  assert.equal((await f.request('GET', `/cards/card/approvers?q=${encodeURIComponent('a\0b')}`, 'member')).status, 422);
});

test('content edit before approval decision returns 409 VERSION_CONFLICT instead of 403', async t => {
  const f = await lifecycleFixture(t, false, true);
  const approverId = f.actors.viewer!.user.id;
  assert.equal((await f.request('POST', '/cards/card/approval', 'member', {
    action: 'request', approverId, expectedVersion: 1,
  })).status, 200);
  assert.equal((await f.request('PATCH', '/cards/card', 'manager', {
    expectedVersion: 2, title: 'Updated after request',
  })).status, 200);
  const stale = await f.request('POST', '/cards/card/approval', 'viewer', {
    action: 'approved', expectedVersion: 2,
  });
  assert.equal(stale.status, 409);
  assert.equal(((await stale.json()) as { error: { code: string } }).error.code, 'VERSION_CONFLICT');
  const wrongActor = await f.request('POST', '/cards/card/approval', 'owner', {
    action: 'approved', expectedVersion: 3,
  });
  assert.equal(wrongActor.status, 403);
});

test('approval routes refuse cross-site requests and PATs', async t => {
  const f = await lifecycleFixture(t, false, true);
  const csrf = await f.app.request('http://localhost/api/v1/cards/card/approval', {
    method: 'POST',
    headers: {
      cookie: `flowboard_session=${f.actors.member!.session.id}`,
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action: 'request', approverId: f.actors.viewer!.user.id, expectedVersion: 1 }),
  });
  assert.equal(csrf.status, 403);
  const { token } = await createPersonalAccessToken(f.pool, {
    userId: f.actors.member!.user.id, name: 'Approval PAT', projectId: 'prj', scopes: ['cards:read', 'cards:change'], expiresInDays: 1,
  });
  assert.equal((await f.app.request('http://localhost/api/v1/cards/card/approvers', {
    headers: { authorization: `Bearer ${token}` },
  })).status, 403);
  assert.equal((await f.app.request('http://localhost/api/v1/cards/card/approval', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'request', approverId: f.actors.viewer!.user.id, expectedVersion: 1 }),
  })).status, 403);
});
