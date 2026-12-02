'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { filtersActive, type Filters } from '@/lib/board-model';
import { Icon } from '@/components/ui/icon';
import {
  MAX_SAVED_BOARD_VIEWS, MAX_VIEW_NAME, readSavedBoardViews, writeSavedBoardViews, type SavedBoardView,
} from '@/lib/saved-board-views';

export function SavedBoardViews({ storageKey, filters, columnNames, disabled, onApply }: {
  storageKey: string;
  filters: Filters;
  columnNames: string[];
  disabled: boolean;
  onApply: (filters: Filters) => void;
}) {
  const [views, setViews] = useState<SavedBoardView[]>([]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);

  useEffect(() => {
    const read = () => {
      try { setViews(readSavedBoardViews(window.localStorage, storageKey)); }
      catch { setViews([]); }
    };
    const sync = (event: StorageEvent) => { if (event.key === storageKey || event.key === null) read(); };
    read();
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey]);

  function update(change: (current: SavedBoardView[]) => SavedBoardView[], success: string) {
    try {
      const storage = window.localStorage;
      const next = change(readSavedBoardViews(storage, storageKey));
      writeSavedBoardViews(storage, storageKey, next);
      setViews(next);
      setMessage(success);
      return true;
    } catch (error) {
      setMessage(error instanceof ViewEditError ? error.copy : 'This browser could not save your views.');
      return false;
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = name.trim();
    if (disabled || !title || !filtersActive(filters)) return;
    const saved = update((current) => {
      if (current.length >= MAX_SAVED_BOARD_VIEWS) throw new ViewEditError('Remove a saved view to make room for another.');
      if (current.some((view) => view.name.toLowerCase() === title.toLowerCase())) throw new ViewEditError('A view already has that name.');
      return [...current, { id: crypto.randomUUID(), name: title, filters }];
    }, 'View saved.');
    if (saved) setName('');
  }

  function apply(view: SavedBoardView) {
    if (view.filters.column && !columnNames.includes(view.filters.column)) {
      setMessage('This view uses a column that is no longer on the selected boards.');
      return;
    }
    onApply(view.filters);
    if (details.current) details.current.open = false;
    summary.current?.focus();
  }

  return (
    <details ref={details} className="saved-board-views">
      <summary ref={summary} className="btn ghost sm"><Icon name="filter" />Saved views</summary>
      <div className="saved-board-views-panel">
        <p className="hint">Personal views saved in this browser.</p>
        {views.length > 0 && (
          <ul>
            {views.map((view) => (
              <li key={view.id}>
                <button type="button" className="btn ghost sm" disabled={disabled} onClick={() => apply(view)}>{view.name}</button>
                <button type="button" className="icon-btn" aria-label={`Remove view ${view.name}`} disabled={disabled}
                  onClick={() => update((current) => current.filter(({ id }) => id !== view.id), 'View removed.')}>
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {filtersActive(filters) ? (
          <form onSubmit={save}>
            <label htmlFor="savedBoardViewName">Save current filters</label>
            <input id="savedBoardViewName" value={name} maxLength={MAX_VIEW_NAME} placeholder="View name"
              disabled={disabled} onChange={(event) => { setName(event.target.value); setMessage(''); }} />
            <button type="submit" className="btn primary sm" disabled={disabled || !name.trim()}>Save view</button>
          </form>
        ) : <p className="hint">Apply a filter to save a view.</p>}
        <p className="hint" role="status" hidden={!message}>{message}</p>
      </div>
    </details>
  );
}

class ViewEditError extends Error {
  constructor(readonly copy: string) { super(copy); }
}
