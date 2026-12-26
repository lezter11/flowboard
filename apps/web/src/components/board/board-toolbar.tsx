'use client';

import { useId, useRef, type ReactNode } from 'react';
import type { ColumnSummary, PersonDisplay } from '@flowboard/contracts';
import { EMPTY_FILTERS, toneFor, type Filters } from '@/lib/board-model';
import { DUE_LABELS, filterChips, PRIORITY_LABELS } from '@/lib/filter-chips';
import { formatPersonName } from '@/lib/person-name';
import { NARROW, useMedia } from '@/lib/use-media';
import { Avatar } from '@/components/ui/avatar';
import { Icon } from '@/components/ui/icon';
import { Popover } from '@/components/ui/popover';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { SavedBoardViews } from './saved-board-views';
import type { CardStyle } from './board-card';

export type BoardLayout = 'board' | 'list' | 'calendar';
export const layoutFrom = (value: string | null): BoardLayout => (value === 'list' || value === 'calendar' ? value : 'board');
const LAYOUT_NAMES: Record<BoardLayout, string> = { board: 'Board', list: 'List', calendar: 'Calendar' };
export const columnKey = (column: Pick<ColumnSummary, 'name'>) => column.name.trim().toLowerCase();

/** Pick-one choices drawn as pills. Real radio buttons underneath, so arrow keys and screen readers work as usual. */
function Choice({ name, checked, onPick, disabled, children, row = false }: { name: string; checked: boolean; onPick: () => void; disabled: boolean; children: ReactNode; row?: boolean }) {
  return <label className={row ? 'choice-row' : 'choice-pill'}><input type="radio" name={name} checked={checked} disabled={disabled} onChange={onPick} /><span>{children}</span></label>;
}

/**
 * Search, one Filter button with a removable chip per active filter, the Board, List and Calendar switch, and one View menu
 * (card style and saved views; on phones the layout too).
 * It holds no filter state: the board owns the filters, so saved views, the address and merged boards work as before.
 */
export function BoardToolbar({ lead, filters, onFilters, people, columns, locked, view, onView, cardStyle, onCardStyle, actorId, viewsKey, children }: {
  /** The Boards switcher, when the project has more than one board. */
  lead?: ReactNode;
  filters: Filters;
  onFilters: (change: (current: Filters) => Filters) => void;
  people: readonly PersonDisplay[];
  columns: readonly ColumnSummary[];
  /** True while a new card is being saved: changing filters could hide its form. */
  locked: boolean;
  view: BoardLayout;
  onView: (view: BoardLayout) => void;
  cardStyle: CardStyle;
  onCardStyle: (style: CardStyle) => void;
  actorId: string;
  viewsKey: string;
  /** Totals and progress at the end of the bar. */
  children?: ReactNode;
}) {
  const group = useId();
  const filterButton = useRef<HTMLButtonElement>(null);
  const set = (change: Partial<Filters>) => onFilters((current) => ({ ...current, ...change }));
  const chips = filterChips(filters,
    (id) => { const person = people.find((p) => p.id === id); return person && formatPersonName(person); },
    (key) => columns.find((column) => columnKey(column) === key)?.name);
  // A used chip or Clear all disappears, so focus moves to the Filter button instead of being lost.
  const remove = (change: Partial<Filters>) => { set(change); filterButton.current?.focus({ preventScroll: true }); };
  const clearMenu = { assignees: EMPTY_FILTERS.assignees, due: EMPTY_FILTERS.due, priority: EMPTY_FILTERS.priority, column: EMPTY_FILTERS.column };

  const narrow = useMedia(NARROW);
  const layoutSwitch = <SegmentedControl tour="layout" label="Layout" className="layout-switch" value={view} onChange={onView}
    segments={(Object.keys(LAYOUT_NAMES) as BoardLayout[]).map((value) => ({ value, label: LAYOUT_NAMES[value], icon: value }))} />;

  return (
    <div className="toolbar" role="group" aria-label="Board tools">
      {lead}
      {!narrow && layoutSwitch}
      <div className={`search-field${filters.q ? ' has-value' : ''}`}>
        <Icon name="search" className="icon-sm" />
        <label className="sr-only" htmlFor="searchInput">Search cards</label>
        <input id="searchInput" type="search" placeholder="Search titles…" maxLength={100} autoComplete="off" disabled={locked} value={filters.q} onChange={(event) => set({ q: event.target.value })} />
        <button className="clear-search" type="button" disabled={locked} aria-label="Clear search" onClick={() => { set({ q: '' }); document.getElementById('searchInput')?.focus(); }}><Icon name="x" className="icon-sm" /></button>
      </div>

      <Popover tour="filter" triggerRef={filterButton} label={chips.length ? `Filter, ${chips.length} on` : 'Filter'} className={`filter-btn${chips.length ? ' has-active' : ''}`} panelClassName="filter-panel"
        button={<><Icon name="filter" /><span>Filter</span>{chips.length > 0 && <span className="badge" aria-hidden="true">{chips.length}</span>}</>}>
        {(close) => (
          <>
            <fieldset>
              <legend>Assigned to</legend>
              <div className="choice-list">
                <Choice row name={`${group}who`} disabled={locked} checked={!filters.assignees.length} onPick={() => set({ assignees: [] })}><Icon name="users" />Anyone</Choice>
                {people.map((person) => (
                  <Choice row key={person.id} name={`${group}who`} disabled={locked} checked={filters.assignees.includes(person.id)} onPick={() => set({ assignees: [person.id] })}>
                    <Avatar id={person.id} name={formatPersonName(person)} avatarUrl={person.avatarUrl} />{formatPersonName(person)}
                  </Choice>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Due date</legend>
              <div className="choice-pills">
                {(Object.keys(DUE_LABELS) as Filters['due'][]).map((due) => <Choice key={due} name={`${group}due`} disabled={locked} checked={filters.due === due} onPick={() => set({ due })}>{DUE_LABELS[due]}</Choice>)}
              </div>
            </fieldset>
            <fieldset>
              <legend>Priority</legend>
              <div className="choice-pills">
                {(Object.keys(PRIORITY_LABELS) as Filters['priority'][]).map((priority) => <Choice key={priority} name={`${group}priority`} disabled={locked} checked={filters.priority === priority} onPick={() => set({ priority })}>{PRIORITY_LABELS[priority]}</Choice>)}
              </div>
            </fieldset>
            <fieldset>
              <legend>Column</legend>
              <div className="choice-pills">
                <Choice name={`${group}column`} disabled={locked} checked={!filters.column} onPick={() => set({ column: '' })}>All columns</Choice>
                {columns.map((column) => <Choice key={column.id} name={`${group}column`} disabled={locked} checked={filters.column === columnKey(column)} onPick={() => set({ column: columnKey(column) })}><i className="select-dot" style={{ background: `var(--dot-${toneFor(column)})` }} aria-hidden="true" />{column.name}</Choice>)}
              </div>
            </fieldset>
            <div className="filter-foot">
              <button className="btn ghost sm" type="button" disabled={locked || !chips.length} onClick={() => set(clearMenu)}>Clear filters</button>
              <button className="btn sm" type="button" onClick={close}>Done</button>
            </div>
          </>
        )}
      </Popover>

      <Popover tour="view" label="View" className="filter-btn" panelClassName="view-panel" button={<><Icon name={narrow ? view : 'eye'} /><span>View</span><Icon name="chevron-down" className="icon-sm" /></>}>
        {(close) => (
          <>
            {narrow && <div className="view-row is-layout"><span aria-hidden="true">Layout</span>{layoutSwitch}</div>}
            {view === 'board' && <div className="view-row"><span aria-hidden="true">Cards</span>
              <SegmentedControl label="Card style" value={cardStyle} onChange={onCardStyle} segments={[{ value: 'focus', label: 'Focus' }, { value: 'glass', label: 'Soft glass' }]} /></div>}
            {actorId && <SavedBoardViews key={viewsKey} storageKey={viewsKey} filters={filters} columnNames={columns.map(columnKey)} disabled={locked}
              onApply={(next) => { onFilters(() => next); close(); }} />}
          </>
        )}
      </Popover>
      <span className="sr-only" aria-live="polite">{LAYOUT_NAMES[view]} view</span>

      {chips.length > 0 && (
        <ul className="filter-chips" aria-label="Filters on">
          {chips.map((chip) => (
            <li key={chip.key}><button type="button" className="filter-chip" disabled={locked} aria-label={`Remove filter: ${chip.label}`} onClick={() => remove(chip.clear)}><span>{chip.label}</span><Icon name="x" className="icon-sm" /></button></li>
          ))}
          <li><button className="clear-filters" type="button" disabled={locked} onClick={() => remove(EMPTY_FILTERS)}>Clear all</button></li>
        </ul>
      )}
      {children}
    </div>
  );
}

/** How many cards there are, where they are, and what needs attention. The numbers always cover the whole board, not just loaded cards. */
export function BoardStatus({ total, matching, busy, columns, overdue, soon }: { total: number; matching: number | null; busy: boolean; columns: readonly ColumnSummary[]; overdue: number; soon: number }) {
  return (
    <div className="board-status" role="group" aria-label="Cards in this view">
      <span className="board-busy" aria-hidden="true" data-idle={!busy || undefined}>Updating</span>
      <div className="summary-overview"><h2>{matching === null ? <><span>{total}</span> cards</> : <><strong>{matching}</strong> of {total} match</>}</h2></div>
      <span className="sr-only" aria-live="polite">{matching === null ? '' : `${matching} of ${total} cards match`}</span>
      <div className="distribution" role="group" aria-label={columns.map((c) => `${c.name}: ${c.activeCardCount}`).join(', ')}>
        {columns.filter((c) => c.activeCardCount > 0).map((c) => {
          const detail = `${c.name}\n${c.activeCardCount} card${c.activeCardCount === 1 ? '' : 's'} · ${Math.round((c.activeCardCount / Math.max(total, 1)) * 1000) / 10}% of all ${total} cards`;
          return <span key={c.id} className={`dist-${toneFor(c)}`} style={{ flex: c.activeCardCount }} tabIndex={0} role="img" aria-label={detail} data-tooltip={detail} />;
        })}
      </div>
      <div className="summary-health">
        {overdue > 0 && <span className="summary-note is-overdue" role="img" tabIndex={0} aria-label={`${overdue} overdue card${overdue === 1 ? '' : 's'}`} data-tooltip={`${overdue} overdue card${overdue === 1 ? '' : 's'}`}><Icon name="clock-alert" /><span>{overdue}</span></span>}
        {soon > 0 && <span className="summary-note" role="img" tabIndex={0} aria-label={`${soon} cards due in the next 7 days`} data-tooltip={`${soon} cards due in the next 7 days`}><Icon name="calendar-clock" /><span>{soon}</span></span>}
      </div>
    </div>
  );
}
