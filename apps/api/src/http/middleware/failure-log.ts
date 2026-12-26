import type { Context } from 'hono';

/** Requests that already have their line: an error is seen by the error handler and again on the way out. */
const logged = new WeakSet<Context>();

/**
 * One structured line for every request the server failed, so the reference number a person sees can be found again.
 * Never the error message (drivers put SQL, addresses and values in it), a query string, a body or a person's details.
 */
export function logRequestFailure(c: Context, err: unknown, status: number, requestId: string): void {
  if (logged.has(c)) return;
  logged.add(c);
  const fields = err && typeof err === 'object' ? err as { name?: unknown; code?: unknown; stack?: unknown } : {};
  const line = JSON.stringify({
    level: 'error',
    event: 'request_failed',
    requestId,
    status,
    method: c.req.method,
    route: safeRoute(c.req.path),
    errorClass: typeof fields.name === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(fields.name) ? fields.name : err === undefined ? 'answered' : typeof err,
    ...(typeof fields.code === 'string' && /^[A-Z0-9_]{2,60}$/.test(fields.code) ? { code: fields.code } : {}),
    at: frames(fields.stack),
  });
  try { console.error(line); } catch { /* Logging must never change the answer. */ }
}

/** A person waits for anything above this. Uploads and imports move whole files, so they are allowed longer. */
export const SLOW_REQUEST_MS = 1_000;
export const SLOW_FILE_REQUEST_MS = 10_000;

/** One line per slow request, with the same private-data rules as a failure. Fast requests write nothing. */
export function logSlowRequest(c: Context, durationMs: number): void {
  const file = /\/(image|images|imports?|card-import)(-[a-z]+)*(\/|$)/.test(c.req.path);
  if (durationMs < (file ? SLOW_FILE_REQUEST_MS : SLOW_REQUEST_MS)) return;
  try {
    console.warn(JSON.stringify({ level: 'warn', event: 'request_slow', requestId: c.get('requestId'), method: c.req.method, route: safeRoute(c.req.path), status: c.res.status, durationMs: Math.round(durationMs) }));
  } catch { /* Logging must never change the answer. */ }
}

/** Plain words stay. Ids, tokens and anything else a person could have typed become ":x". */
export function safeRoute(path: string): string {
  return path.split('/').slice(0, 12).map((part) => (part === '' || part === 'v1' || /^[a-z]+(-[a-z]+){0,4}$/.test(part) && part.length <= 30 ? part : ':x')).join('/');
}

/** Where it happened. The first stack line repeats the message, so only lines that name a place are kept. */
function frames(stack: unknown): string[] {
  if (typeof stack !== 'string') return [];
  return stack.split('\n').flatMap((text) => {
    const found = /^\s+at (?:async )?(?:([\w$.<>[\] ]{1,80}) \()?(?:.*[\\/])?([\w.-]{1,80}:\d+:\d+)\)?$/.exec(text);
    return found ? [`${found[1] ?? 'anonymous'} ${found[2]}`] : [];
  }).slice(0, 6);
}
