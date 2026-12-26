import assert from 'node:assert/strict';
import test from 'node:test';
import { cardsByDay, dayLabel, formatMonth, loadPages, monthLabel, monthWeeks, parseMonth, shiftMonth, visibleInCell, weekStart } from '../src/lib/calendar.ts';

const span = (month: string, first?: number) => { const weeks = monthWeeks(parseMonth(month)!, first); return [weeks[0]![0]!.iso, weeks.at(-1)![6]!.iso, weeks.length]; };

test('a month is shown in whole weeks, Monday or Sunday first', () => {
  assert.deepEqual(span('2026-12'), ['2026-11-30', '2027-01-03', 5]);
  assert.deepEqual(span('2026-12', 7), ['2026-11-29', '2027-01-02', 5]);
  assert.deepEqual(span('2027-02'), ['2027-02-01', '2027-02-28', 4]);
  assert.deepEqual(span('2028-02'), ['2028-01-31', '2028-03-05', 5], 'leap year');
  assert.deepEqual(span('2027-08'), ['2027-07-26', '2027-09-05', 6]);
  for (let at = parseMonth('2024-01')!; at.year < 2032; at = shiftMonth(at, 1)) for (const first of [1, 6, 7]) {
    const days = monthWeeks(at, first).flat();
    assert.equal(new Set(days.map((day) => day.iso)).size, days.length, 'no day is lost or doubled around clock changes');
    assert.equal(days.filter((day) => day.inMonth).length, new Date(at.year, at.month, 0).getDate());
    assert.ok(days.filter((day) => day.inMonth).every((day) => day.iso.startsWith(formatMonth(at))));
  }
});

test('days never move with the time zone', () => {
  const before = process.env.TZ;
  try {
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata', 'America/Sao_Paulo']) {
      process.env.TZ = zone;
      assert.deepEqual(span('2026-03'), ['2026-02-23', '2026-04-05', 6]);
      assert.equal(dayLabel('2026-12-31', { day: 'numeric', month: 'short' }, 'en-GB'), '31 Dec');
      assert.equal(monthLabel({ year: 2027, month: 1 }, 'en-GB'), 'January 2027');
    }
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

test('months from the address are checked and move across years', () => {
  for (const bad of [null, undefined, '', '2026', '2026-13', '2026-00', '26-01', '0000-01', '2026-1', 'x2026-01']) assert.equal(parseMonth(bad), null);
  assert.deepEqual(parseMonth('2026-12-26'), { year: 2026, month: 12 });
  assert.equal(formatMonth(shiftMonth({ year: 2026, month: 12 }, 1)), '2027-01');
  assert.equal(formatMonth(shiftMonth({ year: 2026, month: 1 }, -1)), '2025-12');
  assert.equal(formatMonth(shiftMonth({ year: 9999, month: 12 }, 1)), '9999-12');
  assert.equal(formatMonth(shiftMonth({ year: 1, month: 1 }, -1)), '0001-01');
  assert.equal(monthWeeks({ year: 9999, month: 12 }).flat().filter((day) => day.inMonth).length, 31);
});

test('the week starts on Monday unless the locale says otherwise', () => {
  assert.equal(weekStart('en-GB'), 1);
  assert.equal(weekStart('en-US'), 7);
  assert.equal(weekStart(undefined), 1);
  assert.equal(weekStart('not a locale!'), 1);
});

test('a day lists open cards first, then by priority', () => {
  const card = (id: string, dueDate: string | null, priority: 'urgent' | 'low' | 'none') => ({ id, title: id, dueDate, priority });
  const days = cardsByDay([card('b', '2026-12-01', 'low'), card('done', '2026-12-01', 'urgent'), card('a', '2026-12-01', 'low'), card('hot', '2026-12-01', 'urgent'), card('later', null, 'none')], (c) => c.id === 'done');
  assert.deepEqual([...days].map(([day, list]) => [day, list.map((c) => c.id)]), [['2026-12-01', ['hot', 'a', 'b', 'done']]]);
  assert.deepEqual([0, 1, 3, 4, 40].map((count) => visibleInCell(count)), [0, 1, 3, 2, 2]);
});

test('loading stops at the page limit and says that more exist', async () => {
  const pages = [{ data: [{ id: '1' }], nextCursor: 'a' }, { data: [{ id: '1' }, { id: '2' }], nextCursor: 'b' }, { data: [{ id: '3' }], nextCursor: null }];
  const asked: Array<string | undefined> = [];
  const read = async (cursor?: string) => { asked.push(cursor); return pages[asked.length - 1]!; };
  assert.deepEqual(await loadPages(read, 5), { cards: [{ id: '1' }, { id: '2' }, { id: '3' }], more: false });
  assert.deepEqual(asked, [undefined, 'a', 'b']);
  asked.length = 0;
  assert.deepEqual(await loadPages(read, 2), { cards: [{ id: '1' }, { id: '2' }], more: true });
  let calls = 0;
  assert.deepEqual(await loadPages(async () => { calls++; return { data: [{ id: '1' }], nextCursor: 'same' }; }, 9), { cards: [{ id: '1' }], more: true });
  assert.equal(calls, 2);
});
