'use client';

import '../desktop-pages.css';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorNote } from '@/components/ui/error-note';
import { SelectMenu } from '@/components/ui/select-menu';
import { grantPeople } from '@/lib/group-actions';
import { withRole } from '@/lib/instant-updates';
import { LoadingRows } from '@/components/ui/loading-rows';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useProjectBoards } from '@/lib/portfolio';
import { MenuButton } from '@/components/ui/action-menu';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '@/lib/guarded-router';
import { canViewPeopleDirectory, directoryRows, memberControls } from '@/lib/member-controls';
import { ApiError } from '@/lib/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { can, normalizeRole, ROLE_META } from '@/lib/roles';
import { useSession } from '@/lib/session';
import { useActiveProject } from '@/lib/active-project';
import { usePollKeys } from '@/components/polling';
import { Icon } from '@/components/ui/icon';
import { Avatar } from '@/components/ui/avatar';
import { InviteDialog } from '@/components/ui/invite-dialog';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { useToast } from '@/components/ui/toasts';

type BoardAccess = Awaited<ReturnType<typeof api.getBoardAccess>>['data'];
type ProjectMembers = Awaited<ReturnType<typeof api.listProjectMembers>>['data'];
function PeopleScreen() {
  const { state } = useSession();
  const params = useSearchParams(); const router = useRouter();
  const allProjects = state.status === 'ready' ? state.session.accessibleProjects : [];
  const projects = useMemo(() => allProjects.filter((project) => canViewPeopleDirectory(project.role)), [allProjects]);
  const [projectId, setProjectId] = useState('');
  const selectedId = params.get('project') ?? projectId;
  const { projectId: sidebarId } = useActiveProject();
  const project = selectedId ? allProjects.find((project) => project.id === selectedId) : projects.find((project) => project.id === sidebarId) ?? projects[0];
  const directoryAllowed = state.status === 'ready' && canViewPeopleDirectory(project?.role);
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const actorId = state.status === 'ready' ? state.session.actor.id : '';
  const toast = useToast();
  const queryClient = useQueryClient();
  const [manageOpen, setManageOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [accessBoardId, setAccessBoardId] = useState('');
  const [accessError, setAccessError] = useState('');
  const boards = useProjectBoards(directoryAllowed ? project?.id ?? null : null);
  const boardList = (boards.data ?? []).filter((b) => !b.isArchived);
  const accessBoard = boardList.find((b) => b.id === accessBoardId) ?? boardList[0];
  usePollKeys([['board-access', accessBoard?.id]], accessOpen && !!accessBoard && directoryAllowed && project?.role === 'owner');
  usePollKeys([['boards', project?.id], ['project', project?.id]], directoryAllowed);
  const access = useQuery({ queryKey: ['board-access', accessBoard?.id], queryFn: async () => (await api.getBoardAccess(accessBoard!.id)).data, enabled: accessOpen && !!accessBoard && directoryAllowed && project?.role === 'owner' });
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const [accessQuery, setAccessQuery] = useState('');
  const grantedIds = useMemo(() => new Set(access.data?.grants.map(g => g.userId)), [access.data]);
  const accessContext = JSON.stringify([actorId, project?.id, accessBoard?.id, accessOpen, directoryAllowed, project?.role]);
  useEffect(() => { setChanges({}); setAccessError(''); setAccessQuery(''); }, [accessContext]);
  const currentContext = useRef(accessContext);
  useEffect(() => { currentContext.current = accessContext; return () => {currentContext.current = '';}; }, [accessContext]);
  const setGrant = useMutation({
    mutationFn: async () => {
      const board = accessBoard!.id;
      // Review the current list before applying the next group after a rate limit.
      const totalSelected = Object.keys(changes).length;
      const pending = Object.keys(changes).slice(0, 100);
      let savedCount = 0;
      setAccessError('');
      try {
        await grantPeople(pending, access.data!.accessRevision,
          (uid, revision) => {
            if (currentContext.current !== accessContext) throw new Error('Board changed');
            return api.setBoardGrant(board, uid, changes[uid]!, revision);
          },
          uid => {
            savedCount += 1;
            setChanges(previous => {
              if (currentContext.current !== accessContext) return previous;
              const next = {...previous};
              delete next[uid];
              return next;
            });
          });
      } catch (error) {
        if (currentContext.current === accessContext) {
          setAccessError(`${savedCount} of ${pending.length} saved. ${describeError(error)}`);
        }
        throw error;
      }
      if (currentContext.current === accessContext) {
        toast(totalSelected > pending.length ? `${savedCount} of ${totalSelected} saved. Review the rest before continuing.` : `${savedCount} of ${totalSelected} saved`, { icon: 'check' });
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['board-access'] }),
  });
  const isOwnerOfProject = project?.role === 'owner';
  const [manageError, setManageError] = useState('');
  const refreshMembers = () => void queryClient.invalidateQueries({ queryKey: ['members', project?.id] });
  const changeRole = useMutation({
    mutationFn: (v: { userId: string; role: 'manager' | 'member' | 'viewer'; version: number }) => api.updateProjectMember(project!.id, v.userId, { role: v.role, status: 'active', expectedVersion: v.version }),
    onMutate: async (v) => {
      const key = ['members', project!.id];
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<ProjectMembers>(key);
      queryClient.setQueryData<ProjectMembers>(key, (now) => withRole(now, v.userId, v.role));
      return { key, before };
    },
    onSuccess: () => { setManageError(''); toast('Role updated', { icon: 'check' }); },
    onError: (e, _v, undo) => { setManageError(describeError(e)); if (undo) queryClient.setQueryData(undo.key, undo.before); },
    onSettled: (_data, _error, _v, undo) => queryClient.invalidateQueries({ queryKey: undo?.key ?? ['members'] }),
  });
  const removeMember = useMutation({
    mutationFn: (userId: string) => api.removeProjectMember(project!.id, userId),
    onSuccess: () => { setManageError(''); toast('Member removed', { icon: 'check' }); refreshMembers(); },
    onError: (e) => { setManageError(describeError(e)); refreshMembers(); },
  });

  const directory = useQuery({
    queryKey: ['members', project?.id],
    queryFn: async () => (await api.listProjectMembers(project!.id)).data,
    enabled: directoryAllowed,
  });
  usePollKeys([['members', project?.id]], directoryAllowed);
  useEffect(() => { if (!directoryAllowed && project?.id) queryClient.removeQueries({ queryKey: ['members', project.id] }); }, [directoryAllowed, project?.id, queryClient]);
  const list = directoryRows(project?.role, directory.data, directory.isError || !directoryAllowed).filter((member) => member.status === 'active');
  const nameOf = (m: (typeof list)[number]) => m.displayName ?? m.name;
  const members = list.filter(m => m.role !== 'owner');
  const matchingMembers = members.filter(m => (nameOf(m) + ' ' + m.email).toLowerCase().includes(accessQuery.trim().toLowerCase()));
  const needle = q.trim().toLowerCase();
  const filtered = list.filter((m) => (!role || m.role === role) && (!needle || nameOf(m).toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle)));
  const count = (r: string) => list.filter((m) => m.role === r).length;
  const waiting = !!project && directory.isPending;
  const active = !!(q || role);

  if (state.status === 'ready' && (!directoryAllowed || (directory.error instanceof ApiError && [401, 403, 404].includes(directory.error.status)))) {
    return (
      <div id="peopleUnavailable" className="people-unavailable">
        <span className="empty-symbol"><Icon name="lock" /></span>
        <h2>People unavailable</h2>
        <p>Only the project Owner and Managers can see everyone in the project. You can still assign and mention people on boards you can edit.</p>
        <Link className="btn" href="/projects">Browse projects</Link>
      </div>
    );
  }

  return (
    <>
      <header className="people-heading">
        <div><h1>People</h1><p className="people-sub">{project?.name ?? 'Loading project members…'}</p></div>
        <div className="people-actions">
          {isOwnerOfProject && boardList.length > 0 && <button className="btn" type="button" onClick={() => { setAccessError(''); setAccessOpen(true); }}><Icon name="lock" />Board access</button>}
          {project && !project.isArchived && <button className="btn primary" type="button" onClick={() => setInviteOpen(true)}><Icon name="user-plus" />Invite people</button>}
          <MenuButton className="btn" label="More actions" items={[
            { kind: 'button', icon: 'users', label: 'Manage members', onSelect: () => { setManageError(''); setManageOpen(true); } },
            ...(project ? [{ kind: 'link' as const, icon: 'folder', label: 'Project overview', href: `/project?id=${encodeURIComponent(project.id)}` }] : []),
          ]}>More <Icon name="chevron-down" /></MenuButton>
        </div>
      </header>
      <div id="peopleContent">
        <section className="people-overview" aria-label="Project team overview">
          <span className="overview-symbol"><Icon name="users" /></span>
          <div className="overview-copy"><strong>{waiting ? '—' : list.length}</strong><span>project members</span></div>
          <div className="overview-separator" aria-hidden="true" />
          <div className="overview-metric managers"><span className="metric-dot" aria-hidden="true" /><span><strong>{waiting ? '—' : count('manager')}</strong> {count('manager') === 1 ? 'manager' : 'managers'}</span></div>
          <div className="overview-metric members"><span className="metric-dot" aria-hidden="true" /><span><strong>{waiting ? '—' : count('member')}</strong> {count('member') === 1 ? 'member' : 'members'}</span></div>
          <div className="overview-metric viewers"><span className="metric-dot" aria-hidden="true" /><span><strong>{waiting ? '—' : count('viewer')}</strong> {count('viewer') === 1 ? 'viewer' : 'viewers'}</span></div>
        </section>
        <section className="people-directory" aria-labelledby="teamTitle">
          <div className="directory-head"><div><h2 id="teamTitle">Project team</h2><p>Board access is managed separately.</p></div><span className="directory-count">{waiting ? '—' : filtered.length} {filtered.length === 1 ? 'person' : 'people'}</span></div>
          <div className="directory-toolbar">
            <label className="people-search" htmlFor="peopleSearch"><Icon name="search" /><span className="sr-only">Search people</span><input className="control" id="peopleSearch" type="search" placeholder="Search people" autoComplete="off" value={q} onChange={(event) => setQ(event.target.value)} /></label>
            <label className="people-filter"><span className="sr-only">Project</span>
              <SelectMenu variant="toolbar" id="peopleProject" label="Select project" value={project?.id ?? ''} onChange={value => { setProjectId(value); router.replace(`/people?project=${encodeURIComponent(value)}`); setQ(''); setRole(''); }} options={projects.map((p) => ({ value: p.id, label: p.name }))} />
            </label>
            <label className="people-filter"><span className="sr-only">Role</span>
              <SelectMenu variant="toolbar" id="peopleRole" label="Filter by role" value={role} onChange={value => setRole(value)} options={[{ value: "", label: 'All roles' }, { value: "owner", label: 'Owner' }, { value: "manager", label: 'Manager' }, { value: "member", label: 'Member' }, { value: "viewer", label: 'Viewer' }]} />
            </label>
            <button className="btn ghost clear-people" type="button" hidden={!active} onClick={() => { setQ(''); setRole(''); }}>Clear filters</button>
          </div>
          <div className="directory-results"><span aria-live="polite">{active ? `${filtered.length} matching ${filtered.length === 1 ? 'person' : 'people'}` : 'All project members'}</span><span>Role</span></div>
          <div id="teamList">
            {directory.isPending && project && <LoadingRows label="Loading people…" />}
            {directory.isError && <div className="people-empty" role="alert"><strong>{describeError(directory.error)}</strong></div>}
            {directory.isSuccess && filtered.length === 0 && (
              <div className="people-empty"><Icon name="users" /><strong>{active ? 'No matching people' : 'No members yet'}</strong><span>{active ? 'Try a different search or role.' : 'Members will appear here.'}</span>{active && <button className="btn" type="button" onClick={() => { setQ(''); setRole(''); }}>Clear filters</button>}</div>
            )}
            {filtered.map((m) => (
              <article key={m.id} className="team-row">
                <span className="person-avatar"><Avatar id={m.userId ?? m.id} name={nameOf(m)} avatarUrl={m.avatarUrl} className="lg" /></span>
                <div className="member-name"><strong>{nameOf(m)}</strong><small>{m.email}</small>{(m.userId ?? m.id) === actorId && <span className="you-label">You</span>}</div>
                <span className={`member-role role-${m.role}`}><span aria-hidden="true" className="role-dot" />{ROLE_META[m.role].label}</span>
                <span className="member-icon" aria-hidden="true"><Icon name="user-check" /></span>
              </article>
            ))}
          </div>
        </section>
        <p className="people-foot"><Icon name="info" />Roles come from project membership. Invite people by email; they see no boards until the Owner gives them board access.</p>
      </div>
      {project && <InviteDialog projectId={project.id} projectName={project.name} actorRole={normalizeRole(project.role)} archived={!!project.isArchived} open={inviteOpen} onClose={() => setInviteOpen(false)} />}
      <DialogLayer open={accessOpen && isOwnerOfProject && directoryAllowed} onClose={() => { if (!setGrant.isPending) setAccessOpen(false); }} labelledBy="boardAccessTitle" describedBy="boardAccessHelp" className="wide">
        <div className="dialog-head"><div className="dialog-head-copy"><h2 id="boardAccessTitle">Board access</h2><p>{project?.name}</p></div><button className="dialog-close" type="button" data-autofocus disabled={setGrant.isPending} onClick={() => setAccessOpen(false)} aria-label="Close"><Icon name="x" /></button></div>
        <div className="dialog-body people-manage-body">
          <p id="boardAccessHelp" className="people-manage-help">Choose which project members can open this board. Project roles and board access are separate. Owners always have access.</p>
          <div className="people-board-label">
            <label htmlFor="accessBoard">Board</label>
            <SelectMenu variant="field" id="accessBoard" disabled={setGrant.isPending} value={accessBoard?.id ?? ''} onChange={value => setAccessBoardId(value)} options={boardList.map((b) => ({ value: b.id, label: b.name }))} />
          </div>
          <input className="control" aria-label="Find people" placeholder="Find by name or email" value={accessQuery} onChange={e => setAccessQuery(e.target.value)} />
          <fieldset className="people-manage-fieldset"><legend>People</legend>
            <div className="people-manage-list">
              {(access.isPending || directory.isPending) && <LoadingRows label="Loading board access…" rows={3} />}
              {access.isError && <ErrorNote error={access.error} />}
              {access.isSuccess && directory.isSuccess && matchingMembers.map((m) => {
                const uid = m.userId ?? m.id;
                const granted = grantedIds.has(uid);
                return (
                  <label key={m.id} className="people-manage-person access-person">
                    <input className="access-check" type="checkbox" checked={changes[uid] ?? granted} disabled={setGrant.isPending} onChange={(event) => {
                      const next = {...changes};
                      if (event.target.checked === granted) delete next[uid];
                      else next[uid] = event.target.checked;
                      setChanges(next);
                    }} />
                    <Avatar id={uid} name={nameOf(m)} avatarUrl={m.avatarUrl} className="lg" />
                    <span><strong>{nameOf(m)}</strong><small>{m.email}</small></span>
                    <span className={`member-role role-${m.role}`}>{ROLE_META[m.role].label}</span>
                  </label>
                );
              })}
              {directory.isError && <ErrorNote error={directory.error} />}
              {access.isSuccess && directory.isSuccess && !matchingMembers.length && (
                <EmptyState icon="users" action={members.length
                  ? <button className="btn" type="button" onClick={() => setAccessQuery('')}>Clear search</button>
                  : project && !project.isArchived && <button className="btn" type="button" disabled={setGrant.isPending} onClick={() => {
                      setAccessOpen(false);
                      setInviteOpen(true);
                    }}><Icon name="user-plus" />Invite people</button>}>
                  {members.length ? 'No matching people.' : 'No other members yet.'}
                </EmptyState>
              )}
            </div>
          </fieldset>
          {Object.keys(changes).length > 100 && <p className="field-help">Save up to 100 changes at a time. The rest stay selected.</p>}
          {!!Object.keys(changes).length && <button type="button" className="btn primary" disabled={setGrant.isPending || !access.isSuccess || !directory.isSuccess || !accessBoard}
            onClick={() => setGrant.mutate()}>{setGrant.isPending ? 'Saving' : 'Save access'} ({Object.keys(changes).length})</button>}
          <p className="form-error" role="alert" hidden={!accessError}>{accessError}</p>
        </div>
        <footer className="dialog-foot"><span className="spacer" /><button className="btn" type="button" disabled={setGrant.isPending} onClick={() => setAccessOpen(false)}>{Object.keys(changes).length ? 'Discard unsaved' : 'Done'}</button></footer>
      </DialogLayer>
      <DialogLayer open={manageOpen && directoryAllowed} onClose={() => setManageOpen(false)} labelledBy="peopleManageTitle" describedBy="peopleManageHelp" className="wide">
        <div className="dialog-head"><div className="dialog-head-copy"><h2 id="peopleManageTitle">Manage people</h2><p>{project?.name}</p></div><button className="dialog-close" type="button" data-autofocus onClick={() => setManageOpen(false)} aria-label="Close"><Icon name="x" /></button></div>
        <div className="dialog-body people-manage-body">
          <p id="peopleManageHelp" className="people-manage-help">Change a member&apos;s project role or remove them. Project roles and board access are separate; removing someone also removes their board access. Use Invite people to add someone new.</p>
          <fieldset className="people-manage-fieldset"><legend>People</legend>
            <div className="people-manage-list">
              {directory.isPending && <LoadingRows label="Loading members…" rows={3} />}
              {directory.isError && <ErrorNote error={directory.error} />}
              {directory.isSuccess && !list.length && <EmptyState icon="users">No members yet.</EmptyState>}
              {directory.isSuccess && list.map((m) => {
                const uid = m.userId ?? m.id;
                const isOwner = m.role === 'owner';
                const controls = memberControls(normalizeRole(project?.role), actorId, normalizeRole(m.role), uid, !!project?.isArchived);
                return (
                  <div key={m.id} className="people-manage-person">
                    <Avatar id={uid} name={nameOf(m)} avatarUrl={m.avatarUrl} className="lg" />
                    <span style={{ flex: 1, minWidth: 0 }}><strong>{nameOf(m)}</strong>{isOwner && <small style={{ display: 'block' }}>Owner · always has access</small>}{uid === actorId && !isOwner && <small style={{ display: 'block' }}>You</small>}</span>
                    {!controls.edit ? <span className="badge" title={controls.reason}>{ROLE_META[m.role].label} · protected</span> : (
                      <>
                        <label className="sr-only" htmlFor={`role-${m.id}`}>Role for {nameOf(m)}</label>
                        <SelectMenu variant="field" className="member-role-picker" id={`role-${m.id}`} value={m.role} disabled={changeRole.isPending || !controls.edit} onChange={value => changeRole.mutate({ userId: uid, role: value as 'manager' | 'member' | 'viewer', version: m.version })} options={controls.roles.map((role) => ({ value: role, label: ROLE_META[role].label }))} />
                        <button className="btn sm" type="button" disabled={removeMember.isPending || !controls.remove} aria-label={`Remove ${nameOf(m)}`} onClick={() => removeMember.mutate(uid)}>Remove</button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>
          <p className="form-error" role="alert" hidden={!manageError}>{manageError}</p>
        </div>
        <footer className="dialog-foot"><span className="spacer" /><button className="btn primary" type="button" onClick={() => setManageOpen(false)}>Done</button></footer>
      </DialogLayer>
    </>
  );
}

export default function PeoplePage() { return <Suspense fallback={<LoadingRows label="Loading people…" title />}><PeopleScreen /></Suspense>; }
