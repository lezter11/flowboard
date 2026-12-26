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
    /** Present on the deployed Worker only. Tests and local development are not limited per person. */
    personCounter?: WindowCounter;
    personCounted?: boolean;
  }
}

/**
 * Everyday limit for one signed-in person, called once they are known. Unlike the sensitive routes it fails open:
 * a counter problem is logged, and the request goes on to the route, which needs the same database anyway.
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
  let counted;
  try {
    counted = await counter.consume(bucket, actor.id, config.windowSeconds);
  } catch (error) {
    logLine('error', 'person_limit_error', { bucket, errorClass: errorClass(error) });
    return;
  }
  if (counted.count > config.limit) {
    logLine('warn', 'person_limit_refused', { bucket });
    throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again later.', { retryAfterSeconds: counted.retryAfterSeconds, scope: scopeForBucket(bucket) });
  }
}
