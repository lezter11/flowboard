import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CardSummary, ColumnSummary } from '@flowboard/contracts';
import { mergeColumns } from '../src/lib/board-merge.ts';
import { mergeColumnCards } from '../src/lib/board-pages.ts';
import { sameList, sameMap } from '../src/lib/stable.ts';

const card = (id: string, position: number, version = 1) => ({ id, boardId: 'b1', columnId: 'c1', title: id, position, version }) as CardSummary;
const column = (id: string, position: number, cards: CardSummary[]) => ({ id, name: id, position, category: 'todo', cards, activeCardCount: cards.length, matchingCardCount: cards.length, nextCursor: null }) as unknown as ColumnSummary;

test('unchanged lists and maps keep their identity, changed ones do not', () => {
  const a = card('a', 1), b = card('b', 2);
  const list = [a, b];
  assert.equal(sameList(list, [a, b]), list);
  const changed = [a, card('b', 2)];
  assert.equal(sameList(list, changed), changed);
  assert.notEqual(sameList(list, [a]), list);
  const map = new Map([['a', a]]);
  assert.equal(sameMap(map, new Map([['a', a]])), map);
  assert.notEqual(sameMap(map, new Map([['a', b]])), map);
  assert.notEqual(sameMap(map, new Map([['x', a]])), map);
  assert.notEqual(sameMap(new Map<string, CardSummary | undefined>([['a', undefined]]), new Map<string, CardSummary | undefined>([['b', undefined]])).has('a'), true);
});

test('a refresh that changes one column leaves the other column objects alone', () => {
  const one = column('One', 1, [card('a', 1)]), two = column('Two', 2, [card('b', 1)]);
  const source = (columns: ColumnSummary[]) => [{ id: 'b1', name: 'B', isArchived: false, columns }];
  const before = mergeColumns(source([one, two]));
  const after = mergeColumns(source([one, column('Two', 2, [])]));
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.deepEqual([...before[0]!.sources.keys()], ['b1']);
});

test('loading more cards keeps the card objects already on screen and still prefers the newer version', () => {
  const first = card('a', 1), newer = card('a', 1, 2), next = card('b', 2);
  const merged = mergeColumnCards([first], [next]);
  assert.equal(merged[0], first);
  assert.equal(merged[1], next);
  assert.equal(mergeColumnCards([newer], [first])[0]!.version, 2);
  assert.equal(mergeColumnCards([first], [newer])[0]!.version, 2);
});

test('typing and dragging stay out of the board component', () => {
  const view = readFileSync(new URL('../src/components/board/board-view.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(view, /setDragId|setDrop\(/);
  assert.doesNotMatch(view, /touchdrag/, 'touch drag is on for everyone who may move cards');
  assert.match(view, /useTouchDrag\(/);
  const column = readFileSync(new URL('../src/components/board/board-column.tsx', import.meta.url), 'utf8');
  assert.match(column, /export const BoardColumn = memo\(Column\)/);
  assert.match(column, /layoutDependency=\{layoutKey\}/);
});
