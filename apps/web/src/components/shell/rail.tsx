'use client';

import { normalizeRole } from '@/lib/roles';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { m } from 'motion/react';
import Link from 'next/link';
import type { Notification } from '@flowboard/contracts';
import { usePathname, useSearchParams } from 'next/navigation';
import { useRouter } from '@/lib/guarded-router';
import { Icon } from '@/components/ui/icon';
import { Wordmark } from '@/components/ui/wordmark';
import { Avatar } from '@/components/ui/avatar';
import { NewBoardDialog } from '@/components/ui/new-board-dialog';
import { useProjectOverview } from '@/components/project/overview';
import { UserMenu } from './user-menu';
import { api } from '@/lib/api';
import { openSearch, requestNewCard } from '@/lib/app-events';
import { parseBoardsParam, readMemory } from '@/lib/board-selection';
import { useCursorFeed } from '@/lib/cursor-feed';
import { useActiveProject } from '@/lib/active-project';
import { projectTone } from '@/lib/portfolio';
import { isSingleKey } from '@/lib/shortcut-rules';
import { useSingleKeys } from '@/lib/shortcuts';
import { lastBoardKey, readLastBoard, newCardBoard, openTaskCount, progressSummary, sidebarAccess, sidebarBoards, allProjectsLabel, visiblePins, pinActionState, type ManageItem } from '@/lib/sidebar-items';
import { hiddenProjectsCount, sidebarProjects } from '@/lib/project-switcher';
import { usePinnedBoards } from '@/lib/pinned-boards';
import { PinIcon } from './pin-icon';
import { ProjectSwitcher } from './project-switcher';
import { useSession } from '@/lib/session';
import { usePollKeys } from '@/components/polling';
import { useShell } from './shell-context';
import { useRailGroups, useRailMini } from '@/lib/rail-state';

const MANAGE: Record<ManageItem, { label: string; icon: string }> = {
  people: { label: 'People', icon: 'users' }, import: { label: 'Import', icon: 'upload' },
  settings: { label: 'Settings', icon: 'settings' }, trash: { label: 'Trash', icon: 'trash' },
};
const query = (path: string, params: Record<string, string | null | undefined>) => {
  const text = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => !!entry[1])).toString();
  return text ? `${path}?${text}` : path;
};

/** One sidebar row. The highlight behind the current page is shared, so it slides from row to row. `tip` shows the name in icon-only mode or when it is cut off. */
function NavLink({ tour, tourEnabled = true, href, label, ariaLabel, tooltip, mark, active, showPill = true, inView, count, countLabel, onNavigate }: {
  tour?: string; tourEnabled?: boolean; href: string; label: string; ariaLabel?: string; tooltip?: string; mark: ReactNode; active?: boolean; showPill?: boolean; inView?: boolean; count?: number | null; countLabel?: string; onNavigate: () => void;
}) {
  return (
    <Link data-tour={tourEnabled ? tour : undefined} className="nav-item" data-in-view={inView || undefined} data-tooltip={tooltip ?? label} data-tip-side="right" data-tip-when="cut" href={href} onClick={onNavigate}
      aria-current={active ? 'page' : undefined} aria-label={ariaLabel ?? (count ? `${label}, ${count} ${countLabel}` : undefined)}>
      {active && showPill && <m.span className="nav-pill" layoutId="rail-pill" transition={{ type: 'spring', stiffness: 520, damping: 42, mass: 0.7 }} aria-hidden="true" />}
      {mark}
      <span className="nav-text">{label}</span>
      {count ? <span className="nav-count" aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
    </Link>
  );
}

function PanelIcon() {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M9.5 4.5v15" /></svg>;
}

/** "Cmd K" on Apple systems, "Ctrl K" elsewhere. Decided after mount so the first paint matches the server. */
function useSearchHint() {
  const [hint, setHint] = useState('');
  useEffect(() => { setHint(/mac|iphone|ipad/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K'); }, []);
  return hint;
}

export function Rail() {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const { state } = useSession();
  const shell = useShell();
  const { project, projects, projectId, boardId, board, boards, boardsLoaded } = useActiveProject();
  const session = state.status === 'ready' ? state.session : null;
  const actor = session?.actor ?? null;
  const [mini, toggleMini] = useRailMini();
  const groupsState = useRailGroups();
  const [groups, setGroup] = groupsState;
  // Keep a saved collapse on reload, but reveal a project entered via search, All projects or Back.
  const opening = pathname === '/project' && params.get('openBoard') === '1';
  const previousProject = useRef<{ id: string; opening: boolean } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    const previous = previousProject.current;
    previousProject.current = { id: projectId, opening };
    const entering = previous ? previous.id !== projectId : false;
    const key = 'project:' + projectId;
    if (entering || (opening && !previous?.opening)) projects.forEach(item => setGroup('project:' + item.id, 'project:' + item.id !== key));
  }, [projectId, projects, setGroup, opening]);
  const [dialogId, setDialogId] = useState<string>();
  const dialogProject = projects.find(item => item.id === dialogId);
  useEffect(() => {
    if (!actor || !projectId || !boardId || pathname !== '/board' || board?.board.projectId !== projectId || board.board.isArchived) return;
    try { localStorage.setItem(lastBoardKey(actor.id, projectId), boardId); } catch {}
  }, [actor, projectId, boardId, board, pathname]);
  const [newBoard, setNewBoard] = useState<'closed' | 'mounted' | 'open'>('closed');
  const compact = mini && !shell.overlay;
  const singleKeys = useSingleKeys();
  const searchHint = useSearchHint();
  const nav = useRef<HTMLElement>(null);

  const notificationKey = ['notifications', actor?.id];
  const unreadQuery = useCursorFeed<Notification>(notificationKey, (cursor, signal) => api.listNotifications({ cursor, signal }), !!session);
  usePollKeys([notificationKey], !!session);
  // Without a server total, only show a number when the whole list is loaded.
  const unread = unreadQuery.isSuccess && !unreadQuery.hasNextPage ? unreadQuery.items.filter((n) => !n.read).length : null;
  const overview = useProjectOverview(projectId ?? '', { enabled: !!projectId && !!session, refetchInterval: 60_000 });
  const counts = overview.isError ? undefined : overview.data;
  const myOpen = actor ? openTaskCount(counts?.assignees, actor.id) : null;
  const progress = progressSummary(counts?.cards, counts?.readableBoardCount ?? 0);

  const onBoard = pathname === '/board';
  const inView = useMemo(() => (onBoard ? [...new Set([...(boardId ? [boardId] : []), ...parseBoardsParam(params.get('boards'))])] : []), [onBoard, boardId, params]);
  const access = sidebarAccess(project, onBoard && inView.length < 2 && !!board?.board.isArchived);

  const merged = projectId ? inView.length > 1 || (typeof window !== 'undefined' && readMemory(projectId).length > 1) : false;
  const pinned = usePinnedBoards(actor?.id ?? '');
  const visiblePinnedBoards = visiblePins(pinned.pins, projects, boardsLoaded ? projectId : null, boards);
  const projectGroups = useMemo(() => sidebarProjects(projects, project?.id), [projects, project?.id]);
  const moreProjects = hiddenProjectsCount(projects.length, projectGroups);
  const allLabel = allProjectsLabel(moreProjects);
  const onAllProjects = pathname === '/projects';
  const last = session?.lastLocation;
  const cardBoard = (onBoard && boardId) || newCardBoard(boards, project?.defaultBoardId ?? null, last && last.projectId === projectId ? last.boardId : null);
  const canCreateCard = access.createCard && !!cardBoard;

  const close = () => { if (shell.overlay) shell.closeNav(false); };
  const newCard = () => {
    if (!canCreateCard) return;
    close();
    if (onBoard && requestNewCard()) return;
    router.push(query('/add-card', { board: cardBoard }));
  };
  const search = () => { if (shell.overlay) shell.closeNav(); requestAnimationFrame(openSearch); };

  const latest = useRef(newCard);
  latest.current = newCard;
  const listening = canCreateCard && singleKeys;
  useEffect(() => {
    if (!listening) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!isSingleKey(event, 'n', true) || document.querySelector('[role="dialog"], [role="alertdialog"], [popover]:popover-open')) return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [listening]);

  // As a drawer it is a dialog: focus moves in, so Escape and Tab work from the first key press.
  const closeButton = useRef<HTMLButtonElement>(null);
  const drawerOpen = shell.overlay && shell.navOpen;
  useEffect(() => { if (drawerOpen) closeButton.current?.focus({ preventScroll: true }); }, [drawerOpen]);

  // Keep the current row visible in a long list.
  useEffect(() => { nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }); }, [pathname, boardId, boardsLoaded, projectId]);

  const arrows = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a.nav-item, button.nav-item, .nav-group-head, .project-toggle, .nav-add, .nav-pin')).filter((el) => !el.matches(':disabled') && !el.closest('[inert], [hidden]') && el.getClientRects().length > 0);
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const trap = (event: KeyboardEvent<HTMLElement>) => {
    if (!shell.overlay || !shell.navOpen) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); shell.closeNav(); return; }
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a[href], button')).filter((el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0);
    const first = controls[0];
    const end = controls[controls.length - 1];
    if (!first || !end) return;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); end.focus(); }
    else if (!event.shiftKey && document.activeElement === end) { event.preventDefault(); first.focus(); }
  };

  const manageHref: Record<ManageItem, string> = {
    people: query('/people', { project: projectId }), import: query('/import', { project: projectId }),
    settings: query('/settings', { project: projectId, board: boardId }), trash: query('/trash', { project: projectId }),
  };
  const onManagePage = access.manage.some((item) => pathname === `/${item}`);
  const manageOpen = compact || (groups.manage === undefined ? onManagePage : !groups.manage);

  return (
    <aside
      className={`rail${shell.overlay ? ' glass' : ''}${shell.overlay && shell.navOpen ? ' is-open' : ''}`}
      id="rail"
      aria-label="Main navigation"
      aria-hidden={!shell.navVisible}
      inert={!shell.navVisible}
      role={shell.overlay && shell.navOpen ? 'dialog' : undefined}
      aria-modal={shell.overlay && shell.navOpen ? true : undefined}
      onKeyDown={trap}
    >
      <div className="rail-heading">
        <div className="brand"><Wordmark mark outline /></div>
        <button ref={closeButton} className="icon-btn" type="button" aria-label="Close navigation" hidden={!shell.overlay} onClick={() => shell.closeNav()}>
          <Icon name="x" />
        </button>
        <button className="rail-collapse" type="button" aria-label="Collapse sidebar to icons" aria-pressed={mini} data-tooltip={mini ? 'Expand sidebar' : 'Collapse sidebar'} data-tip-side="right" hidden={shell.overlay} onClick={toggleMini}>
          <PanelIcon />
        </button>
      </div>

      <div className="rail-start">
        {canCreateCard ? (
          <button data-tour="new-card" className="rail-new" type="button" onClick={newCard} aria-label="New card" aria-keyshortcuts={singleKeys ? 'n' : undefined} data-tooltip="New card" data-tip-side="right" data-tip-when="cut">
            <Icon name="plus" /><span className="nav-text">New card</span>{singleKeys && <kbd aria-hidden="true">N</kbd>}
          </button>
        ) : session && !projects.length ? (
          <Link className="rail-new" href="/projects?new=1" onClick={close} data-tooltip="New project" data-tip-side="right" data-tip-when="cut"><Icon name="plus" /><span className="nav-text">New project</span></Link>
        ) : null}
        <button data-tour="search" className="nav-item nav-search" type="button" onClick={search} aria-label="Search" aria-keyshortcuts="Meta+K Control+K" data-tooltip="Search" data-tip-side="right" data-tip-when="cut">
          <Icon name="search" /><span className="nav-text">Search</span><kbd aria-hidden="true">{searchHint}</kbd>
        </button>
      </div>

      <m.nav className="rail-nav" aria-label="Primary" ref={nav} layoutScroll onKeyDown={arrows}>
        <div className="nav-group">
          <NavLink href={query('/my-tasks', { project: project?.isArchived ? null : projectId })} mark={<Icon name="list" />} label="My tasks" active={pathname === '/my-tasks'} count={myOpen} countLabel={`open in ${project?.name}`} onNavigate={close} />
          <NavLink tour="inbox" href="/inbox" mark={<Icon name="inbox" />} label="Inbox" active={pathname === '/inbox'} count={unread} countLabel="unread" onNavigate={close} />
          <NavLink tour="activity" href={query('/activity', { project: projectId })} mark={<Icon name="activity" />} label="Activity" active={pathname === '/activity'} onNavigate={close} />
        </div>

        {pinned.ready && pinned.available && visiblePinnedBoards.length > 0 && (
          <section className="nav-group rail-pinned" aria-labelledby="railPinned">
            <div className="nav-section rail-pinned-heading">
              <h2 className="nav-label" id="railPinned">Pinned</h2>
            </div>
            <ul className="rail-pinned-list" aria-label="Pinned boards">
              {visiblePinnedBoards.map((item) => (
                <li key={item.boardId} className="rail-board-item">
                  <NavLink
                    href={query('/board', { id: item.boardId, boards: item.boardId })}
                    label={item.boardName}
                    ariaLabel={`${item.boardName} in ${item.projectName}`}
                    tooltip={`${item.boardName} (${item.projectName})`}
                    active={onBoard && !merged && item.boardId === boardId}
                    showPill={false}
                    onNavigate={close}
                    mark={<span className={`nav-dot tone-${projectTone(item.boardId)}`} aria-hidden="true"><b>{Array.from(item.boardName.trim())[0]?.toUpperCase()}</b></span>}
                  />
                  {!compact && (
                    <button
                      type="button"
                      className="nav-pin is-pinned"
                      aria-label={`Unpin ${item.boardName} in ${item.projectName}`}
                      data-tooltip="Unpin board"
                      data-tip-side="right"
                      disabled={pinned.busy}
                      onClick={() => pinned.unpin(item.boardId, item.boardName)}
                    >
                      <PinIcon filled className="icon-sm" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="nav-group rail-projects-shell" aria-labelledby="railProject">
          <div className="nav-section rail-list-heading rail-projects-heading">
            <h2 className="nav-label" id="railProject">Projects</h2>
            <div className="rail-heading-actions">
              <Link
                className="nav-add rail-all-projects"
                href="/projects"
                aria-current={onAllProjects ? 'page' : undefined}
                aria-label={allLabel}
                data-tooltip={moreProjects > 0 ? `All projects · ${moreProjects} more` : 'All projects'}
                data-tip-side="right"
                onClick={close}
              >
                <Icon name="folder" />
                <span className="rail-all-label">All</span>
                {moreProjects > 0 && <span className="rail-all-more" aria-hidden="true">+{moreProjects}</span>}
              </Link>
              {!!projects.length && <Link className="nav-add" href="/projects?new=1" aria-label="New project" data-tooltip="New project" data-tip-side="right" onClick={close}><Icon name="plus" /></Link>}
            </div>
          </div>
          <div className="rail-lists">
            <ProjectSwitcher projects={projects} groups={projectGroups} current={project} onNavigate={close} compact={compact}
              groupsState={groupsState} lastBoard={id => onBoard && id === projectId && board && !board.board.isArchived
                ? boardId : readLastBoard(actor?.id ?? '', id, last)}>
              {(row, list) => {
                const selected = row.id === projectId;
                const { shown } = sidebarBoards(list, selected ? inView : [], true);
                return (
                  <section className="rail-boards" aria-label={`${row.name} boards`}>
                    <div className="nav-section rail-list-heading">
                      <h4 className="nav-label">Boards</h4>
                      {sidebarAccess(row).createBoard && (
                        <button data-tour={selected ? 'create-board' : undefined} className="nav-add" type="button" aria-label="New board" data-tooltip="New board" data-tip-side="right" onClick={() => { close(); setDialogId(row.id); setNewBoard('open'); }}><Icon name="plus" /></button>
                      )}
                    </div>
                    <ul className="nav-branch" aria-label={`${row.name}: overview and boards`}>
                      <li><NavLink tour="overview" tourEnabled={selected} href={query('/project', { id: row.id })} mark={<Icon name="grid" />} label="Overview" active={selected && pathname === '/project'} onNavigate={close} /></li>
                      {shown.map((item) => {
                        const isItemPinned = pinned.isPinned(item.id);
                        const pinState = pinActionState({
                          available: pinned.available,
                          pinned: isItemPinned,
                          count: pinned.pins.length,
                          isArchived: item.isArchived,
                        });
                        return (
                          <li key={item.id} className="rail-board-item">
                            <NavLink tour="boards" tourEnabled={selected && item === shown[0]} href={query('/board', { id: item.id, boards: selected && merged ? item.id : null })} label={item.name} active={selected && onBoard && item.id === boardId} inView={selected && item.id !== boardId && inView.includes(item.id)} onNavigate={close}
                              mark={<span className={`nav-dot tone-${projectTone(item.id)}`} aria-hidden="true"><b>{Array.from(item.name.trim())[0]?.toUpperCase()}</b></span>} />
                            {!compact && pinned.ready && pinState.visible && (
                              <button
                                type="button"
                                className={`nav-pin${isItemPinned ? ' is-pinned' : ''}`}
                                aria-label={isItemPinned ? `Unpin ${item.name}` : `Pin ${item.name}`}
                                aria-description={pinState.hint}
                                data-tooltip={pinState.hint ? `${pinState.label} · ${pinState.hint}` : pinState.label}
                                data-tip-side="right"
                                disabled={pinState.disabled || pinned.busy}
                                onClick={() => {
                                  if (isItemPinned) pinned.unpin(item.id, item.name);
                                  else pinned.pin({ boardId: item.id, boardName: item.name });
                                }}
                              >
                                <PinIcon filled={isItemPinned} className="icon-sm" />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              }}
            </ProjectSwitcher>
          </div>
        </section>

        {access.manage.length > 0 && (
          <section className={`nav-group nav-manage${manageOpen ? '' : ' is-closed'}`} aria-label="Manage">
            <button className="nav-group-head" type="button" aria-expanded={manageOpen} aria-controls="navgroup-manage" onClick={() => setGroup('manage', manageOpen)}>
              <span className="nav-label">Manage</span><Icon name="chevron-down" className="nav-chevron" />
            </button>
            <div className="nav-fold" id="navgroup-manage" inert={!manageOpen}>
              <div>
                {access.manage.map((item) => <NavLink tour={item} key={item} href={manageHref[item]} mark={<Icon name={MANAGE[item].icon} />} label={MANAGE[item].label} active={pathname === `/${item}`} onNavigate={close} />)}
              </div>
            </div>
          </section>
        )}
      </m.nav>

      {project && progress && (
        <Link className="rail-progress" href={query('/project', { id: project.id })} onClick={close} aria-label={`${project.name}: ${progress.done} of ${progress.total} cards done${progress.overdue ? `, ${progress.overdue} overdue` : ''}. Open overview`}>
          <span className="rail-progress-text"><strong>{progress.done} of {progress.total}</strong> done{progress.overdue > 0 && <em>{progress.overdue} overdue</em>}</span>
          <span className="rail-progress-bar" aria-hidden="true"><i style={{ '--done': progress.percent / 100 } as CSSProperties} /></span>
        </Link>
      )}

      {actor && (
        <div className="rail-user-wrap">
          <UserMenu className="rail-user" label={`Account menu for ${actor.displayName}`} settingsProject={projectId}>
            <Avatar id={actor.id} name={actor.displayName} avatarUrl={actor.avatarUrl} />
            <span className="rail-user-copy"><strong>{actor.displayName}</strong><span>{actor.email}</span></span>
            <Icon name="chevron-up" className="icon-sm" />
          </UserMenu>
        </div>
      )}
      {newBoard !== 'closed' && dialogProject && sidebarAccess(dialogProject).createBoard && <NewBoardDialog key={dialogProject.id} projectId={dialogProject.id} projectName={dialogProject.name} role={normalizeRole(dialogProject.role)} open={newBoard === 'open'} onClose={() => setNewBoard('mounted')} />}
    </aside>
  );
}
