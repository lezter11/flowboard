import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sidebarProjects, switcherGroups, switcherLabel } from '../src/lib/project-switcher.ts';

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
