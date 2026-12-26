import type { SessionProjectSummary } from '@flowboard/contracts';
import { normalizeRole, ROLE_META } from './roles.ts';
import { splitProjects } from './project-groups.ts';

type Item = Pick<SessionProjectSummary, 'id' | 'name' | 'role' | 'isArchived'> & { isOwned?: boolean };

/** Open projects only (archived ones live on the Projects page), each group sorted by name. */
export function switcherGroups<T extends Item>(projects: readonly T[]): { yours: T[]; shared: T[] } {
  const open = projects.filter((p) => !p.isArchived);
  const { yours, shared } = splitProjects(open);
  const byName = (a: T, b: T) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  return { yours: [...yours].sort(byName), shared: [...shared].sort(byName) };
}

export interface SwitcherLabel { title: string; subtitle: string; mark: string }

/** What the rail header shows: the current project and the role in it, or "Projects" and a count off-project. Never a workspace name. */
export function switcherLabel(current: Item | null, projects: readonly Item[]): SwitcherLabel {
  if (current) return { title: current.name, subtitle: ROLE_META[normalizeRole(current.role)].label, mark: current.name.slice(0, 2).toUpperCase() };
  const open = projects.filter((p) => !p.isArchived).length;
  return { title: 'Projects', subtitle: `${open} ${open === 1 ? 'project' : 'projects'}`, mark: 'PR' };
}

/** Reserve a place for each group and the current project before filling the six rows. */
export function sidebarProjects<T extends Item>(projects: readonly T[], currentId?: string) {
  const { yours, shared } = switcherGroups(projects);
  const ordered = [...yours, ...shared];
  const ids = new Set([ordered.find(item => item.id === currentId)?.id, yours[0]?.id, shared[0]?.id].filter(Boolean));
  for (const item of ordered) {
    if (ids.size >= 6) break;
    ids.add(item.id);
  }
  return { yours: yours.filter(item => ids.has(item.id)), shared: shared.filter(item => ids.has(item.id)) };
}
