import assert from 'node:assert/strict';
import test from 'node:test';
import { boardSnapshotResponseSchema, cardListResponseSchema, type CardListResponse } from '@flowboard/contracts';
import { checklistCount, checklistItems } from '../../web/src/lib/checklist.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';

type Fixture = Awaited<ReturnType<typeof lifecycleFixture>>;

async function seed(f: Fixture, id: string, values: { due?: string; description?: string; priority?: string; position: number }) {
  await f.pool.query(`INSERT INTO cards(id,workspace_id,project_id,board_id,column_id,title,description,priority,due_date,position,state,created_at,updated_at)
    VALUES($1,'ws','prj','brd','col2',$1,$2,$3,$4,$5,'active',NOW(),NOW())`, [id, values.description ?? '', values.priority ?? 'low', values.due ?? null, values.position]);
}
async function page(f: Fixture, query: string, actor = 'viewer'): Promise<CardListResponse> {
  const response = await f.request('GET', `/boards/brd/cards?${query}`, actor);
  assert.equal(response.status, 200, await response.clone().text());
  return cardListResponseSchema.parse(await response.json());
}
const ids = (list: CardListResponse) => list.data.map((card) => card.id);

test('the due date range includes both ends, combines with other filters and pages safely', async (t) => {
  const f = await lifecycleFixture(t);
  await seed(f, 'before', { due: '2028-01-30', position: 2000 });
  await seed(f, 'first', { due: '2028-01-31', position: 3000, priority: 'high' });
  await seed(f, 'leap', { due: '2028-02-29', position: 4000 });
  await seed(f, 'last', { due: '2028-03-05', position: 5000 });
  await seed(f, 'after', { due: '2028-03-06', position: 6000 });
  await seed(f, 'nodate', { position: 7000 });
  await seed(f, 'trashed', { due: '2028-02-10', position: 8000 });
  assert.equal((await f.request('POST', '/cards/trashed/delete', 'owner', { expectedVersion: 1, expectedBoardVersion: await f.version() })).status, 200);
  const range = 'dueFrom=2028-01-31&dueTo=2028-03-05';
  assert.deepEqual(ids(await page(f, range)), ['first', 'leap', 'last']);
  assert.deepEqual((await page(f, range)).data.map((card) => card.dueDate), ['2028-01-31', '2028-02-29', '2028-03-05']);
  assert.deepEqual(ids(await page(f, 'dueFrom=2028-03-05')), ['last', 'after']);
  assert.deepEqual(ids(await page(f, 'dueTo=2028-01-31')), ['before', 'first']);
  assert.deepEqual(ids(await page(f, `${range}&priority=high`)), ['first']);
  assert.deepEqual(ids(await page(f, `${range}&columnId=col2&query=lea`)), ['leap']);
  assert.deepEqual(ids(await page(f, `${range}&due=none`)), []);
  assert.deepEqual(ids(await page(f, 'dueFrom=2028-03-05&dueTo=2028-01-31')), [], 'a reversed range matches nothing');

  const one = await page(f, `${range}&limit=2`);
  assert.deepEqual(ids(one), ['first', 'leap']);
  assert.ok(one.nextCursor);
  const cursor = encodeURIComponent(one.nextCursor);
  assert.deepEqual(ids(await page(f, `${range}&limit=2&cursor=${cursor}`)), ['last']);
  for (const other of ['', 'dueFrom=2028-01-31&dueTo=2028-03-06&', 'dueFrom=2028-01-31&']) {
    assert.equal((await f.request('GET', `/boards/brd/cards?${other}limit=2&cursor=${cursor}`, 'viewer')).status, 409, 'a cursor belongs to one range');
  }
  for (const bad of ['dueFrom=2027-02-29', 'dueTo=2028-13-01', 'dueFrom=2028-1-1', 'dueFrom=', 'dueFrom=2028-01-31T00:00:00Z']) {
    assert.equal((await f.request('GET', `/boards/brd/cards?${bad}`, 'viewer')).status, 422, bad);
  }
});

test('someone without the board learns nothing from the range or the counts', async (t) => {
  const f = await lifecycleFixture(t);
  await seed(f, 'secret', { due: '2028-02-10', position: 2000, description: '- [x] secret step' });
  await f.pool.query(`DELETE FROM board_grants WHERE user_id=$1`, [f.actors.member!.user.id]);
  const missing = await f.request('GET', '/boards/nope/cards?dueFrom=2028-02-01&dueTo=2028-02-28', 'outsider');
  for (const actor of ['outsider', 'member']) for (const path of ['/boards/brd/cards?dueFrom=2028-02-01&dueTo=2028-02-28', '/boards/brd/cards?dueFrom=bad', '/boards/brd']) {
    const response = await f.request('GET', path, actor);
    assert.equal(response.status, 404, `${actor} ${path}`);
    const body = await response.text();
    assert.ok(!body.includes('secret'));
    assert.equal(JSON.parse(body).error?.code, JSON.parse(await missing.clone().text()).error?.code);
  }
});

const TEXTS: Record<string, string> = {
  plain: 'No list here [x]', mixed: 'Intro\n- [ ] one\n* [x] two\n+ [X] three\n  - [ ] child\n\t- [x] tab', crlf: 'a\r\n- [ ] one\r\n- [x] two\r\n- [ ]\r\n- [ ]   \r\n',
  lookalike: '- [] a\n- [y] b\n-[ ] c\n- [ ]d\n[ ] e\n1. [ ] f\nsee - [ ] g\n> - [ ] h', fenced: '- [ ] real\n```md\n- [ ] sample\n  ```\n- [x] after', open: '- [x] real\n```\n- [ ] sample',
  inline: '```inline```\n- [ ] item', quotes: "- [x] it's \\ $1 ''\n- [ ] 100%", markup: '<b>\n- [x] x</b>\n- [ ] ☑ émoji 🎉', long: `${'- [x] a\n'.repeat(1500)}- [ ] b`, spaces: '-  [x]   wide  \n-\t[ ]\ttabbed',
  notext: '- [ ] \u00a0', trailing: '- [ ] one\n\n\n',
};

test('board cards carry checklist counts that agree with the editor, and never the description', async (t) => {
  const f = await lifecycleFixture(t);
  let position = 2000;
  for (const [id, description] of Object.entries(TEXTS)) await seed(f, id, { description, due: '2028-02-10', position: position += 1000 });
  const snapshot = await f.request('GET', '/boards/brd?cardLimitPerColumn=15', 'viewer');
  const raw = await snapshot.text();
  assert.equal(snapshot.status, 200, raw);
  const board = boardSnapshotResponseSchema.parse(JSON.parse(raw)).data;
  const shown = board.columns.flatMap((column) => column.cards);
  const listed = (await page(f, 'dueFrom=2028-02-10&dueTo=2028-02-10&limit=100')).data;
  for (const [id, description] of Object.entries(TEXTS)) {
    const count = checklistCount(checklistItems(description));
    const expected = count.total ? count : undefined;
    for (const cards of [shown, listed]) assert.deepEqual(cards.find((card) => card.id === id)?.checklist, expected, id);
  }
  assert.equal(shown.find((card) => card.id === 'card')?.checklist, undefined);
  assert.equal(shown.find((card) => card.id === 'mixed')?.descriptionExcerpt, 'Intro one two three child tab', 'the excerpt reads as words');
  assert.ok(shown.every((card) => !('description' in card)) && !raw.includes('checklist_total'));
});

test('counting stays fast on the largest and most awkward descriptions', async (t) => {
  const f = await lifecycleFixture(t);
  const texts = ['```a\n'.repeat(3999), '- [ ] x\n'.repeat(2499), ' '.repeat(19_000) + '[', '\t \n'.repeat(6000) + '- [x] a', '- [ ]  '.repeat(2800), '`'.repeat(19_990) + '['];
  for (const [at, description] of texts.entries()) await seed(f, `big${at}`, { description, position: 2000 + at });
  // A full page of the largest checklists, not just one of them.
  for (let at = 0; at < 60; at++) await seed(f, `full${at}`, { description: '- [ ] a\n'.repeat(2499), position: 3000 + at });
  const started = performance.now();
  const response = await f.request('GET', '/boards/brd?cardLimitPerColumn=15', 'owner');
  assert.equal(response.status, 200);
  assert.ok(performance.now() - started < 2000);
  const list = await f.request('GET', '/boards/brd/cards?limit=100', 'owner');
  assert.equal(list.status, 200, await list.clone().text());
  assert.ok((await list.json() as { data: unknown[] }).data.length > 60);
  assert.ok(performance.now() - started < 3000);
});
