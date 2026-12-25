import { useRef } from 'react';

/** The previous object when nothing in the new one differs, so memoised children can tell that nothing changed. */
export function sameList<T>(previous: readonly T[], next: readonly T[]): readonly T[] {
  return previous.length === next.length && previous.every((item, at) => Object.is(item, next[at])) ? previous : next;
}
export function sameMap<K, V>(previous: Map<K, V>, next: Map<K, V>): Map<K, V> {
  if (previous.size !== next.size) return next;
  for (const [key, value] of next) if (!previous.has(key) || !Object.is(previous.get(key), value)) return next;
  return previous;
}

export function useStableList<T>(next: readonly T[]): readonly T[] {
  const kept = useRef(next);
  kept.current = sameList(kept.current, next);
  return kept.current;
}
export function useStableMap<K, V>(next: Map<K, V>): Map<K, V> {
  const kept = useRef(next);
  kept.current = sameMap(kept.current, next);
  return kept.current;
}

/** One function identity for the life of the component that always runs the latest version. For event handlers only, never while rendering. */
export function useStableCallback<Args extends unknown[], Result>(run: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(run);
  latest.current = run;
  return useRef((...args: Args) => latest.current(...args)).current;
}
