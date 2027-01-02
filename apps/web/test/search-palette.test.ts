import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CardSummary } from '@flowboard/contracts';
import { bestCards, cardKeyOf, cardWithKey, describeScope, highlightParts, isSearchShortcut, matchScore, paletteGate, PROJECTS_PER_STEP, rankByName, searchOrder } from '../src/lib/search-palette.ts';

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
  assert.equal(describeScope({ searched: ['Alpha'], failed: [], remaining: 0 }), 'Searched card IDs, titles and descriptions on the boards you can open in Alpha.');
  const text = describeScope({ searched: ['A', 'B', 'C', 'D'], failed: ['E'], remaining: 7 });
  assert.match(text, /A, B, C and 1 more\./);
  assert.match(text, /Couldn’t search E\./);
  assert.match(text, /7 more projects not searched yet\./);
});

test('a card ID is recognised, and its card is found whatever its title says', () => {
  assert.equal(cardKeyOf(' web-101 '), 'WEB-101');
  assert.equal(cardKeyOf('3d-1234567890'), '3D-1234567890');
  assert.equal(cardKeyOf('123-101'), '123-101');
  for (const text of ['web', '101', 'web-', 'follow-up call', '-12', '2027-01']) assert.equal(cardKeyOf(text), null);
  const projects = [{ cards: [card('y', 'Mentions WEB-9', 'WEB-1')] }, { cards: [card('x', 'Nine', 'WEB-9')] }];
  assert.equal(cardWithKey(projects, 'web-9')?.id, 'x');
  assert.equal(cardWithKey(projects, 'WEB-90'), undefined);
  assert.equal(cardWithKey(projects, 'Nine'), undefined);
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
