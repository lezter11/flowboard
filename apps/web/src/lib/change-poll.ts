import { MAX_CHANGE_CHECK_IDS, type ChangeCheck, type ChangeFeed } from '@flowboard/contracts';
import type { QueryKey } from '@tanstack/react-query';

export type LiveKey = { initial?: Applied | undefined; key: QueryKey; boardIds?: string[]; pages?: { data: unknown[] }[] };
type Scope = { boards: string[]; projects: string[]; feeds?: ChangeFeed[] };
const FEED_OF: Record<string, ChangeFeed> = { 'my-tasks': 'tasks', 'project-activity': 'activity', 'workspace-activity': 'activity' };
const overviewMs = 5 * 60_000;
/** Project totals move with every card, so a busy board refreshes them once a minute at most. */
const overviewGapMs = 60_000;
/** Without a check, the heavy board counts keep their own slower pace. */
const statsGapMs = 120_000;

/** An ID the server would refuse is left out, so its own read reports the problem and the other keys keep their check. */
export function changeScope(live: LiveKey[]): Scope[] {
  const boards = new Set<string>();
  const projects = new Set<string>();
  for (const { key: [kind, id], boardIds } of live) {
    if (typeof id !== 'string') continue;
    if (kind === 'board' || kind === 'board-stats') boards.add(id);
    if (kind === 'boards' || kind === 'project-overview') projects.add(id);
    for (const board of boardIds ?? []) boards.add(board);
  }
  const parts: Scope[] = [{ boards: [], projects: [] }];
  for (const kind of ['boards', 'projects'] as const) {
    const ids = kind === 'boards' ? boards : projects;
    let index = 0;
    for (const id of [...ids].sort()) {
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) continue;
      const list = parts[index]![kind];
      if (list.length === MAX_CHANGE_CHECK_IDS || list.join(',').length + 1 + id.length > 4000) {
        index++;
        parts[index] ??= { boards: [], projects: [] };
      }
      parts[index]![kind].push(id);
    }
  }
  // Shared tokens are read from the first part.
  const feeds = [...new Set(live.flatMap(({ key: [kind] }) => FEED_OF[String(kind)] ?? []))].sort();
  if (feeds.length) parts[0]!.feeds = feeds;
  return parts;
}

/** "Overdue" and "Due today" move at midnight in the time zone the list was asked for, with no edit at all. */
function dateIn(options: unknown): string | undefined {
  const timeZone = (options as { timezone?: string } | undefined)?.timezone;
  try { return new Date().toLocaleDateString('en-CA', { timeZone }); } catch { return undefined; }
}

function revision({ key: [kind, id, , options], boardIds, pages }: LiveKey, changes: ChangeCheck) {
  switch (kind) {
    // An older server sends no token, and then these lists are read every time, as before.
    case 'my-tasks': { const date = dateIn(options); return changes.tasks && date ? `${changes.tasks} ${date}` : undefined; }
    case 'project-activity':
    case 'workspace-activity': return changes.activity;
    case 'session': return changes.session;
    case 'notifications':
      if (pages && (pages.length > 2 || pages.reduce((n, page) => n + page.data.length, 0) > 100)) return undefined;
      return changes.notifications;
    case 'pinned-boards': return changes.pins;
    case 'boards': return changes.projectBoards[String(id)];
    case 'board':
    case 'board-stats': return changes.boards[String(id)];
    case 'project-overview':
      if (changes.projectBoards[String(id)] === null) return null;
      if (!boardIds) return undefined;
      return JSON.stringify([changes.session, changes.projectBoards[String(id)],
        boardIds.map(board => [board, changes.boards[board]])]);
  }
}

// Tie a revision to the actual response object. A request in flight, an optimistic
// replacement or a cached page from an older server cannot supply a baseline.
const snapshots = new WeakMap<object, { token: string; at: number }>();

export function rememberSnapshot(response: {data?: unknown}, token: string | null, at: number) {
  if (!token || !response || typeof response !== 'object') return;
  const value = { token, at };
  snapshots.set(response, value);
  if (response.data && typeof response.data === 'object') snapshots.set(response.data, value);
}

export function initialSnapshot(value: unknown) {
  const saved = value && typeof value === 'object' ? snapshots.get(value) : undefined;
  return saved && /^[a-f0-9]{32}$/.test(saved.token) ? saved : undefined;
}

type Applied = { token: string | null | undefined; at: number };

/** Card edits may wait. Losing a board, a role or the project may not. */
function accessMoved(token: string | null | undefined, previous: Applied['token']) {
  if (!token || !previous) return true;
  const [session, , boards] = JSON.parse(token) as [string, string, [string, string | null][]];
  return session !== JSON.parse(previous)[0] || boards.some(([, board]) => !board);
}

/** A check describes what to read next. It says nothing about an earlier read, even one still in flight. */
export function createChangePoll(options: {
  check: (scope: Scope) => Promise<ChangeCheck>;
  refresh: (key: QueryKey) => Promise<boolean>;
  held: () => boolean;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let applied = new Map<string, Applied>();
  let retryCheckAt = 0;
  let retryFeedsAt = 0;

  return async (live: LiveKey[]) => {
    const scope = changeScope(live);
    let changes: ChangeCheck | undefined;
    if (now() >= retryCheckAt) {
      try {
        // Wait for every part before starting any read. Use the first part for shared tokens.
        const parts = await Promise.all(scope.map(async part => {
          const { feeds, ...known } = part;
          if (!feeds || now() < retryFeedsAt) return options.check(known);
          try { return await options.check(part); }
          catch (error) {
            if (![400, 422].includes((error as { status?: number })?.status ?? 0)) throw error;
            retryFeedsAt = now() + 10 * 60_000;
            return options.check(known);
          }
        }));
        changes = { ...parts[0]!, boards: Object.create(null), projectBoards: Object.create(null) };
        for (const part of parts) {
          Object.assign(changes.boards, part.boards);
          Object.assign(changes.projectBoards, part.projectBoards);
        }
      }
      catch (error) {
        if ((error as {status?: number})?.status !== 404) throw error;
        retryCheckAt = now() + 10 * 60_000;
      }
    }
    if (options.held()) return { result: 'held', maxWait: Infinity } as const;
    let deferred = false;
    let due = Infinity;
    const next = new Map<string, Applied>();
    const results = await Promise.allSettled(live.map(async entry => {
      const id = JSON.stringify(entry.key);
      const previous = applied.get(id) ?? entry.initial;
      const token = changes && revision(entry, changes);
      const limit = entry.key[0] === 'project-overview' ? overviewMs : 2 * overviewMs;
      const started = now();
      if (!changes && previous && entry.key[0] === 'board-stats' && started - previous.at < statsGapMs) {
        next.set(id, { token: undefined, at: previous.at });
        return;
      }
      if (previous && token !== undefined && token === previous.token && started - previous.at < limit) {
        due = Math.min(due, previous.at + limit);
        next.set(id, previous);
        return;
      }
      if (previous && entry.key[0] === 'project-overview' && started - previous.at < overviewGapMs
        && !accessMoved(token, previous.token)) {
        due = Math.min(due, previous.at + overviewGapMs);
        next.set(id, previous);
        return;
      }
      let refreshed: boolean;
      try { refreshed = await options.refresh(entry.key); }
      catch (error) {
        // A refusal confirms a null token. The screen has received the access error.
        const status = (error as { status?: number })?.status;
        if (token !== null || (status !== 403 && status !== 404)) throw error;
        refreshed = true;
      }
      if (!refreshed || options.held()) {
        deferred = true;
        return;
      }
      if (!changes && entry.key[0] === 'board-stats') next.set(id, { token, at: started });
      if (token !== undefined) {
        due = Math.min(due, started + limit);
        next.set(id, { token, at: started });
      }
    }));
    // Forget failed, skipped and unmounted reads, including a failed safety refresh.
    applied = next;
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    const unauthorized = errors.find(error => error?.status === 401);
    if (unauthorized) throw unauthorized;
    // One broken read must not slow the others: it is read again on the next tick. Only a tick where every read
    // failed counts as trouble.
    const transport = errors.filter(error => !error?.status || error.status >= 500);
    if (transport.length > 0 && transport.length === results.length) throw transport[0];
    const maxWait = Math.max(1000, due - now());
    if (options.held()) return { result: 'held', maxWait } as const;
    if (transport.length) return { result: 'partial', maxWait } as const;
    return { result: deferred ? 'deferred' : 'ok', maxWait } as const;
  };
}
