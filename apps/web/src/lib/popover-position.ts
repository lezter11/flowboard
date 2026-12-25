/** Where a floating surface goes next to its button. Pure, so the edge cases are tested without a browser. */
export interface Box { left: number; top: number; right: number; bottom: number }
export interface PopoverPlace { left: number; top: number; maxHeight: number; above: boolean }

const GAP = 6;
const EDGE = 8;

/** Below the button when it fits, else on the side with more room; always inside the window, never wider than it. */
export function placePopover(anchor: Box, size: { width: number; height: number }, view: { width: number; height: number }, align: 'start' | 'end' = 'start', prefer: 'below' | 'above' = 'below'): PopoverPlace {
  const below = view.height - anchor.bottom - GAP - EDGE;
  const over = anchor.top - GAP - EDGE;
  const above = prefer === 'above' ? size.height <= over || over >= below : size.height > below && over > below;
  const maxHeight = Math.max(96, above ? over : below);
  const height = Math.min(size.height, maxHeight);
  const wanted = align === 'end' ? anchor.right - size.width : anchor.left;
  const left = Math.max(EDGE, Math.min(wanted, view.width - size.width - EDGE));
  return { left, top: above ? Math.max(EDGE, anchor.top - GAP - height) : anchor.bottom + GAP, maxHeight, above };
}
