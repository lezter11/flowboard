'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { createTouchGesture, dropIndex, edgeScroll, type DragStore } from '@/lib/drag-store';

const cardRects = (zone: Element, movingId: string) => Array.from(zone.querySelectorAll<HTMLElement>('.card[data-card-id]')).filter((el) => el.dataset.cardId !== movingId).map((el) => { const { top, height } = el.getBoundingClientRect(); return { top, height }; });

/** A picture of the card that follows the finger. It sits inside the board so card styles apply, but nothing can find or read it. */
function makeGhost(card: HTMLElement): HTMLElement {
  const rect = card.getBoundingClientRect();
  const ghost = card.cloneNode(true) as HTMLElement;
  for (const el of [ghost, ...ghost.querySelectorAll<HTMLElement>('[id], [aria-labelledby], [data-card-id]')]) for (const name of ['id', 'aria-labelledby', 'data-card-id', 'data-touch-drag', 'draggable']) el.removeAttribute(name);
  ghost.classList.add('touch-ghost');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
  ghost.style.setProperty('--card-tint', getComputedStyle(card).getPropertyValue('--card-tint'));
  return ghost;
}

/**
 * Long-press drag for fingers. The browser's own drag and drop does not start from touch in a dependable way, so this fills the same
 * drag store and calls the same `onDrop`. Tapping, scrolling and the Move button work exactly as they do without it.
 */
export function useTouchDrag({ board, store, enabled, mayDrag, onDrop }: {
  board: RefObject<HTMLElement | null>; store: DragStore; enabled: boolean; mayDrag: (cardId: string) => boolean; onDrop: (cardId: string, columnId: string, index: number) => void;
}) {
  const latest = useRef({ mayDrag, onDrop });
  latest.current = { mayDrag, onDrop };

  useEffect(() => {
    const root = board.current;
    if (!enabled || !root) return;
    let card: HTMLElement | null = null;
    let cardId = '';
    let draggable: string | null = null;
    let ghost: HTMLElement | null = null;
    let from = { x: 0, y: 0 };
    let at = { x: 0, y: 0 };
    let frame = 0;
    let blockClickUntil = 0;

    const columnAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>('section.column') ?? null;
    const aim = () => {
      const column = columnAt(at.x, at.y);
      if (column?.dataset.columnId) store.over(column.dataset.columnId, dropIndex(cardRects(column, cardId), at.y)); else store.leave();
      return column;
    };
    const follow = () => { if (ghost) ghost.style.transform = `translate(${at.x - from.x}px, ${at.y - from.y}px) rotate(1.5deg)`; };
    const autoScroll = () => {
      const frameOf = root.getBoundingClientRect();
      const sideways = edgeScroll(at.x, Math.max(0, frameOf.left), Math.min(window.innerWidth, frameOf.right));
      const body = columnAt(at.x, at.y)?.querySelector<HTMLElement>('.column-body');
      const bounds = body?.getBoundingClientRect();
      const upDown = body && bounds ? edgeScroll(at.y, Math.max(0, bounds.top), Math.min(window.innerHeight, bounds.bottom)) : 0;
      if (sideways) root.scrollLeft += sideways;
      if (body && upDown) body.scrollTop += upDown;
      if (sideways || upDown) aim();
      frame = requestAnimationFrame(autoScroll);
    };

    const gesture = createTouchGesture({
      pickUp() {
        if (!card?.isConnected) { gesture.cancel(); return; }
        ghost = makeGhost(card);
        root.appendChild(ghost);
        root.dataset.touchDragging = '';
        card.dataset.touchDrag = 'active';
        follow();
        store.start(cardId);
        try { navigator.vibrate?.(12); } catch { /* not allowed here */ }
        frame = requestAnimationFrame(autoScroll);
      },
      move(x, y) { at = { x, y }; follow(); aim(); },
      drop(x, y) {
        at = { x, y };
        const column = columnAt(x, y);
        if (column?.dataset.columnId) latest.current.onDrop(cardId, column.dataset.columnId, dropIndex(cardRects(column, cardId), y));
      },
      stop(wasActive) {
        cancelAnimationFrame(frame);
        ghost?.remove();
        ghost = null;
        delete root.dataset.touchDragging;
        if (card) { delete card.dataset.touchDrag; if (draggable !== null) card.setAttribute('draggable', draggable); }
        if (wasActive) { blockClickUntil = performance.now() + 500; store.end(); }
      },
    });

    const down = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      const target = event.target as Element;
      const pressed = target.closest<HTMLElement>('.card[data-card-id]');
      if (!pressed || target.closest('.card-move, a, input, textarea, select') || !latest.current.mayDrag(pressed.dataset.cardId!)) return;
      card = pressed;
      cardId = pressed.dataset.cardId!;
      from = at = { x: event.clientX, y: event.clientY };
      card.dataset.touchDrag = 'pending';
      draggable = card.getAttribute('draggable');
      card.setAttribute('draggable', 'false'); // some browsers start their own drag from a long press
      gesture.down(event.pointerId, event.clientX, event.clientY);
    };
    // A second finger anywhere means zooming or scrolling, not dragging.
    const secondFinger = (event: PointerEvent) => { if (event.pointerType === 'touch' && !event.isPrimary) gesture.cancel(); };
    const move = (event: PointerEvent) => gesture.move(event.pointerId, event.clientX, event.clientY);
    const up = (event: PointerEvent) => gesture.up(event.pointerId, event.clientX, event.clientY);
    const lost = () => gesture.cancel();
    const hidden = () => { if (document.visibilityState !== 'visible') gesture.cancel(); };
    const scrolled = () => gesture.scrolled();
    // Once a card is up, the page must not scroll under the finger, and letting go must not open the card.
    const holdPage = (event: TouchEvent) => { if (gesture.active && event.cancelable) event.preventDefault(); };
    const menu = (event: Event) => { if (gesture.active || gesture.pending) event.preventDefault(); };
    const click = (event: MouseEvent) => { if (performance.now() < blockClickUntil && root.contains(event.target as Node)) { event.preventDefault(); event.stopPropagation(); } };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && gesture.active) { event.preventDefault(); gesture.cancel(); } };

    root.addEventListener('pointerdown', down);
    window.addEventListener('pointerdown', secondFinger, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', lost);
    window.addEventListener('blur', lost);
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('scroll', scrolled, { capture: true, passive: true });
    root.addEventListener('touchmove', holdPage, { passive: false });
    root.addEventListener('touchend', holdPage, { passive: false });
    root.addEventListener('contextmenu', menu);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      gesture.cancel();
      root.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerdown', secondFinger, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', lost);
      window.removeEventListener('blur', lost);
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('scroll', scrolled, { capture: true });
      root.removeEventListener('touchmove', holdPage);
      root.removeEventListener('touchend', holdPage);
      root.removeEventListener('contextmenu', menu);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [enabled, board, store]);
}
