import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateKey, monthDays, moveDay } from '../src/components/ui/calendar.ts';

test('a month starts on Monday and fills six complete rows across year boundaries', () => {
  const days = monthDays(new Date(2026, 0, 15));
  assert.equal(days.length, 42);
  assert.equal(dateKey(days[0]!), '2025-12-29');
  assert.equal(dateKey(days[41]!), '2026-02-08');
  assert.equal(new Set(days.map(dateKey)).size, 42);
});

test('arrow keys and week boundaries cross the year without changing the original date', () => {
  const day = new Date(2026, 11, 31);
  for (const [key, expected] of Object.entries({
    ArrowLeft: '2026-12-30', ArrowRight: '2027-01-01', ArrowUp: '2026-12-24', ArrowDown: '2027-01-07',
    Home: '2026-12-28', End: '2027-01-03',
  })) assert.equal(dateKey(moveDay(day, key)!), expected);
  assert.equal(moveDay(day, 'Tab'), null);
  assert.equal(dateKey(day), '2026-12-31');
});

test('paging clamps the day to the last day in February', () => {
  assert.equal(dateKey(moveDay(new Date(2024, 0, 31), 'PageDown')!), '2024-02-29');
  assert.equal(dateKey(moveDay(new Date(2025, 2, 31), 'PageUp')!), '2025-02-28');
});
