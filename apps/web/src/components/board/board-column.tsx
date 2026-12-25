'use client';

import { useState, type DragEvent, type FormEvent, type KeyboardEvent } from 'react';
import * as m from 'motion/react-m';
import type { CardSummary, ColumnSummary, PersonDisplay, ProjectPeopleResponse } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { toneFor } from '@/lib/board-model';
import { isComposingInput } from '@/lib/comment-state';
import { BoardCard, type CardStyle } from './board-card';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { assignableList, canAddAssignee } from '@/lib/assignees';
import { formatPersonName } from '@/lib/person-name';
import type { QuickDraft } from '@/lib/quick-add-state';

export interface DropTarget { columnId: string; index: number }

interface Props {
  column: ColumnSummary;
  asOfDateForCard?:(card:CardSummary)=>string|null;
  shown: CardSummary[];
  filtering: boolean;
  view: 'board' | 'list';
  cardStyle: CardStyle;
  people: Map<string, PersonDisplay>;
  canEdit: boolean;
  canMove: boolean;
  /** Merged view: each card answers to its own board's permissions. Defaults to `canMove`. */
  canMoveCard?: (card: CardSummary) => boolean;
  /** Moves wait while a move saves or a filter loads. The Move buttons stay, disabled. */
  moveLocked?: boolean;
  /** Nothing matches anywhere: the board shows one Clear filters action, so columns stay quiet. */
  boardEmpty?: boolean;
  clearDisabled?: boolean;
  onClearFilters?: () => void;
  cardChip?: (card: CardSummary) => { name: string; tone: number } | null;
  addBoards?: { id: string; name: string }[];
  addBoardId?: string;
  onAddBoard?: (boardId: string) => void;
  addNote?: string;
  quickPeople: ProjectPeopleResponse['data'] | undefined;
  quickPeoplePending: boolean;
  quickPeopleError: boolean;
  onRetryQuickPeople: () => void;
  pageSources?: Array<{ boardId: string; columnId: string; name: string; pending: boolean; error?: unknown }>;
  pagesReset?: boolean;
  onLoadMore?: (boardId: string, columnId: string) => void;
  onReloadBoard?: (boardId: string) => void;
  dragId: string | null;
  drop: DropTarget | null;
  composerOpen: boolean;
  quickAddBusy: boolean;
  quickAddUnresolved: boolean;
  quickAddError: string;
  quickAddDraft: QuickDraft;
  onQuickAddDraft: (patch: Partial<QuickDraft>) => void;
  onOpenComposer: (columnId: string, trigger: HTMLElement) => void;
  onCloseComposer: () => void;
  onQuickAdd: (columnId: string, title: string, priority: string, assigneeIds: string[]) => void;
  onOpenCard: (card: CardSummary, trigger: HTMLElement) => void;
  onMoveCard: (card: CardSummary, trigger: HTMLElement) => void;
  onDragStart: (card: CardSummary, event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOverZone: (columnId: string, event: DragEvent<HTMLElement>) => void;
  onDragLeaveColumn: (columnId: string, event: DragEvent<HTMLElement>) => void;
  onDropZone: (columnId: string, event: DragEvent<HTMLElement>) => void;
}

const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

export function BoardColumn(props: Props) {
  const { column, shown, filtering, view, cardStyle, people, canEdit, canMove, dragId, drop, composerOpen } = props;
  const tone = toneFor(column);
  const cardMovable = (card: CardSummary) => (props.canMoveCard ? props.canMoveCard(card) : canMove);
  const isCompleted = column.category === 'done';
  const [expanded, setExpanded] = useState(false);
  const { title, priority, assignment } = props.quickAddDraft;
  const assigneeIds = assignment && assignment.boardId === props.addBoardId ? assignment.ids : [];
  const assignable = composerOpen ? assignableList(props.quickPeople) : [];
  const candidates = assignable.filter((person) => !assigneeIds.includes(person.id));
  const controlsLocked = props.quickAddBusy || props.quickAddUnresolved;
  const setAssignees = (ids: string[]) => {
    if (props.addBoardId) props.onQuickAddDraft({ assignment: ids.length ? { boardId: props.addBoardId, ids } : undefined });
  };
  const setTitle = (title: string) => props.onQuickAddDraft({ title });
  const setPriority = (priority: string) => props.onQuickAddDraft({ priority });
  const [error, setError] = useState('');

  const collapse = isCompleted && !filtering && !expanded && shown.length > 5;
  const visible = collapse ? shown.slice(0, 5) : shown;
  const hiddenCount = shown.length - visible.length;
  const total = column.activeCardCount;
  const countLabel = filtering ? `${shown.length} of ${total} cards` : `${total} cards`;
  const unloaded = Math.max(0, column.matchingCardCount - column.cards.length);
  const isDropTarget = drop?.columnId === column.id;
  const noMatch = filtering && total > 0;
  const showEmpty = visible.length === 0 && !composerOpen;
  // An empty column has one add action, inside its drop area; the header and footer ones would only repeat it.
  const addInside = showEmpty && !noMatch && canEdit;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (props.quickAddBusy) return;
    if (!title.trim()) { setError('Enter a card title first.'); return; }
    if (!PRIORITIES.includes(priority as (typeof PRIORITIES)[number])) { setError('Choose Low, Medium, High, or Urgent before adding this card.'); return; }
    props.onQuickAdd(column.id, title.trim(), priority, assigneeIds);
  };
  const reset = () => { props.onQuickAddDraft({ title: '', priority: '', assignment: undefined }); setError(''); props.onCloseComposer(); };
  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingInput(event.nativeEvent)) return;
    if (props.quickAddBusy || props.quickAddUnresolved) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
    else if (event.key === 'Escape') { event.preventDefault(); reset(); }
  };

  // Cards other than the dragged one decide the drop index; the line renders before that card.
  const others = visible.filter((c) => c.id !== dragId);
  const lineBefore = isDropTarget && drop ? others[drop.index]?.id ?? null : null;
  const lineAtEnd = isDropTarget && drop ? drop.index >= others.length : false;
  const line = <div className="drop-line" aria-hidden="true" />;

  return (
    <section
      className={`column${isDropTarget ? ' is-drop-target' : ''}`}
      data-column-id={column.id}
      data-tone={tone}
      aria-labelledby={`colTitle-${column.id}`}
      onDragOver={(event) => props.onDragOverZone(column.id, event)}
      onDrop={(event) => props.onDropZone(column.id, event)}
      onDragLeave={(event) => props.onDragLeaveColumn(column.id, event)}
    >
      <header className="column-head">
        <span className="column-dot" aria-hidden="true" />
        <h2 className="column-title" id={`colTitle-${column.id}`}>{column.name}</h2>
        <span className="column-count" title={countLabel} aria-label={countLabel}>{filtering ? shown.length : total}</span>
        <div className="column-actions">
          {canEdit && !addInside && (
            <button className="icon-btn" data-add-card type="button" aria-label={`Add a card to ${column.name}`} title="Add a card" onClick={(event) => props.onOpenComposer(column.id, event.currentTarget)}>
              <Icon name="plus" />
            </button>
          )}
        </div>
      </header>
      <div className="column-body">
        {canEdit && composerOpen && (
          <div className="quick-add">
            <form className="quick-add-form" onSubmit={submit}>
              <label className="sr-only" htmlFor={`quickAdd-${column.id}`}>New card title in {column.name}</label>
              <textarea id={`quickAdd-${column.id}`} rows={2} maxLength={200} placeholder="Card title…" value={title} readOnly={props.quickAddBusy || props.quickAddUnresolved} data-autofocus onKeyDown={keydown} onChange={(event) => { setTitle(event.target.value); setError(''); }} autoFocus />
              <label className="quick-add-priority-label" htmlFor={`quickAddPriority-${column.id}`}>Priority <span aria-hidden="true">*</span></label>
              <select className={`quick-add-priority${priority ? ` priority-${priority}` : ''}`} id={`quickAddPriority-${column.id}`} disabled={props.quickAddBusy || props.quickAddUnresolved} aria-required="true" aria-describedby={`quickAddPriorityError-${column.id}`} value={priority} onChange={(event) => { setPriority(event.target.value); setError(''); }}>
                <option value="">Choose a priority</option>
                {PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}
              </select>
              {props.addBoards && props.addBoards.length > 0 && (
                <>
                  <label className="quick-add-priority-label" htmlFor={`quickAddBoard-${column.id}`}>Board</label>
                  <select className="quick-add-priority" id={`quickAddBoard-${column.id}`} disabled={props.quickAddBusy || props.quickAddUnresolved} value={props.addBoardId} onChange={(event) => props.onAddBoard?.(event.target.value)}>
                    {props.addBoards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                  {props.addNote && <p className="quick-add-note" role="status">{props.addNote}</p>}
                </>
              )}
              <label className="quick-add-priority-label" htmlFor={`quickAddAssignee-${column.id}`}>Assignees</label>
              <select className="quick-add-priority" id={`quickAddAssignee-${column.id}`} value=""
                disabled={controlsLocked || props.quickPeoplePending || props.quickPeopleError || candidates.length === 0 || !canAddAssignee(assigneeIds.length)}
                onChange={(event) => {
                  if (candidates.some((person) => person.id === event.target.value) && canAddAssignee(assigneeIds.length)) {
                    setAssignees([...assigneeIds, event.target.value]);
                  }
                }}>
                <option value="">{props.quickPeoplePending ? 'Loading people…' : props.quickPeopleError ? 'Could not load people' : !canAddAssignee(assigneeIds.length) ? 'Assignee limit reached' : candidates.length === 0 ? 'No more people to assign' : 'Add an assignee (optional)'}</option>
                {candidates.map((person) => <option key={person.id} value={person.id}>{formatPersonName(person)}</option>)}
              </select>
              {props.quickPeopleError && <button type="button" className="btn ghost sm" disabled={controlsLocked} onClick={props.onRetryQuickPeople}>Retry loading people</button>}
              {assigneeIds.length > 0 && <div className="quick-add-assignees">
                {assigneeIds.map((id) => {
                  const name = formatPersonName(assignable.find((person) => person.id === id) ?? people.get(id), 'Unavailable person');
                  return <button key={id} type="button" className="btn ghost sm" disabled={controlsLocked}
                    aria-label={`Remove ${name}`} onClick={() => setAssignees(assigneeIds.filter((selected) => selected !== id))}>
                    {name} <Icon name="x" />
                  </button>;
                })}
              </div>}
              <p className="quick-add-error" id={`quickAddPriorityError-${column.id}`} role="alert" hidden={!(error || props.quickAddError)}>{error || props.quickAddError}</p>
              <div className="quick-add-actions">
                <span className="hint">Choose a priority · Enter to add · Esc to cancel</span>
                <button className="btn ghost sm" type="button" disabled={props.quickAddBusy || props.quickAddUnresolved} onClick={reset}>Cancel</button>
                <button className="btn primary sm" type="submit" disabled={props.quickAddBusy}>{props.quickAddBusy ? 'Adding…' : props.quickAddUnresolved ? 'Try again' : 'Add card'}</button>
              </div>
            </form>
          </div>
        )}
        <div className="column-cards" data-drop-zone={column.id}>
          {visible.map((card) => (
            <m.div
              key={card.id}
              layout="position"
              layoutId={`card-${card.id}`}
              transition={{ type: 'spring', stiffness: 520, damping: 42, mass: 0.7 }}
            >
              {lineBefore === card.id && line}
              <BoardCard
                card={card}
                asOfDate={props.asOfDateForCard?.(card)??null}
                done={isCompleted}
                view={view}
                cardStyle={cardStyle}
                people={people}
                canMove={cardMovable(card)}
                chip={props.cardChip?.(card) ?? null}
                moveLocked={props.moveLocked}
                draggable={cardMovable(card) && !props.moveLocked && view === 'board'}
                dragging={dragId === card.id}
                onOpen={props.onOpenCard}
                onMove={props.onMoveCard}
                onDragStart={props.onDragStart}
                onDragEnd={props.onDragEnd}
              />
            </m.div>
          ))}
          {lineAtEnd && !showEmpty && line}
          {showEmpty && (
            <div className={`column-empty${noMatch ? ' no-match' : ''}${isDropTarget ? ' is-over' : ''}`}>
              {noMatch ? (
                <><span>No matches here</span>{!props.boardEmpty && props.onClearFilters && <button className="column-empty-action" type="button" disabled={props.clearDisabled} onClick={props.onClearFilters}>Clear filters</button>}</>
              ) : canEdit ? (
                <button className="column-empty-add" type="button" data-add-card aria-label={`Add a card to ${column.name}`} onClick={(event) => props.onOpenComposer(column.id, event.currentTarget)}><Icon name="plus" />Add a card</button>
              ) : <span>No cards yet</span>}
            </div>
          )}
        </div>
        {unloaded > 0 && <p className="column-more-note" role="status" style={{ fontSize: 12, color: 'var(--muted)', padding: '2px 4px' }}>Showing {column.cards.length} of {column.matchingCardCount} {filtering ? 'matching cards' : 'cards'}</p>}
        {props.pagesReset && !filtering && <p className="hint" role="status">The cards changed, so this list starts from the top again. Anything you typed is kept.</p>}
        {props.pageSources?.map((source) => {
          const stale = source.error instanceof ApiError && source.error.code === 'STALE_CURSOR';
          return <div key={`${source.boardId}:${source.columnId}`}>
            {source.error != null && <p role="alert" className="field-error">{stale ? 'The cards changed. Reload them to see more. Anything you typed is kept.' : describeError(source.error)}</p>}
            <button className="btn sm show-more" type="button" disabled={source.pending} onClick={() => stale ? props.onReloadBoard?.(source.boardId) : props.onLoadMore?.(source.boardId, source.columnId)}>{source.pending ? 'Loading cards…' : stale ? 'Reload cards' : `Load more cards${props.pageSources!.length > 1 ? ` from ${source.name}` : ''}`}</button>
          </div>;
        })}
        {hiddenCount > 0 ? (
          <button className="show-more" type="button" onClick={() => setExpanded(true)}><Icon name="chevron-down" />Show {hiddenCount} more cards</button>
        ) : isCompleted && !filtering && expanded && shown.length > 5 ? (
          <button className="show-more" type="button" onClick={() => setExpanded(false)}><Icon name="chevron-down" />Show less</button>
        ) : null}
        {canEdit && !composerOpen && !addInside && (
          <div className="quick-add">
            <button className="quick-add-trigger" type="button" onClick={(event) => props.onOpenComposer(column.id, event.currentTarget)}><Icon name="plus" />Add a card</button>
          </div>
        )}
      </div>
    </section>
  );
}
