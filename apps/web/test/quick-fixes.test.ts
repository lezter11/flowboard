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

test('Move stays on the card while the board updates, but does nothing', () => {
  const card = read('components/board/board-card.tsx');
  assert.match(card, /aria-disabled=\{moveLocked \|\| undefined\}/);
  assert.match(card, /if \(!moveLocked\) onMove/);
});

test('What’s new does not claim that Claude can set an assignee', () => {
  const notes = read('components/settings/release-notes-panel.tsx');
  const schema = readFileSync(new URL('../../../packages/mcp/src/schemas.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(schema, /assignee/i);
  assert.match(notes, /Claude cannot assign people yet/);
});
