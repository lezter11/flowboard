import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('My tasks priority and date colours stay on My tasks', () => {
  // Their variables exist only inside .my-work, so a global rule leaves High and Medium without colour elsewhere.
  for (const rule of read('styles/proto/my-tasks.css').matchAll(/([^{}]+)\{[^{}]*\}/g)) {
    for (const selector of rule[1]!.split(',')) {
      if (/\.(priority-|due-label|clear-filters)/.test(selector)) assert.match(selector, /\.my-work /, selector);
    }
  }
});

test('the card drawer is removed only when its slide has ended', () => {
  const ms = Number(/DRAWER_SLIDE_MS = (\d+)/.exec(read('components/board/card-detail-drawer.tsx'))?.[1]);
  const seconds = Number(/transition: transform ([\d.]+)s var\(--ease\), visibility 0s \1s/.exec(read('styles/proto/detail.css'))?.[1]);
  assert.equal(ms, seconds * 1000);
});

test('only the visible Activity tab mounts the card activity feed and its poll registration', () => {
  const drawer = read('components/board/card-detail-drawer.tsx');
  assert.match(drawer, /tab === 'activity' && <CardActivity /);
  assert.equal(drawer.match(/<CardActivity /g)?.length, 1);
});

test('Move stays on the card while the board updates, but does nothing', () => {
  const card = read('components/board/board-card.tsx');
  assert.match(card, /aria-disabled=\{moveLocked \|\| undefined\}/);
  assert.match(card, /if \(!moveLocked\) onMove/);
});

test('What’s new matches Claude card creation and single-person assign_card support', () => {
  const notes = read('components/settings/release-notes-panel.tsx');
  const schema = readFileSync(new URL('../../../packages/mcp/src/schemas.ts', import.meta.url), 'utf8');
  const createShape = /export const createCardShape = \{[\s\S]*?\n\};/.exec(schema)?.[0] ?? '';
  assert.ok(createShape.length > 0);
  assert.doesNotMatch(createShape, /assign/i);
  assert.match(schema, /assign_card:\s*z\.object\(\{\s*\.\.\.writeShape,\s*expectedVersion,\s*userId:\s*idSchema,\s*assigned:\s*z\.boolean\(\)\s*\}\)\.strict\(\)/);
  assert.match(notes, /When you allow moving, commenting and assigning, Claude can also move cards, add plain-text comments \(up to 2,000 characters\), and assign or unassign one person on cards you can edit\./);
  assert.doesNotMatch(notes, /Claude cannot assign people yet/);
});
