import assert from 'node:assert/strict';
import test from 'node:test';
import { moveCard } from '../src/adapters/cards.ts';
import { acquireSaveLock } from '../src/adapters/rbac.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { waitForBlockedQuery } from './support/lock-wait.ts';

test('A waiting move rejects a stale board after the first move compacts the same gap', async t => {
  const f = await lifecycleFixture(t);
  await f.pool.query(`INSERT INTO cards
    (id,workspace_id,project_id,board_id,column_id,title,priority,position,state,created_at,updated_at)
    VALUES ('before','ws','prj','brd','col','Before','medium',1,'active',NOW(),NOW()),
           ('after','ws','prj','brd','col','After','medium',2,'active',NOW(),NOW()),
           ('other','ws','prj','brd','col2','Other','medium',2000,'active',NOW(),NOW())`);
  const actorId = f.actors.member!.user.id;
  const input = {
    expectedVersion: 1, expectedBoardVersion: await f.version(),
    toColumnId: 'col', previousCardId: 'before', nextCardId: 'after',
  };
  const first = await f.pool.connect();
  try {
    await first.query('BEGIN');
    const held = await acquireSaveLock(first, 'prj', actorId, 'member', 'card', [], undefined, 'card');
    const waiting = f.request('POST', '/cards/other/move', 'member', input);
    await waitForBlockedQuery(first, '%board_grants%');
    const moved = await moveCard(first, 'card', input, actorId, undefined, undefined, held);
    assert.equal(moved.position, 1500);
    await first.query('COMMIT');
    const stale = await waiting;
    assert.equal(stale.status, 409, await stale.clone().text());
    assert.equal((await stale.json() as { error: { code: string } }).error.code, 'STALE_BOARD_VERSION');
    const retry = await f.request('POST', '/cards/other/move', 'member', {
      ...input, expectedBoardVersion: await f.version(),
    });
    assert.equal(retry.status, 422, await retry.clone().text());
    const order = await f.pool.query("SELECT id, position::int FROM cards WHERE column_id='col' ORDER BY position,id");
    assert.deepEqual(order.rows, [
      { id: 'before', position: 1000 }, { id: 'card', position: 1500 }, { id: 'after', position: 2000 },
    ]);
  } finally {
    await first.query('ROLLBACK');
    first.release();
  }
});
