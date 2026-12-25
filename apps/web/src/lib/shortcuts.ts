'use client';

import { useSyncExternalStore } from 'react';
import { SINGLE_KEYS_KEY, singleKeysOn } from './shortcut-rules';

const listeners = new Set<() => void>();
const read = (): string | null => { try { return window.localStorage.getItem(SINGLE_KEYS_KEY); } catch { return null; } };
let forced: boolean | null = null; // Used when storage is blocked: the choice then lasts for this visit.

export const singleKeysEnabled = (): boolean => forced ?? singleKeysOn(read());
export function setSingleKeys(on: boolean): void {
  try { window.localStorage.setItem(SINGLE_KEYS_KEY, on ? 'on' : 'off'); forced = null; } catch { forced = on; }
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => { listeners.delete(listener); window.removeEventListener('storage', listener); };
};
/** Whether one-letter shortcuts (N, /) are on. They can be turned off in Settings > Appearance (WCAG 2.1.4). */
export const useSingleKeys = (): boolean => useSyncExternalStore(subscribe, singleKeysEnabled, () => true);
