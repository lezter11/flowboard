import assert from 'node:assert/strict';
import test from 'node:test';
import type { Card, CardSummary } from '@flowboard/contracts';
import { MemoryStorageDriver, runWithStorageDriver } from '../src/adapters/storage.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

async function data<T>(response: Response, status = 200): Promise<T> {
  assert.equal(response.status, status, await response.clone().text());
  return (await response.json() as { data: T }).data;
}

test('duplicate resolution retains card content and uses board-scoped discovery', async (t) => {
  const f = await lifecycleFixture(t);
  const route = '/cards/card';
  const initial = await data<Card>(await f.request('GET', route));
  const original = await data<Card>(await f.request('POST', '/boards/brd/cards', 'owner', {
    title: 'Canonical work', columnId: 'col2', expectedBoardVersion: await f.version(),
  }), 201);
  const originalRequest = { expectedVersion: initial.version, duplicateOfCardId: original.id };
  const photo = await f.pool.query(
    `INSERT INTO card_images(id, workspace_id, project_id, card_id, uploader_id, filename, byte_length,
       content_type, storage_key, sha256, created_at, updated_at)
     VALUES('img_duplicate','ws','prj','card',$1,'fixture.png',10,'image/png','fixture/duplicate',$2,NOW(),NOW())`,
    [f.actors.owner!.user.id, 'a'.repeat(64)],
  );
  assert.equal(photo.rowCount, 1);
  const comment = await f.post('Historical discussion');
  await f.pool.query(
    "INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES ('card',$1,'ws','prj',NOW())",
    [f.actors.member!.user.id],
  );
  const initialStructure = await f.version();
  assert.ok((await data<CardSummary[]>(await f.request('GET', '/me/tasks?projectId=prj', 'member'))).some((card) => card.id === 'card'));

  for (const role of ['member', 'viewer', 'outsider']) {
    assert.equal((await f.request('PATCH', route, role, originalRequest)).status, role === 'outsider' ? 404 : 403);
  }
  for (const id of ['card', 'missing']) {
    assert.equal((await f.request('PATCH', route, 'owner', { ...originalRequest, duplicateOfCardId: id })).status, 400);
  }
  const otherBoard = await data<{ id: string }>(await f.request('POST', '/projects/prj/boards', 'owner', {
    name: 'Separate board',
  }), 201);
  const { rows } = await f.pool.query<{ id: string }>('SELECT id FROM columns WHERE board_id=$1 ORDER BY position LIMIT 1', [otherBoard.id]);
  const otherCard = await data<Card>(await f.request('POST', `/boards/${otherBoard.id}/cards`, 'owner', {
    title: 'Other board work', columnId: rows[0]!.id, expectedBoardVersion: 1,
  }), 201);
  assert.equal((await f.request('PATCH', route, 'owner', { ...originalRequest, duplicateOfCardId: otherCard.id })).status, 400);
  assert.equal((await f.request('PATCH', route, 'owner', { ...originalRequest, title: 'Unsaved edit' })).status, 422);

  const key = 'synthetic-card-mark-as-duplicate-key';
  const responses = await Promise.all([
    f.request('PATCH', route, 'manager', originalRequest, key),
    f.request('PATCH', route, 'manager', originalRequest, key),
  ]);
  assert.ok(responses.every(response => response.status === 200), await Promise.all(responses.map(response => response.clone().text())).then(JSON.stringify));
  const outcomes = await Promise.all(responses.map(async response => await response.json() as { data: Card; replayed?: boolean }));
  assert.equal(outcomes.filter((outcome) => outcome.replayed).length, 1);
  const marked = outcomes[0]!.data;
  assert.equal(marked.duplicateOfCardId, original.id);
  assert.deepEqual(marked.duplicateOriginal, { id: original.id, title: original.title });
  assert.equal(marked.version, initial.version + 1);
  assert.equal(marked.commentCount, 1);
  assert.equal(marked.imageCount, 1);
  assert.equal(await f.version(), initialStructure + 1);
  assert.equal((await data<Card>(await f.request('GET', route, 'viewer'))).duplicateOfCardId, original.id);
  assert.ok((await data<{ id: string }[]>(await f.request('GET', route + '/comments', 'viewer'))).some((item) => item.id === comment.id));
  const gallery = await data<{ items: { id: string }[]; totalCount: number }>(
    await runWithStorageDriver(new MemoryStorageDriver(), () => f.request('GET', route + '/images', 'viewer')),
  );
  assert.equal(gallery.totalCount, 1);
  assert.equal(gallery.items[0]?.id, 'img_duplicate');

  const list = async (path: string, actor = 'viewer') => (await data<CardSummary[]>(await f.request('GET', path, actor))).map((card) => card.id);
  assert.deepEqual(await list('/boards/brd/cards'), [original.id]);
  assert.deepEqual(await list('/boards/brd/cards?duplicates=only'), ['card']);
  assert.deepEqual(await list('/projects/prj/cards/search?query=Discussion'), []);
  assert.deepEqual(await list('/me/tasks?projectId=prj', 'member'), []);
  const overview = await data<{ cards: { active: number }; assignees: unknown[] }>(
    await f.request('GET', '/projects/prj/overview', 'viewer'),
  );
  assert.equal(overview.cards.active, 1);
  assert.deepEqual(overview.assignees, []);
  const board = await data<{ columns: { activeCardCount: number; cards: CardSummary[] }[] }>(await f.request('GET', '/boards/brd', 'viewer'));
  assert.equal(board.columns.reduce((count, column) => count + column.activeCardCount, 0), 1);
  assert.equal(board.columns.flatMap((column) => column.cards).some((card) => card.id === 'card'), false);
  const editedColumn = await data<{ activeCardCount: number; matchingCardCount: number }>(await f.request(
    'PATCH', '/boards/brd/columns/col2', 'manager',
    { name: 'Renamed column', expectedBoardVersion: await f.version() },
  ));
  assert.equal(editedColumn.activeCardCount, 1);
  assert.equal(editedColumn.matchingCardCount, 1);
  assert.equal((await f.request('GET', '/boards/brd/cards?duplicates=only', 'outsider')).status, 404);
  assert.equal((await f.request('PATCH', route, 'manager', { expectedVersion: initial.version, duplicateOfCardId: null })).status, 409);

  const trashed = await data<Card>(await f.request('POST', `/cards/${original.id}/delete`, 'owner', {
    expectedVersion: original.version, expectedBoardVersion: await f.version(),
  }));
  const afterTrash = await data<Card>(await f.request('PATCH', route, 'manager', originalRequest, key));
  assert.equal(afterTrash.duplicateOfCardId, original.id);
  assert.equal(afterTrash.duplicateOriginal, undefined);
  assert.equal((await f.request('PATCH', route, 'member', { expectedVersion: marked.version, duplicateOfCardId: null })).status, 403);
  const reopened = await data<Card>(await f.request('PATCH', route, 'owner', {
    expectedVersion: marked.version, duplicateOfCardId: null,
  }));
  assert.equal(reopened.duplicateOfCardId, undefined);
  assert.equal(reopened.commentCount, 1);
  assert.equal(reopened.imageCount, 1);
  assert.deepEqual(await list('/boards/brd/cards'), ['card']);
  assert.deepEqual(await list('/boards/brd/cards?duplicates=only'), []);
  assert.equal(trashed.state, 'trashed');
  const activities = await f.pool.query<{ action: string }>(
    "SELECT action FROM activity_log WHERE card_id='card' AND action IN ('card_marked_duplicate','card_duplicate_reopened') ORDER BY created_at",
  );
  assert.deepEqual(activities.rows.map(({ action }) => action), ['card_marked_duplicate', 'card_duplicate_reopened']);
  const stored = await f.pool.query('SELECT response_body FROM idempotency_receipts WHERE idempotency_key=$1', [key]);
  assert.deepEqual(stored.rows[0]?.response_body, { data: { id: 'card' } });
});

test('opposite marks serialize, and canonical cards cannot be marked while duplicates reference them', async (t) => {
  const f = await lifecycleFixture(t);
  const original = await data<Card>(await f.request('POST', '/boards/brd/cards', 'owner', {
    title: 'Canonical work', columnId: 'col2', expectedBoardVersion: await f.version(),
  }), 201);
  const third = await data<Card>(await f.request('POST', '/boards/brd/cards', 'owner', {
    title: 'Separate work', columnId: 'col2', expectedBoardVersion: await f.version(),
  }), 201);
  const outcomes = await Promise.all([
    f.request('PATCH', '/cards/card', 'owner', { expectedVersion: 1, duplicateOfCardId: original.id }),
    f.request('PATCH', `/cards/${original.id}`, 'manager', { expectedVersion: 1, duplicateOfCardId: 'card' }),
  ]);
  assert.equal(outcomes.filter((response) => response.status === 200).length, 1);
  const winner = await data<Card>(outcomes.find((response) => response.status === 200)!);
  const canonical = winner.duplicateOfCardId!;
  assert.equal((await f.request('PATCH', `/cards/${canonical}`, 'owner', { expectedVersion: 1, duplicateOfCardId: third.id })).status, 409);
  assert.equal((await f.request('PATCH', `/cards/${third.id}`, 'owner', { expectedVersion: 1, duplicateOfCardId: winner.id })).status, 400);
  assert.equal((await f.request('GET', `/boards/brd/columns/col2/placement?movingCardId=${winner.id}&at=first`)).status, 404);
  await data<Card>(await f.request('PATCH', `/cards/${third.id}`, 'owner', { expectedVersion: 1, duplicateOfCardId: canonical }));
  const firstPage = await f.request('GET', '/boards/brd/cards?duplicates=only&limit=1', 'viewer');
  assert.equal(firstPage.status, 200);
  const { nextCursor } = await firstPage.json() as { nextCursor: string };
  assert.ok(nextCursor);
  assert.equal((await f.request('GET', `/boards/brd/cards?cursor=${encodeURIComponent(nextCursor)}`, 'viewer')).status, 409);
  assert.equal((await f.request('GET', `/boards/brd/cards?duplicates=only&cursor=${encodeURIComponent(nextCursor)}`, 'viewer')).status, 200);
  await f.pool.query("UPDATE boards SET archived=TRUE WHERE id='brd'");
  assert.equal((await f.request('PATCH', `/cards/${winner.id}`, 'manager', { expectedVersion: winner.version, duplicateOfCardId: null })).status, 409);

});
