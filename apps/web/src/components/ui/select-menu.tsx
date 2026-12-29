'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type Ref } from 'react';
import { Icon } from '@/components/ui/icon';
import { filterOptions, isTypeahead, nextIndex, typeaheadIndex } from '@/lib/select-menu-state';
import { glideTo, usePopover } from './use-popover';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
  /** Any CSS colour, for example `var(--dot-progress)`: a small dot before the label. */
  dot?: string;
  /** Icon sprite name. Ignored when `dot` is set. */
  icon?: string;
}

const COARSE = '(pointer: coarse)';
const watchCoarse = (change: () => void) => { const media = window.matchMedia(COARSE); media.addEventListener('change', change); return () => media.removeEventListener('change', change); };
/** True on touch screens, where the system's own picker is better than any drawn one. */
export const useCoarsePointer = () => useSyncExternalStore(watchCoarse, () => window.matchMedia(COARSE).matches, () => false);

/**
 * One dropdown for picking a single value. It looks the same on every system and stays a native <select> on touch screens.
 *
 *   <label htmlFor="detailStatus">Status</label>
 *   <SelectMenu id="detailStatus" value={status} onChange={setStatus}
 *     options={columns.map((c) => ({ value: c.id, label: c.name, dot: `var(--dot-${toneFor(c)})` }))} />
 *
 * Name it with a <label htmlFor>, `label` (aria-label) or `labelledBy`. Use `variant="field"` (default) in forms and `variant="toolbar"` in bars.
 * Keyboard: Enter, Space, Up or Down opens; arrows, Home, End, Page keys and typing move; Enter or Space picks; Escape or Tab
 * closes without a change. Long lists focus the search box. Escape restores focus to the trigger.
 *
 * Browser tests: the role stays `combobox`. Use `getByRole('combobox', { name })`, click it, then `getByRole('option', { name })`.
 * The current value is on the button as `data-value`.
 */
export function SelectMenu<T extends string>({ options, value, onChange, id, label, labelledBy, describedBy, disabled = false, required, placeholder = 'Choose', variant = 'field', className = '', triggerRef, searchable, autoFocus }: {
  options: readonly SelectOption<T>[];
  value: T | '';
  onChange: (value: T) => void;
  id?: string;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  variant?: 'field' | 'toolbar';
  className?: string;
  searchable?: boolean;
  autoFocus?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const coarse = useCoarsePointer();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const button = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const uid = useId();
  const triggerId = id ?? `${uid}trigger`;
  const listId = `${uid}list`;
  const search = searchable ?? options.length > 10;
  const [query, setQuery] = useState('');
  const rows = filterOptions(options, open && search ? query : '');
  const current = options.findIndex((option) => option.value === value);
  const chosen = options[current];

  const close = useCallback((returnFocus: boolean) => {
    setQuery('');
    setOpen(false);
    if (returnFocus) button.current?.focus({ preventScroll: true });
  }, []);
  usePopover({ open: open && !coarse, anchor: button, panel: list, onClose: close, matchWidth: true });
  useEffect(() => { if (disabled || coarse) close(false); }, [disabled, coarse, close]);
  useLayoutEffect(() => {
    if (!open) return;
    if (search) list.current?.querySelector('input')?.focus({ preventScroll: true });
    const row = list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`) ?? null;
    glideTo(list.current, row);
    row?.scrollIntoView({ block: 'nearest' });
  }, [open, active, query, search]);

  const show = (at = current) => {
    if (disabled || button.current?.matches(':disabled')) return;
    setQuery('');
    typed.current.text = '';
    setActive(at >= 0 ? at : nextIndex(options, -1, 'ArrowDown'));
    setOpen(true);
    button.current?.focus({ preventScroll: true }); // Safari does not focus a clicked button
  };
  const pick = (index: number) => {
    if (disabled || button.current?.matches(':disabled')) return;
    const option = rows[index];
    if (!option || option.disabled) return;
    close(true);
    if (option.value !== value) onChange(option.value);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled || event.nativeEvent.isComposing || button.current?.matches(':disabled')) return;
    const now = Date.now();
    if (now - typed.current.at > 700) typed.current.text = '';
    if (!(open && search) && isTypeahead(event, typed.current.text)) {
      event.preventDefault();
      typed.current = { text: typed.current.text + event.key, at: now };
      const at = typeaheadIndex(options, open ? active : current, typed.current.text);
      const text = typed.current.text;
      if (!open) {
        show(at >= 0 ? at : current);
        if (search) {
          setQuery(text);
          setActive(nextIndex(filterOptions(options, text), -1, 'ArrowDown'));
        } else {
          typed.current = { text, at: now };
        }
      } else if (at >= 0) {
        setActive(at);
      }
      return;
    }
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show(); }
      return;
    }
    if (event.key === 'Tab') {
      if (search) button.current?.focus({ preventScroll: true });
      close(false);
      return;
    }
    if (search && [' ', 'Home', 'End'].includes(event.key)) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(active); return; }
    const next = nextIndex(rows, active, event.key);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) { event.preventDefault(); setActive(next); }
  };

  const mark = (option: SelectOption<T> | undefined) => option?.dot
    ? <i className="select-dot" style={{ background: option.dot }} aria-hidden="true" />
    : option?.icon ? <Icon name={option.icon} className="icon-sm" /> : null;

  if (coarse) {
    return (
      <span className={`select-native is-${variant} ${className}`}>
        {mark(chosen)}
        <span className={`select-value${chosen ? '' : ' is-empty'}`} aria-hidden="true">{chosen?.label ?? placeholder}</span>
        <select id={id} data-autofocus={autoFocus || undefined} data-value={value} value={value} aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy} disabled={disabled} required={required} onChange={(event) => onChange(event.target.value as T)}>
          {!chosen && <option value={value} disabled>{placeholder}</option>}
          {options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
        </select>
        <Icon name="chevron-down" className="icon-sm select-chevron" />
      </span>
    );
  }
  return (
    <>
      <button
        type="button" role="combobox" title={chosen?.label ?? placeholder} data-autofocus={autoFocus || undefined} id={triggerId} className={`select-trigger is-${variant} ${className}`} data-value={value} disabled={disabled}
        ref={(node) => { button.current = node; if (typeof triggerRef === 'function') triggerRef(node); else if (triggerRef) (triggerRef as { current: HTMLButtonElement | null }).current = node; }}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={open && !search && rows[active] ? `${uid}o${active}` : undefined}
        aria-label={label} aria-labelledby={labelledBy} aria-describedby={describedBy} aria-required={required || undefined}
        onClick={() => (open ? close(true) : show())} onKeyDown={onKeyDown}
      >
        {mark(chosen)}
        <span className={`select-value${chosen ? '' : ' is-empty'}`}>{chosen?.label ?? placeholder}</span>
        <Icon name="chevron-down" className="icon-sm select-chevron" />
      </button>
      {open && (
        // Inside a <label>, a click here would also click the trigger and open the list again.
        <div ref={list} popover="manual" className="floating glass menu-surface select-list" onClick={(event) => event.preventDefault()}>
          <span className="menu-glide" aria-hidden="true" />
          {search && <input className="control select-search" role="combobox" aria-label="Search options" placeholder="Search" autoComplete="off"
            aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={rows[active] ? `${uid}o${active}` : undefined}
            value={query}
            onKeyDown={onKeyDown}
            onChange={event => {
              setQuery(event.target.value);
              setActive(nextIndex(filterOptions(options, event.target.value), -1, 'ArrowDown'));
              if (list.current) list.current.scrollTop = 0;
            }} />}
          {!rows.length && <div className="select-no-results" role="status">No matches</div>}
          <div id={listId} role="listbox" aria-label={label} aria-labelledby={label ? undefined : labelledBy ?? triggerId}>
            {rows.map((option, index) => (
              <div key={option.value} id={`${uid}o${index}`} data-index={index} data-value={option.value} title={option.label} role="option" className="select-option" aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
                data-active={index === active || undefined}
                onPointerMove={() => { if (!option.disabled && index !== active) setActive(index); }}
                onPointerDown={(event) => event.preventDefault()} onClick={() => pick(index)}>
                {mark(option)}
                <span className="select-option-label">{option.label}</span>
                {option.value === value && <Icon name="check" className="icon-sm select-check" />}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
