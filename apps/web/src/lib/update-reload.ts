const KEY = 'flowboard.update-reload.v1';
const WAITS = [0, 4_000, 10_000, 20_000];

/**
 * How long to wait before loading the page again, or null to show the error.
 * A page opened before a deploy asks for files that no longer exist: loading it again gets the new version. Right after a
 * deploy the new files can also be late, which took over 20 seconds on UAT, so later tries wait longer. A file that is
 * really missing shows the error after four tries; two minutes after the first one, a later deploy starts over.
 */
export function updateReloadWait(error: unknown, store: Pick<Storage, 'getItem' | 'setItem'> | null, now = Date.now()): number | null {
  if (!(error instanceof Error) || !/ChunkLoadError|Loading (CSS )?chunk \S+ failed/.test(String(error))) return null;
  try {
    if (!store) return null;
    const [first, tries] = (store.getItem(KEY) ?? '').split(':').map(Number);
    const again = !!first && !!tries && now - first < 120_000;
    const wait = WAITS[again ? tries : 0];
    if (wait === undefined) return null;
    store.setItem(KEY, `${again ? first : now}:${again ? tries + 1 : 1}`);
    return wait;
  } catch { return null; }
}
