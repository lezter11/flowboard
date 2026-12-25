import test from 'node:test';
import assert from 'node:assert/strict';
import { createDragStore, createTouchGesture, dropIndex, edgeScroll, LONG_PRESS_MS } from '../src/lib/drag-store.ts';

test('a column hears about its own drop position only, and repeated positions change nothing', () => {
  const store = createDragStore();
  let calls = 0;
  const off = store.subscribe(() => { calls += 1; });
  store.start('a'); store.over('c1', 2); store.over('c1', 2);
  assert.equal(calls, 2);
  assert.equal(store.indexIn('c1'), 2);
  assert.equal(store.indexIn('c2'), -1);
  store.leave('c2');
  assert.equal(store.indexIn('c1'), 2, 'leaving another column keeps the target');
  store.leave('c1');
  assert.equal(store.indexIn('c1'), -1);
  assert.equal(store.get().cardId, 'a');
  store.end(); store.end();
  assert.deepEqual(store.get(), { cardId: null, drop: null });
  assert.equal(calls, 4);
  off();
});

test('the drop position is before the first card whose middle is below the pointer', () => {
  const cards = [{ top: 0, height: 100 }, { top: 110, height: 40 }];
  assert.equal(dropIndex(cards, 10), 0);
  assert.equal(dropIndex(cards, 60), 1);
  assert.equal(dropIndex(cards, 131), 2);
  assert.equal(dropIndex([], 10), 0);
});

test('scrolling starts only near an edge, speeds up towards it and never exceeds the limit', () => {
  assert.equal(edgeScroll(200, 0, 400), 0);
  assert.ok(edgeScroll(50, 0, 400) < 0 && edgeScroll(350, 0, 400) > 0);
  assert.ok(edgeScroll(5, 0, 400) < edgeScroll(50, 0, 400));
  assert.equal(edgeScroll(-500, 0, 400), -14);
  assert.equal(edgeScroll(900, 0, 400), 14);
  assert.equal(edgeScroll(10, 0, 0), 0);
});

function touch() {
  const log: string[] = [];
  let due: { run: () => void; ms: number } | null = null;
  const gesture = createTouchGesture({
    pickUp: () => log.push('pick'), move: (x, y) => log.push(`move ${x},${y}`), drop: (x, y) => log.push(`drop ${x},${y}`), stop: (active) => log.push(active ? 'put back' : 'left alone'),
  }, { set: (run, ms) => { due = { run, ms }; return due; }, clear: (id) => { if (due === id) due = null; } });
  return { gesture, log, wait: () => { const now = due; due = null; now?.run(); return now?.ms; } };
}

test('a still finger picks the card up after the long press, and letting go after moving drops it', () => {
  const { gesture, log, wait } = touch();
  gesture.down(1, 100, 100); gesture.move(1, 104, 103);
  assert.equal(wait(), LONG_PRESS_MS);
  gesture.move(1, 100, 160); gesture.up(1, 100, 170);
  assert.deepEqual(log, ['pick', 'move 100,160', 'put back', 'drop 100,170']);
});

test('taps, scrolls and lost touches never move a card', () => {
  const cases: Array<[string, (t: ReturnType<typeof touch>) => void, string[]]> = [
    ['a tap', (t) => { t.gesture.up(1, 100, 100); t.wait(); }, ['left alone']],
    ['a finger that moves first is scrolling', (t) => { t.gesture.move(1, 100, 130); t.wait(); t.gesture.up(1, 100, 200); }, ['left alone']],
    ['the page scrolled under a still finger', (t) => { t.gesture.scrolled(); t.wait(); }, ['left alone']],
    ['a second finger before the press', (t) => { t.gesture.down(2, 200, 200); t.wait(); }, ['left alone']],
    ['a second finger during the drag', (t) => { t.wait(); t.gesture.move(1, 100, 200); t.gesture.down(2, 5, 5); t.gesture.up(1, 100, 200); }, ['pick', 'move 100,200', 'put back']],
    ['a lost pointer during the drag', (t) => { t.wait(); t.gesture.move(1, 100, 200); t.gesture.cancel(); t.gesture.up(1, 100, 200); }, ['pick', 'move 100,200', 'put back']],
    ['a long press that never moves', (t) => { t.wait(); t.gesture.up(1, 101, 100); }, ['pick', 'put back']],
  ];
  for (const [name, act, expected] of cases) { const t = touch(); t.gesture.down(1, 100, 100); act(t); assert.deepEqual(t.log, expected, name); }
});

test('scrolling caused by the drag itself does not cancel it, and another finger is ignored', () => {
  const { gesture, log, wait } = touch();
  gesture.down(1, 0, 0); wait(); gesture.scrolled(); gesture.move(9, 50, 50);
  assert.equal(gesture.active, true);
  assert.deepEqual(log, ['pick']);
});
