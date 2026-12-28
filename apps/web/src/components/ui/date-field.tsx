'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { parseDateOnly } from '../../lib/dates';
import { dateKey, monthDays, moveDay } from './calendar';
import { Icon } from './icon';
import { usePopover } from './use-popover';

const fullDate = (date: Date) => date.toLocaleDateString('en-GB', { dateStyle: 'medium' });

export function DateField({ id, label, value, disabled, onChange, today, className = '' }: {
  id: string; label: string; value: string; disabled?: boolean; onChange: (date: string) => void;
  today?: string | null; className?: string;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const [cursor, setCursor] = useState<Date | null>(null);
  const [touch, setTouch] = useState(false);
  const selected = parseDateOnly(value);
  const now = parseDateOnly(today) ?? new Date();
  const open = !!cursor && !disabled;
  const close = (restore: boolean) => {
    setCursor(null);
    if (restore) anchor.current?.focus({ preventScroll: true });
  };
  usePopover({ open, anchor, panel, onClose: close });
  useLayoutEffect(() => {
    setTouch(window.matchMedia('(pointer: coarse)').matches);
  }, []);
  useLayoutEffect(() => {
    if (disabled) setCursor(null);
    if (open) active.current?.focus();
  }, [open, disabled, cursor]);

  const choose = (date: string) => {
    close(true);
    onChange(date);
  };
  const classes = 'control date-field ' + className;
  if (touch) return <input id={id} className={classes} aria-label={label} type="date" value={value}
    disabled={disabled} data-empty={!value || undefined} onChange={event => onChange(event.target.value)} />;

  return <>
    <button type="button" id={id} ref={anchor} className={classes} disabled={disabled} aria-label={label}
      aria-expanded={open} aria-controls={open ? id + '-calendar' : undefined} aria-describedby={id + '-value'}
      onClick={() => open ? close(true) : setCursor(selected ?? now)}>
      <span id={id + '-value'} data-empty={!selected || undefined}>{selected ? fullDate(selected) : 'Add date'}</span>
      <Icon name="calendar" />
    </button>
    {open && cursor && <div ref={panel} popover="manual" role="group" id={id + '-calendar'} aria-label={label}
      className="floating glass menu-surface date-panel">
      <div className="date-navigation">
        <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setCursor(moveDay(cursor, 'PageUp'))}><Icon name="arrow-left" /></button>
        <strong aria-live="polite">{cursor.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</strong>
        <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setCursor(moveDay(cursor, 'PageDown'))}><Icon name="arrow-right" /></button>
      </div>
      <div className="date-days" onKeyDown={event => {
        const next = moveDay(cursor, event.key);
        if (!next || event.altKey || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        setCursor(next);
      }}>
        {['Mo','Tu','We','Th','Fr','Sa','Su'].map(day => <span key={day} aria-hidden="true">{day}</span>)}
        {monthDays(cursor).map(day => {
          const iso = dateKey(day);
          const current = iso === dateKey(cursor);
          return <button type="button" key={iso} ref={current ? active : undefined} tabIndex={current ? 0 : -1}
            className="btn ghost sm" aria-label={day.toLocaleDateString('en-GB', { dateStyle: 'full' })}
            aria-current={iso === dateKey(now) ? 'date' : undefined} aria-pressed={iso === value}
            data-outside={day.getMonth() !== cursor.getMonth() || undefined}
            onClick={() => choose(iso)}>{day.getDate()}</button>;
        })}
      </div>
      <div className="date-shortcuts">
        <button type="button" className="btn ghost sm" onClick={() => choose(dateKey(now))}>Today</button>
        <button type="button" className="btn ghost sm" onClick={() => choose(dateKey(moveDay(now, 'ArrowRight')!))}>Tomorrow</button>
        <button type="button" className="btn ghost sm" onClick={() => choose(dateKey(moveDay(now, 'ArrowDown')!))}>Next week</button>
        <button type="button" className="btn ghost sm" disabled={!value} onClick={() => choose('')}>Clear</button>
      </div>
      <form className="date-entry" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.querySelector('input')!;
        const typed = parseDateOnly(input.value);
        if (typed && dateKey(typed) === input.value) choose(input.value);
        else { input.setCustomValidity('Enter a valid date.'); input.reportValidity(); }
      }}>
        <input type="text" className="control" aria-label="Type a date" placeholder="YYYY-MM-DD" required
          pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" defaultValue={value} onInput={event => event.currentTarget.setCustomValidity('')} />
        <button type="submit" className="btn sm">Apply</button>
      </form>
    </div>}
  </>;
}
