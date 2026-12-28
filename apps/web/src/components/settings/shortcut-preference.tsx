'use client';
import { setSingleKeys, useSingleKeys } from '@/lib/shortcuts';
import { SettingRow, Switch } from './parts';
export function ShortcutPreference() {
  const on = useSingleKeys();
  return (
    <SettingRow
      label="One-letter shortcuts"
      help={
        <span id="shortcutHelp">
          <kbd>N</kbd> adds a card and <kbd>/</kbd> searches the board. They never run while you are typing.
        </span>
      }
    >
      <Switch label="One-letter shortcuts" description="shortcutHelp" on={on} change={setSingleKeys} />
    </SettingRow>
  );
}
