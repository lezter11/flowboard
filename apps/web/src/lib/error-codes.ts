/** Dependency-free error helpers, so they can be unit tested without the browser or the API client. */

/** The server rejected a write because what the user saw is out of date (card, column or board structure). */
export const STALE_CODES: readonly string[] = ['STALE_VERSION', 'STALE_BOARD_VERSION', 'CONFLICT'];
export const isStaleCode = (code: string | undefined | null): boolean => !!code && STALE_CODES.includes(code);

export const NETWORK_MESSAGE = 'Can’t reach Flowboard. Check your connection.';
export const TIMEOUT_MESSAGE = 'Flowboard took too long to answer. Reload to check, then try again.';
/** A little longer than the server's own 25 second limit, so its answer wins when there is one. */
export const REQUEST_LIMIT_MS = 30_000;

/** The caller's own signal, joined with a time limit. `timedOut` tells the limit apart from a cancelled request. */
export function timeLimited(signal: AbortSignal | null | undefined, ms: number = REQUEST_LIMIT_MS) {
  const control = new AbortController();
  let expired = false;
  const cancel = () => control.abort(signal?.reason);
  if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => { expired = true; control.abort(); }, ms);
  return { signal: control.signal, timedOut: () => expired, done: () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); } };
}

/** fetch rejects with a TypeError when the network is down, blocked or the server is unreachable. A deliberate abort is not a network failure. */
export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return false;
  return error instanceof TypeError;
}
