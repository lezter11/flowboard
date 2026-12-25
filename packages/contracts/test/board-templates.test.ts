import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD_TEMPLATES, BOARD_TEMPLATE_IDS, boardTemplate, createBoardInputSchema, createColumnInputSchema } from '../src/index.ts';

test('every template gives a usable board and every column obeys the normal column rules', () => {
  assert.deepEqual(BOARD_TEMPLATES.map((t) => t.id), [...BOARD_TEMPLATE_IDS]);
  for (const template of BOARD_TEMPLATES) {
    const categories = template.columns.map((c) => c.category);
    assert.ok(categories.includes('todo') && categories.includes('active') && categories.includes('done'), template.id);
    assert.equal(new Set(template.columns.map((c) => c.name.toLowerCase())).size, template.columns.length, template.id);
    for (const column of template.columns) assert.equal(createColumnInputSchema.safeParse({ ...column, expectedBoardVersion: 1 }).success, true, `${template.id}: ${column.name}`);
  }
  assert.deepEqual(boardTemplate().columns.map((c) => c.name), ['Not started', 'In progress', 'Testing', 'Blocked', 'Completed']);
});

test('the template is optional and must be a known one', () => {
  assert.deepEqual(createBoardInputSchema.parse({ name: 'Posters', template: 'design' }), { name: 'Posters', template: 'design' });
  assert.deepEqual(createBoardInputSchema.parse({ name: 'Posters' }), { name: 'Posters' });
  assert.equal(createBoardInputSchema.safeParse({ name: 'Posters', template: 'nope' }).success, false);
});
