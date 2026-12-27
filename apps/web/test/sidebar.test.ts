import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetProject, readRememberedProject, REMEMBERED_PROJECT_KEY, rememberProject, sidebarProject } from '../src/lib/remembered-project.ts';
import { allProjectsLabel, visiblePins, isBoardPinned, newBoardDialogTitle, pinActionState, projectDestination, projectExpanded, newCardBoard, openTaskCount, progressSummary, sidebarAccess, sidebarBoards, BOARD_LIST_CAP, lastBoardKey, readLastBoard } from '../src/lib/sidebar-items.ts';
import { isSingleKey, singleKeysOn } from '../src/lib/shortcut-rules.ts';

const memory = () => { const map = new Map<string, string>(); return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } }; };
const project = (id: string, role: 'owner' | 'manager' | 'member' | 'viewer', isArchived = false) => ({ id, role, isArchived });
const mine = project('mine', 'owner');
const theirs = project('theirs', 'viewer');

test('Manage, New board and New card follow the role held in the shown project only', () => {
  const all = ['people', 'import', 'settings', 'trash'];
  assert.deepEqual(sidebarAccess(project('p', 'owner')), { createCard: true, createBoard: true, manage: all });
  assert.deepEqual(sidebarAccess(project('p', 'manager')), { createCard: true, createBoard: true, manage: all });
  assert.deepEqual(sidebarAccess(project('p', 'member')), { createCard: true, createBoard: false, manage: [] });
  assert.deepEqual(sidebarAccess(project('p', 'viewer')), { createCard: false, createBoard: false, manage: [] });
  assert.deepEqual(sidebarAccess({ role: 'something-new' as 'viewer', isArchived: false }).manage, [], 'an unknown role gets the least');
});

test('no project means no role-based items, even for someone who owns another project', () => {
  assert.deepEqual(sidebarAccess(sidebarProject({ kind: 'named', projectId: 'gone' }, [mine], 'mine', 'mine')), { createCard: false, createBoard: false, manage: [] });
  assert.deepEqual(sidebarAccess(null).manage, []);
});

test('archived projects and boards take no new cards or boards; the project can still be managed', () => {
  const archived = sidebarAccess(project('p', 'owner', true));
  assert.deepEqual([archived.createCard, archived.createBoard, archived.manage.length], [false, false, 4]);
  assert.equal(sidebarAccess(mine, true).createCard, false);
});

test('Inbox and other pages keep the last project, checked against the current list', () => {
  const none = { kind: 'none' } as const;
  assert.equal(sidebarProject(none, [mine, theirs], 'theirs', 'mine')?.id, 'theirs');
  assert.equal(sidebarProject(none, [mine, theirs], 'removed-from', 'mine')?.id, 'mine');
  assert.equal(sidebarProject(none, [mine, theirs], 'removed-from', 'also-gone'), null);
  assert.equal(sidebarProject(none, [mine, project('old', 'owner', true)], null, null)?.id, 'mine', 'the only open project');
  assert.equal(sidebarProject(none, [], 'mine', 'mine'), null);
});

test('a page that names a project never borrows another project or its role', () => {
  assert.equal(sidebarProject({ kind: 'named', projectId: 'theirs' }, [mine, theirs], 'mine', 'mine')?.role, 'viewer');
  assert.equal(sidebarProject({ kind: 'named', projectId: 'private' }, [mine, theirs], 'mine', 'mine'), null);
  assert.equal(sidebarProject({ kind: 'unknown' }, [mine], 'mine', 'mine'), null, 'a board still loading shows no role items');
});

test('the remembered project belongs to one person and is erased for anyone else', () => {
  const store = memory();
  rememberProject('ann', 'p1', store);
  assert.equal(readRememberedProject('ann', store), 'p1');
  assert.equal(readRememberedProject('ben', store), null);
  assert.equal(store.map.has(REMEMBERED_PROJECT_KEY), false, 'a different account removes it');
  rememberProject('ann', 'p1', store); forgetProject(store);
  assert.equal(readRememberedProject('ann', store), null);
  store.setItem(REMEMBERED_PROJECT_KEY, '{broken');
  assert.equal(readRememberedProject('ann', store), null);
  assert.equal(readRememberedProject('ann', null), null);
  assert.ok(REMEMBERED_PROJECT_KEY.startsWith('flowboard'), 'sign-out clears every key with this prefix');
});

test('a new card goes to the default board, then the last one, then the first open one', () => {
  const boards = [{ id: 'old', isArchived: true }, { id: 'a', isArchived: false }, { id: 'b', isArchived: false }];
  assert.equal(newCardBoard(boards, 'b', 'a'), 'b');
  assert.equal(newCardBoard(boards, 'old', 'b'), 'b');
  assert.equal(newCardBoard(boards, null, 'other-project'), 'a');
  assert.equal(newCardBoard([boards[0]!], 'old', 'old'), null);
});

test('long board lists fold, always keep the board on screen, and count what is hidden', () => {
  const boards = Array.from({ length: 35 }, (_, i) => ({ id: `b${i}`, isArchived: i === 34 }));
  const folded = sidebarBoards(boards, ['b30'], false);
  assert.equal(folded.shown.length, BOARD_LIST_CAP + 1);
  assert.equal(folded.hidden, 34 - 13);
  assert.ok(folded.shown.some((b) => b.id === 'b30'));
  assert.equal(sidebarBoards(boards, [], true).shown.length, 34);
  assert.equal(sidebarBoards(boards, ['b34'], true).shown.length, 35, 'an archived board shows only while it is open');
  assert.deepEqual(sidebarBoards(boards.slice(0, 14), [], false).hidden, 0, 'never hides just one or two');
});

test('counts are exact or absent', () => {
  const full = Array.from({ length: 50 }, (_, i) => ({ userId: `u${i}`, openCount: 60 - i }));
  assert.equal(openTaskCount(undefined, 'me'), null);
  assert.equal(openTaskCount(full.slice(0, 3), 'u1'), 59);
  assert.equal(openTaskCount(full.slice(0, 3), 'me'), 0);
  assert.equal(openTaskCount(full, 'me'), null, 'the list was cut off, so the number is unknown');
  assert.equal(progressSummary({ active: 0, byCategory: { done: 0 }, overdue: 0 }, 2), null);
  assert.equal(progressSummary({ active: 4, byCategory: { done: 1 }, overdue: 0 }, 0), null);
  assert.deepEqual(progressSummary({ active: 30, byCategory: { done: 12 }, overdue: 3 }, 2), { done: 12, total: 30, overdue: 3, percent: 40 });
});

test('one-letter shortcuts stay out of typing, dialogs, menus and key combinations, and can be turned off', () => {
  const at = (inside: string | null) => ({ closest: (selector: string) => (inside && selector.includes(inside) ? {} : null) });
  const press = (more = {}, inside: string | null = null) => ({ key: 'n', metaKey: false, ctrlKey: false, altKey: false, target: at(inside), ...more });
  assert.equal(isSingleKey(press(), 'n', true), true);
  assert.equal(isSingleKey(press(), 'n', false), false);
  for (const place of ['input', 'textarea', 'select', '[contenteditable]', '[role="dialog"]', '[role="menu"]', '[role="listbox"]', '[role="combobox"]']) assert.equal(isSingleKey(press({}, place), 'n', true), false, place);
  for (const more of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { defaultPrevented: true }, { key: 'm' }]) assert.equal(isSingleKey(press(more), 'n', true), false, JSON.stringify(more));
  assert.deepEqual([singleKeysOn(null), singleKeysOn('on'), singleKeysOn('off')], [true, true, false]);
});

test('project rows default to current, respect saved choices and keep mini focused', () => {
  assert.equal(projectExpanded(undefined, true, false), true);
  assert.equal(projectExpanded(undefined, false, false), false);
  assert.equal(projectExpanded(true, true, false), false);
  assert.equal(projectExpanded(false, false, false), true);
  assert.equal(projectExpanded(false, false, true), false);
  assert.equal(projectExpanded(true, true, true), true);
});

test('project links prefer the last accessible open board, default, first, then overview', () => {
  const rows = ['first', 'default', 'last', 'old'].map(id => ({ id, isArchived: id === 'old' }));
  assert.equal(projectDestination('p', rows, 'last', 'default'), '/board?id=last');
  assert.equal(projectDestination('p', rows, 'old', 'default'), '/board?id=default');
  assert.equal(projectDestination('p', rows, 'missing', null), '/board?id=first');
  assert.equal(projectDestination('p q', [], null, null), '/project?id=p%20q');
  assert.equal(projectDestination('p q', null, 'unverified', 'default'), '/project?id=p%20q&openBoard=1');
});

test('project links use device history for this person and project only, even when opened in a new tab', () => {
  const store = memory();
  const last = { projectId: 'p', boardId: 'server' };
  store.setItem(lastBoardKey('ann', 'p'), 'device');
  assert.equal(readLastBoard('ann', 'p', last, store), 'device');
  assert.equal(readLastBoard('ben', 'p', last, store), 'server');
  assert.equal(readLastBoard('ann', 'q', last, store), null);
  assert.equal(readLastBoard('ann', 'p', last, { getItem() { throw Error('blocked'); } }), 'server');
});

test('new board dialog heading and All projects label reflect current project and hidden count', () => {
  assert.equal(newBoardDialogTitle('Alpha'), 'New board in Alpha');
  assert.equal(newBoardDialogTitle('  Alpha  '), 'New board in Alpha');
  assert.equal(newBoardDialogTitle(''), 'New board');
  assert.equal(newBoardDialogTitle(null), 'New board');
  assert.equal(allProjectsLabel(0), 'All projects');
  assert.equal(allProjectsLabel(3), 'All projects, 3 more');
});

test('pin controls explain rollout, limit, archive and unpin states', () => {
  const sample = (n: number) => ({ boardId: `b${n}`, projectId: 'p', boardName: `Board ${n}`, projectName: 'Alpha', pinnedAt: '2026-12-27T00:00:00.000Z' });
  assert.deepEqual(pinActionState({ available: false, pinned: false, count: 0 }), { visible: true, disabled: true, label: 'Pin board', hint: 'Coming soon' });
  assert.deepEqual(pinActionState({ available: true, pinned: false, count: 0 }), { visible: true, disabled: false, label: 'Pin board' });
  assert.deepEqual(pinActionState({ available: true, pinned: false, count: 0, isArchived: true }), { visible: true, disabled: true, label: 'Pin board', hint: 'Archived' });
  assert.deepEqual(pinActionState({ available: true, pinned: false, count: 5 }), { visible: true, disabled: true, label: 'Pin board', hint: 'Limit of 5 reached' });
  assert.deepEqual(pinActionState({ available: true, pinned: true, count: 5, isArchived: true }), { visible: true, disabled: false, label: 'Unpin board' });

  const list = [sample(1), sample(2), sample(3), sample(4)];
  assert.equal(isBoardPinned(list, 'b2'), true);
  assert.equal(isBoardPinned(list, 'b5'), false);
});


test('fresh project and board denials hide cached pin names, even before the next pin poll', () => {
  const pin = { boardId: 'b', projectId: 'p', boardName: 'Private board', projectName: 'Private project', pinnedAt: '2026-12-27T00:00:00.000Z' };
  const access = [project('p', 'viewer')];
  assert.deepEqual(visiblePins([pin], [], null, []), []);
  assert.deepEqual(visiblePins([pin], [project('p', 'owner', true)], null, []), []);
  assert.deepEqual(visiblePins([pin], access, 'p', []), []);
  assert.deepEqual(visiblePins([pin], access, 'p', [{ id: 'b', isArchived: true }]), []);
  assert.deepEqual(visiblePins([pin], access, 'p', [{ id: 'b', isArchived: false }]), [pin]);
  assert.deepEqual(visiblePins([pin], access, 'another-project', []), [pin]);
});
