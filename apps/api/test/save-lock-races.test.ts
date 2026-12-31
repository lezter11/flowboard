import assert from 'node:assert/strict';
import test from 'node:test';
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
