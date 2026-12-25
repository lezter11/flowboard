/**
 * Month grid rules. A due date is a calendar day written as YYYY-MM-DD, never a moment in time, so days are compared as text and counted
 * as whole numbers. Date.UTC is used only as a day counter (it has no clock changes); local time is never read or converted.
 */
export interface MonthKey { year: number; month: number }
export interface CalendarDay { iso: string; day: number; inMonth: boolean }

const DAY = 86_400_000;
const pad = (value: number, size: number) => String(value).padStart(size, '0');
function stamp(year: number, month: number, day: number): number {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day); // Date.UTC would read years 0 to 99 as 1900 to 1999.
  return at.getTime();
}
function isoOf(time: number): string {
  const at = new Date(time);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1, 2)}-${pad(at.getUTCDate(), 2)}`;
}

export function parseMonth(value: string | null | undefined): MonthKey | null {
  const match = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(value ?? '');
  const year = Number(match?.[1]); const month = Number(match?.[2]);
  return match && year >= 1 && month >= 1 && month <= 12 ? { year, month } : null;
}
export const formatMonth = ({ year, month }: MonthKey): string => `${pad(year, 4)}-${pad(month, 2)}`;
export function shiftMonth({ year, month }: MonthKey, by: number): MonthKey {
  const count = Math.max(12, Math.min(9999 * 12 + 11, year * 12 + (month - 1) + by));
  return { year: Math.floor(count / 12), month: (count % 12) + 1 };
}

/** First day of the week, 1 (Monday) to 7 (Sunday): what the browser's locale says, or Monday when it does not say. */
export function weekStart(locale: string | undefined): number {
  try {
    const info = new Intl.Locale(locale ?? '') as Intl.Locale & { getWeekInfo?: () => { firstDay?: number }; weekInfo?: { firstDay?: number } };
    const first = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
    return first && first >= 1 && first <= 7 ? first : 1;
  } catch { return 1; }
}

/** Whole weeks that cover the month: four to six rows of seven days. */
export function monthWeeks({ year, month }: MonthKey, firstDay = 1): CalendarDay[][] {
  const first = stamp(year, month, 1);
  const weekday = new Date(first).getUTCDay() || 7;
  const next = shiftMonth({ year, month }, 1);
  const end = next.year === year && next.month === month ? first + 31 * DAY : stamp(next.year, next.month, 1);
  const weeks: CalendarDay[][] = [];
  for (let at = first - ((weekday - firstDay + 7) % 7) * DAY; at < end; at += 7 * DAY) {
    weeks.push(Array.from({ length: 7 }, (_, i) => { const time = at + i * DAY; return { iso: isoOf(time), day: new Date(time).getUTCDate(), inMonth: time >= first && time < end }; }));
  }
  return weeks;
}

/** Formats a calendar day in words. The zone is fixed on both sides, so the day can never shift. */
export function dayLabel(iso: string, options: Intl.DateTimeFormatOptions, locale?: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(stamp(year!, month!, day!)).toLocaleDateString(locale, { ...options, timeZone: 'UTC' });
}
export const monthLabel = (key: MonthKey, locale?: string) => dayLabel(`${formatMonth(key)}-01`, { month: 'long', year: 'numeric' }, locale);

const RANK = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 } as const;
interface Dated { id: string; title: string; dueDate: string | null; priority: keyof typeof RANK }
/** Cards by due day. Within a day: open cards before done ones, then by priority, then by name. */
export function cardsByDay<T extends Dated>(cards: readonly T[], isDone: (card: T) => boolean): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const card of cards) {
    if (!card.dueDate) continue;
    const list = days.get(card.dueDate);
    if (list) list.push(card); else days.set(card.dueDate, [card]);
  }
  for (const list of days.values()) list.sort((a, b) => Number(isDone(a)) - Number(isDone(b)) || RANK[a.priority] - RANK[b.priority] || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return days;
}
/** With one card too many the last place becomes "+2 more", so a cell never grows. */
export const visibleInCell = (count: number, places = 3) => (count <= places ? count : places - 1);

export interface CardPage<T> { data: T[]; nextCursor: string | null }
export interface CalendarCards<T> { cards: T[]; /** More matching cards exist than were loaded. */ more: boolean }
/** Reads pages one after another up to a limit, so one screen can never start an endless run of requests. */
export async function loadPages<T extends { id: string }>(read: (cursor: string | undefined) => Promise<CardPage<T>>, maxPages: number): Promise<CalendarCards<T>> {
  const cards = new Map<string, T>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await read(cursor);
    for (const card of result.data) cards.set(card.id, card);
    if (!result.nextCursor) return { cards: [...cards.values()], more: false };
    if (result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return { cards: [...cards.values()], more: true };
}
