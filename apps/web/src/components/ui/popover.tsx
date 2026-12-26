'use client';

import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { usePopover } from './use-popover';

/**
 * A button that opens a small panel of controls (not a menu): Tab moves through the panel, Escape closes it and returns focus,
 * clicking or tabbing away closes it. `children` receives a close function for controls that finish the job.
 */
export function Popover({ tour, button, label, className = '', panelClassName = '', align = 'start', triggerRef, children }: {
  tour?: string; button: ReactNode; label: string; className?: string; panelClassName?: string; align?: 'start' | 'end'; triggerRef?: RefObject<HTMLButtonElement | null>;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const own = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? own;
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) trigger.current?.focus({ preventScroll: true }); };
  usePopover({ open, anchor: trigger, panel, onClose: close, align });
  return (
    <>
      <button data-tour={tour} ref={trigger} type="button" className={className} aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label} onClick={() => setOpen((v) => !v)}>{button}</button>
      {open && <div ref={panel} id={id} popover="manual" role="group" aria-label={label} className={`floating glass menu-surface ${panelClassName}`}>{children(() => close(true))}</div>}
    </>
  );
}
