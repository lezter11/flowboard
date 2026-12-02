import assert from 'node:assert/strict';
import test from 'node:test';
import { readSavedBoardViews, savedBoardViewsKey, writeSavedBoardViews } from '../src/lib/saved-board-views.ts';

test('saved views are separately keyed by account and selected boards', () => {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
  const key = savedBoardViewsKey('actor-one', ['board-b', 'board-a']);
  const views = [{ id: crypto.randomUUID(), name: 'Overdue', filters: {
    q: '', assignees: ['actor-one'], due: 'overdue' as const, priority: 'any' as const, column: '',
  } }];
  writeSavedBoardViews(storage, key, views);
  assert.deepEqual(readSavedBoardViews(storage, savedBoardViewsKey('actor-one', ['board-a', 'board-b'])), views);
  assert.deepEqual(readSavedBoardViews(storage, savedBoardViewsKey('actor-two', ['board-b', 'board-a'])), []);
  assert.deepEqual(readSavedBoardViews(storage, savedBoardViewsKey('actor-one', ['board-a'])), []);
  writeSavedBoardViews(storage, key, []);
  assert.equal(storage.getItem(key), null);
});

test('unavailable or corrupted browser storage does not block the board', () => {
  const key = savedBoardViewsKey('actor-one', ['board-a']);
  assert.deepEqual(readSavedBoardViews({ getItem: () => { throw new Error('Blocked storage'); } }, key), []);
  assert.deepEqual(readSavedBoardViews({ getItem: () => '{"filters":{"priority":"unknown"}}' }, key), []);
});
