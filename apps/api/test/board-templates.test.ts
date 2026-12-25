import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD_TEMPLATES } from '@flowboard/contracts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

test('a board starts with the columns of its template, once per request, for owners and managers only', async t => {
  const f = await lifecycleFixture(t);
  const columns = async (board: string) => (await f.pool.query('SELECT name,category,color FROM columns WHERE board_id=$1 ORDER BY position', [board])).rows;
  // A project holds a limited number of boards, so this covers a few; the contract test checks every template.
  for (const template of BOARD_TEMPLATES.filter(t => ['simple', 'software', 'design'].includes(t.id))) {
    const response = await f.request('POST', '/projects/prj/boards', 'owner', { name: `Board ${template.id}`, template: template.id });
    assert.equal(response.status, 201, await response.clone().text());
    assert.deepEqual(await columns((await response.json() as { data: { id: string } }).data.id), template.columns);
  }
  const plain = await f.request('POST', '/projects/prj/boards', 'manager', { name: 'Plain' });
  assert.deepEqual(await columns((await plain.json() as { data: { id: string } }).data.id), BOARD_TEMPLATES[0]!.columns);

  const key = 'template-retry-key-0001';
  const twice = await Promise.all([0, 1].map(() => f.request('POST', '/projects/prj/boards', 'owner', { name: 'Once', template: 'event' }, key)));
  assert.deepEqual(twice.map(r => r.status), [201, 201]);
  assert.equal((await f.request('POST', '/projects/prj/boards', 'owner', { name: 'Once', template: 'design' }, key)).status, 409);
  assert.equal((await f.pool.query("SELECT 1 FROM boards WHERE name='Once'")).rowCount, 1);
  assert.equal((await f.request('POST', '/projects/prj/boards', 'member', { name: 'No', template: 'design' })).status, 403);
  assert.equal((await f.request('POST', '/projects/prj/boards', 'outsider', { name: 'No', template: 'design' })).status, 404);
  assert.notEqual((await f.request('POST', '/projects/prj/boards', 'owner', { name: 'No', template: 'unknown' })).status, 201);
});
