import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Board } from '@flowboard/contracts';
import { useRouter } from '@/lib/guarded-router';
import { api } from '@/lib/api';
import { readPortfolioBoards } from '@/lib/portfolio-state';
import { lastBoardKey, projectDestination, projectExpanded } from '@/lib/sidebar-items';
import type { useRailGroups } from '@/lib/rail-state';
import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { SessionProjectSummary } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { sidebarProjects } from '@/lib/project-switcher';

type Props = {
  projects: SessionProjectSummary[];
  current: SessionProjectSummary | null;
  onNavigate: () => void;
  compact: boolean;
  actorId: string;
  groupsState: ReturnType<typeof useRailGroups>;
  lastBoard: (id: string) => string | null;
  children: (project: SessionProjectSummary, boards: Board[]) => ReactNode;
};

function ProjectRow({ item, current, compact, groupsState, actorId, lastBoard, onNavigate, children }: Omit<Props, 'projects'> & { item: SessionProjectSummary }) {
  const id = useId();
  const client = useQueryClient();
  const router = useRouter();
  const selected = current?.id === item.id;
  const key = 'project:' + item.id;
  const [groups, setGroup] = groupsState;
  const open = projectExpanded(groups[key], selected, compact);
  const options = {
    queryKey: ['boards', item.id],
    queryFn: () => readPortfolioBoards(client, item.id, () => api.listProjectBoards(item.id)),
    retry: false,
  };
  const list = useQuery({ ...options, enabled: open && !selected });
  const destination = (boards: Board[]) => {
    let last = lastBoard(item.id);
    try { last = localStorage.getItem(lastBoardKey(actorId, item.id)) || last; } catch {}
    return projectDestination(item.id, boards, last, item.defaultBoardId ?? null);
  };
  const fallback = '/project?id=' + encodeURIComponent(item.id);

  return <li>
    <div className="project-row">
      <Link className="nav-item" aria-current={selected ? 'true' : undefined}
        href={compact || list.isError ? fallback : destination(list.data ?? [])} prefetch={false}
        onNavigate={event => {
          onNavigate();
          if (compact) return;
          setGroup(key, false);
          if (list.data && !list.isError && !list.isStale) return;
          event.preventDefault();
          void client.fetchQuery(options).then(boards => router.push(destination(boards)), () => router.push(fallback));
        }}
        data-tooltip={item.name} data-tip-side="right" data-tip-when="cut">
        <span className="workspace-avatar" aria-hidden="true">{item.name.slice(0, 2).toUpperCase()}</span>
        <span className="nav-text">{item.name}</span>
      </Link>
      {!compact && <button type="button" className="project-toggle" data-current-project={selected || undefined} aria-expanded={open} aria-controls={id}
        aria-label={`${open ? 'Hide' : 'Show'} boards in ${item.name}`} onClick={() => setGroup(key, open)}>
        <Icon name="chevron-down" className="nav-chevron" />
      </button>}
    </div>
    <div id={id} hidden={!open}>
      {open && children(item, list.isError ? [] : list.data ?? [])}
      {open && list.isPending && <small className="project-hint">Loading boards…</small>}
      {open && list.isError && <small className="project-hint">Couldn’t load boards.</small>}
    </div>
  </li>;
}

export function ProjectSwitcher(props: Props) {
  const { projects, current, onNavigate } = props;
  const id = useId();
  const groups = sidebarProjects(projects, current?.id);
  const onAll = usePathname() === '/projects';
  const more = projects.length - groups.reduce((total, group) => total + group.rows.length, 0);

  return (
    <>
      {groups.map(group => (
        <section aria-labelledby={id + group.key} key={group.key} className="rail-projects">
          <h3 id={id + group.key} className="nav-label">{group.title}</h3>
          <ul>{group.rows.map(item => (
            <ProjectRow key={item.id} item={item} {...props} />
          ))}</ul>
        </section>
      ))}
      {!groups.length && <p className="project-hint">Open All projects to find or create a project.</p>}
      <Link className="nav-item" href="/projects" aria-current={onAll ? 'page' : undefined} onClick={onNavigate} data-tooltip="All projects" data-tip-side="right" data-tip-when="cut">
        <Icon name="folder" /><span className="nav-text">All projects{more > 0 && <small className="nav-more"> · {more} more</small>}</span>
      </Link>
    </>
  );
}
