import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterOptions, isTypeahead, nextIndex, typeaheadIndex } from '../src/lib/select-menu-state.ts';
import { placePopover } from '../src/lib/popover-position.ts';

const options = [{ label: 'None' }, { label: 'Low' }, { label: 'Medium', disabled: true }, { label: 'High' }, { label: 'Urgent' }];

test('arrows skip disabled rows and stop at the ends, like a native select', () => {
  assert.equal(nextIndex(options, 1, 'ArrowDown'), 3);
  assert.equal(nextIndex(options, 3, 'ArrowUp'), 1);
  assert.equal(nextIndex(options, 4, 'ArrowDown'), 4);
  assert.equal(nextIndex(options, 0, 'ArrowUp'), 0);
  assert.equal(nextIndex(options, -1, 'ArrowDown'), 0);
  assert.equal(nextIndex(options, -1, 'ArrowUp'), 4);
});

test('Home, End and Page keys land on rows that can be picked', () => {
  assert.equal(nextIndex([{ label: 'a', disabled: true }, { label: 'b' }], 1, 'Home'), 1);
  assert.equal(nextIndex(options, 0, 'End'), 4);
  assert.equal(nextIndex(options, 0, 'PageDown'), 4);
  assert.equal(nextIndex(options, 4, 'PageUp'), 0);
  assert.equal(nextIndex(options, 2, 'x'), 2);
  assert.equal(nextIndex([], -1, 'ArrowDown'), -1);
});

test('typing finds a prefix, a repeated letter steps through matches, disabled rows are never found', () => {
  const list = [{ label: 'Blocked' }, { label: 'Backlog' }, { label: 'Done' }, { label: 'Build', disabled: true }];
  assert.equal(typeaheadIndex(list, 0, 'ba'), 1);
  assert.equal(typeaheadIndex(list, 0, 'b'), 1);
  assert.equal(typeaheadIndex(list, 1, 'bb'), 0);
  assert.equal(typeaheadIndex(list, 0, 'D'), 2);
  assert.equal(typeaheadIndex(list, 0, 'bu'), -1);
  assert.equal(typeaheadIndex(list, 0, ' '), -1);
});

test('type-ahead ignores shortcuts and a leading Space', () => {
  const key = (k: string, more = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...more });
  assert.equal(isTypeahead(key('a'), ''), true);
  assert.equal(isTypeahead(key('a', { metaKey: true }), ''), false);
  assert.equal(isTypeahead(key(' '), ''), false);
  assert.equal(isTypeahead(key(' '), 'in'), true);
  assert.equal(isTypeahead(key('Enter'), ''), false);
});

test('a floating surface flips, shrinks and stays inside the window', () => {
  const view = { width: 375, height: 700 };
  const near = placePopover({ left: 300, right: 360, top: 100, bottom: 134 }, { width: 220, height: 200 }, view);
  assert.deepEqual([near.left, near.top, near.above], [147, 140, false]);
  const low = placePopover({ left: 10, right: 60, top: 640, bottom: 674 }, { width: 220, height: 200 }, view);
  assert.deepEqual([low.top, low.above], [434, true]);
  const end = placePopover({ left: 300, right: 360, top: 100, bottom: 134 }, { width: 220, height: 200 }, view, 'end');
  assert.equal(end.left, 140);
  const tall = placePopover({ left: 10, right: 60, top: 100, bottom: 134 }, { width: 220, height: 2000 }, view);
  assert.equal(tall.maxHeight, 700 - 134 - 14);
});

test('the select keeps its semantics: combobox button, listbox of options, native select on touch', () => {
  const source = readFileSync(new URL('../src/components/ui/select-menu.tsx', import.meta.url), 'utf8');
  for (const part of ['role="combobox"', 'role="listbox"', 'role="option"', 'aria-activedescendant', 'aria-selected', "'(pointer: coarse)'", '<select id={id}']) assert.ok(source.includes(part), part);
});

test('search matches inside names, retains disabled rows and resets on blank input', () => {
  const results = filterOptions(options, ' I ');
  assert.deepEqual(results, [options[2], options[3]]);
  assert.equal(nextIndex(results, -1, 'ArrowDown'), 1);
  assert.deepEqual(filterOptions(options, 'absent'), []);
  assert.equal(filterOptions(options, '  '), options);
});

test('an empty result has no active option, and clearing restores navigation', () => {
  assert.equal(nextIndex(filterOptions(options, 'absent'), -1, 'ArrowDown'), -1);
  assert.equal(nextIndex(filterOptions(options, 'medium'), -1, 'ArrowDown'), -1);
  assert.equal(nextIndex(filterOptions(options, ''), -1, 'ArrowDown'), 0);
});
