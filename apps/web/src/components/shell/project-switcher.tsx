import { useId, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { SessionProjectSummary } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { sidebarProjects } from '@/lib/project-switcher';

export function ProjectSwitcher({ projects, current, onNavigate, children }: {
  projects: SessionProjectSummary[];
  current: SessionProjectSummary | null;
  onNavigate: () => void;
  /** The current project's overview and boards, shown under its row. */
  children?: ReactNode;
}) {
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
            <li key={item.id}>
              <Link className="nav-item" aria-current={current?.id === item.id ? 'true' : undefined}
                href={`/project?id=${encodeURIComponent(item.id)}`} onClick={onNavigate}
                data-tooltip={item.name} data-tip-side="right" data-tip-when="cut">
                <span className="workspace-avatar" aria-hidden="true">{item.name.slice(0, 2).toUpperCase()}</span>
                <span className="nav-text">{item.name}</span>
                {current?.id === item.id && <Icon name="check" />}
              </Link>
              {current?.id === item.id && children}
            </li>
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
