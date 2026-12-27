import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenProjectsCount, projectMarks, sidebarProjects, switcherGroups, switcherLabel } from '../src/lib/project-switcher.ts';

const p = (id: string, name: string, role: 'owner' | 'manager' | 'member' | 'viewer', isOwned: boolean, isArchived = false) => ({ id, name, role, isOwned, isArchived });
const list = [p('1', 'Zeta', 'owner', true), p('2', 'Alpha', 'owner', true), p('3', 'Beta', 'viewer', false), p('4', 'Old', 'owner', true, true), p('5', 'Aardvark', 'manager', false)];

test('groups: Yours and Shared with you, open only, sorted by name', () => {
  const { yours, shared } = switcherGroups(list);
  assert.deepEqual(yours.map((x) => x.name), ['Alpha', 'Zeta']);
  assert.deepEqual(shared.map((x) => x.name), ['Aardvark', 'Beta']);
});

test('label inside a shared project is the project and the role, never someone else workspace', () => {
  assert.deepEqual(switcherLabel(list[2]!, list), { title: 'Beta', subtitle: 'Viewer', mark: 'BE' });
  assert.deepEqual(switcherLabel(null, list), { title: 'Projects', subtitle: '4 projects', mark: 'PR' });
  assert.equal(switcherLabel(null, []).subtitle, '0 projects');
  assert.equal(switcherLabel(null, [p('1', 'A', 'owner', true)]).subtitle, '1 project');
});

test('sidebar keeps both groups and puts a distant selection first within six open links', () => {
  const many = Array.from({ length: 9 }, (_, i) => p(String(i), 'Project ' + i, 'owner', true));
  const shared = p('shared', 'Team', 'member', false);
  const archived = p('old', 'Archive', 'owner', true, true);
  const all = [...many, shared, archived];
  const shape = (id?: string) => sidebarProjects(all, id).map((group) => [group.key, group.rows.map((item) => item.id)]);
  assert.deepEqual(shape('8'), [['yours', ['8', '0', '1', '2', '3']], ['shared', ['shared']]]);
  assert.deepEqual(shape('shared')[0], ['shared', ['shared']], 'a shared selection brings its group to the top');
  assert.deepEqual(shape('old')[0], ['archived', ['old']], 'an archived current project keeps its boards reachable');
  assert.equal(shape('old')[1]![1]!.length, 5);
  assert.deepEqual(sidebarProjects([archived]), []);
});

test('hiddenProjectsCount reports how many projects are behind All projects', () => {
  const many = Array.from({ length: 9 }, (_, i) => p(String(i), 'Project ' + i, 'owner', true));
  const groups = sidebarProjects(many, '0');
  assert.equal(hiddenProjectsCount(many.length, groups), 3);
  assert.equal(hiddenProjectsCount(many.slice(0, 6).length, sidebarProjects(many.slice(0, 6))), 0);
  assert.equal(hiddenProjectsCount(0, []), 0);
});

test('projectMarks gives distinct marks for shared initials, duplicates and non-Latin names', () => {
  const alpha = ['0', '1', '7'].map((n) => ({ id: 'a' + n, name: 'Alpha ' + n }));
  const alphaMarks = projectMarks([...alpha, { id: 'b1', name: 'Beta' }]);
  assert.equal(alphaMarks.get('a0'), 'A0');
  assert.equal(alphaMarks.get('a1'), 'A1');
  assert.equal(alphaMarks.get('a7'), 'A7');
  assert.equal(alphaMarks.get('b1'), 'BE');

  // Exact duplicates stay distinct and deterministic regardless of input order.
  const dupA = projectMarks([{ id: 'z', name: 'Alpha' }, { id: 'a', name: 'Alpha' }]);
  const dupB = projectMarks([{ id: 'a', name: 'Alpha' }, { id: 'z', name: 'Alpha' }]);
  assert.notEqual(dupA.get('a'), dupA.get('z'));
  assert.deepEqual([...dupA.entries()].sort(), [...dupB.entries()].sort());

  // Colliding group never steals a standalone project's mark.
  const cross = projectMarks([
    { id: 's', name: 'A1' },
    { id: 'p1', name: 'Alpha 1' },
    { id: 'p2', name: 'Alpha 2' },
  ]);
  assert.equal(cross.get('s'), 'A1');
  assert.equal(new Set(cross.values()).size, 3);

  // Numbers with shared first digit (Alpha 1, Alpha 10, Alpha 11) stay distinct.
  const tens = projectMarks([
    { id: '1', name: 'Alpha 1' },
    { id: '10', name: 'Alpha 10' },
    { id: '11', name: 'Alpha 11' },
  ]);
  assert.equal(new Set(tens.values()).size, 3);

  // Non-Latin scripts, emoji surrogate pairs and blank/symbol-only names stay distinct and intact.
  const intl = projectMarks([
    { id: 'j1', name: '東京計画' },
    { id: 'j2', name: '東京設計' },
    { id: 'ar1', name: 'مشاريع ألف' },
    { id: 'ar2', name: 'مشاريع باء' },
    { id: 'e1', name: '🚀' },
    { id: 'e2', name: '🚀' },
    { id: 's1', name: '!!!' },
    { id: 's2', name: '???' },
    { id: 'blank1', name: '   ' },
    { id: 'blank2', name: '' },
  ]);
  assert.equal(intl.size, 10);
  assert.equal(new Set(intl.values()).size, 10);
  assert.equal(intl.get('j1'), '東計');
  assert.equal(intl.get('j2'), '東設');
  assert.ok(intl.get('e1')!.startsWith('🚀') && intl.get('e2')!.startsWith('🚀'));
});
