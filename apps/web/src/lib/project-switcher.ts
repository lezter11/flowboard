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

export interface SidebarGroup<T> { key: 'yours' | 'shared' | 'archived'; title: string; rows: T[] }

/**
 * Up to six open projects for the sidebar. The current project comes first, in the first group, so the boards hanging
 * under it are never pushed out of view by the rest of the list. An archived current project gets its own group.
 */
export function sidebarProjects<T extends Item>(projects: readonly T[], currentId?: string): SidebarGroup<T>[] {
  const { yours, shared } = switcherGroups(projects);
  const ordered = [...yours, ...shared];
  const current = projects.find(item => item.id === currentId);
  const ids = new Set([current && !current.isArchived ? current.id : undefined, yours[0]?.id, shared[0]?.id].filter(Boolean));
  for (const item of ordered) {
    if (ids.size >= 6) break;
    ids.add(item.id);
  }
  const first = (rows: T[]) => rows.filter(item => ids.has(item.id)).sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId));
  const groups: SidebarGroup<T>[] = [{ key: 'yours', title: 'Yours', rows: first(yours) }, { key: 'shared', title: 'Shared with you', rows: first(shared) }];
  if (groups[1]!.rows.some(item => item.id === currentId)) groups.reverse();
  if (current?.isArchived) groups.unshift({ key: 'archived', title: 'Archived', rows: [current] });
  return groups.filter(group => group.rows.length);
}

/** Projects not shown among the sidebar's direct links (archived entries included). */
export function hiddenProjectsCount<T>(totalProjects: number, groups: readonly SidebarGroup<T>[]): number {
  const shown = groups.reduce((total, group) => total + group.rows.length, 0);
  return Math.max(0, totalProjects - shown);
}

const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('und', { granularity: 'grapheme' })
  : null;

function splitGraphemes(text: string): string[] {
  const normalized = text.normalize('NFC');
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(normalized), (part) => part.segment)
    : Array.from(normalized);
}

const ALNUM_GRAPHEME = /[\p{L}\p{N}]/u;
const NAME_TOKEN = /[\p{L}\p{N}]+/gu;
const FALLBACK_SUFFIXES = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function baseMarkOf(name: string): { base: string; first: string; graphemes: string[]; tokens: string[] } {
  const trimmed = name.trim().normalize('NFC');
  const all = splitGraphemes(trimmed).filter((g) => /\S/.test(g));
  const alnum = all.filter((g) => ALNUM_GRAPHEME.test(g));
  const source = alnum.length ? alnum : all;
  const first = (source[0] ?? 'P').toUpperCase();
  const second = (source[1] ?? '').toUpperCase();
  const base = source.length === 0 ? 'PR' : (first + second);
  const tokens = trimmed.match(NAME_TOKEN) ?? [];
  return { base, first, graphemes: all, tokens };
}

function firstDifferingGrapheme(item: string[], peers: string[][]): string | null {
  let maxLen = 0;
  for (const peer of peers) if (peer.length > maxLen) maxLen = peer.length;
  for (let i = 1; i < maxLen; i += 1) {
    const mine = item[i];
    if (!mine || !ALNUM_GRAPHEME.test(mine)) continue;
    const upper = mine.toUpperCase();
    if (peers.some((peer) => peer !== item && (peer[i]?.toUpperCase() ?? '') !== upper)) {
      return upper;
    }
  }
  return null;
}

function byIdCodeUnit<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Distinct short marks for the icon-only sidebar (for example A0, A1, A7 for Alpha 0, Alpha 1, Alpha 7).
 * Safe for duplicate names, non-Latin scripts and emoji surrogate pairs. Always deterministic by project id.
 */
export function projectMarks(projects: readonly Pick<SessionProjectSummary, 'id' | 'name'>[]): Map<string, string> {
  const infos = [...projects].sort(byIdCodeUnit).map((project) => ({
    id: project.id,
    name: project.name.trim().normalize('NFC'),
    ...baseMarkOf(project.name),
  }));

  const byBase = new Map<string, typeof infos>();
  for (const info of infos) {
    const list = byBase.get(info.base);
    if (list) list.push(info);
    else byBase.set(info.base, [info]);
  }

  const marks = new Map<string, string>();
  const used = new Set<string>();

  // Reserve unique base marks first so colliding groups never steal a standalone project's mark.
  for (const [base, group] of byBase) {
    if (group.length === 1) {
      marks.set(group[0]!.id, base);
      used.add(base);
    }
  }

  const assignUnique = (group: typeof infos, propose: (info: (typeof infos)[number]) => string | null) => {
    const counts = new Map<string, number>();
    const proposals = new Map<string, string>();
    for (const info of group) {
      if (marks.has(info.id)) continue;
      const candidate = propose(info);
      if (!candidate || used.has(candidate)) continue;
      proposals.set(info.id, candidate);
      counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
    }
    for (const info of group) {
      const candidate = proposals.get(info.id);
      if (candidate && counts.get(candidate) === 1 && !used.has(candidate)) {
        marks.set(info.id, candidate);
        used.add(candidate);
      }
    }
  };

  for (const [, group] of byBase) {
    if (group.length <= 1) continue;
    const exactNameCounts = new Map<string, number>();
    for (const info of group) exactNameCounts.set(info.name, (exactNameCounts.get(info.name) ?? 0) + 1);

    // 1. Prefer first grapheme + first grapheme of the last word/number (Alpha 0 -> A0, Alpha 7 -> A7).
    assignUnique(group, (info) => {
      if (info.tokens.length < 2) return null;
      const tail = splitGraphemes(info.tokens[info.tokens.length - 1]!)[0];
      return tail ? info.first + tail.toUpperCase() : null;
    });

    // 2. Prefer first grapheme + first differing grapheme across the collision group (東京計画 -> 東計, 東京設計 -> 東設).
    const allGraphemes = group.map((info) => info.graphemes);
    assignUnique(group, (info) => {
      const diff = firstDifferingGrapheme(info.graphemes, allGraphemes);
      return diff ? info.first + diff : null;
    });

    // 3. Prefer first grapheme + last alphanumeric grapheme (Alpha 10 -> A0, Alpha 11 -> A1).
    assignUnique(group, (info) => {
      for (let i = info.graphemes.length - 1; i >= 1; i -= 1) {
        const g = info.graphemes[i]!;
        if (ALNUM_GRAPHEME.test(g)) return info.first + g.toUpperCase();
      }
      return null;
    });

    // 4. Keep base mark only for a non-duplicate project if still free (Alpha alongside Alpha 1/2 -> AL).
    assignUnique(group, (info) => ((exactNameCounts.get(info.name) ?? 0) === 1 ? info.base : null));

    // 5. Guaranteed unique deterministic fallback (A1, A2, ..., A9, A0, AA..AZ, A10...).
    for (const info of group) {
      if (marks.has(info.id)) continue;
      let chosen: string | null = null;
      for (const ch of FALLBACK_SUFFIXES) {
        const candidate = info.first + ch;
        if (!used.has(candidate)) { chosen = candidate; break; }
      }
      if (!chosen) {
        let n = 10;
        while (used.has(info.first + String(n))) n += 1;
        chosen = info.first + String(n);
      }
      marks.set(info.id, chosen);
      used.add(chosen);
    }
  }

  return marks;
}
