'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { Icon } from './icon';
import { resumeAfter, toastLifetime, toastRegion } from '@/lib/toast-policy';

interface ToastOptions { tone?: 'danger' | 'success'; icon?: string; undo?: () => void; /** A remedy button, such as Try again. A toast with one never times out. */ action?: { label: string; onClick: () => void } }
interface ToastItem extends ToastOptions { id: number; message: string }
type ToastFn = (message: string, options?: ToastOptions) => void;

const ToastContext = createContext<ToastFn | null>(null);

export function useToast(): ToastFn {
  const toast = useContext(ToastContext);
  if (!toast) throw new Error('useToast must be used inside ToastProvider');
  return toast;
}

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endsAt = useRef(0);
  const remaining = useRef(0);
  const holds = useRef(new Set<'pointer' | 'focus'>());
  const line = useRef<HTMLSpanElement>(null);
  const dismiss = useCallback(() => onDismiss(item.id), [item.id, onDismiss]);
  const lifetime = toastLifetime(item);
  /** Starts the real timer and, for Undo, the line that shows it. Both always run for the same time. */
  const start = useCallback((ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(dismiss, ms);
    endsAt.current = performance.now() + ms;
    for (const running of line.current?.getAnimations() ?? []) running.cancel();
    line.current?.animate([{ transform: `scaleX(${lifetime ? ms / lifetime : 1})` }, { transform: 'scaleX(0)' }], { duration: ms, fill: 'forwards' });
  }, [dismiss, lifetime]);
  useEffect(() => {
    if (lifetime !== null) start(lifetime);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [item, lifetime, start]);
  const hold = (by: 'pointer' | 'focus') => {
    if (lifetime === null) return;
    if (!holds.current.size) {
      if (timer.current) clearTimeout(timer.current);
      remaining.current = Math.max(0, endsAt.current - performance.now());
      for (const running of line.current?.getAnimations() ?? []) running.pause();
    }
    holds.current.add(by);
  };
  const release = (by: 'pointer' | 'focus') => {
    if (holds.current.delete(by) && !holds.current.size && lifetime !== null) start(resumeAfter(remaining.current));
  };
  const pause = () => hold('focus');
  const resume = (event: FocusEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget)) release('focus'); };
  return (
    <div
      className={`toast glass${item.tone ? ` tone-${item.tone}` : ''}`}
      style={{ animation: 'toast-in 180ms cubic-bezier(0.2, 0.75, 0.25, 1) both' }}
      onMouseEnter={() => hold('pointer')}
      onMouseLeave={() => release('pointer')}
      onFocus={pause}
      onBlur={resume}
    >
      <Icon name={item.icon ?? (item.tone === 'danger' ? 'alert' : 'check')} />
      <span className="toast-message">{item.message}</span>
      {item.action && <button className="toast-undo" type="button" onClick={() => { item.action?.onClick(); dismiss(); }}>{item.action.label}</button>}
      {item.undo && <button className="toast-undo" type="button" onClick={() => { item.undo?.(); dismiss(); }}>Undo</button>}
      <button className="toast-close" type="button" aria-label="Dismiss notification" onClick={dismiss}><Icon name="x" /></button>
      {item.undo && lifetime !== null && <span className="toast-time" aria-hidden="true"><span ref={line} /></span>}
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const toast = useCallback<ToastFn>((message, options) => {
    const id = nextId.current++;
    setItems((current) => [...current.slice(-2), { id, message, ...options }]);
  }, []);
  const remove = useCallback((id: number) => setItems((current) => current.filter((item) => item.id !== id)), []);
  const value = useMemo(() => toast, [toast]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" id="toasts">
        <div role="status" aria-live="polite" aria-atomic="false">{items.filter((i) => toastRegion(i) === 'polite').map((item) => <ToastView key={item.id} item={item} onDismiss={remove} />)}</div>
        <div role="alert" aria-live="assertive" aria-atomic="false">{items.filter((i) => toastRegion(i) === 'assertive').map((item) => <ToastView key={item.id} item={item} onDismiss={remove} />)}</div>
      </div>
    </ToastContext.Provider>
  );
}
