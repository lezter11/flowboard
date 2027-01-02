import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CardDraft } from '../src/lib/card-drafts.ts';
import { cardFieldsDirty } from '../src/lib/card-drafts.ts';
import { isLongText, textWithLinks, unsavedFields, unsavedSummary } from '../src/lib/card-fields.ts';

const base: CardDraft = { title: 'A', description: '', priority: 'low', dueDate: '', assigneeIds: ['u1'], columnId: 'c1', documentLinks: [] };
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the save bar names exactly the fields that Save changes would send', () => {
  assert.equal(unsavedFields(base, base).size, 0);
  assert.equal(unsavedFields({ ...base, columnId: 'c2' }, base).size, 0, 'status moves at once, so it is never unsaved');
  const changed = { ...base, title: 'B', dueDate: '2026-12-29', documentLinks: [{ title: 'x', url: 'https://docs.google.com/document/d/abc/edit' }] };
  assert.deepEqual([...unsavedFields(changed, base)], ['title', 'dueDate', 'documentLinks']);
  assert.equal(unsavedSummary(unsavedFields(changed, base)), 'title, due date and links');
  assert.equal(unsavedSummary(unsavedFields({ ...base, assigneeIds: [] }, base)), 'assignees');
  for (const draft of [base, changed, { ...base, description: 'x' }, { ...base, priority: 'high' as const }]) assert.equal(unsavedFields(draft, base).size > 0, cardFieldsDirty(draft, base));
});

test('web addresses in a description become links and everything else stays text', () => {
  const text = 'See https://example.com/a?b=1, then (http://example.com/x) and javascript:alert(1) or www.example.com.';
  const parts = textWithLinks(text);
  assert.equal(parts.map((part) => part.text).join(''), text);
  assert.deepEqual(parts.filter((part) => part.href).map((part) => part.text), ['https://example.com/a?b=1', 'http://example.com/x']);
  assert.ok(parts.every((part) => !part.href || /^https?:/.test(part.href)));
  assert.deepEqual(textWithLinks('https://en.wikipedia.org/wiki/Kanban_(development)').map((part) => part.text), ['https://en.wikipedia.org/wiki/Kanban_(development)']);
  // Brackets around a link that has its own brackets: only the outer one is left out.
  const wrapped = textWithLinks('See (https://example.invalid/Plan_(final)).');
  assert.equal(wrapped.find((part) => part.href)?.text, 'https://example.invalid/Plan_(final)');
  assert.equal(wrapped.map((part) => part.text).join(''), 'See (https://example.invalid/Plan_(final)).');
  assert.deepEqual(textWithLinks(''), []);
  assert.deepEqual(textWithLinks('<img src=x onerror=alert(1)>'), [{ text: '<img src=x onerror=alert(1)>' }]);
});

test('only long descriptions are folded', () => {
  assert.equal(isLongText('short'), false);
  assert.equal(isLongText('line\n'.repeat(20)), true);
  assert.equal(isLongText('x'.repeat(901)), true);
});

test('the known card is shown as text only and is never handed to the draft session', () => {
  const drawer = source('../src/components/board/card-detail-drawer.tsx');
  const known = drawer.slice(drawer.indexOf('function KnownCard'), drawer.indexOf('function DiscardDeleteDialog'));
  assert.doesNotMatch(known, /<(input|textarea|select|button)|SelectMenu|session|onChange/);
  assert.match(drawer, /cardQuery\.isPending && <KnownCard/, 'a refused or failed card never shows the cached copy');
  assert.match(drawer, /<DrawerBody[\s\S]{0,80}card=\{card\}/);
  assert.match(drawer, /className=\{isDelete \? 'btn danger' : 'btn'\}/);
});
