import assert from 'node:assert/strict';
import test from 'node:test';
import type { Card, UpdateCardInput } from '@flowboard/contracts';
import { createCardDraftSessions } from '../src/lib/card-drafts.ts';
import { createTickSave } from '../src/lib/tick-save.ts';

const card = { id: 'card', workspaceId: 'w', projectId: 'p', boardId: 'b', columnId: 'c', title: 'Title', description: '- [ ] a\n- [ ] b', priority: 'low', dueDate: null, assigneeIds: [], position: 0, version: 2,
  state: 'active', deletedAt: null, deletedBy: null, restoreUntil: null, commentCount: 0, imageCount: 0, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } as Card;
const A = '- [x] a\n- [ ] b';
const AB = '- [x] a\n- [x] b';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup() {
  const session = createCardDraftSessions().forCard('actor', card);
  const sent: Array<{ input: UpdateCardInput; key: string; answer: (version: number) => void; fail: (error: unknown) => void }> = [];
  const failures: unknown[] = [];
  const pending: boolean[] = [];
  const tick = createTickSave(session, (input, key) => new Promise((resolve, reject) => { sent.push({ input, key, answer: (version) => resolve({ data: { version } }), fail: reject }); }),
    { pending: (now) => pending.push(now), saved: () => undefined, failed: (error) => failures.push(error) });
  return { session, sent, failures, pending, tick };
}

test('a tick sends only the description and version, and leaves other unsaved fields unsaved', async () => {
  const { session, sent, tick, pending } = setup();
  session.edit({ title: 'My new title', priority: 'high' });
  tick(A);
  await settle();
  assert.deepEqual(sent.map((s) => s.input), [{ description: A, expectedVersion: 2 }]);
  session.edit({ dueDate: '2026-12-31' });
  sent[0]!.answer(3);
  await settle();
  const { draft, base, version } = session.get();
  assert.deepEqual([base.description, base.title, base.priority, version], [A, 'Title', 'low', 3]);
  assert.deepEqual([draft.description, draft.title, draft.priority, draft.dueDate], [A, 'My new title', 'high', '2026-12-31']);
  assert.equal(session.hasUnsaved(), true);
  assert.deepEqual(pending, [true, false]);
});

test('quick ticks during a save go out together afterwards, with the new version', async () => {
  const { session, sent, tick } = setup();
  tick(A);
  await settle();
  tick(AB);
  await settle();
  assert.equal(sent.length, 1);
  // The poll may bring the first tick back before its own answer arrives.
  session.observe({ ...card, description: A, version: 3 });
  sent[0]!.answer(3);
  await settle();
  assert.equal(session.get().conflict, false);
  assert.deepEqual(sent[1]!.input, { description: AB, expectedVersion: 3 });
  assert.notEqual(sent[1]!.key, sent[0]!.key);
  sent[1]!.answer(4);
  await settle();
  assert.equal(session.hasUnsaved(), false);
  assert.equal(session.get().version, 4);
});

test('typed description text is never saved by a tick', async () => {
  const { session, sent, tick } = setup();
  session.edit({ description: `${card.description}\nhalf a sent` });
  tick(`${A}\nhalf a sent`);
  await settle();
  assert.equal(sent.length, 0);
  assert.equal(session.get().draft.description, `${A}\nhalf a sent`);

  const second = setup();
  second.tick(A);
  await settle();
  second.session.edit({ description: `${A}\ntyped during the save` });
  second.tick(`${AB}\ntyped during the save`);
  second.sent[0]!.answer(3);
  await settle();
  assert.equal(second.sent.length, 1);
  assert.equal(second.session.get().draft.description, `${AB}\ntyped during the save`);
  assert.equal(second.session.hasUnsaved(), true);
});

test('a version conflict keeps the tick as an unsaved change and shows the usual conflict', async () => {
  const { session, sent, tick, failures } = setup();
  tick(A);
  await settle();
  sent[0]!.fail(Object.assign(new Error('stale'), { status: 409 }));
  await settle();
  assert.equal(failures.length, 1);
  assert.equal(session.fields.unresolved(), false);
  assert.equal(session.get().fieldInput, null);
  session.observe({ ...card, description: 'Someone else wrote this', version: 3 });
  assert.equal(session.get().conflict, true);
  assert.equal(session.get().draft.description, A);
  tick(AB);
  await settle();
  assert.equal(sent.length, 1, 'nothing is sent while a conflict is open');
});

test('a lost answer keeps the original request for Try again and does not guess', async () => {
  const { session, sent, tick } = setup();
  tick(A);
  await settle();
  sent[0]!.fail(Object.assign(new Error('gone'), { status: 0 }));
  await settle();
  assert.equal(session.fields.unresolved(), true);
  assert.deepEqual(session.get().fieldInput, { description: A, expectedVersion: 2 });
  tick(AB);
  await settle();
  assert.equal(sent.length, 1);
  const keys: string[] = [];
  await session.fields.retry(async (input, key) => { keys.push(key); assert.equal(input.description, A); return { data: { version: 3 } }; });
  session.fieldsSaved(3);
  assert.deepEqual(keys, [sent[0]!.key]);
  assert.equal(session.get().base.description, A);
  assert.equal(session.get().draft.description, AB, 'the later tick is still there, unsaved');
});

test('a tick on a card with a due date keeps the date, now and in the next save', async () => {
  const session = createCardDraftSessions().forCard('actor', { ...card, dueDate: '2026-12-31' });
  const tick = createTickSave(session, async () => ({ data: { version: 3 } }), { pending: () => undefined, saved: () => undefined, failed: () => undefined });
  tick(A);
  await settle();
  assert.equal(session.get().base.dueDate, '2026-12-31');
  assert.equal(session.get().draft.dueDate, '2026-12-31');
  assert.equal(session.hasUnsaved(), false);
  session.discard();
  assert.equal(session.get().draft.dueDate, '2026-12-31');
});
