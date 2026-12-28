'use client';

import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { placePopover } from '@/lib/popover-position';

/** Open surfaces, newest last. A select inside the filter panel closes before the panel does. */
const stack: symbol[] = [];

/**
 * Shared behaviour for every floating surface (menus, selects, filter and view panels).
 * The panel stays where it is in the page, so a dialog's focus trap and inert rules still apply, but `popover="manual"` lifts it to
 * the browser's top layer: no scrolling parent, transform or blur can clip it. Older browsers fall back to position: fixed.
 * Put `popover="manual"` and the `floating` class on the panel element.
 */
export function usePopover({ open, anchor, panel, onClose, align = 'start', prefer = 'below', matchWidth = false }: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLElement | null>;
  /** `returnFocus` is true for Escape, false when the person clicked or tabbed somewhere else. */
  onClose: (returnFocus: boolean) => void;
  align?: 'start' | 'end';
  prefer?: 'below' | 'above';
  matchWidth?: boolean;
}) {
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    if (!open) return;
    const button = anchor.current;
    const surface = panel.current;
    if (!button || !surface) return;
    try { surface.showPopover?.(); } catch { /* already showing */ }
    const place = () => {
      const a = button.getBoundingClientRect();
      if (matchWidth) surface.style.minWidth = `min(max(192px, ${a.width}px), calc(100vw - 16px))`;
      surface.style.maxHeight = '';
      const spot = placePopover(a, { width: surface.offsetWidth, height: Math.min(surface.scrollHeight + 2, surface.offsetHeight) }, { width: window.innerWidth, height: window.innerHeight }, align, prefer);
      Object.assign(surface.style, { left: `${spot.left}px`, top: `${spot.top}px`, maxHeight: `min(${spot.maxHeight}px, var(--menu-height, 100vh))` });
      surface.dataset.side = spot.above ? 'above' : 'below';
    };
    place();
    const onScroll = (event: Event) => { if (!(event.target instanceof Node && surface.contains(event.target))) place(); };
    const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    for (const child of surface.children) sizes?.observe(child);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    return () => { sizes?.disconnect(); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', place); };
  }, [open, anchor, panel, align, prefer, matchWidth]);

  useEffect(() => {
    if (!open) return;
    const me = Symbol('popover');
    stack.push(me);
    const inside = (node: EventTarget | null) => node instanceof Node && (!!panel.current?.contains(node) || !!anchor.current?.contains(node));
    const onDown = (event: PointerEvent) => { if (!inside(event.target)) close.current(false); };
    const onFocus = (event: FocusEvent) => { if (!inside(event.target)) close.current(false); };
    // Window capture runs before the dialog and drawer listeners, so Escape closes this surface first and nothing behind it.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && stack.at(-1) === me) { event.preventDefault(); event.stopImmediatePropagation(); close.current(true); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('focusin', onFocus);
    window.addEventListener('keydown', onKey, true);
    return () => { stack.splice(stack.indexOf(me), 1); document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('focusin', onFocus); window.removeEventListener('keydown', onKey, true); };
  }, [open, anchor, panel]);
}

/** Slides the shared highlight to the active row. The first placement is instant; CSS turns the movement off for reduced motion. */
export function glideTo(panel: HTMLElement | null, row: HTMLElement | null) {
  const glide = panel?.querySelector<HTMLElement>(':scope > .menu-glide');
  if (!glide) return;
  if (!row) { glide.style.opacity = '0'; delete glide.dataset.ready; return; }
  glide.style.transform = `translateY(${row.offsetTop}px)`;
  glide.style.height = `${row.offsetHeight}px`;
  glide.style.opacity = '1';
  if (!glide.dataset.ready) requestAnimationFrame(() => { glide.dataset.ready = 'true'; });
}
