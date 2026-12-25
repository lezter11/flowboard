import type { SessionProjectSummary } from '@flowboard/contracts';

/**
 * The project the sidebar keeps showing on pages that belong to no project (Inbox, for example).
 * It is only a hint: every read is checked against the projects the session lists right now, and the role always comes from that
 * list, so a remembered id can never grant or reveal anything. It lives in this tab, is tagged with the signed-in person, and is
 * erased when someone else signs in or the session ends.
 */
export const REMEMBERED_PROJECT_KEY = 'flowboard.sidebar-project.v1';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Project = Pick<SessionProjectSummary, 'id' | 'isArchived'>;

const tabStore = (): Store | null => { try { return window.sessionStorage; } catch { return null; } };

export function readRememberedProject(actorId: string, store: Store | null = tabStore()): string | null {
  try {
    const saved = JSON.parse(store?.getItem(REMEMBERED_PROJECT_KEY) ?? 'null') as { actorId?: unknown; projectId?: unknown } | null;
    if (!saved) return null;
    if (actorId && saved.actorId === actorId && typeof saved.projectId === 'string' && saved.projectId) return saved.projectId;
    store?.removeItem(REMEMBERED_PROJECT_KEY);
  } catch { /* blocked storage or a damaged value: nothing is remembered */ }
  return null;
}

export function rememberProject(actorId: string, projectId: string, store: Store | null = tabStore()): void {
  if (!actorId || !projectId) return;
  try { store?.setItem(REMEMBERED_PROJECT_KEY, JSON.stringify({ actorId, projectId })); } catch { /* it lasts for this page only */ }
}

export function forgetProject(store: Store | null = tabStore()): void {
  try { store?.removeItem(REMEMBERED_PROJECT_KEY); } catch { /* nothing was stored */ }
}

/** What the address says about the project: a project it names, `unknown` while that is still loading, or `none`. */
export type RouteProject = { kind: 'named'; projectId: string } | { kind: 'unknown' } | { kind: 'none' };

/**
 * The project the sidebar shows. A page that names a project always wins, even when that project is not available: falling back would
 * show another project's menu beside it. Otherwise the last one opened here, then the last one the account opened, then the only one.
 */
export function sidebarProject<T extends Project>(route: RouteProject, projects: readonly T[], remembered: string | null, lastLocation: string | null): T | null {
  const find = (id: string | null) => (id ? projects.find((project) => project.id === id) ?? null : null);
  if (route.kind === 'named') return find(route.projectId);
  if (route.kind === 'unknown') return null;
  const open = projects.filter((project) => !project.isArchived);
  return find(remembered) ?? find(lastLocation) ?? (open.length === 1 ? open[0]! : null);
}
