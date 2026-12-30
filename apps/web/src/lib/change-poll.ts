import { MAX_CHANGE_CHECK_IDS, type ChangeCheck } from '@flowboard/contracts';
import type { QueryKey } from '@tanstack/react-query';

export type LiveKey = { key: QueryKey; boardIds?: string[] };
type Scope = { boards: string[]; projects: string[] };
const overviewMs = 5 * 60_000;
/** Project totals move with every card, so a busy board refreshes them once a minute at most. */
const overviewGapMs = 60_000;

export function changeScope(live: LiveKey[]): Scope | null {
  const boards = new Set<string>();
  const projects = new Set<string>();
  for (const { key: [kind, id], boardIds } of live) {
    if (typeof id !== 'string') continue;
    if (kind === 'board' || kind === 'board-stats') boards.add(id);
    if (kind === 'boards' || kind === 'project-overview') projects.add(id);
    for (const board of boardIds ?? []) boards.add(board);
  }
  const scope = { boards: [...boards].sort(), projects: [...projects].sort() };
  return Object.values(scope).some(ids => ids.length > MAX_CHANGE_CHECK_IDS || ids.join(',').length > 4000 ||
    ids.some(id => !/^[A-Za-z0-9_-]{1,200}$/.test(id))) ? null : scope;
}

function revision({ key: [kind, id], boardIds }: LiveKey, changes: ChangeCheck) {
  switch (kind) {
    case 'session': return changes.session;
    case 'notifications': return changes.notifications;
    case 'pinned-boards': return changes.pins;
    case 'boards': return changes.projectBoards[String(id)];
    case 'board':
    case 'board-stats': return changes.boards[String(id)];
    case 'project-overview':
      if (!boardIds) return undefined;
      return JSON.stringify([changes.session, changes.projectBoards[String(id)],
        boardIds.map(board => [board, changes.boards[board]])]);
  }
}

type Applied = { token: string | null; at: number };

/** A check describes what to read next. It says nothing about an earlier read, even one still in flight. */
export function createChangePoll(options: {
  check: (scope: Scope) => Promise<ChangeCheck>;
  refresh: (key: QueryKey) => Promise<boolean>;
  held: () => boolean;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let applied = new Map<string, Applied>();
  let legacy = false;

  return async (live: LiveKey[]) => {
    const scope = changeScope(live);
    let changes: ChangeCheck | undefined;
    if (scope && !legacy) {
      try { changes = await options.check(scope); }
      catch (error) {
        if ((error as {status?: number})?.status !== 404) throw error;
        legacy = true;
      }
    }
    if (options.held()) return 0;
    let deferred = false;
    let due = Infinity;
    const next = new Map<string, Applied>();
    const results = await Promise.allSettled(live.map(async entry => {
      const id = JSON.stringify(entry.key);
      const previous = applied.get(id);
      const token = changes && revision(entry, changes);
      const limit = entry.key[0] === 'project-overview' ? overviewMs : 2 * overviewMs;
      const started = now();
      if (previous && token === previous.token && started - previous.at < limit) {
        due = Math.min(due, previous.at + limit);
        next.set(id, previous);
        return;
      }
      if (previous && entry.key[0] === 'project-overview' && started - previous.at < overviewGapMs) {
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
    // One broken read must not slow the others: it is read again on the next tick. Without a check that answered,
    // only a tick where every read failed counts as trouble.
    const transport = errors.filter(error => !error?.status || error.status >= 500);
    if (!changes && transport.length > 0 && transport.length === results.length) throw transport[0];
    return deferred || options.held() ? 0 : Math.max(1000, due - now());
  };
}
