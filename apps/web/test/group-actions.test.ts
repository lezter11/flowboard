import assert from 'node:assert/strict';
import test from 'node:test';
import { allBoardGrants, allPeople, grantPeople, invitationRows, inviteRows } from '../src/lib/group-actions.ts';

test('paste validates each address and retry reuses the key after an uncertain result', async () => {
  const rows = invitationRows('A@test.org, a@test.org; bad\nb@test.org\nc@test.org');
  assert.deepEqual(rows.map(row => row.retry), [true, false, false, true, true]);
  const calls: string[] = [];
  await inviteRows(rows, async (email, key) => {
    calls.push(key);
    if (email === 'b@test.org') throw new Error('sensitive response');
  }, updated => {rows.splice(0, rows.length, ...updated);}, () => true);
  assert.equal(rows[0]?.retry, false);
  assert.equal(rows[1]?.status, 'Duplicate');
  assert.doesNotMatch(rows[3]!.status, /sensitive/);
  assert.deepEqual(calls, [rows[0]!.key, rows[3]!.key]);
  await inviteRows(rows, async (_, key) => { calls.push(key); }, () => {}, () => true);
  assert.deepEqual(calls.slice(2), [rows[3]!.key, rows[4]!.key]);
});

test('closing the dialog stops the next address', async () => {
  let sent = 0;
  await inviteRows(invitationRows('a@test.org;b@test.org'), async () => ++sent, () => {}, () => !sent);
  assert.equal(sent, 1);
});

test('board changes keep exact revisions, skip duplicate selections and stop at a conflict', async () => {
  const saved:string[] = [];
  const revisions:string[] = [];
  await assert.rejects(grantPeople(['a','a','b','c','d'], '9007199254740993', async (id, revision) => {
    revisions.push(revision);
    if (id === 'c') throw new Error('Board changed');
    return id === 'a';
  }, uid => saved.push(uid)), /Board changed/);
  assert.deepEqual(saved, ['a','b']);
  assert.deepEqual(revisions,['9007199254740993','9007199254740994','9007199254740994']);
});


test('600 people and an inherited owner remain reachable through bounded picker and board pages', async () => {
  const ids = Array.from({length: 601}, (_, i) => String(i));
  const people = await allPeople(async after => {
    const start = after ? Number(after) + 1 : 0;
    const data = ids.slice(start, start+100).map(id => ({id}));
    return {data, nextCursor: start+100 < ids.length ? data.at(-1)!.id : null};
  });
  assert.deepEqual(people.data.map(person => person.id), ids);
  const grants = await allBoardGrants(async after => {
    const start = Number(after);
    const grants = ids.slice(start+1, start+101).map(userId => ({userId}));
    return {grants, accessRevision:'51', nextCursor:start < 500 ? grants.at(-1)!.userId : null};
  });
  assert.deepEqual(grants.grants.map(grant => grant.userId), ids.slice(1));
});

test('board access refuses mixed revisions and picker loops have a bound', async () => {
  await assert.rejects(allBoardGrants(async after => ({
    grants: [{userId:'x'}], accessRevision: after ? '2':'1', nextCursor: 'x',
  })), /changed/);
  await assert.rejects(allPeople(async () => ({data:[{id:'x'}],nextCursor:'x'})), /changed/);
});

test('definitive invitation refusals are non-retryable with plain messages and never leak server text', async () => {
  const rows = invitationRows('a@test.org;b@test.org;c@test.org;d@test.org');
  const seen: string[] = [];
  await inviteRows(rows, async (email) => {
    seen.push(email);
    if (email === 'a@test.org') throw Object.assign(new Error('raw sql leak'), { status: 400, code: 'ALREADY_MEMBER' });
    if (email === 'b@test.org') throw Object.assign(new Error('raw duplicate leak'), { status: 400, code: 'INVITATION_ALREADY_EXISTS' });
    if (email === 'c@test.org') throw Object.assign(new Error('raw validation leak'), { status: 422, code: 'VALIDATION_ERROR' });
    throw Object.assign(new Error('raw denied leak'), { status: 403, code: 'FORBIDDEN' });
  }, updated => { rows.splice(0, rows.length, ...updated); }, () => true);
  assert.deepEqual(seen, ['a@test.org', 'b@test.org', 'c@test.org', 'd@test.org']);
  assert.deepEqual(rows.map(row => row.retry), [false, false, false, false]);
  assert.equal(rows[0]?.status, 'Already in this project.');
  assert.equal(rows[1]?.status, 'Already has a pending invitation.');
  assert.equal(rows[2]?.status, 'Not sent. Check this address and try again.');
  assert.equal(rows[3]?.status, 'Access denied.');
  assert.doesNotMatch(rows.map(r => r.status).join(' '), /raw|leak/);

  for (const [code, details, expected] of [
    ['QUOTA_EXCEEDED', { scope: 'members' }, 'This project is full.'],
    ['QUOTA_EXCEEDED', { scope: 'pending_invitations' }, 'Pending invitation limit reached.'],
    ['READ_ONLY_CONTEXT', {}, 'This project is archived.'],
    ['NAME_REQUIRED', {}, 'Add your name in Settings first.'],
  ] as const) {
    const batch = invitationRows('first@test.org;second@test.org');
    const called: string[] = [];
    await inviteRows(batch, async (email) => {
      called.push(email);
      throw Object.assign(new Error('sensitive'), { status: 409, code, details });
    }, updated => { batch.splice(0, batch.length, ...updated); }, () => true);
    assert.deepEqual(called, ['first@test.org']);
    assert.equal(batch[0]?.retry, false);
    assert.equal(batch[0]?.status, expected);
    assert.equal(batch[1]?.retry, true);
  }
});
