'use client';

import { setSingleKeys, useSingleKeys } from '@/lib/shortcuts';

/** Turns one-letter shortcuts off for people who use speech input or press keys by accident (WCAG 2.1.4). Cmd or Ctrl K keeps working. */
export function ShortcutPreference() {
  const on = useSingleKeys();
  return (
    <label className="shortcut-pref">
      <input type="checkbox" checked={on} onChange={(event) => setSingleKeys(event.target.checked)} />
      <span><strong>One-letter shortcuts</strong><small><kbd>N</kbd> adds a card and <kbd>/</kbd> searches the board. They never run while you are typing.</small></span>
    </label>
  );
}
