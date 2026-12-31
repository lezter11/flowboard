import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('member save statement ceilings include authentication and transaction control', async t => {
  const f = await lifecycleFixture(t);
  const original = pg.Client.prototype.query;
  const sql: string[] = [];
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, query: string | pg.QueryConfig, ...args: unknown[]) {
    sql.push(typeof query === 'string' ? query : query.text);
    return Reflect.apply(original, this, [query, ...args]);
  });

  async function save(method: string, path: string, body: object, ceiling: number) {
    sql.length = 0;
    const response = await f.request(method, path, 'member', body);
    const result = await response.json() as { data: { id: string } };
    assert.ok(response.ok, JSON.stringify(result));
    assert.equal(sql[1], 'BEGIN');
    assert.equal(sql.at(-1), 'COMMIT');
    assert.equal(sql.length, ceiling, path + ' ' + sql.map(q => q.slice(0, 30)).join(', '));
    return result.data.id;
  }

  // The first activity probe shares the lock query even when assignment needs an alert.
  await save('POST', '/boards/brd/cards', { title: 'New', assigneeIds: [f.actors.manager!.user.id], columnId: 'col2', expectedBoardVersion: await f.version() }, 10);
  await save('POST', '/boards/brd/cards', { title: 'More', columnId: 'col2', expectedBoardVersion: await f.version() }, 9);
  await save('PATCH', '/cards/card', { title: 'Edit', expectedVersion: 1 }, 9);
  await save('PATCH', '/cards/card', { assigneeIds: [f.actors.manager!.user.id], expectedVersion: 2 }, 10);
  // Undo must close due alerts and compact the original gap in the same budget.
  await f.pool.query("UPDATE columns SET category='done' WHERE id='col2'");
  await f.pool.query("UPDATE cards SET position=CASE WHEN id='card' THEN 1 ELSE position END");
  await save('POST', '/cards/card/move', {
    expectedVersion: 3, expectedBoardVersion: await f.version(), toColumnId: 'col', previousCardId: null, nextCardId: null,
  }, 10);
  await f.pool.query("UPDATE cards SET position=1 WHERE column_id='col2' AND position=2000");
  await save('POST', '/cards/card/move-undo', { expectedVersion: 4, expectedBoardVersion: await f.version() }, 10);
  const id = await save('POST', '/cards/card/comments', { body: 'First' }, 9);
  await save('PATCH', '/comments/' + id, { body: 'Edited', expectedVersion: 1 }, 10);
});
