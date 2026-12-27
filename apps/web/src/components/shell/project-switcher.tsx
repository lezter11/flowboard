import type { Board, SessionProjectSummary } from '@flowboard/contracts';
import { usePollKeys } from '@/components/polling';
import { useProjectBoards } from '@/lib/portfolio';
import { projectDestination, projectExpanded } from '@/lib/sidebar-items';
import type { useRailGroups } from '@/lib/rail-state';
import { useId, useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/icon';
import { projectMarks, sidebarProjects, type SidebarGroup } from '@/lib/project-switcher';

type Props = {
  projects: SessionProjectSummary[];
  groups?: SidebarGroup<SessionProjectSummary>[];
  current: SessionProjectSummary | null;
  onNavigate: () => void;
  compact: boolean;
  groupsState: ReturnType<typeof useRailGroups>;
  lastBoard: (id: string) => string | null;
  children: (project: SessionProjectSummary, boards: Board[]) => ReactNode;
};

function ProjectRow({ item, mark, current, compact, groupsState, lastBoard, onNavigate, children, openOnly }: Omit<Props, 'projects' | 'groups'> & { item: SessionProjectSummary; mark: string; openOnly: (id: string) => void }) {
  const id = useId();
  const selected = current?.id === item.id;
  const key = 'project:' + item.id;
  const [groups, setGroup] = groupsState;
  const open = projectExpanded(groups[key], selected, compact);
  const list = useProjectBoards(open || selected ? item.id : null);
  usePollKeys([['boards', item.id]], open && !selected);
  const boards = list.isSuccess ? list.data : [];
  const unavailable = list.isError || list.isPaused;
  const known = compact || unavailable ? [] : list.isPending || list.isStale ? null : boards;
  const hint = unavailable ? 'Couldn’t load boards.' : list.isPending ? 'Loading boards…'
    : !boards.some(board => !board.isArchived) ? 'No open boards available to you.' : '';

  return <li>
    <div className="project-row">
      <Link className="nav-item" aria-current={selected ? 'true' : undefined}
        href={projectDestination(item.id, known, lastBoard(item.id), item.defaultBoardId ?? null)} prefetch={false}
        onNavigate={() => {
          onNavigate();
          if (!compact) openOnly(item.id);
        }}
        data-tooltip={item.name} data-tip-side="right" data-tip-when="cut">
        <span className={`workspace-avatar${mark.length > 2 ? ' is-wide' : ''}`} aria-hidden="true">{mark}</span>
        <span className="nav-text">{item.name}</span>
      </Link>
      {!compact && <button type="button" className="project-toggle" data-current-project={selected || undefined} aria-expanded={open} aria-controls={id}
        aria-label={`${open ? 'Hide' : 'Show'} boards in ${item.name}`} onClick={() => open ? setGroup(key, true) : openOnly(item.id)}>
        <Icon name="chevron-down" className="nav-chevron" />
      </button>}
    </div>
    <div id={id} hidden={!open}>
      {open && children(item, boards)}
      <div role="status">{open && hint && <p className="project-hint"><span className="sr-only">{item.name}. </span>{hint}</p>}</div>
    </div>
  </li>;
}

export function ProjectSwitcher(props: Props) {
  const { projects, current } = props;
  const id = useId();
  const groups = useMemo(() => props.groups ?? sidebarProjects(projects, current?.id), [props.groups, projects, current?.id]);
  const marks = useMemo(() => projectMarks(projects), [projects]);
  const [, setGroup] = props.groupsState;
  const openOnly = (open: string) => projects.forEach(project => setGroup('project:' + project.id, project.id !== open));

  return (
    <>
      {groups.map(group => (
        <section aria-labelledby={id + group.key} key={group.key} className="rail-projects">
          <h3 id={id + group.key} className="nav-label">{group.title}</h3>
          <ul>{group.rows.map(item => (
            <ProjectRow key={item.id} item={item} mark={marks.get(item.id) ?? item.name.slice(0, 2).toUpperCase()} openOnly={openOnly} {...props} />
          ))}</ul>
        </section>
      ))}
      {!groups.length && <p className="project-hint">Open All projects to find or create a project.</p>}
    </>
  );
}
