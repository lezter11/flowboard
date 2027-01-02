'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon } from '@/components/ui/icon';
import { Avatar } from '@/components/ui/avatar';
import { useActiveProject } from '@/lib/active-project';
import { formatPersonName } from '@/lib/person-name';
import { ROLE_META, normalizeRole } from '@/lib/roles';
import { useShell } from './shell-context';

const ROLE_ICON = { owner: 'shield', manager: 'shield', member: 'user-check', viewer: 'eye' } as const;

const OWN_PAGES: Record<string, string> = { '/my-tasks': 'My work', '/inbox': 'Inbox', '/settings': 'Settings', '/activity': 'Activity' };

export function Topbar() {
  const pathname = usePathname();
  const shell = useShell();
  const { routeProject: project, board } = useActiveProject();
  const role = project ? normalizeRole(project.role) : null;
  const team = (board?.people ?? []).filter((p) => p.activeInProject).slice(0, 3);
  const isBoard = pathname === '/board';

  const crumbs: Array<{ label: string; href?: string }> = [{ label: 'Projects', href: '/projects' }];
  const ownPage = OWN_PAGES[pathname];
  if (pathname === '/projects') crumbs.length = 1;
  // These pages cover everything a person can open, so "Projects" above them would name the wrong place.
  else if (ownPage && !project) crumbs.splice(0, 1, { label: ownPage });
  else if (project) crumbs.push({ label: project.name, href: pathname === '/project' ? undefined : `/project?id=${encodeURIComponent(project.id)}` });

  return (
    <header className="topbar glass" id="topbar">
      {!isBoard && (
        <button
          className="icon-btn menu-btn"
          data-tour="navigation"
          ref={shell.menuRef}
          type="button"
          aria-label={shell.navVisible ? 'Hide navigation' : 'Show navigation'}
          aria-controls="rail"
          aria-expanded={shell.navVisible}
          onClick={shell.toggleNav}
        >
          <Icon name="menu" className="icon-lg" />
        </button>
      )}
      <nav className="crumbs" aria-label="Breadcrumb">
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            <span key={`${crumb.label}-${index}`} style={{ display: 'contents' }}>
              {crumb.href && (!last || (pathname !== '/projects' && !project)) ? <Link href={crumb.href}>{crumb.label}</Link> : <span className={last ? 'current' : undefined}>{crumb.label}</span>}
              {last ? null : <span className="sep">/</span>}
            </span>
          );
        })}
      </nav>
      <div className="topbar-spacer" />
      {team.length > 1 && (
        <div className="presence" aria-label="Project team">
          <span className="presence-label">Team</span>
          {team.map((person) => <Avatar key={person.id} id={person.id} name={formatPersonName(person)} avatarUrl={person.avatarUrl} />)}
        </div>
      )}
      {project && role && <span className="role-badge" data-role={role} role="group" tabIndex={0} aria-label={`Your role in this project: ${ROLE_META[role].label}. ${ROLE_META[role].description}.`} data-tip={`Your role in this project: ${ROLE_META[role].description}`}>
        <Icon name={ROLE_ICON[role]} />
        <span>{ROLE_META[role].label}</span>
      </span>}
      <button className="icon-btn" id="themeToggle" type="button" aria-label={shell.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} aria-pressed={shell.theme === 'dark'} onClick={shell.toggleTheme}>
        <Icon name="sun" className="theme-icon-light" />
        <Icon name="moon" className="theme-icon-dark" />
      </button>
    </header>
  );
}
