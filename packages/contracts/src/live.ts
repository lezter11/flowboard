import { z } from 'zod';

/**
 * GET /api/v1/live?boards=a,b&tab=<id> upgrades to a WebSocket. Browser sessions from Flowboard's own origin only.
 * The server says only that something this person may read has changed. The browser then asks GET /changes,
 * so every permission check stays where it already is. No names, IDs or counts are ever sent.
 */
export const LIVE_CHANGED = 'changed';
/** Keep-alive. The server answers without waking anything. */
export const LIVE_PING = 'ping';
export const LIVE_PONG = 'pong';
/** Access, sign-in or roles changed: check now, then connect again for fresh permissions. */
export const LIVE_CLOSE_ACCESS = 4001;
/** More tabs are open than one person may connect. This one goes back to regular checks. */
export const LIVE_CLOSE_TABS = 4002;

/** On GET /session and GET /changes: "on" while instant updates are available. Without it a tab does not try to connect. */
export const LIVE_HEADER = 'X-Flowboard-Live';
/** Sent on every change a tab makes, so that tab is not told about its own save. */
export const LIVE_TAB_HEADER = 'X-Flowboard-Tab';
export const liveTabSchema = z.string().regex(/^[A-Za-z0-9-]{16,64}$/);

/** Revision of the exact snapshot returned by a browser read. */
export const SNAPSHOT_HEADER = 'X-Flowboard-Snapshot';
