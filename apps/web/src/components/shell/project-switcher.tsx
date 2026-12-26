import Link from 'next/link';
import type { SessionProjectSummary } from '@flowboard/contracts';
import { Icon } from '@/components/ui/icon';
import { sidebarProjects } from '@/lib/project-switcher';

export function ProjectSwitcher({ projects, current, onNavigate }: {
  projects: SessionProjectSummary[];
  current: SessionProjectSummary | null;
  onNavigate: () => void;
}) {
  const { yours, shared } = sidebarProjects(projects, current?.id);

  return (
    <>
      {([['Yours', yours], ['Shared with you', shared]] as const).map(([title, rows]) => {
        if (!rows.length) return null;
        return <div key={title} className="rail-projects">
          <h3 className="nav-label">{title}</h3>
          {rows.map(item => (
            <Link key={item.id} className="nav-item" aria-current={current?.id === item.id ? 'true' : undefined}
              href={`/project?id=${encodeURIComponent(item.id)}`} onClick={onNavigate}
              data-tooltip={item.name} data-tip-side="right" title={item.name}>
              <span className="workspace-avatar" aria-hidden="true">{item.name.slice(0, 2).toUpperCase()}</span>
              <span className="nav-text">{item.name}</span>
              {current?.id === item.id && <Icon name="check" />}
            </Link>
          ))}
        </div>;
      })}
      {!yours.length && !shared.length && <p className="nav-text">Open All projects to find or create a project.</p>}
      <Link className="nav-item" href="/projects" onClick={onNavigate} data-tooltip="All projects" data-tip-side="right" data-tip-when="cut">
        <Icon name="folder" /><span className="nav-text">All projects</span>
      </Link>
    </>
  );
}
