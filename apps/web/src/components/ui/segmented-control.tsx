'use client';

import { useId, type KeyboardEvent } from 'react';
import { m } from 'motion/react';
import { Icon } from '@/components/ui/icon';

export interface Segment<T extends string> { value: T; label: string; icon?: string; count?: number; /** Tabs only: ids so the panel can point back with aria-labelledby. */ id?: string; controls?: string }

/**
 * Two to four choices side by side with one thumb that slides to the chosen one.
 *
 *   <SegmentedControl label="Layout" value={view} onChange={setView} segments={[{ value: 'list', label: 'List', icon: 'list' }, …]} />
 *   <SegmentedControl as="tabs" label="Card discussion" value={tab} onChange={setTab}
 *     segments={[{ value: 'comments', label: 'Comments', id: 'commentsTab', controls: 'commentsPanel' }, …]} />
 *
 * `as="group"` (default) gives toggle buttons with aria-pressed. `as="tabs"` gives a tablist: Left, Right, Home and End move and select,
 * and only the chosen tab is in the Tab order. The panels stay with the caller (role="tabpanel", aria-labelledby={segment.id}).
 */
export function SegmentedControl<T extends string>({ tour, label, value, onChange, segments, as = 'group', className = '' }: {
  tour?: string; label: string; value: T; onChange: (value: T) => void; segments: readonly Segment<T>[]; as?: 'group' | 'tabs'; className?: string;
}) {
  const thumb = useId();
  const tabs = as === 'tabs';
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!tabs) return;
    const at = segments.findIndex((segment) => segment.value === value);
    const to = { ArrowRight: (at + 1) % segments.length, ArrowLeft: (at - 1 + segments.length) % segments.length, Home: 0, End: segments.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    onChange(segments[to]!.value);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div data-tour={tour} className={`segmented ${className}`} role={tabs ? 'tablist' : 'group'} aria-label={label} onKeyDown={onKeyDown}>
      {segments.map((segment) => {
        const on = segment.value === value;
        return (
          <button key={segment.value} type="button" id={segment.id} aria-controls={segment.controls} data-on={on || undefined}
            {...(tabs ? { role: 'tab', 'aria-selected': on, tabIndex: on ? 0 : -1 } : { 'aria-pressed': on })} onClick={() => onChange(segment.value)}>
            {on && <m.span className="segmented-thumb" layoutId={thumb} transition={{ type: 'spring', stiffness: 520, damping: 44, mass: 0.7 }} aria-hidden="true" />}
            {segment.icon && <Icon name={segment.icon} className="icon-sm" />}
            <span>{segment.label}</span>
            {segment.count !== undefined && <span className="segmented-count">{segment.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
