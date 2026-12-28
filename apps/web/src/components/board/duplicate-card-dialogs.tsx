'use client';

import { LoadingRows } from '@/components/ui/loading-rows';
import { EmptyState } from '@/components/ui/empty-state';
import { SelectMenu } from '@/components/ui/select-menu';
import { useId, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CardSummary } from '@flowboard/contracts';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { ErrorNote } from '@/components/ui/error-note';
import { Icon } from '@/components/ui/icon';
import { api, ApiError } from '@/lib/api';
import { useCursorFeed } from '@/lib/cursor-feed';

const listKey = (actorId: string, boardId: string, mode: 'original' | 'duplicates') =>
  ['duplicate-card-list', actorId, boardId, mode] as const;

function CardChoices({ actorId, boardId, mode, except, busy, renderCard }: {
  actorId: string;
  boardId: string;
  mode: 'original' | 'duplicates';
  except?: string;
  busy?: boolean;
  renderCard: (card: CardSummary) => ReactNode;
}) {
  const searchId = useId();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const key = [...listKey(actorId, boardId, mode), search] as const;
  const client = useQueryClient();
  const feed = useCursorFeed<CardSummary>(key, (cursor, signal) => api.listBoardCards(boardId, {
    ...(mode === 'duplicates' ? { duplicates: 'only' as const } : {}),
    ...(search ? { query: search } : {}),
    cursor,
    limit: 20,
  }, signal));
  const cards = feed.items.filter((card) => card.id !== except);
  const stale = feed.error instanceof ApiError && feed.error.code === 'STALE_CURSOR';

  return (
    <>
      <form className="duplicate-search" onSubmit={(event) => { event.preventDefault(); setSearch(text.trim()); }}>
        <label htmlFor={searchId} className="field-label">Search by card title</label>
        <div className="duplicate-search-controls">
          <input className="control" id={searchId} data-autofocus type="search" maxLength={100}
            value={text} disabled={busy} onChange={(event) => { setText(event.target.value); if (!event.target.value.trim()) setSearch(''); }} />
          <button className="btn" type="submit" disabled={busy}>Search</button>
        </div>
      </form>
      <div aria-busy={feed.isFetching}>
        {feed.isPending && <LoadingRows label="Loading cards…" rows={3} />}
        {stale ? <ErrorNote text="The board changed. Reload the list to continue.">
          <button className="btn sm" type="button" onClick={() => void client.resetQueries({ queryKey: key, exact: true })}>Reload list</button>
        </ErrorNote> : feed.isError && <ErrorNote error={feed.error} onRetry={() => void (feed.isFetchNextPageError ? feed.fetchNextPage() : feed.refetch())} />}
        {feed.isSuccess && cards.length === 0 && !feed.hasNextPage && (
          <EmptyState>{search ? 'No cards match this search.' : mode === 'duplicates' ? 'No duplicate cards on this board.' : 'There are no other cards to choose on this board.'}</EmptyState>
        )}
        {cards.length > 0 && <ul className="duplicate-choices">{cards.map((card) => <li key={card.id}>{renderCard(card)}</li>)}</ul>}
        {feed.hasNextPage && !feed.isError && <button className="btn sm" type="button" disabled={busy || feed.isFetching}
          onClick={() => void feed.fetchNextPage()}>{feed.isFetchingNextPage ? 'Loading more…' : 'Load more cards'}</button>}
      </div>
    </>
  );
}

export function ChooseOriginalDialog({ actorId, boardId, cardId, busy, retry, error, onClose, onConfirm }: {
  actorId: string;
  boardId: string;
  cardId: string;
  busy: boolean;
  retry: boolean;
  error: unknown;
  onClose: () => void;
  onConfirm: (targetId?: string) => void;
}) {
  const titleId = useId();
  const descId = useId();
  const groupName = useId();
  const [choice, setChoice] = useState<CardSummary | null>(null);
  return (
    <DialogLayer open onClose={() => { if (!busy) onClose(); }} labelledBy={titleId} describedBy={descId} className="duplicate-dialog">
      <header className="dialog-head"><div className="dialog-head-copy">
        <h2 id={titleId}>Mark as duplicate</h2>
        <p id={descId}>Choose the original on this board. This card leaves active work and keeps its comments and attachments.</p>
      </div></header>
      <div className="dialog-body">
        {!retry && <CardChoices actorId={actorId} boardId={boardId} mode="original" except={cardId} busy={busy} renderCard={(card) => (
          <label className="duplicate-choice">
            <input name={groupName} type="radio" checked={choice?.id === card.id} disabled={busy} onChange={() => setChoice(card)} />
            <span>{card.key && <small>{card.key}</small>}{card.title}</span>
          </label>
        )} />}
        {choice && <p className="hint">Original selected: {choice.title}</p>}
        {retry && <p className="field-note" role="status">This may already be saved. Try again to check.</p>}
        {error != null && <ErrorNote error={error} focusOnMount />}
      </div>
      <footer className="dialog-foot"><span className="spacer" />
        <button className="btn" type="button" disabled={busy} onClick={onClose}>{retry ? 'Close' : 'Cancel'}</button>
        <button className="btn primary" type="button" disabled={busy || (!choice && !retry)} onClick={() => onConfirm(retry ? undefined : choice?.id)}>
          {busy ? 'Marking…' : retry ? 'Try again' : 'Mark as duplicate'}
        </button>
      </footer>
    </DialogLayer>
  );
}

export function BoardDuplicatesDialog({ actorId, boards, onClose, onOpenCard }: {
  actorId: string;
  boards: { id: string; name: string }[];
  onClose: () => void;
  onOpenCard: (card: CardSummary) => void;
}) {
  const titleId = useId();
  const boardSelectId = useId();
  const [chosenId, setChosenId] = useState('');
  const board = boards.find((entry) => entry.id === chosenId) ?? boards[0];
  return (
    <DialogLayer open onClose={onClose} labelledBy={titleId} className="duplicate-dialog">
      <header className="dialog-head"><div className="dialog-head-copy">
        <h2 id={titleId}>Duplicates</h2>
        {boards.length === 1 && <p>{board?.name}</p>}
      </div></header>
      <div className="dialog-body">
        {boards.length > 1 && <div className="field">
          <label className="field-label" htmlFor={boardSelectId}>Board</label>
          <SelectMenu variant="field" id={boardSelectId} value={board?.id ?? ''} onChange={value => setChosenId(value)} options={boards.map((entry) => ({ value: entry.id, label: entry.name }))} />
        </div>}
        {board && <CardChoices key={board.id} actorId={actorId} boardId={board.id} mode="duplicates" renderCard={(card) => (
          <button className="btn ghost duplicate-choice" type="button" onClick={() => onOpenCard(card)}>
            <span>{card.key && <small>{card.key}</small>}{card.title}</span><Icon name="chevron-right" />
          </button>
        )} />}
      </div>
      <footer className="dialog-foot"><span className="spacer" /><button className="btn" type="button" onClick={onClose}>Close</button></footer>
    </DialogLayer>
  );
}
