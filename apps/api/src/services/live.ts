import { AsyncLocalStorage } from 'node:async_hooks';
import { LIVE_CHANGED, LIVE_CLOSE_ACCESS, LIVE_TAB_HEADER, liveTabSchema } from '@flowboard/contracts';

export interface LiveViewer {
  user: string;
  session: string;
  expires: number;
  boards: string[];
  projects: string[];
  tab: string;
  opened: number;
}

export interface LiveScope {
  boards: string[];
  projects: string[];
  // People reconnect after a change to their permissions. A session digest
  // targets just that browser when the person signs out.
  users: string[];
  sessions: string[];
  tab?: string;
  readers?: Record<string, string[]>;
  members?: string[];
  // Current sessions of people whose inbox, pins or project lists changed.
  notifySessions: string[];
}

/** Every session a message could concern. The hub looks up only these, so unrelated tabs cost nothing. */
export const liveSessions = (scope: LiveScope) => new Set([
  ...scope.sessions, ...scope.notifySessions, ...scope.members ?? [], ...Object.values(scope.readers ?? {}).flat(),
]);

/** Prepares one message once, then answers for each tab. */
export function decisions(scope: LiveScope) {
  const users = new Set(scope.users);
  const sessions = new Set(scope.sessions);
  const notify = new Set(scope.notifySessions);
  const members = new Set(scope.members);
  const projects = new Set(scope.projects);
  const readers = new Map(Object.entries(scope.readers ?? {}).map(([board, list]) => [board, new Set(list)]));
  return (viewer: LiveViewer, now: number) => {
    if (viewer.expires <= now || sessions.has(viewer.session) || users.has(viewer.user)) return LIVE_CLOSE_ACCESS;
    if (viewer.tab === scope.tab) return;
    const watched = viewer.boards.some(id => readers.get(id)?.has(viewer.session));
    const sharedProject = members.has(viewer.session) && viewer.projects.some(id => projects.has(id));
    if (watched || sharedProject || notify.has(viewer.session)) return LIVE_CHANGED;
  };
}

/** What one tab hears about one message, or undefined when it is not looked up at all. */
export function decision(viewer: LiveViewer, scope: LiveScope, now: number) {
  if (scope.users.includes(viewer.user) || liveSessions(scope).has(viewer.session)) return decisions(scope)(viewer, now);
}

export interface LiveBindings {
  APP_ORIGIN?: string;
  LIVE_UPDATES?: string;
  LIVE_HUB?: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}

export const liveOn = (env?: LiveBindings) => env?.LIVE_UPDATES === 'on' && !!env.LIVE_HUB;

const collection = new AsyncLocalStorage<LiveScope>();
const committed = new WeakSet<LiveScope>();

// Scheduled batches can fail after one item has already committed.
export function liveCommitted() {
  const scope = collection.getStore();
  if (scope) committed.add(scope);
}
const kinds = ['boards', 'projects', 'users', 'sessions', 'notifySessions'] as const;
type Kind = typeof kinds[number];

// A job can commit several independent transactions. Keep a failed item's
// hints out of the batch while preserving hints from earlier commits.
export function liveCheckpoint() {
  const scope = collection.getStore();
  if (!scope) return () => {};
  const memberCount = scope.members?.length ?? 0;
  const previousReaders = Object.assign(Object.create(null) as Record<string, string[]>, scope.readers);
  const lengths = kinds.map(kind => [kind, scope[kind].length] as const);
  return () => {
    if (scope.members) scope.members.length = memberCount;
    for (const [kind, length] of lengths) scope[kind].length = length;
    scope.readers = previousReaders;
  };
}

// A lost revocation must not authorize the next card hint. Ask the same
// statement that writes the change for the current readers of that board.
// Pass the board when it is known: an import of 100 cards then looks its readers up once, not 100 times.
export function boardReaders(source: 'boards' | 'activity_log' | 'cards' | 'boardWrite', board?: string | null) {
  const scope = collection.getStore();
  if (!scope || board === null || (board && scope.readers?.[board])) return 'ARRAY[]::text[] AS readers';
  const table = source === 'boardWrite' ? 'boards' : source;
  const id = table === 'boards' ? 'boards.id' : table + '.board_id';
  const readers = `SELECT owner_id FROM workspaces WHERE id=${table}.workspace_id
    UNION SELECT g.user_id FROM board_grants g
      JOIN project_memberships m ON m.project_id=g.project_id AND m.user_id=g.user_id AND m.status='active'
      WHERE g.board_id=${id} AND g.project_id=${table}.project_id AND g.workspace_id=${table}.workspace_id
  `;
  return activeSessions(readers, 'readers');
}

// A logged-out tab may have missed its close as well. The same RETURNING
// clause provides current session digests, never the browser cookie.
export function activeSessions(users: string, alias: 'readers' | 'members' | 'recipient') {
  if (!collection.getStore()) return `ARRAY[]::text[] AS ${alias}`;
  return `ARRAY(SELECT s.id FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.user_id IN (${users}) AND s.expires_at > NOW()
      AND (to_jsonb(u)->>'suspended_at') IS NULL) AS ${alias}`;
}

export function projectSessions(projects: string, boardRequired = false) {
  const grants = boardRequired ? 'AND EXISTS (SELECT FROM board_grants g WHERE g.user_id=m.user_id AND g.project_id=m.project_id)' : '';
  return activeSessions(`
    SELECT w.owner_id FROM projects p JOIN workspaces w ON w.id=p.workspace_id WHERE p.id IN (${projects})
    UNION SELECT m.user_id FROM project_memberships m
      WHERE m.project_id IN (${projects}) AND m.status='active' ${grants}`, 'members');
}

export function projectChanged(projects: string[], members: string[]) {
  const scope = collection.getStore();
  if (!scope) return;
  scope.members ??= [];
  for (const digest of members) if (!scope.members.includes(digest)) scope.members.push(digest);
  changed('projects', ...projects);
}

export function boardChanged(board: string, readers: string[]) {
  const scope = collection.getStore();
  if (!scope) return;
  scope.readers ??= Object.create(null) as Record<string, string[]>;
  scope.readers[board] ??= readers;
  changed('boards', board);
}

export function changed(kind: Kind, ...ids: string[]) {
  const scope = collection.getStore();
  if (!scope) return;
  for (const id of ids) if (id && !scope[kind].includes(id)) scope[kind].push(id);
}

async function publish(hub: NonNullable<LiveBindings['LIVE_HUB']>, scope: LiveScope) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await hub.getByName('live').fetch(new Request('https://hub/publish', {
        method: 'POST', body: JSON.stringify(scope),
      }));
      if (response.ok) return;
    } catch { /* A second hint is harmless. */ }
  }
  console.warn('Live update delivery failed');
}

async function deliver(hub: NonNullable<LiveBindings['LIVE_HUB']>, scope: LiveScope,
  ctx?: { waitUntil(work: Promise<void>): void }) {
  const work = publish(hub, scope);
  if (ctx) ctx.waitUntil(work);
  else await work;
}

export async function collectChanges<T>(env: LiveBindings, request: Request | undefined,
  run: () => Promise<T>, ctx?: { waitUntil(work: Promise<void>): void }, unfinished: readonly Promise<void>[] = []): Promise<T> {
  if (!liveOn(env) || !env.LIVE_HUB) return run();
  const hub = env.LIVE_HUB;
  const scope: LiveScope = { boards: [], projects: [], users: [], sessions: [], notifySessions: [] };
  let result: T;
  try {
    result = await collection.run(scope, run);
  } catch (error) {
    if (committed.has(scope) && kinds.some(kind => scope[kind].length)) await deliver(env.LIVE_HUB, scope, ctx);
    throw error;
  }
  // Route handlers and jobs await their commits before returning. Hono converts
  // thrown errors to HTTP responses, so reject both ways a write can fail.
  if (result instanceof Response && result.status >= 400) {
    // A timed-out answer can come before the save it started. Wait for that work, then tell people.
    // If the save failed after all, the extra check they make is harmless.
    if (unfinished.length && ctx) ctx.waitUntil(Promise.allSettled(unfinished).then(async () => {
      if (kinds.some(kind => scope[kind].length)) await publish(hub, scope);
    }));
    return result;
  }
  if (kinds.some(kind => scope[kind].length)) {
    const tab = liveTabSchema.safeParse(request?.headers.get(LIVE_TAB_HEADER));
    if (tab.success) scope.tab = tab.data;
    await deliver(env.LIVE_HUB, scope, ctx);
  }
  return result;
}
