import { EDGE_RETRY_AFTER_SECONDS, scopeForBucket, scopeForPath } from '../../services/rate-limit.ts';
import type { Context, MiddlewareHandler } from 'hono';
import {
  clientKey,
  personBucketFor,
  softBindingsFor,
  softKeyFor,
  UNKNOWN_CLIENT_KEY,
  windowBucketsFor,
  WINDOW_BUCKETS,
  type RateLimiter,
  type RateLimitBinding,
  type WindowCounter,
} from '../../services/rate-limit.ts';
import { HttpError } from '../errors.ts';

export type RateLimiterResolver = (c: Context, binding: RateLimitBinding) => RateLimiter | undefined;
export type WindowCounterResolver = (c: Context) => WindowCounter | undefined;

export interface RateLimitOptions {
  // true on the deployed Worker: a missing binding or pool is a deployment fault, and a request
  // without a client address uses the shared fallback key (logged). Node and tests leave this
  // false: a request without a client address is not limited.
  bindingsRequired?: boolean;
}

// Structured log lines carry the binding or bucket name and the error class only: never a client
// IP, token, secret or error message (messages can echo the key).
function logLine(level: 'error' | 'warn', event: string, fields: Record<string, string>): void {
  const line = JSON.stringify({ level, event, ...fields });
  if (level === 'error') console.error(line);
  else console.warn(line);
}

function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

// Soft, per-location limit on general writes (Cloudflare binding). Approximate; fail open: a
// throwing binding lets the request through and is logged.
export function rateLimitMiddleware(resolve: RateLimiterResolver, options: RateLimitOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    const bindings = softBindingsFor(c.req.method, c.req.path);
    if (bindings.length === 0) return next();

    for (const binding of bindings) {
      const key = softKeyFor(binding, c.req.path, c.req.raw.headers);
      const limiter = resolve(c, binding);
      if (!limiter) {
        if (options.bindingsRequired) logLine('error', 'rate_limit_binding_absent', { binding });
        continue;
      }
      let success: boolean;
      try {
        ({ success } = await limiter.limit(key));
      } catch (error) {
        logLine('error', 'rate_limit_error', { binding, errorClass: errorClass(error) });
        continue;
      }
      if (!success) {
        logLine('warn', 'rate_limit_refused', { binding });
        throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again later.', {
          retryAfterSeconds: EDGE_RETRY_AFTER_SECONDS,
          scope: scopeForPath(c.req.path),
        });
      }
    }
    return next();
  };
}

// Exact, per-window limit on the sensitive routes (PostgreSQL). Fail closed: when the counter is
// unavailable or its query errors, the request is refused with 503 and never reaches the route.
export function windowRateLimitMiddleware(resolve: WindowCounterResolver, options: RateLimitOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    const buckets = windowBucketsFor(c.req.method, c.req.path);
    if (buckets.length === 0) return next();

    const key = clientKey(c.req.raw.headers);
    if (key === UNKNOWN_CLIENT_KEY) {
      if (!options.bindingsRequired) return next();
      logLine('warn', 'rate_limit_client_ip_missing', {});
    }

    const requestId = c.get('requestId');
    const headers = { 'Cache-Control': 'no-store' };
    for (const bucket of buckets) {
      const config = WINDOW_BUCKETS[bucket];
      let counted;
      try {
        const counter = resolve(c);
        if (!counter) throw new Error('no database pool for rate limit');
        counted = await counter.consume(bucket, key, config.windowSeconds);
      } catch (error) {
        logLine('error', 'rate_limit_store_error', { bucket, errorClass: errorClass(error) });
        return c.json(
          { error: { code: 'SERVICE_UNAVAILABLE', message: 'Rate limit check unavailable. Try again shortly.', requestId } },
          503,
          { ...headers, 'Retry-After': '1' },
        );
      }
      if (counted.count > config.limit) {
        logLine('warn', 'rate_limit_window_refused', { bucket });
        return c.json(
          { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again later.', requestId, details: { retryAfterSeconds: counted.retryAfterSeconds, scope: scopeForBucket(bucket) } } },
          429,
          { ...headers, 'Retry-After': String(counted.retryAfterSeconds) },
        );
      }
    }
    return next();
  };
}

declare module 'hono' {
  interface ContextVariableMap {
    /** Present whenever a window counter or database pool is configured. */
    personCounter?: WindowCounter;
    personCounted?: boolean;
  }
}

/**
 * Per-person limits, called once the actor is known.
 * Checks the broader everyday bucket (person-write / person-read) first — failing open on a
 * counter error so ordinary traffic is not blocked — before the tighter import and upload buckets
 * (person-import, person-upload, person-upload-content, person-upload-finalize), which ALWAYS fail
 * closed with 503 if their counter fails. An actor already over person-write is refused before
 * spending their smaller sensitive-action quota.
 */
export async function limitPerson(c: Context): Promise<void> {
  const counter = c.get('personCounter');
  const actor = c.get('actor');
  // Hosted connections have their own limits (mcp-protocol, mcp-create).
  if (!counter || !actor || c.get('personCounted') || c.get('machineCredentialKind') === 'mcp_oauth') return;
  const bucket = personBucketFor(c.req.method, c.req.path);
  if (!bucket) return;
  c.set('personCounted', true);
  const config = WINDOW_BUCKETS[bucket];
  try {
    const counted = await counter.consume(bucket, actor.id, config.windowSeconds);
    if (counted.count > config.limit) {
      logLine('warn', 'person_limit_refused', { bucket });
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again later.', { retryAfterSeconds: counted.retryAfterSeconds, scope: scopeForBucket(bucket) });
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // Everyday bucket fails open, but execution continues so sensitive checks still fail closed.
    logLine('error', 'person_limit_error', { bucket, errorClass: errorClass(error) });
  }
  const sensitive = windowBucketsFor(c.req.method, c.req.path)[0];
  if (sensitive === 'import' || sensitive === 'upload' || sensitive === 'upload-content' || sensitive === 'upload-finalize') {
    const action = `person-${sensitive}` as const;
    const rule = WINDOW_BUCKETS[action];
    let result;
    try {
      result = await counter.consume(action, actor.id, rule.windowSeconds);
    } catch (error) {
      logLine('error', 'rate_limit_store_error', { bucket: action, errorClass: errorClass(error) });
      throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'Rate limit check unavailable. Try again shortly.', { retryAfterSeconds: 1 });
    }
    if (result.count > rule.limit) {
      logLine('warn', 'rate_limit_window_refused', { bucket: action });
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again later.', { retryAfterSeconds: result.retryAfterSeconds, scope: scopeForBucket(action) });
    }
  }
}
