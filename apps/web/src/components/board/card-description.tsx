'use client';

import { useEffect, useRef, useState } from 'react';
import { isLongText, textWithLinks } from '@/lib/card-fields';
import { isComposingInput } from '@/lib/comment-state';
import { Icon } from '@/components/ui/icon';
import { UnsavedMark } from './card-properties';

/**
 * Reads as text first and becomes a plain text box on Edit. What is typed goes straight to the card's draft, so leaving the box
 * (Done or Escape) keeps it; Save changes is still what puts it on the card. `closed` counts saves and discards: each one returns to reading.
 */
export function CardDescription({ value, unsaved, mayEdit, locked, closed, onChange }: {
  value: string; unsaved: boolean; mayEdit: boolean; locked: boolean; closed: number; onChange: (value: string) => void;
}) {
  // Text left unsaved earlier opens in the box, where the person stopped.
  const [editing, setEditing] = useState(mayEdit && unsaved);
  const [whole, setWhole] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wantsFocus = useRef(false);
  const open = editing && mayEdit;

  const show = (next: boolean) => { if (next && locked) return; wantsFocus.current = true; setEditing(next); };
  useEffect(() => {
    if (!wantsFocus.current) return;
    wantsFocus.current = false;
    if (!open) { button.current?.focus({ preventScroll: true }); return; }
    const field = box.current;
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(field.value.length, field.value.length);
    field?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  const seen = useRef(closed);
  useEffect(() => {
    if (seen.current === closed) return;
    seen.current = closed;
    if (box.current?.contains(document.activeElement)) wantsFocus.current = true;
    setEditing(false);
  }, [closed]);

  const long = isLongText(value);
  const empty = !value.trim();
  if (empty && !open && !mayEdit) return null;
  return (
    <section className="detail-section card-description" aria-labelledby="descriptionHeading">
      <div className="section-head">
        <h2 id="descriptionHeading">Description</h2>
        <UnsavedMark show={unsaved} />
        {mayEdit && (open || !empty) && <div className="section-actions">
          <button ref={button} className="btn ghost sm" type="button" disabled={!open && locked} aria-label={open ? 'Done editing description' : 'Edit description'} onClick={() => show(!open)}>
            <Icon name={open ? 'check' : 'edit'} />{open ? 'Done' : 'Edit'}
          </button>
        </div>}
      </div>
      {open ? (
        <>
          <label className="sr-only" htmlFor="detailDescription">Description</label>
          <textarea className="detail-desc" id="detailDescription" ref={box} maxLength={20000} placeholder="Add context, links or notes…" value={value} readOnly={locked}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => { if (event.key !== 'Escape' || isComposingInput(event.nativeEvent)) return; event.preventDefault(); event.stopPropagation(); show(false); }} />
        </>
      ) : empty ? (
        <button ref={button} className="detail-add" type="button" disabled={locked} onClick={() => show(true)}><Icon name="edit" />Add a description</button>
      ) : (
        <>
          <div className={`detail-read${mayEdit && !locked ? ' is-editable' : ''}${long && !whole ? ' is-folded' : ''}`}
            onClick={(event) => { if (!mayEdit || (event.target as Element).closest('a') || !window.getSelection()?.isCollapsed) return; show(true); }}>
            {textWithLinks(value).map((part, at) => (part.href ? <a key={at} href={part.href} target="_blank" rel="noopener noreferrer">{part.text}</a> : part.text))}
          </div>
          {long && <button className="btn ghost sm" type="button" aria-expanded={whole} onClick={() => setWhole((now) => !now)}><Icon name={whole ? 'chevron-up' : 'chevron-down'} />{whole ? 'Show less' : 'Show all'}</button>}
        </>
      )}
    </section>
  );
}
