/** Where the dragged card is and where it would land. Kept outside React state so only the columns concerned are drawn again. */
export interface DropTarget { columnId: string; index: number }
export interface DragState { cardId: string | null; drop: DropTarget | null }

export function createDragStore() {
  let state: DragState = { cardId: null, drop: null };
  const listeners = new Set<() => void>();
  const set = (next: DragState) => { state = next; listeners.forEach((listener) => listener()); };
  return {
    get: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start(cardId: string) { if (state.cardId !== cardId) set({ ...state, cardId }); },
    over(columnId: string, index: number) { if (state.drop?.columnId !== columnId || state.drop.index !== index) set({ ...state, drop: { columnId, index } }); },
    /** Leaves the given column, or any column when none is named. */
    leave(columnId?: string) { if (state.drop && (columnId === undefined || state.drop.columnId === columnId)) set({ ...state, drop: null }); },
    end() { if (state.cardId || state.drop) set({ cardId: null, drop: null }); },
    /** The drop position inside one column, or -1. A plain number, so other columns see no change. */
    indexIn: (columnId: string) => (state.drop?.columnId === columnId ? state.drop.index : -1),
  };
}
export type DragStore = ReturnType<typeof createDragStore>;

/** The place among the other cards for a pointer at `y`: before the first card whose middle is below it. */
export function dropIndex(cards: ReadonlyArray<{ top: number; height: number }>, y: number): number {
  const at = cards.findIndex((card) => y < card.top + card.height / 2);
  return at < 0 ? cards.length : at;
}

/** Pixels to scroll this frame when a finger rests near an edge: 0 in the middle, faster the closer it is. Negative is up or left. */
export function edgeScroll(point: number, start: number, end: number, zone = 56, fastest = 14): number {
  const reach = Math.min(zone, (end - start) / 3);
  if (reach <= 0) return 0;
  const pull = (distance: number) => Math.ceil(Math.min(1, (reach - distance) / reach) * fastest);
  if (point < start + reach) return -pull(point - start);
  if (point > end - reach) return pull(end - point);
  return 0;
}

export const LONG_PRESS_MS = 380;
/** A finger that travels further than this before the long press is scrolling; after it, the card has really been moved. */
export const TOUCH_SLOP = 10;

/**
 * The rules of one touch, without the DOM: a still finger for LONG_PRESS_MS picks the card up; moving, scrolling, a second finger or
 * a lost pointer before that leaves the page to scroll or tap as usual; any of those afterwards (except moving) puts the card back.
 */
export function createTouchGesture(hooks: { pickUp: () => void; move: (x: number, y: number) => void; drop: (x: number, y: number) => void; stop: (wasActive: boolean) => void },
  timers: { set: (run: () => void, ms: number) => unknown; clear: (id: unknown) => void } = { set: (run, ms) => setTimeout(run, ms), clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>) }) {
  let touch: { id: number; x: number; y: number; active: boolean; travelled: boolean; timer: unknown } | null = null;
  const cancel = () => { if (!touch) return; const { active, timer } = touch; timers.clear(timer); touch = null; hooks.stop(active); };
  return {
    get active() { return touch?.active ?? false; },
    get pending() { return !!touch && !touch.active; },
    /** Returns whether this finger may pick the card up; a second finger cancels instead. */
    down(id: number, x: number, y: number): boolean {
      if (touch) { cancel(); return false; }
      const mine = { id, x, y, active: false, travelled: false, timer: null as unknown };
      touch = mine;
      mine.timer = timers.set(() => { if (touch !== mine) return; mine.active = true; hooks.pickUp(); }, LONG_PRESS_MS);
      return true;
    },
    move(id: number, x: number, y: number) {
      if (!touch || touch.id !== id) return;
      const far = Math.hypot(x - touch.x, y - touch.y) > TOUCH_SLOP;
      if (!touch.active) { if (far) cancel(); return; }
      if (far) touch.travelled = true;
      hooks.move(x, y);
    },
    up(id: number, x: number, y: number) {
      if (!touch || touch.id !== id) return;
      const dropped = touch.active && touch.travelled;
      cancel();
      if (dropped) hooks.drop(x, y);
    },
    /** The page scrolled by itself: only matters before the card is picked up. */
    scrolled() { if (touch && !touch.active) cancel(); },
    cancel,
  };
}
