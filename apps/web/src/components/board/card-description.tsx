'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { isLongText } from '@/lib/card-fields';
import { AddToCard } from './card-additions';
import { checklistItems } from '@/lib/checklist';
import { isComposingInput } from '@/lib/comment-state';
import { Icon } from '@/components/ui/icon';
import { UnsavedMark } from './card-properties';
import { CardChecklist, linked } from './card-checklist';

// The textarea sees only prose. Retain the original checklist lines at their
// boundaries, including nested bullets, trailing spaces and CRLF endings.
function splitDescription(value: string) {
  const items = checklistItems(value);
  const lines = value.split('\n');
  const hidden = new Set<number>();
  let offset = 0;
  let index = 0;
  lines.forEach((line, at) => {
    if (items[index]?.start === offset) { hidden.add(at); index++; }
    offset += line.length + 1;
  });
  const prose = lines.filter((_, at) => !hidden.has(at));
  const visible = prose.join('\n');
  const merge = (text: string) => {
    if (!items.length) return text;
    if (text === visible) return value;
    const next = text ? text.split('\n') : [];
    // Insertions before a paragraph must not push that paragraph past a
    // checklist. Anchor unchanged lines on both sides of the edited range.
    let prefix = 0;
    let suffix = 0;
    const shared = Math.min(prose.length, next.length);
    while (prefix < shared && prose[prefix] === next[prefix]) prefix++;
    while (suffix < shared - prefix && prose[prose.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;

    // Keep existing tasks outside Markdown code fences, even while a user
    // is still typing the closing fence. Move the insertion point to the
    // start of the code sample in that case.
    const safeBoundary = [0];
    let fence: number | null = null;
    next.forEach((line, at) => {
      if (/^[ \t]*```[^`]*$/.test(line)) fence = fence === null ? at : null;
      safeBoundary.push(fence ?? at + 1);
    });
    const result: string[] = [];
    let before = 0;
    let cursor = 0;
    for (const [at, line] of lines.entries()) {
      if (!hidden.has(at)) { before++; continue; }
      let boundary = before;
      if (before === prose.length && before > 0) boundary = next.length;
      else if (before > prefix) {
        boundary = before >= prose.length - suffix
          ? next.length - (prose.length - before)
          : Math.min(before, next.length - suffix);
      }
      boundary = safeBoundary[boundary]!;
      while (cursor < boundary) result.push(next[cursor++]!);
      result.push(boundary === next.length ? line.replace(/\r$/, '') : line);
    }
    while (cursor < next.length) result.push(next[cursor++]!);
    return result.join('\n');
  };
  return { text: visible, merge, list: items.map(item => value.slice(item.start, item.end)).join('\n') };
}

/**
 * Reads as text first and becomes a plain text box on Edit. What is typed goes straight to the card's draft, so leaving the box
 * (Done or Escape) keeps it; Save changes is still what puts it on the card. `closed` counts saves and discards: each one returns to reading.
 */
export function CardDescription({ value, saved, unsaved, mayEdit, locked, closed, onChange, onTick }: {
  value: string; saved: string; unsaved: boolean; mayEdit: boolean; locked: boolean; closed: number; onChange: (value: string) => void;
  /** A checklist box was ticked: saved at once when that is safe. */ onTick: (value: string) => void;
}) {
  const { text, merge, list } = useMemo(() => splitDescription(value), [value]);
  const original = useMemo(() => splitDescription(saved), [saved]);
  const dirtyText = unsaved && original.text !== text && (!!original.text.trim() || !!text.trim());
  const dirtyList = unsaved && original.list !== list;
  // Text left unsaved earlier opens in the box, where the person stopped.
  const [editing, setEditing] = useState(mayEdit && dirtyText);
  const [whole, setWhole] = useState(false);
  const [adding, setAdding] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wantsFocus = useRef(false);
  const open = editing && mayEdit;

  const show = (next: boolean) => { if (next && locked) return; wantsFocus.current = true; setEditing(next); };
  useEffect(() => {
    if (!wantsFocus.current) return;
    wantsFocus.current = false;
    if (!open) { button.current?.focus(); return; }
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

  const long = isLongText(text);
  const empty = !text.trim();
  const hasItems = !!list;
  const action = open ? empty && !dirtyText ? 'Cancel' : 'Done' : 'Edit';
  const edit = (event: { target: EventTarget }) => { if (!mayEdit || (event.target as Element).closest('a') || !window.getSelection()?.isCollapsed) return; show(true); };
  return <>
    {(open || !empty || dirtyText) ? (
      <section className="detail-section card-description" aria-labelledby="descriptionHeading">
        <div className="section-head">
          <h2 id="descriptionHeading" tabIndex={-1}>Description</h2>
          <UnsavedMark show={dirtyText}>Not saved</UnsavedMark>
          {mayEdit && <div className="section-actions">
            <button ref={button} className="btn ghost sm" type="button" disabled={!open && locked} aria-label={action === 'Cancel' ? 'Cancel description' : open ? 'Done editing description' : 'Edit description'} onClick={() => show(!open)}>
              <Icon name={action === 'Cancel' ? 'x' : open ? 'check' : 'edit'} />{action}
            </button>
          </div>}
        </div>
        {open ? (
          <>
            <label className="sr-only" htmlFor="detailDescription">Description</label>
            <textarea className="control detail-desc" id="detailDescription" ref={box} maxLength={20000 - (value.length - text.length)} placeholder="Add context, links or notes…" value={text} readOnly={locked}
              onChange={(event) => onChange(merge(event.target.value))}
              onKeyDown={(event) => { if (event.key !== 'Escape' || isComposingInput(event.nativeEvent)) return; event.preventDefault(); event.stopPropagation(); show(false); }} />
          </>
        ) : (
          <>
            <div className={`detail-read${mayEdit && !locked ? ' is-editable' : ''}${long && !whole ? ' is-folded' : ''}`}
              onClick={edit}>
              {text.trim() ? linked(text) : 'Description removed.'}
            </div>
            {long && <button className="btn ghost sm" type="button" aria-expanded={whole} onClick={() => setWhole((now) => !now)}><Icon name={whole ? 'chevron-up' : 'chevron-down'} />{whole ? 'Show less' : 'Show all'}</button>}
          </>
        )}
      </section>
    ) : mayEdit && <AddToCard action="Description"><button ref={button} className="btn sm" type="button" disabled={locked} onClick={() => show(true)}><Icon name="edit" />Description</button></AddToCard>}
    {hasItems || adding || dirtyList ? (
      <section className="detail-section" aria-labelledby="checklistHeading">
        <div className="section-head">
          <h2 id="checklistHeading" tabIndex={-1}>Checklist</h2>
          <UnsavedMark show={dirtyList}>Not saved</UnsavedMark>
          {adding && !hasItems && <div className="section-actions">
            <button type="button" className="btn ghost sm" id="cancelChecklist" disabled={locked} aria-label="Cancel checklist"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                setAdding(false);
                requestAnimationFrame(() => document.getElementById(dirtyList ? 'checklistHeading' : 'addChecklist')?.focus());
              }}><Icon name="x" />Cancel</button>
          </div>}
        </div>
        <CardChecklist value={value} mayEdit={mayEdit} locked={locked} adding={adding} onAdding={setAdding} onTick={onTick} onChange={onChange} />
        {!hasItems && !adding && mayEdit && <button className="btn sm" type="button" disabled={locked} onClick={() => setAdding(true)}>Add item</button>}
      </section>
    ) : mayEdit && <AddToCard action="Checklist"><button id="addChecklist" className="btn sm" type="button" disabled={locked} onClick={() => setAdding(true)}><Icon name="check-circle" />Checklist</button></AddToCard>}
  </>;
}
