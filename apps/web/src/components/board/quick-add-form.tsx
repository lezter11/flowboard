'use client';

import { useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import type { PersonDisplay, ProjectPeopleResponse } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { assignableList, canAddAssignee } from '@/lib/assignees';
import { isComposingInput } from '@/lib/comment-state';
import { formatPersonName } from '@/lib/person-name';
import type { quickAddSessions, QuickDraft } from '@/lib/quick-add-state';

const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
const EMPTY: QuickDraft = { title: '', priority: '' };

export interface QuickAddProps {
  column: { id: string; name: string };
  session: ReturnType<typeof quickAddSessions.forBoards>;
  people: Map<string, PersonDisplay>;
  busy: boolean;
  unresolved: boolean;
  /** Why the last attempt failed. */
  failure: string;
  addBoards?: { id: string; name: string }[];
  addBoardId?: string;
  onAddBoard: (boardId: string) => void;
  addNote?: string;
  quickPeople: ProjectPeopleResponse['data'] | undefined;
  peoplePending: boolean;
  peopleError: boolean;
  onRetryPeople: () => void;
  onSubmit: (columnId: string, title: string, priority: string, assigneeIds: string[]) => void;
  onClose: (columnId: string) => void;
}

/** The new-card form inside a column. It reads its own draft, so typing here never redraws the board. */
export function QuickAddForm({ column, session, people, busy, unresolved, failure, addBoards, addBoardId, onAddBoard, addNote, quickPeople, peoplePending, peopleError, onRetryPeople, onSubmit, onClose }: QuickAddProps) {
  const read = () => session.get().drafts[column.id] ?? EMPTY;
  const { title, priority, assignment } = useSyncExternalStore(session.subscribe, read, read);
  const edit = (patch: Partial<QuickDraft>) => session.setDrafts((all) => ({ ...all, [column.id]: { ...(all[column.id] ?? EMPTY), ...patch } }));
  const [error, setError] = useState('');
  const assigneeIds = assignment && assignment.boardId === addBoardId ? assignment.ids : [];
  const assignable = assignableList(quickPeople);
  const candidates = assignable.filter((person) => !assigneeIds.includes(person.id));
  const controlsLocked = busy || unresolved;
  const setAssignees = (ids: string[]) => { if (addBoardId) edit({ assignment: ids.length ? { boardId: addBoardId, ids } : undefined }); };
  const setTitle = (title: string) => edit({ title });
  const setPriority = (priority: string) => edit({ priority });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!title.trim()) { setError('Enter a card title first.'); return; }
    if (!PRIORITIES.includes(priority as (typeof PRIORITIES)[number])) { setError('Choose Low, Medium, High, or Urgent before adding this card.'); return; }
    onSubmit(column.id, title.trim(), priority, assigneeIds);
  };
  const reset = () => { edit({ title: '', priority: '', assignment: undefined }); setError(''); onClose(column.id); };
  const keydown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingInput(event.nativeEvent)) return;
    if (controlsLocked) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
    else if (event.key === 'Escape') { event.preventDefault(); reset(); }
  };

  return (
    <div className="quick-add">
      <form data-tour-block="" className="quick-add-form" onSubmit={submit}>
        <label className="sr-only" htmlFor={`quickAdd-${column.id}`}>New card title in {column.name}</label>
        <textarea id={`quickAdd-${column.id}`} rows={2} maxLength={200} placeholder="Card title…" value={title} readOnly={controlsLocked} data-autofocus onKeyDown={keydown} onChange={(event) => { setTitle(event.target.value); setError(''); }} autoFocus />
        <label className="quick-add-priority-label" htmlFor={`quickAddPriority-${column.id}`}>Priority <span aria-hidden="true">*</span></label>
        <select className={`quick-add-priority${priority ? ` priority-${priority}` : ''}`} id={`quickAddPriority-${column.id}`} disabled={controlsLocked} aria-required="true" aria-describedby={`quickAddPriorityError-${column.id}`} value={priority} onChange={(event) => { setPriority(event.target.value); setError(''); }}>
          <option value="">Choose a priority</option>
          {PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)}</option>)}
        </select>
        {addBoards && addBoards.length > 0 && (
          <>
            <label className="quick-add-priority-label" htmlFor={`quickAddBoard-${column.id}`}>Board</label>
            <select className="quick-add-priority" id={`quickAddBoard-${column.id}`} disabled={controlsLocked} value={addBoardId} onChange={(event) => onAddBoard(event.target.value)}>
              {addBoards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            {addNote && <p className="quick-add-note" role="status">{addNote}</p>}
          </>
        )}
        <label className="quick-add-priority-label" htmlFor={`quickAddAssignee-${column.id}`}>Assignees</label>
        <select className="quick-add-priority" id={`quickAddAssignee-${column.id}`} value=""
          disabled={controlsLocked || peoplePending || peopleError || candidates.length === 0 || !canAddAssignee(assigneeIds.length)}
          onChange={(event) => {
            if (candidates.some((person) => person.id === event.target.value) && canAddAssignee(assigneeIds.length)) {
              setAssignees([...assigneeIds, event.target.value]);
            }
          }}>
          <option value="">{peoplePending ? 'Loading people…' : peopleError ? 'Could not load people' : !canAddAssignee(assigneeIds.length) ? 'Assignee limit reached' : candidates.length === 0 ? 'No more people to assign' : 'Add an assignee (optional)'}</option>
          {candidates.map((person) => <option key={person.id} value={person.id}>{formatPersonName(person)}</option>)}
        </select>
        {peopleError && <button type="button" className="btn ghost sm" disabled={controlsLocked} onClick={onRetryPeople}>Retry loading people</button>}
        {assigneeIds.length > 0 && <div className="quick-add-assignees">
          {assigneeIds.map((id) => {
            const name = formatPersonName(assignable.find((person) => person.id === id) ?? people.get(id), 'Unavailable person');
            return <button key={id} type="button" className="btn ghost sm" disabled={controlsLocked}
              aria-label={`Remove ${name}`} onClick={() => setAssignees(assigneeIds.filter((selected) => selected !== id))}>
              {name} <Icon name="x" />
            </button>;
          })}
        </div>}
        <p className="quick-add-error" id={`quickAddPriorityError-${column.id}`} role="alert" hidden={!(error || failure)}>{error || failure}</p>
        <div className="quick-add-actions">
          <span className="hint">Choose a priority · Enter to add · Esc to cancel</span>
          <button className="btn ghost sm" type="button" disabled={controlsLocked} onClick={reset}>Cancel</button>
          <button className="btn primary sm" type="submit" disabled={busy}>{busy ? 'Adding…' : unresolved ? 'Try again' : 'Add card'}</button>
        </div>
      </form>
    </div>
  );
}
