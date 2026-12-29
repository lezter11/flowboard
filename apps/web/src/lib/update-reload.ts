const KEY = 'flowboard.update-reload.v1';

/**
 * A page opened before a deploy asks for files that no longer exist. Loading it again gets the new version.
 * At most once a minute, so a file that is really missing shows the error page instead of reloading forever.
 */
export function shouldReloadForUpdate(error: unknown, store: Pick<Storage, 'getItem' | 'setItem'> | null, now = Date.now()): boolean {
  if (!(error instanceof Error) || !/ChunkLoadError|Loading (CSS )?chunk \S+ failed/.test(String(error))) return false;
  try {
    if (!store || now - Number(store.getItem(KEY) ?? 0) < 60_000) return false;
    store.setItem(KEY, String(now));
    return true;
  } catch { return false; }
}
