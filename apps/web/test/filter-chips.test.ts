import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_FILTERS, filtersActive, type Filters } from '../src/lib/board-model.ts';
import { filterChips } from '../src/lib/filter-chips.ts';

const person = (id: string) => ({ ann: 'Ann Lee' })[id];
const column = (key: string) => ({ 'in progress': 'In progress' })[key];
const chips = (change: Partial<Filters>) => filterChips({ ...EMPTY_FILTERS, ...change }, person, column);

test('every active filter gets one chip in plain words, in menu order', () => {
  assert.deepEqual(chips({}), []);
  assert.deepEqual(chips({ column: 'in progress', priority: 'high', due: 'overdue', assignees: ['ann'] }).map((chip) => chip.label), ['Ann Lee', 'Overdue', 'High priority', 'In progress']);
  assert.equal(chips({ priority: 'none' })[0]!.label, 'No priority');
});

test('removing a chip clears only that filter; removing them all leaves nothing filtered', () => {
  const start: Filters = { q: '', assignees: ['ann'], due: 'today', priority: 'low', column: 'in progress' };
  const list = filterChips(start, person, column);
  const after = { ...start, ...list[1]!.clear };
  assert.deepEqual(after, { ...start, due: 'any' });
  assert.equal(filtersActive(list.reduce<Filters>((filters, chip) => ({ ...filters, ...chip.clear }), start)), false);
});

test('search text is not a chip, and people or columns that are gone still show and can be removed', () => {
  assert.deepEqual(chips({ q: 'invoice' }), []);
  assert.deepEqual(chips({ assignees: ['left'], column: 'old name' }).map((chip) => chip.label), ['Someone who left', 'Column no longer here']);
});
