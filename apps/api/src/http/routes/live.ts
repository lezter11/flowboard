import { Hono } from 'hono';
import { changeCheckQuerySchema, liveTabSchema, parseOrThrow } from '@flowboard/contracts';
import { liveAccess } from '../../adapters/changes.ts';
import { getPool } from '../../adapters/postgres.ts';
import { liveOn, type LiveBindings } from '../../services/live.ts';
import { hashSessionToken } from '../../adapters/session.ts';
import { isValidRequestId, REQUEST_ID_HEADER } from '../middleware/correlation.ts';
import { HttpError } from '../errors.ts';
import { browserCookie } from '../middleware/auth.ts';
import { readHostedMcpContext } from '../hosted-mcp-context.ts';

interface ConnectLimit { FB_RL_LIVE?: { limit(options: { key: string }): Promise<{ success: boolean }> } }

export const liveRoutes = new Hono<{ Bindings: LiveBindings & ConnectLimit; Variables: { requestId: string } }>();

liveRoutes.get('/live', async c => {
  const env = c.env;
  // This address answers before the shared middleware, so it sets the same reference and cache rule itself.
  const incoming = c.req.header(REQUEST_ID_HEADER);
  const requestId = isValidRequestId(incoming) ? incoming : crypto.randomUUID();
  c.set('requestId', requestId);
  const refuse = (status: number, headers: Record<string, string> = {}) =>
    new Response(null, { status, headers: { 'Cache-Control': 'no-store', [REQUEST_ID_HEADER]: requestId, ...headers } });
  if (!liveOn(env) || !env.LIVE_HUB) throw HttpError.notFound();
  if (c.req.method !== 'GET' || c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return refuse(426, { Upgrade: 'websocket' });
  }
  if (!env.APP_ORIGIN || c.req.header('Origin') !== env.APP_ORIGIN ||
      c.req.header('Authorization') !== undefined || readHostedMcpContext(c.req.raw)) throw HttpError.forbidden();
  const cookie = browserCookie(c);
  if (!cookie) throw HttpError.unauthorized('Invalid or missing authentication session.');
  // Before any database work: 60 connections a minute for one sign-in. A tab reconnects about once per page.
  const allowed = await env.FB_RL_LIVE?.limit({ key: hashSessionToken(cookie) }).catch(() => undefined);
  if (allowed?.success === false) return refuse(429, { 'Retry-After': '60' });
  const { tab: rawTab, ...query } = c.req.query();
  const tab = parseOrThrow(liveTabSchema, rawTab);
  const { boards } = parseOrThrow(changeCheckQuerySchema, query);
  // Ignore unreadable and unknown IDs in exactly the same way.
  const pool = getPool(c);
  const viewer = await liveAccess(pool, cookie, boards);
  if (!viewer) throw HttpError.unauthorized('Invalid or missing authentication session.');
  const body = JSON.stringify({ ...viewer, tab, opened: Date.now() });
  if (new TextEncoder().encode(body).length > 8192 || viewer.user.length > 256) {
    return refuse(413);
  }
  const response = await env.LIVE_HUB.getByName('live').fetch(new Request('https://hub/connect', {
    headers: { Upgrade: 'websocket', 'X-Viewer': encodeURIComponent(body) },
  }));
  // A revocation may have committed while we waited for the hub. Discard the
  // entire handshake (including queued hints) if its permissions are stale.
  if (response.status === 101) {
    const socket = (response as Response & { webSocket: WebSocket & { accept(): void } }).webSocket;
    let verified = false;
    try {
      verified = JSON.stringify(await liveAccess(pool, cookie, boards)) === JSON.stringify(viewer);
      if (verified) return response;
      return refuse(403);
    } finally {
      if (!verified) { socket.accept(); socket.close(1008); }
    }
  }
  return refuse(response.status);
});
