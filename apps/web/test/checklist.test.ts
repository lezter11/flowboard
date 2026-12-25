import assert from 'node:assert/strict';
import test from 'node:test';
import { findItem, addItem, checklistCount, checklistItems, descriptionParts, removeItem, setItemDone, setItemText } from '../src/lib/checklist.ts';

const seen = (text: string) => checklistItems(text).map((item) => [item.text, item.done, item.level]);

test('reads items with every bullet, capital X and nesting', () => {
  assert.deepEqual(seen('- [ ] one\n* [x] two\n+ [X] three\n  - [ ] child\n\t- [x] tab child\n        - [ ] deep\n              - [ ] deeper'), [
    ['one', false, 0], ['two', true, 0], ['three', true, 0], ['child', false, 1], ['tab child', true, 1], ['deep', false, 4], ['deeper', false, 4],
  ]);
  assert.deepEqual(checklistCount(checklistItems('- [x] a\n- [ ] b\n- [X] c')), { done: 2, total: 3 });
});

test('leaves everything that only looks like an item alone', () => {
  for (const text of ['', '- [] no space', '- [y] other', '-[ ] no space after dash', '- [ ]', '- [ ]   ', '- [ ]no space', '[ ] no bullet', 'see - [ ] inline', '- [ x] wide', '1. [ ] number', '- [link](https://x.test)', 'const a = b - [x][0]', '– [ ] long dash', '> - [ ] quote']) {
    assert.deepEqual(seen(text), [], JSON.stringify(text));
  }
});

test('lines inside a code block are not items', () => {
  assert.deepEqual(seen('- [ ] real\n```md\n- [ ] sample\n```\n- [x] after'), [['real', false, 0], ['after', true, 0]]);
  assert.deepEqual(seen('```\n- [ ] never closed'), []);
  assert.deepEqual(seen('```inline```\n- [ ] still an item'), [['still an item', false, 0]]);
});

test('Windows line endings survive every change', () => {
  const text = 'Intro\r\n- [ ] one\r\n- [x] two  \r\nEnd\r\n';
  assert.deepEqual(seen(text), [['one', false, 0], ['two', true, 0]]);
  assert.equal(setItemDone(text, 0, true), 'Intro\r\n- [x] one\r\n- [x] two  \r\nEnd\r\n');
  assert.equal(setItemText(text, 1, 'second'), 'Intro\r\n- [ ] one\r\n- [x] second  \r\nEnd\r\n');
  assert.equal(removeItem(text, 0), 'Intro\r\n- [x] two  \r\nEnd\r\n');
  assert.equal(addItem(text, 'three'), 'Intro\r\n- [ ] one\r\n- [x] two  \r\n- [ ] three\r\nEnd\r\n');
});

test('ticking changes one character only', () => {
  const text = '  Weird   spacing\t\n\n*  [X]   done thing  \n\n\n   - [ ] other 🎉 [x]\nlast line, no newline';
  for (const item of checklistItems(text)) {
    const next = setItemDone(text, item.index, !item.done);
    assert.equal(next.length, text.length);
    assert.equal([...next].filter((char, at) => char !== [...text][at]).length, 1);
    assert.equal(next[item.mark], item.done ? ' ' : 'x');
  }
  assert.equal(setItemDone(text, 0, true), text, 'a capital X that is already done stays a capital X');
  assert.equal(setItemDone(text, 9, true), text);
});

test('editing keeps the bullet, indent and mark; line breaks and empty text cannot break the line', () => {
  assert.equal(setItemText('  * [x]  old', 0, ' new\nname '), '  * [x]  new name');
  assert.equal(setItemText('- [ ] old', 0, '   '), '- [ ] old');
  assert.equal(setItemText('- [ ] cost $1 and $&', 0, 'pay $& $1'), '- [ ] pay $& $1');
});

test('removing takes the line and its ending, also for the last line', () => {
  assert.equal(removeItem('a\n- [ ] one\nb', 0), 'a\nb');
  assert.equal(removeItem('a\n- [ ] one', 0), 'a');
  assert.equal(removeItem('- [ ] one', 0), '');
  assert.equal(removeItem('- [ ] one\n- [ ] two\n', 1), '- [ ] one\n');
});

test('adding follows the last item, or starts a list below the text', () => {
  assert.equal(addItem('', 'first'), '- [ ] first');
  assert.equal(addItem('Text', 'first'), 'Text\n\n- [ ] first');
  assert.equal(addItem('Text\n', 'first'), 'Text\n\n- [ ] first');
  assert.equal(addItem('Text\n\n', 'first'), 'Text\n\n- [ ] first');
  assert.equal(addItem('* [x] a\n  * [x] b\n\nEnd', 'c'), '* [x] a\n  * [x] b\n  * [ ] c\n\nEnd');
  assert.equal(addItem('Text', '  '), 'Text');
  for (const text of ['', 'Text', '```\ncode', '- [ ] a\n```\ncode']) assert.equal(checklistItems(addItem(text, 'new')).at(-1)?.text, 'new', JSON.stringify(text));
});

test('parts cover the text and the items in order', () => {
  const text = 'Intro\n\n- [ ] one\n\n- [x] two\nMiddle\n- [ ] three\n\nEnd\n';
  assert.deepEqual(descriptionParts(text).map((part) => (part.kind === 'text' ? part.text : part.items.map((item) => item.index))), ['Intro', [0, 1], 'Middle', [2], 'End']);
  assert.deepEqual(descriptionParts('  indented first line\nsecond').map((part) => part.kind === 'text' && part.text), ['  indented first line\nsecond']);
  assert.deepEqual(descriptionParts(''), []);
});

test('words typed for an item follow it when the list changes, and never land on another item', () => {
  const was = { index: 1, text: 'B' };
  assert.equal(findItem(checklistItems('- [ ] A\n- [ ] B'), was), 1);
  assert.equal(findItem(checklistItems('- [ ] New\n- [ ] A\n- [ ] B'), was), 2);
  assert.equal(findItem(checklistItems('- [ ] A\n- [ ] C'), was), null);
  assert.equal(findItem(checklistItems('- [ ] B\n- [ ] A\n- [ ] B'), was), null);
});
