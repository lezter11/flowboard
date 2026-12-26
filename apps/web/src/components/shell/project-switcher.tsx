import { useId } from 'react';
import Link from 'next/link';
import type { SessionProjectSummary } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { sidebarProjects } from '@/lib/project-switcher';

export function ProjectSwitcher({ projects, current, onNavigate }: {
  projects: SessionProjectSummary[];
  current: SessionProjectSummary | null;
  onNavigate: () => void;
}) {
  const id = useId();
  const { yours, shared } = sidebarProjects(projects, current?.id);

  return (
    <>
      {([['Yours', yours], ['Shared with you', shared]] as const).map(([title, rows]) => {
        if (!rows.length) return null;
        const heading = id + (title === 'Yours' ? '-owned' : '-shared');
        return <section aria-labelledby={heading} key={title} className="rail-projects">
          <h3 id={heading} className="nav-label">{title}</h3>
          <ul>{rows.map(item => (
            <li key={item.id}>
            <Link className="nav-item" aria-current={current?.id === item.id ? 'true' : undefined}
              href={`/project?id=${encodeURIComponent(item.id)}`} onClick={onNavigate}
              data-tooltip={item.name} data-tip-side="right" data-tip-when="cut">
              <span className="workspace-avatar" aria-hidden="true">{item.name.slice(0, 2).toUpperCase()}</span>
              <span className="nav-text">{item.name}</span>
              {current?.id === item.id && <Icon name="check" />}
            </Link></li>
          ))}</ul>
        </section>;
      })}
      {!yours.length && !shared.length && <p className="project-hint">Open All projects to find or create a project.</p>}
      <Link className="nav-item" href="/projects" onClick={onNavigate} data-tooltip="All projects" data-tip-side="right" data-tip-when="cut">
        <Icon name="folder" /><span className="nav-text">All projects</span>
      </Link>
    </>
  );
}
