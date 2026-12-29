'use client';

import { memo, useMemo, useState, useSyncExternalStore, type DragEvent } from 'react';
import * as m from 'motion/react-m';
import type { CardSummary, ColumnSummary, PersonDisplay } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { sortedCards, toneFor } from '@/lib/board-model';
import type { DragStore } from '@/lib/drag-store';
import { BoardCard, type BoardCardProps, type CardStyle } from './board-card';
import { QuickAddForm, type QuickAddProps } from './quick-add-form';
import { ApiError } from '@/lib/api';
import { describeError } from '@/lib/errors';

/** What only the column with the open new-card form needs. Other columns get null and stay as they are. */
export type ComposerProps = QuickAddProps;
/** Loading further cards in this column. */
export interface ColumnPaging { sources: Array<{ boardId: string; columnId: string; name: string; pending: boolean; error?: unknown }>; reset: boolean }

interface Props {
  column: ColumnSummary;
  /** Several boards in one view: the cards already come in display order. */
  merged: boolean;
  filtering: boolean;
  view: 'board' | 'list';
  cardStyle: CardStyle;
  people: Map<string, PersonDisplay>;
  canEdit: boolean;
  asOfDateForCard: (card: CardSummary) => string | null;
  /** Merged view: each card answers to its own board's permissions. */
  canMoveCard: (card: CardSummary) => boolean;
  cardChip: (card: CardSummary) => { name: string; tone: number } | null;
  /** Moves wait while a move saves or a filter loads. The Move buttons stay, disabled. */
  moveLocked: boolean;
  /** Nothing matches anywhere: the board shows one Clear filters action, so columns stay quiet. */
  boardEmpty: boolean;
  clearDisabled: boolean;
  onClearFilters: () => void;
  paging: ColumnPaging | undefined;
  onLoadMore: (boardId: string, columnId: string) => void;
  onReloadBoard: (boardId: string) => void;
  drag: DragStore;
  /** List view: changes when any column's cards change, because the columns below move too. */
  listKey: string;
  composer: ComposerProps | null;
  onOpenComposer: (columnId: string, trigger: HTMLElement) => void;
  onOpenCard: (card: CardSummary, trigger: HTMLElement) => void;
  onMoveCard: (card: CardSummary, trigger: HTMLElement) => void;
  onDragStart: (card: CardSummary, event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOverZone: (columnId: string, event: DragEvent<HTMLElement>) => void;
  onDragLeaveColumn: (columnId: string, event: DragEvent<HTMLElement>) => void;
  onDropZone: (columnId: string, event: DragEvent<HTMLElement>) => void;
}

const SPRING = { type: 'spring', stiffness: 520, damping: 42, mass: 0.7 } as const;

/** One card and its slide to a new place. It moves only when `layoutKey` changes, that is when the cards around it did. */
const ColumnCard = memo(function ColumnCard({ layoutKey, lineBefore, ...card }: BoardCardProps & { layoutKey: string; lineBefore: boolean }) {
  return (
    <m.div className="column-card" layout="position" layoutId={`card-${card.card.id}`} layoutDependency={layoutKey} transition={SPRING}>
      {lineBefore && <div className="drop-line" aria-hidden="true" />}
      <BoardCard {...card} />
    </m.div>
  );
});

function Column(props: Props) {
  const { column, merged, filtering, view, cardStyle, people, canEdit, composer, drag, moveLocked } = props;
  const tone = toneFor(column);
  const isCompleted = column.category === 'done';
  const [expanded, setExpanded] = useState(false);
  const composerOpen = composer !== null;
  const shown = useMemo(() => (merged ? column.cards : sortedCards(column)), [column, merged]);
  const collapse = isCompleted && !filtering && !expanded && shown.length > 5;
  const visible = collapse ? shown.slice(0, 5) : shown;
  const hiddenCount = shown.length - visible.length;
  const total = column.activeCardCount;
  const countLabel = filtering ? `${shown.length} of ${total} card${total === 1 ? '' : 's'}` : `${total} card${total === 1 ? '' : 's'}`;
  const unloaded = Math.max(0, column.matchingCardCount - column.cards.length);
  const layoutKey = `${view === 'list' ? props.listKey : ''}${composerOpen}${visible.map((card) => card.id).join()}`;
  // Each column listens for its own drop position and its own dragged card, nothing else.
  const readDrop = () => drag.indexIn(column.id);
  const dropAt = useSyncExternalStore(drag.subscribe, readDrop, readDrop);
  const readDragged = () => { const id = drag.get().cardId; return id !== null && visible.some((card) => card.id === id) ? id : null; };
  const dragId = useSyncExternalStore(drag.subscribe, readDragged, readDragged);
  const isDropTarget = dropAt >= 0;
  const noMatch = filtering && total > 0;
  const showEmpty = visible.length === 0 && !composerOpen;
  // An empty column has one add action, inside its drop area; the header and footer ones would only repeat it.
  const addInside = showEmpty && !noMatch && canEdit;

  // Cards other than the dragged one decide the drop index; the line renders before that card.
  const others = visible.filter((c) => c.id !== dragId);
  const lineBefore = isDropTarget ? others[dropAt]?.id ?? null : null;
  const lineAtEnd = isDropTarget && dropAt >= others.length;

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
        {canEdit && composer && <QuickAddForm {...composer} />}
        <div className="column-cards" data-drop-zone={column.id}>
          {visible.map((card) => {
            const movable = props.canMoveCard(card);
            return (
              <ColumnCard
                key={card.id}
                layoutKey={layoutKey}
                lineBefore={lineBefore === card.id}
                card={card}
                asOfDate={props.asOfDateForCard(card)}
                done={isCompleted}
                view={view}
                cardStyle={cardStyle}
                people={people}
                canMove={movable}
                chip={props.cardChip(card)}
                moveLocked={moveLocked}
                draggable={movable && !moveLocked && view === 'board'}
                dragging={dragId === card.id}
                onOpen={props.onOpenCard}
                onMove={props.onMoveCard}
                onDragStart={props.onDragStart}
                onDragEnd={props.onDragEnd}
              />
            );
          })}
          {lineAtEnd && !showEmpty && <div className="drop-line is-last" aria-hidden="true" />}
          {showEmpty && (
            <div className={`column-empty${noMatch ? ' no-match' : ''}${isDropTarget ? ' is-over' : ''}`}>
              {noMatch ? (
                <><span>No matches here</span>{!props.boardEmpty && <button className="column-empty-action" type="button" disabled={props.clearDisabled} onClick={props.onClearFilters}>Clear filters</button>}</>
              ) : canEdit ? (
                <button className="column-empty-add" type="button" data-add-card aria-label={`Add a card to ${column.name}`} onClick={(event) => props.onOpenComposer(column.id, event.currentTarget)}><Icon name="plus" />Add a card</button>
              ) : <span>No cards yet</span>}
            </div>
          )}
        </div>
        {unloaded > 0 && <p className="column-more-note" role="status" style={{ fontSize: 12, color: 'var(--muted)', padding: '2px 4px' }}>Showing {column.cards.length} of {column.matchingCardCount} {filtering ? 'matching cards' : 'cards'}</p>}
        {props.paging?.reset && !filtering && <p className="hint" role="status">The cards changed, so this list starts from the top again. Anything you typed is kept.</p>}
        {props.paging?.sources.map((source) => {
          const stale = source.error instanceof ApiError && source.error.code === 'STALE_CURSOR';
          return <div key={`${source.boardId}:${source.columnId}`}>
            {source.error != null && <p role="alert" className="field-error">{stale ? 'The cards changed. Reload them to see more. Anything you typed is kept.' : describeError(source.error)}</p>}
            <button className="btn sm show-more" type="button" disabled={source.pending} onClick={() => stale ? props.onReloadBoard(source.boardId) : props.onLoadMore(source.boardId, source.columnId)}>{source.pending ? 'Loading cards…' : stale ? 'Reload cards' : `Load more cards${props.paging!.sources.length > 1 ? ` from ${source.name}` : ''}`}</button>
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

export const BoardColumn = memo(Column);
