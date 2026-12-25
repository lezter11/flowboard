import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CardSummary } from '@flowboard/contracts';
import { bestCards, cardKeyOf, describeKeyLookup, describeScope, findCardByKey, highlightParts, isSearchShortcut, KEY_LOOKUP_REQUESTS, matchScore, paletteGate, PROJECTS_PER_STEP, rankByName, searchOrder } from '../src/lib/search-palette.ts';

const press = (patch: Partial<KeyboardEvent> = {}) => ({ key: 'k', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...patch });
const card = (id: string, title: string, key?: string) => ({ id, title, boardId: 'b', columnId: 'c', version: 1, position: 1, ...(key ? { key } : {}) }) as CardSummary;

test('the shortcut is Cmd+K on a Mac and Ctrl+K elsewhere, and never fires while composing text', () => {
  assert.equal(isSearchShortcut(press({ metaKey: true }), true), true);
  assert.equal(isSearchShortcut(press({ ctrlKey: true }), true), false, 'Ctrl+K on a Mac deletes to the end of the line');
  assert.equal(isSearchShortcut(press({ ctrlKey: true, key: 'K' }), false), true);
  assert.equal(isSearchShortcut(press({ metaKey: true }), false), false);
  for (const patch of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { altKey: true }, { repeat: true }, { key: 'j' }]) assert.equal(isSearchShortcut(press({ metaKey: true, ...patch }), true), false);
});

test('the palette never opens over a dialog or a card with unsaved work', () => {
  const now = { open: false, dialogOpen: false, drawerOpen: false, unsaved: false };
  assert.equal(paletteGate(now), 'open');
  assert.equal(paletteGate({ ...now, open: true, dialogOpen: true }), 'close');
  assert.equal(paletteGate({ ...now, dialogOpen: true }), 'ignore');
  assert.equal(paletteGate({ ...now, drawerOpen: true }), 'open');
  assert.equal(paletteGate({ ...now, drawerOpen: true, unsaved: true }), 'unsaved');
  assert.equal(paletteGate({ ...now, unsaved: true }), 'open', 'work on the page itself is protected by the leave prompt');
});

test('names rank by where the words match, ignoring accents and letter case', () => {
  assert.equal(matchScore('Marketing site', 'xyz'), 0);
  assert.equal(matchScore('Marketing site', 'site xyz'), 0);
  assert.ok(matchScore('Site plan', 'site') > matchScore('Marketing site', 'site'));
  assert.ok(matchScore('Marketing site', 'site') > matchScore('Opposite', 'site'));
  assert.ok(matchScore('Café menu', 'cafe') > 0);
  assert.ok(matchScore('Q4 (draft)', '(dr') > 0, 'punctuation is text, not a pattern');
  assert.deepEqual(rankByName(['Opposite', 'Marketing site', 'Site'], 'site', (x) => x).map((x) => x.item), ['Site', 'Marketing site', 'Opposite']);
  assert.deepEqual(rankByName(['b', 'a'], '', (x) => x).map((x) => x.item), ['b', 'a'], 'no text keeps the given order');
});

test('cards with the words in the title come before description-only matches', () => {
  const cards = [card('1', 'Something else'), card('2', 'Fix login page'), card('3', 'Login')];
  assert.deepEqual(bestCards(cards, 'login', 2).map((c) => c.id), ['3', '2']);
  assert.deepEqual(bestCards(cards, 'login').map((c) => c.id), ['3', '2', '1']);
});

test('search starts with the project on screen and leaves out archived ones', () => {
  const projects = [{ id: 'a', name: 'Zed', isArchived: false }, { id: 'b', name: 'Alpha', isArchived: false }, { id: 'c', name: 'Old', isArchived: true }, { id: 'd', name: 'Mid', isArchived: false }];
  assert.deepEqual(searchOrder(projects, ['d', 'a']).map((p) => p.id), ['d', 'a', 'b']);
  assert.deepEqual(searchOrder(projects, [null, undefined]).map((p) => p.id), ['b', 'd', 'a']);
  assert.ok(PROJECTS_PER_STEP <= 5);
});

test('the scope note names what was searched, what failed and what is left', () => {
  assert.equal(describeScope({ searched: ['Alpha'], failed: [], remaining: 0 }), 'Searched card titles and descriptions on the boards you can open in Alpha.');
  const text = describeScope({ searched: ['A', 'B', 'C', 'D'], failed: ['E'], remaining: 7 });
  assert.match(text, /A, B, C and 1 more\./);
  assert.match(text, /Couldn’t search E\./);
  assert.match(text, /7 more projects not searched yet\./);
});

test('a card ID is recognised, looked up within a fixed budget, and an unfinished lookup says so', async () => {
  assert.equal(cardKeyOf(' web-101 '), 'WEB-101');
  for (const text of ['web', '101', 'web-', 'follow-up call', '-12']) assert.equal(cardKeyOf(text), null);
  const boards = [{ id: 'b1', name: 'One' }, { id: 'b2', name: 'Two' }];
  let calls = 0;
  const found = await findCardByKey('WEB-9', boards, async (id) => { calls += 1; return { data: id === 'b2' ? [card('x', 'Nine', 'WEB-9')] : [card('y', 'One', 'WEB-1')], nextCursor: null }; });
  assert.equal(found.card?.id, 'x');
  assert.equal(calls, 2);
  calls = 0;
  const endless = await findCardByKey('WEB-9', boards, async () => { calls += 1; return { data: [card('y', 'One', 'WEB-1')], nextCursor: `page-${calls}` }; });
  assert.equal(calls, KEY_LOOKUP_REQUESTS);
  assert.equal(endless.complete, false);
  assert.match(describeKeyLookup({ key: 'WEB-9', ...endless, found: false }), /but not every card/);
  const all = await findCardByKey('WEB-9', boards, async () => ({ data: [card('y', 'One', 'WEB-1')], nextCursor: null }));
  assert.equal(all.complete, true);
  assert.equal(describeKeyLookup({ key: 'WEB-9', ...all, found: false }), 'WEB-9 is not among the 2 cards on One and Two.');
});

test('matched letters are marked without changing the text', () => {
  const parts = highlightParts('Fix login (beta)', 'log (be');
  assert.equal(parts.map((p) => p.text).join(''), 'Fix login (beta)');
  assert.deepEqual(parts.filter((p) => p.hit).map((p) => p.text), ['log', '(be']);
});

test('the palette is a labelled combobox with a listbox, and card reads are debounced and cancelled', () => {
  const palette = readFileSync(new URL('../src/components/search/search-palette.tsx', import.meta.url), 'utf8');
  for (const part of [/role="combobox"/, /aria-activedescendant=/, /aria-controls=/, /role="listbox"/, /role="option"/, /isComposingInput\(event\.nativeEvent\)/, /can\(normalizeRole\(current\.role\), 'edit'\)/]) assert.match(palette, part);
  const hook = readFileSync(new URL('../src/lib/use-card-search.ts', import.meta.url), 'utf8');
  assert.match(hook, /window\.clearTimeout\(timer\); controller\.abort\(\);/);
});
