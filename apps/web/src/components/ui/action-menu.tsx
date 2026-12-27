'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/icon';
import { isTypeahead, typeaheadIndex } from '@/lib/select-menu-state';
import { glideTo, usePopover } from './use-popover';

export type MenuItem =
  | { kind: 'button'; label: string; icon: string; iconNode?: ReactNode; onSelect: () => void; disabled?: boolean; hint?: string; /** Keep the menu open while the action runs (Sign out). */ stay?: boolean }
  | { kind: 'link'; label: string; icon: string; href: string }
  | { kind: 'separator' };

const ROWS = '[role="menuitem"]:not([aria-disabled="true"])';

/**
 * A menu of actions behind any button (menu button pattern). Arrow keys, Home, End and typing move between items, Escape closes and
 * returns focus to the button, Tab closes. The highlight glides between rows. For picking a value use SelectMenu instead.
 * `children` is the button's content, `header` sits above the items and is not part of the menu.
 */
export function MenuButton({ tour, tooltip, label, menuLabel = label, items, className, triggerRef, header, extra, align = 'end', prefer = 'below', children }: {
  tour?: string; tooltip?: string; label: string; menuLabel?: string; items: MenuItem[]; className?: string; triggerRef?: Ref<HTMLButtonElement>; header?: ReactNode; extra?: ReactNode;
  align?: 'start' | 'end'; prefer?: 'above' | 'below'; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const last = useRef(false);
  const typed = useRef({ text: '', at: 0 });
  const id = useId();

  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) button.current?.focus({ preventScroll: true }); };
  usePopover({ open, anchor: button, panel, onClose: close, align, prefer });
  const rows = () => [...(panel.current?.querySelectorAll<HTMLElement>(ROWS) ?? [])];
  useEffect(() => {
    if (!open) return;
    const all = rows();
    (last.current ? all.at(-1) : all[0])?.focus({ preventScroll: true });
  }, [open]);

  const show = (atEnd = false) => { last.current = atEnd; setOpen(true); };
  const move = (event: KeyboardEvent) => {
    const nodes = rows();
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { event.preventDefault(); nodes[(i + nodes.length) % nodes.length]?.focus(); };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(nodes.length - 1);
    else if (event.key === 'Tab') close(false);
    else {
      const now = Date.now();
      if (now - typed.current.at > 700) typed.current.text = '';
      if (!isTypeahead(event, typed.current.text)) return;
      typed.current = { text: typed.current.text + event.key, at: now };
      const hit = typeaheadIndex(nodes.map((node) => ({ label: node.dataset.label ?? '' })), at, typed.current.text);
      if (hit >= 0) go(hit);
    }
  };
  const row = { className: 'action-menu-item', role: 'menuitem', tabIndex: -1 } as const;

  return (
    <>
      <button
        data-tour={tour} data-tooltip={tooltip} className={className} type="button"
        ref={(node) => { button.current = node; if (typeof triggerRef === 'function') triggerRef(node); else if (triggerRef) (triggerRef as { current: HTMLButtonElement | null }).current = node; }}
        aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(event) => { if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) { event.preventDefault(); show(event.key === 'ArrowUp'); } }}
      >
        {children}
      </button>
      {open && (
        <div className="floating glass menu-surface" popover="manual" ref={panel}>
          {header}
          <div className="menu-rows" id={id} role="menu" aria-label={menuLabel} onKeyDown={move}
            onFocus={(event) => glideTo(event.currentTarget, (event.target as HTMLElement).closest<HTMLElement>('.action-menu-item'))}
            onPointerMove={(event) => { const over = (event.target as HTMLElement).closest<HTMLElement>(ROWS); if (over && over !== document.activeElement) over.focus({ preventScroll: true }); }}>
            <span className="menu-glide" aria-hidden="true" />
            {items.map((item, index) => item.kind === 'separator' ? <div key={`line-${index}`} role="separator" className="menu-line" /> : item.kind === 'link' ? (
              <Link key={item.label} {...row} data-label={item.label} href={item.href} onClick={() => setOpen(false)}><Icon name={item.icon} /><span>{item.label}</span></Link>
            ) : (
              <button key={item.label} {...row} data-label={item.label} type="button" aria-disabled={item.disabled || undefined}
                onClick={() => { if (item.disabled) return; if (!item.stay) close(true); item.onSelect(); }}>
                {item.iconNode ?? <Icon name={item.icon} />}<span>{item.label}</span>{item.hint && <small>{item.hint}</small>}
              </button>
            ))}
            {extra}
          </div>
        </div>
      )}
    </>
  );
}

/** Keep the card action label visible on touch screens. */
export function ActionMenu({ label, items, triggerRef, extra }: { label: string; items: MenuItem[]; triggerRef?: Ref<HTMLButtonElement>; extra?: ReactNode }) {
  return <MenuButton label={label} items={items} triggerRef={triggerRef} extra={extra} className="btn sm card-options" tooltip={label}><Icon name="more" />Actions<Icon name="chevron-down" /></MenuButton>;
}
