import { useCallback, useSyncExternalStore } from 'react';

/** Phones and narrow windows: one column of content, layout choice inside the View menu, calendar as a list. */
export const NARROW = '(max-width: 767px)';
export function useMedia(query: string): boolean {
  const watch = useCallback((change: () => void) => { const media = window.matchMedia(query); media.addEventListener('change', change); return () => media.removeEventListener('change', change); }, [query]);
  return useSyncExternalStore(watch, () => window.matchMedia(query).matches, () => false);
}
