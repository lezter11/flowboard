/** Pure keyboard rules for the select and action menus (components/ui/select-menu.tsx, action-menu.tsx). No DOM. */
export interface Pickable { label: string; disabled?: boolean }

const enabledFrom = (options: readonly Pickable[], start: number, step: 1 | -1): number => {
  for (let i = start; i >= 0 && i < options.length; i += step) if (!options[i]!.disabled) return i;
  return -1;
};

/** Where Up, Down, Home, End, Page Up and Page Down go. Disabled rows are skipped and the ends do not wrap, like a native select. */
export function nextIndex(options: readonly Pickable[], current: number, key: string): number {
  const last = options.length - 1;
  const go = (start: number, step: 1 | -1) => { const at = enabledFrom(options, start, step); return at < 0 ? current : at; };
  switch (key) {
    case 'ArrowDown': return go(current + 1, 1);
    case 'ArrowUp': return current < 0 ? go(last, -1) : go(current - 1, -1);
    case 'Home': return go(0, 1);
    case 'End': return go(last, -1);
    case 'PageDown': { const at = enabledFrom(options, Math.min(last, Math.max(current, 0) + 10), -1); return at > current ? at : go(current + 1, 1); }
    case 'PageUp': { const at = enabledFrom(options, Math.max(0, current - 10), 1); return at >= 0 && at < current ? at : current; }
    default: return current;
  }
}

/** Type-ahead: letters typed quickly spell a prefix; the same letter repeated steps through the matches. */
export function typeaheadIndex(options: readonly Pickable[], current: number, typed: string): number {
  const text = typed.trim().toLowerCase();
  if (!text) return -1;
  const repeated = [...text].every((c) => c === text[0]);
  const needle = repeated ? text[0]! : text;
  const start = repeated ? current + 1 : Math.max(current, 0);
  for (let n = 0; n < options.length; n += 1) {
    const i = (start + n) % options.length;
    const option = options[i]!;
    if (!option.disabled && option.label.toLowerCase().startsWith(needle)) return i;
  }
  return -1;
}

/** One printable character with no command key held. Space only counts once a word has been started. */
export const isTypeahead = (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, typed: string): boolean =>
  event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key !== ' ' || typed.length > 0);

export function filterOptions<T extends { label: string }>(options: readonly T[], query: string) {
  const term = query.trim().toLowerCase();
  return term ? options.filter(option => option.label.toLowerCase().includes(term)) : options;
}
