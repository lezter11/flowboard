// Rate limiting: ports, buckets and route mapping. Business code and middleware depend only on
// these types, never on Cloudflare or PostgreSQL.

// --- Soft, per-location limiter (Cloudflare binding; approximate, fail open) -----------------

export interface RateLimiter {
  limit(key: string): Promise<{ success: boolean }>;
}

// Binding names are the wrangler.jsonc `ratelimits[].name` values.
export const RATE_LIMIT_BINDINGS = {
  FB_RL_WRITES: { limit: 6000, periodSeconds: 60 },
  // GitHub deliveries, before the signature is known. Counted per webhook address and sender.
  FB_RL_WEBHOOKS: { limit: 300, periodSeconds: 60 },
} as const;

export type RateLimitBinding = keyof typeof RATE_LIMIT_BINDINGS;

export const SOFT_WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Exactly the one webhook route with a well-formed connection id. Any other spelling is an ordinary write.
const GITHUB_DELIVERY = /^\/api\/v1\/webhooks\/github\/(ghc_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/**
 * The key a soft binding counts. All of GitHub sends from the same few addresses, so a webhook is counted
 * per connection as well: noise sent to one address (or to made-up ones) never uses up another's allowance.
 */
export function softKeyFor(binding: RateLimitBinding, path: string, headers: Headers): string {
  const client = clientKey(headers);
  return binding === 'FB_RL_WEBHOOKS' ? `${GITHUB_DELIVERY.exec(path)?.[1] ?? 'none'}:${client}` : client;
}

export function softBindingsFor(method: string, path: string): RateLimitBinding[] {
  if (path.startsWith('/health/')) return [];
  // Connecting costs a database read, like a write, so it shares the per-address flood limit.
  if (path === '/api/v1/session/unsubscribe' || path === '/api/v1/live') return ['FB_RL_WRITES'];
  if (method === 'POST' && GITHUB_DELIVERY.test(path)) return ['FB_RL_WEBHOOKS'];
  return SOFT_WRITE_METHODS.has(method) && path.startsWith('/api/v1/') ? ['FB_RL_WRITES'] : [];
}

// --- Exact, per-window limiter (PostgreSQL; fail closed on the sensitive routes) ------------

// Limits from docs/RATE_LIMITING.md. Each bucket counts per client key in a fixed window.
export const WINDOW_BUCKETS = {
  unsubscribe: { limit: 60, windowSeconds: 60 },
  'auth-callback': { limit: 600, windowSeconds: 60 },
  'person-import': { limit: 5, windowSeconds: 60 },
  'person-upload-finalize': { limit: 20, windowSeconds: 60 },
  'person-upload-content': { limit: 20, windowSeconds: 60 },
  'person-upload': { limit: 20, windowSeconds: 60 },
  'mcp-protocol-user': { limit: 240, windowSeconds: 60 },
  'mcp-create-user': { limit: 60, windowSeconds: 60 },
  auth: { limit: 600, windowSeconds: 60 },
  'mcp-oauth-authorize': { limit: 600, windowSeconds: 60 },
  'mcp-oauth-token': { limit: 1200, windowSeconds: 60 },
  'mcp-oauth-revoke': { limit: 600, windowSeconds: 60 },
  'mcp-oauth-consent': { limit: 600, windowSeconds: 60 },
  'mcp-oauth-consent-user': { limit: 10, windowSeconds: 60 },
  'mcp-oauth-register': { limit: 60, windowSeconds: 60 },
  'mcp-oauth-register-hour': { limit: 1000, windowSeconds: 3600 },
  'mcp-protocol': { limit: 120, windowSeconds: 60 },
  'mcp-create': { limit: 30, windowSeconds: 60 },
  invite: { limit: 600, windowSeconds: 60 },
  import: { limit: 600, windowSeconds: 60 },
  'upload-content': { limit: 1200, windowSeconds: 60 },
  'upload-finalize': { limit: 1200, windowSeconds: 60 },
  upload: { limit: 1200, windowSeconds: 60 },
  // Signed GitHub deliveries, counted per connection after the signature check.
  'github-webhook': { limit: 300, windowSeconds: 60 },
  // Invitation scope limits, counted per authenticated inviter and per project on top of the per-IP
  // 'invite' bucket (B-7, FB-AUD-05). Counted only after the actor is shown to hold the grant.
  'invite-inviter': { limit: 100, windowSeconds: 60 },
  'invite-inviter-hour': { limit: 750, windowSeconds: 3600 },
  'invite-project': { limit: 110, windowSeconds: 60 },
  'invite-project-hour': { limit: 900, windowSeconds: 3600 },
  // Own-projects creates, counted per actor id (edge-case review rule 14, F-19).
  'project-create': { limit: 5, windowSeconds: 60 },
  'project-create-hour': { limit: 30, windowSeconds: 3600 },
  // Everyday use, counted per signed-in person wherever they are. Far above normal work; stops scripts and runaway tabs.
  'person-write': { limit: 120, windowSeconds: 60 },
  'person-read': { limit: 180, windowSeconds: 60 },
  'board-create': { limit: 10, windowSeconds: 60 },
  'board-create-hour': { limit: 60, windowSeconds: 3600 },
} as const;

export type WindowBucket = keyof typeof WINDOW_BUCKETS;

// The purge must keep every counter until its own window has ended, so it uses the longest window.
export const LONGEST_WINDOW_SECONDS = Math.max(...Object.values(WINDOW_BUCKETS).map((b) => b.windowSeconds));

export interface WindowCount {
  // Requests counted in this window, including the current one.
  count: number;
  // Seconds until the window ends, at least 1.
  retryAfterSeconds: number;
}

export interface WindowCounter {
  consume(bucket: WindowBucket, clientKey: string, windowSeconds: number): Promise<WindowCount>;
}

export function windowBucketsFor(method: string, path: string): WindowBucket[] {
  if (path.startsWith('/health/')) return [];
  const buckets: WindowBucket[] = [];
  if (method === 'POST' && path === '/api/v1/session/unsubscribe') buckets.push('unsubscribe');
  if (path.startsWith('/api/v1/auth/google')) buckets.push(path === '/api/v1/auth/google/callback' ? 'auth-callback' : 'auth');
  if (method === 'POST' && /^\/api\/v1\/projects\/[^/]+\/invitations(?:\/[^/]+\/resend)?$/.test(path)) buckets.push('invite');
  if (
    method === 'POST' &&
    (/^\/api\/v1\/boards\/[^/]+\/(card-)?imports$/.test(path) || /^\/api\/v1\/(card-)?imports\/[^/]+\/commit$/.test(path))
  ) {
    buckets.push('import');
  }
  if (method === 'POST' && /^\/api\/v1\/cards\/[^/]+\/image-uploads$/.test(path)) buckets.push('upload');
  if (method === 'POST' && /^\/api\/v1\/image-uploads\/[^/]+\/finalize$/.test(path)) buckets.push('upload-finalize');
  if (method === 'PUT' && /^\/api\/v1\/image-uploads\/[^/]+\/content$/.test(path)) buckets.push('upload-content');
  return buckets;
}

/** Which everyday limit a signed-in person's request counts against. Only the heavy reads are counted. */
export function personBucketFor(method: string, path: string): WindowBucket | null {
  if (!path.startsWith('/api/v1/')) return null;
  if (SOFT_WRITE_METHODS.has(method)) return 'person-write';
  return method === 'GET' && (/\/(activity|trash|cards\/search)$/.test(path) || path === '/api/v1/me/tasks') ? 'person-read' : null;
}

// --- Client key -----------------------------------------------------------------------------

// Cloudflare overwrites this header with the connecting client address at its edge. Forwarding
// headers such as X-Forwarded-For are never read.
export const CLIENT_IP_HEADER = 'cf-connecting-ip';
export const UNKNOWN_CLIENT_KEY = 'unknown-client';
const IP_SHAPE = /^[0-9a-fA-F:.]{2,45}$/;

export function clientKey(headers: Headers): string {
  const value = headers.get(CLIENT_IP_HEADER)?.trim() ?? '';
  return IP_SHAPE.test(value) ? value : UNKNOWN_CLIENT_KEY;
}

/** What a refused request was limited on, for the UI to name (ERR-R1 S11). */
export type RateLimitScope = 'invitations' | 'projects' | 'general';

export function scopeForBucket(bucket: WindowBucket): RateLimitScope {
  if (bucket.startsWith('invite')) return 'invitations';
  if (bucket.startsWith('project-create')) return 'projects';
  return 'general';
}

/** The scope for an edge-limited path (the soft Cloudflare binding), from the route it protects. */
export function scopeForPath(path: string): RateLimitScope {
  if (path.includes('/invitations')) return 'invitations';
  if (path === '/api/v1/projects' || /^\/api\/v1\/workspaces\/[^/]+\/projects$/.test(path)) return 'projects';
  return 'general';
}

/** The soft edge binding's window is 60 seconds, so that is the honest retry hint (ERR-R1 S11). */
export const EDGE_RETRY_AFTER_SECONDS = 60;
