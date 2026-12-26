'use client';

import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { addItem, checklistCount, checklistItems, descriptionParts, findItem, itemText, MAX_DESCRIPTION, removeItem, setItemDone, setItemText, type ChecklistItem } from '@/lib/checklist';
import { textWithLinks } from '@/lib/card-fields';
import { isComposingInput } from '@/lib/comment-state';
import { Icon } from '@/components/ui/icon';

const FULL = 'This description is full (20,000 characters). Shorten it before you add more.';
export const linked = (text: string) => textWithLinks(text).map((part, at) => (part.href ? <a key={at} href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a> : <Fragment key={at}>{part.text}</Fragment>));

/** One line of text. Enter keeps it, Escape drops it, and leaving the box keeps it too, so typed words are never lost. */
function LineInput({ label, initial, placeholder, again, onKeep, onClose }: {
  label: string; initial: string; placeholder?: string; /** Stay open for the next item after Enter. */ again?: boolean;
  onKeep: (value: string) => boolean; onClose: (byKeyboard: boolean) => void;
}) {
  const [value, setValue] = useState(initial);
  const box = useRef<HTMLInputElement>(null);
  const closed = useRef(false);
  useEffect(() => { box.current?.focus({ preventScroll: true }); box.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const close = (byKeyboard: boolean) => { closed.current = true; onClose(byKeyboard); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposingInput(event.nativeEvent) || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape' || !itemText(value)) { close(true); return; }
    if (!onKeep(value)) return;
    if (again) setValue(''); else close(true);
  };
  return <input ref={box} className="control check-input" type="text" aria-label={label} placeholder={placeholder} value={value} maxLength={2000} autoComplete="off" enterKeyHint="done"
    onChange={(event) => setValue(event.target.value)} onKeyDown={onKeyDown}
    onBlur={() => { if (closed.current) return; if (!itemText(value) || onKeep(value)) close(false); }} />;
}

/**
 * A description with checklist lines in it: the text as before, the items as real checkboxes. Ticking goes to `onTick` (saved at once
 * when that is safe); changed, added and removed items are ordinary unsaved edits through `onChange`.
 */
export function CardChecklist({ value, mayEdit, locked, adding, onAdding, onTick, onChange, onText }: {
  value: string; mayEdit: boolean; /** A save is running: nothing changes until it is done, but the boxes stay where they are. */ locked: boolean;
  adding: boolean; onAdding: (open: boolean) => void;
  onTick: (value: string) => void; onChange: (value: string) => void; onText: (event: MouseEvent<HTMLElement>) => void;
}) {
  const items = checklistItems(value);
  const parts = descriptionParts(value);
  const { done, total } = checklistCount(items);
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const focusLater = (selector: string) => requestAnimationFrame(() => (root.current?.querySelector<HTMLElement>(selector) ?? document.getElementById('descriptionHeading'))?.focus({ preventScroll: true }));
  const lastItems = parts.map((part) => part.kind).lastIndexOf('items');

  const keep = (next: string) => {
    if (locked) return false;
    if (next.length > MAX_DESCRIPTION) { setError(FULL); return false; }
    setError('');
    if (next !== value) onChange(next);
    return true;
  };
  /** The list can change while a box is open. The words go to the item they were typed for, or nowhere. */
  const keepEdit = (text: string) => {
    if (!editing) return false;
    const index = findItem(items, editing);
    if (index === null) { setError('Someone changed this item. Copy your words, press Escape and try again.'); return false; }
    return keep(setItemText(value, index, text));
  };
  const remove = (item: ChecklistItem) => {
    if (!keep(removeItem(value, item.index))) return;
    setSaid(`Removed ${item.text}`);
    focusLater(total === 1 ? '[data-check-add]' : `[data-check="${Math.min(item.index, total - 2)}"] input`);
  };

  const adder = !mayEdit ? null : adding
    ? <LineInput label="New checklist item" initial="" placeholder="What needs doing?" again onKeep={(text) => { const ok = keep(addItem(value, text)); if (ok) setSaid(`Added ${itemText(text)}`); return ok; }}
      onClose={(byKeyboard) => { onAdding(false); setError(''); if (byKeyboard) focusLater('[data-check-add]'); }} />
    : total > 0 && <button className="check-add" data-check-add type="button" aria-disabled={locked || undefined} onClick={() => { if (!locked) onAdding(true); }}><Icon name="plus" />Add item</button>;

  return (
    <div className="card-checklist" ref={root}>
      {total > 0 && <div className="check-progress">
        <span>{done} of {total} done</span>
        <i aria-hidden="true"><b style={{ width: `${(done / total) * 100}%` }} /></i>
      </div>}
      {parts.map((part, at) => part.kind === 'text' ? (
        <div key={at} className={`detail-read${mayEdit && !locked ? ' is-editable' : ''}`} onClick={onText}>{linked(part.text)}</div>
      ) : (
        <Fragment key={at}>
          <ul className="check-list" aria-label="Checklist">
            {part.items.map((item) => (
              <li key={item.index} data-check={item.index} data-done={item.done || undefined} style={{ marginInlineStart: `${item.level * 20}px` }}>
                {editing?.index === item.index ? (
                  <LineInput label={`Edit item: ${editing.text}`} initial={editing.text} onKeep={keepEdit}
                    onClose={(byKeyboard) => { setEditing(null); setError(''); if (byKeyboard) focusLater(`[data-check="${item.index}"] [data-check-edit]`); }} />
                ) : <>
                  <label>
                    <input type="checkbox" checked={item.done} disabled={!mayEdit} aria-disabled={locked || undefined} onChange={(event) => { if (!locked) onTick(setItemDone(value, item.index, event.target.checked)); }} />
                    <span>{linked(item.text)}</span>
                  </label>
                  {mayEdit && <span className="check-actions">
                    <button className="icon-btn" data-check-edit type="button" aria-label={`Edit item: ${item.text}`} title="Edit item" aria-disabled={locked || undefined} onClick={() => { if (!locked) setEditing({ index: item.index, text: item.text }); }}><Icon name="edit" /></button>
                    <button className="icon-btn" type="button" aria-label={`Remove item: ${item.text}`} title="Remove item" aria-disabled={locked || undefined} onClick={() => remove(item)}><Icon name="x" /></button>
                  </span>}
                </>}
              </li>
            ))}
          </ul>
          {at === lastItems && adder}
        </Fragment>
      ))}
      {total === 0 && adder}
      {error && <p className="field-error" role="alert">{error}</p>}
      <span className="sr-only" role="status">{said}</span>
    </div>
  );
}
