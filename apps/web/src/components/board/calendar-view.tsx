'use client';

import { EmptyState } from '@/components/ui/empty-state';
import { useMemo, useRef, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import type { BoardSnapshotData, BoardSnapshotQuery, CardSummary, ColumnSummary } from '@flowboard/contracts';
import { api, ApiError } from '@/lib/api';
import { toneFor } from '@/lib/board-model';
import { boardTone } from '@/lib/board-merge';
import { cardsByDay, dayLabel, formatMonth, loadPages, monthLabel, monthWeeks, parseMonth, shiftMonth, visibleInCell, weekStart, type CalendarCards } from '@/lib/calendar';
import { NARROW, useMedia } from '@/lib/use-media';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { ErrorNote } from '@/components/ui/error-note';
import { Icon } from '@/components/ui/icon';

export interface CalendarBoard { id: string; name: string; index: number; snap: BoardSnapshotData }
type Loaded = CalendarCards<CardSummary>;

/** Five pages of 100 cards for each board before asking. A month rarely needs more than one. */
const RANGE_PAGES = 5;
const retry = (count: number, error: unknown) => !(error instanceof ApiError && [401, 403, 404].includes(error.status)) && count < 1;

/**
 * Reads the cards of each board for one question (this month, or no due date). The board's version numbers are part of the key: any change
 * to the board, by anyone, reads the cards again, and until then the last answer to the same question stays on screen.
 */
function useCalendarCards({ boards, filters, column, actorId, question, pages, size, enabled }: {
  boards: readonly CalendarBoard[]; filters: BoardSnapshotQuery; column: string; actorId: string;
  question: { dueFrom?: string; dueTo?: string; due?: 'none' }; pages: number; size: number; enabled: boolean;
}) {
  const last = useRef(new Map<string, { scope: string; data: Loaded }>());
  const scope = JSON.stringify([actorId, filters, column, question]);
  const queries = useQueries({ queries: boards.map(({ id, snap }) => {
    const columnId = column ? snap.columns.find((item) => item.name.trim().toLowerCase() === column)?.id : undefined;
    const kept = last.current.get(id);
    return {
      queryKey: ['board-calendar', id, scope, pages, snap.board.snapshotVersion, snap.board.structureVersion],
      queryFn: ({ signal }: { signal: AbortSignal }): Promise<Loaded> => (column && !columnId ? Promise.resolve({ cards: [], more: false }) : loadPages((cursor) => api.listBoardCards(id, {
        columnId, query: filters.titleQuery, priority: filters.priority, assigneeId: filters.assigneeId, due: filters.due as 'overdue' | 'today' | 'upcoming' | 'none' | undefined,
        ...question, cursor, limit: size,
      }, signal), pages)),
      enabled, retry, gcTime: 60_000, staleTime: 15_000,
      placeholderData: kept?.scope === scope ? kept.data : undefined,
    };
  }) });
  queries.forEach((query, at) => {
    const id = boards[at]!.id;
    if (query.error instanceof ApiError && [401, 403, 404].includes(query.error.status)) last.current.delete(id);
    else if (query.data && !query.isPlaceholderData) last.current.set(id, { scope, data: query.data });
  });
  const failed = queries.find((query) => query.isError);
  return {
    cards: enabled ? queries.flatMap((query) => (query.isError ? [] : query.data?.cards ?? [])) : [],
    more: enabled && queries.some((query) => query.data?.more),
    pending: enabled && queries.some((query) => query.isPending),
    growing: enabled && queries.some((query) => query.isPlaceholderData),
    error: enabled ? failed?.error : undefined,
    refetch: () => queries.forEach((query) => { if (query.isError) void query.refetch(); }),
  };
}

const undatedCount = (count: number, more: boolean) =>
  count === 0 ? 'No cards without a due date' : count === 1 ? `${more ? 'At least 1' : '1'} card without a due date` : `${count}${more ? '+' : ''} cards without a due date`;

const PRIORITY = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low', none: '' } as const;

/** One board, or several merged, by due date: a month of days, or a day-by-day list on phones. It only reads; cards change in the drawer. */
export function CalendarView({ boards, filters, column, actorId, month: monthParam, onMonth, onOpenCard, label }: {
  boards: readonly CalendarBoard[];
  /** The filters in use, as the server takes them, and the chosen column name in lower case. */
  filters: BoardSnapshotQuery; column: string; actorId: string;
  month: string | null; onMonth: (month: string | null) => void;
  onOpenCard: (card: CardSummary, trigger: HTMLElement) => void;
  label: string;
}) {
  const narrow = useMedia(NARROW);
  const today = boards[0]!.snap.asOfDate;
  const current = parseMonth(today)!;
  const month = parseMonth(monthParam) ?? current;
  const key = formatMonth(month);
  const first = useMemo(() => weekStart(navigator.language), []);
  const weeks = useMemo(() => monthWeeks(month, first), [key, first]); // eslint-disable-line react-hooks/exhaustive-deps
  const from = weeks[0]![0]!.iso;
  const to = weeks.at(-1)![6]!.iso;

  const [rangePages, setRangePages] = useState({ key, pages: RANGE_PAGES });
  const [undatedPages, setUndatedPages] = useState(1);
  const pages = rangePages.key === key ? rangePages.pages : RANGE_PAGES;
  const dated = useCalendarCards({ boards, filters, column, actorId, question: { dueFrom: from, dueTo: to }, pages, size: 100, enabled: filters.due !== 'none' });
  const undated = useCalendarCards({ boards, filters, column, actorId, question: { due: 'none' }, pages: undatedPages, size: 50, enabled: !filters.due || filters.due === 'none' });

  // "No due date" asks only for undated cards, so their question is the one people are waiting for.
  const onlyUndated = filters.due === 'none';
  const pending = onlyUndated ? undated.pending : dated.pending;

  const columnOf = useMemo(() => new Map<string, ColumnSummary>(boards.flatMap((board) => board.snap.columns.map((item) => [item.id, item] as const))), [boards]);
  const boardOf = useMemo(() => new Map(boards.map((board) => [board.id, board])), [boards]);
  const isDone = (card: CardSummary) => columnOf.get(card.columnId)?.category === 'done';
  const days = cardsByDay(dated.cards, isDone);
  const inMonth = weeks.flat().filter((day) => day.inMonth && days.has(day.iso));
  const total = inMonth.reduce((sum, day) => sum + days.get(day.iso)!.length, 0);

  const [openDay, setOpenDay] = useState<string | null>(null);
  const dayCards = openDay ? days.get(openDay) ?? [] : [];
  const moreButton = useRef<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const go = (by: number) => { setOpenDay(null); const next = formatMonth(shiftMonth(month, by)); onMonth(next === formatMonth(current) ? null : next); };

  const row = (card: CardSummary, full: boolean, trigger?: () => HTMLElement | null) => {
    const home = columnOf.get(card.columnId);
    const done = isDone(card);
    const late = !done && !!card.dueDate && card.dueDate < today;
    const board = boards.length > 1 ? boardOf.get(card.boardId) : undefined;
    const spoken = [card.title, late && 'overdue', done && 'done', home?.name, PRIORITY[card.priority] && `${PRIORITY[card.priority]} priority`, board?.name].filter(Boolean).join(', ');
    return (
      <button data-tour="card" key={card.id} type="button" className={`cal-card${full ? ' is-full' : ''}`} data-card-id={card.id} data-done={done || undefined} data-late={late || undefined} aria-label={spoken} title={full ? undefined : card.title}
        onClick={(event) => { const back = trigger?.() ?? event.currentTarget; setOpenDay(null); onOpenCard(card, back); }}>
        <i className="cal-dot" style={home ? { background: `var(--dot-${toneFor(home)})` } : undefined} aria-hidden="true" />
        <span className="cal-title">{card.title}</span>
        {full && board && <span className="board-chip" data-tone={boardTone(board.index)}><i aria-hidden="true" />{board.name}</span>}
        {full && home && <span className="cal-column">{home.name}</span>}
        {late && <Icon name="clock-alert" className="cal-late" />}
        {done ? <Icon name="check" className="cal-check" /> : full
          ? card.priority !== 'none' && <span className={`card-priority priority-${card.priority}`}>{PRIORITY[card.priority]}</span>
          : (card.priority === 'urgent' || card.priority === 'high') && <span className="cal-flag" data-priority={card.priority} aria-hidden="true">!</span>}
      </button>
    );
  };
  const dayName = (iso: string) => `${dayLabel(iso, { weekday: 'long', day: 'numeric', month: 'long' })}${iso === today ? ', today' : ''}`;
  const denied = dated.error instanceof ApiError && [401, 403, 404].includes(dated.error.status);

  return (
    <section className="calendar" id="calendar" aria-label={label} aria-busy={pending || undefined}>
      <header className="cal-head">
        <h2 ref={title} tabIndex={-1} aria-live="polite">{monthLabel(month)}</h2>
        <div className="cal-nav">
          <button className="icon-btn" type="button" aria-label="Previous month" title="Previous month" onClick={() => go(-1)}><Icon name="arrow-left" /></button>
          <button className="btn sm" type="button" aria-disabled={key === formatMonth(current) || undefined} onClick={() => { if (key !== formatMonth(current)) go((current.year - month.year) * 12 + current.month - month.month); }}>Today</button>
          <button className="icon-btn" type="button" aria-label="Next month" title="Next month" onClick={() => go(1)}><Icon name="arrow-right" /></button>
        </div>
        <span className="cal-count" role="status">{pending ? 'Loading cards…' : (onlyUndated ? undated.error : dated.error) ? '' : onlyUndated ? undatedCount(undated.cards.length, undated.more) : total === 1 ? '1 card due' : `${total}${dated.more ? '+' : ''} cards due`}</span>
      </header>
      {dated.error != null && <ErrorNote error={dated.error} onRetry={denied ? undefined : dated.refetch} />}
      {dated.more && <p className="cal-more-note" role="status">This month has more cards than are shown here, so some days may be missing cards. <button className="btn sm" type="button" disabled={dated.growing} onClick={() => setRangePages({ key, pages: pages + RANGE_PAGES })}>{dated.growing ? 'Loading…' : 'Load more'}</button></p>}

      {narrow ? (
        <div className="cal-agenda">
          {inMonth.map(({ iso }) => (
            <section key={iso} aria-labelledby={`cal-${iso}`} data-today={iso === today || undefined}>
              <h3 id={`cal-${iso}`}>{dayLabel(iso, { weekday: 'short', day: 'numeric', month: 'short' })}{iso === today && <span className="cal-today-tag">Today</span>}</h3>
              <div className="cal-list">{days.get(iso)!.map((card) => row(card, true))}</div>
            </section>
          ))}
          {!inMonth.length && !dated.pending && dated.error == null && filters.due !== 'none' && <EmptyState icon="calendar">No cards are due in {monthLabel(month)}.</EmptyState>}
        </div>
      ) : (
        <div className="cal-scroll">
          <table className="cal-grid">
            <caption className="sr-only">Cards by due date, {monthLabel(month)}</caption>
            <thead><tr>{weeks[0]!.map(({ iso }) => <th key={iso} scope="col"><span aria-hidden="true">{dayLabel(iso, { weekday: 'short' })}</span><span className="sr-only">{dayLabel(iso, { weekday: 'long' })}</span></th>)}</tr></thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week[0]!.iso}>
                  {week.map(({ iso, day, inMonth: own }) => {
                    const cards = days.get(iso) ?? [];
                    const shown = visibleInCell(cards.length);
                    return (
                      <td key={iso} data-date={iso} data-outside={!own || undefined} data-today={iso === today || undefined} aria-current={iso === today ? 'date' : undefined}>
                        <time dateTime={iso} className="cal-day"><span aria-hidden="true">{day}</span><span className="sr-only">{dayName(iso)}</span></time>
                        {cards.slice(0, shown).map((card) => row(card, false))}
                        {cards.length > shown && <button className="cal-more" type="button" aria-label={`${cards.length - shown} more on ${dayName(iso)}`} onClick={(event) => { moreButton.current = event.currentTarget; setOpenDay(iso); }}>+{cards.length - shown} more</button>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(!filters.due || filters.due === 'none') && (undated.cards.length > 0 || undated.error != null) && (
        <details className="cal-undated" open={filters.due === 'none' || undefined}>
          <summary>No due date <span className="cal-undated-count">{undated.cards.length}{undated.more ? '+' : ''}</span></summary>
          {undated.error != null && <ErrorNote error={undated.error} onRetry={undated.refetch} />}
          <div className="cal-list">{undated.cards.map((card) => row(card, true))}</div>
          {undated.more && <button className="btn sm" type="button" disabled={undated.growing} onClick={() => setUndatedPages((count) => count + 1)}>{undated.growing ? 'Loading…' : 'Load more'}</button>}
        </details>
      )}

      <DialogLayer open={openDay !== null && dayCards.length > 0} onClose={() => setOpenDay(null)} labelledBy="calDayTitle" className="cal-dialog">
        <div className="dialog-head">
          <div className="dialog-head-copy"><h2 id="calDayTitle">{openDay && dayLabel(openDay, { weekday: 'long', day: 'numeric', month: 'long' })}</h2><p>{dayCards.length} cards due</p></div>
          <button className="icon-btn" type="button" aria-label="Close" onClick={() => setOpenDay(null)}><Icon name="x" /></button>
        </div>
        <div className="cal-list">{dayCards.map((card) => row(card, true, () => moreButton.current))}</div>
      </DialogLayer>
    </section>
  );
}
