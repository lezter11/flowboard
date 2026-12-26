/** Rules for one-letter shortcuts, kept free of React and the DOM so they can be tested. */
export const SINGLE_KEYS_KEY = 'flowboard-single-keys';
export const singleKeysOn = (saved: string | null): boolean => saved !== 'off';

interface KeyLike { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean; repeat?: boolean; isComposing?: boolean; defaultPrevented?: boolean; target: unknown }

/** Places where a letter is text or already means something: fields, editors, menus, lists and any dialog, including the card drawer. */
const BUSY = '[data-guide], input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="combobox"], [role="textbox"], [role="searchbox"]';

export function isSingleKey(event: KeyLike, letter: string, enabled: boolean): boolean {
  if (!enabled || event.key.toLowerCase() !== letter || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return false;
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  return !target?.closest?.(BUSY);
}
