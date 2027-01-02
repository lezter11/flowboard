'use client';

import '../../styles/settings.css';
import { SelectMenu } from '@/components/ui/select-menu';
import {
  SettingsGroup,
  SettingRow,
  Switch,
  SaveBar,
  StatusPill,
  SettingsLoading,
  IntegrationMark,
} from '@/components/settings/parts';
import { toneFor } from '@/lib/board-model';
import { projectMarks } from '@/lib/project-switcher';
import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { boardQueryOptions } from '@/lib/queries';
import { canLeave, describeLeaveFailure, leaveCopy } from '@/lib/leave-project';
import { useRouter } from '@/lib/guarded-router';
import { describeError } from '@/lib/errors';
import { canEditBoardDetails } from '@/lib/member-controls';
import { can, normalizeRole, ROLE_META } from '@/lib/roles';
import { useActiveProject } from '@/lib/active-project';
import { useProjectBoards } from '@/lib/portfolio';
import { useSession } from '@/lib/session';
import { usePollKeys } from '@/components/polling';
import { Icon } from '@/components/ui/icon';
import { WorkspacePreferences } from '@/components/ui/workspace-preferences';
import { ShortcutPreference } from '@/components/settings/shortcut-preference';
import { Avatar } from '@/components/ui/avatar';
import { useToast } from '@/components/ui/toasts';
import { useShell } from '@/components/shell/shell-context';
import { memoryDrafts } from '@/lib/memory-drafts';
import { useMemoryValue, useMemoryRef, useMemoryDirty } from '@/lib/use-memory-draft';
import { ErrorNote } from '@/components/ui/error-note';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { ColumnsDialog } from '@/components/board/columns-dialog';
import { githubPromptBlock } from '@/lib/integration-prompt';
import { GithubPanel, useGithubSettings } from '@/components/settings/github-panel';
import { ConnectionsPanel } from '@/components/integrations/connections-panel';
import { ReleaseNotesPanel } from '@/components/settings/release-notes-panel';

type Tab = 'project' | 'board' | 'account' | 'integrations' | 'workspace' | 'appearance' | 'releases';
const TABS: Array<[Tab, string, string]> = [
  ['account', 'Account', 'users'],
  ['appearance', 'Appearance', 'palette'],
  ['project', 'Project', 'folder'],
  ['board', 'Board and columns', 'columns'],
  ['integrations', 'Integrations', 'link'],
  ['workspace', 'Workspace', 'grid'],
  ['releases', 'What’s new', 'activity'],
];
const descriptions: Record<Tab, string> = {
  account: 'Manage your profile, email and signed-in devices.',
  appearance: 'Choose how Flowboard looks and how you use the keyboard.',
  project: 'Choose how your project appears and where it opens.',
  board: 'Set the board details and arrange the stages of work.',
  integrations: 'Connect Claude to your account and GitHub to your project.',
  workspace: 'Set the name and local time for your team.',
  releases: 'Explore recent updates and try them on your board.',
};

function SectionSkeleton({ tab }: { tab: Tab }) {
  const shapes: Record<Tab, number[]> = {
    account: [5, 1, 4, 2],
    appearance: [3, 1],
    board: [3, 4],
    project: [4, 2],
    workspace: [3],
    integrations: [2, 5, 4],
    releases: [4, 1, 1, 1, 1],
  };
  return (
    <div className={'pref-skeleton is-' + tab} role="status" aria-label="Loading settings…">
      {shapes[tab].map((rows, index) => (
        <div key={index} aria-hidden="true">
          <div className="pref-bones">
            <i className="bone" />
            <i className="bone" />
          </div>
          {index === 0 && ['appearance', 'integrations'].includes(tab) ? (
            <div className="pref-overviews">
              <i className="bone" />
              <i className="bone" />
            </div>
          ) : (
            <SettingsLoading rows={rows} />
          )}
        </div>
      ))}
    </div>
  );
}

function SettingsScreen() {
  const params = useSearchParams();
  const { state, refetch, signOut, signOutEverywhere } = useSession();
  const [endingAll, setEndingAll] = useState(false);
  const [endAllError, setEndAllError] = useState('');
  const endAll = async () => {
    setEndingAll(true);
    setEndAllError('');
    try {
      await signOutEverywhere();
    } catch (error) {
      setEndAllError(
        error instanceof ApiError && [403, 429].includes(error.status)
          ? `You are still signed in. ${describeError(error)}`
          : 'We could not confirm this. Some browsers may already be signed out. Check your connection and try again.',
      );
      setEndingAll(false);
    }
  };
  const shell = useShell();
  const toast = useToast();
  const queryClient = useQueryClient();
  const router = useRouter();
  const requestedTab = params.get('tab');
  const initial =
    requestedTab === 'board-and-columns'
      ? 'board'
      : requestedTab === 'connections' || requestedTab === 'github'
        ? 'integrations'
        : requestedTab;
  useEffect(() => {
    const followLink = () => {
      if (location.hash === '#github' || location.hash === '#connections') setTab('integrations');
    };
    followLink();
    window.addEventListener('hashchange', followLink);
    return () => window.removeEventListener('hashchange', followLink);
  }, [initial, params.get('project')]);
  const [tab, setTab] = useState<Tab>(TABS.some(([id]) => id === initial) ? (initial as Tab) : 'project');
  useEffect(() => {
    if (TABS.some(([id]) => id === initial)) setTab(initial as Tab);
  }, [initial]);
  const projects = useMemo(() => (state.status === 'ready' ? state.session.accessibleProjects : []), [state]);
  const marks = useMemo(() => projectMarks(projects), [projects]);
  const summaryKey = ['daily-summary', state.status === 'ready' ? state.session.actor.id : ''];
  const summary = useQuery({
    queryKey: summaryKey,
    queryFn: () => api.dailySummary(),
    enabled: tab === 'account' && state.status === 'ready',
    retry: false,
  });
  const changeSummary = useMutation({
    mutationFn: (enabled: boolean) => api.dailySummary(enabled),
    onSuccess: (value) => {
      queryClient.setQueryData(summaryKey, value);
    },
    onError: () => {
      void summary.refetch();
    },
  });
  const sessionActorId = state.status === 'ready' ? state.session.actor.id : '';
  // Without a project in the address, show the one the sidebar highlights.
  const { project: sidebarProject } = useActiveProject();
  const explicitProject = params.get('project');
  const project = explicitProject ? projects.find((p) => p.id === explicitProject) : (sidebarProject ?? projects[0]);
  const role = normalizeRole(project?.role);
  const editable = can(role, 'manageBoard') && !project?.isArchived;
  const canManageGithub = !!project && can(role, 'manageBoard');
  const github = useGithubSettings(tab === 'integrations' && canManageGithub ? project.id : undefined, sessionActorId);
  const integration = github.query.isSuccess ? github.query.data : undefined;
  const actor = state.status === 'ready' ? state.session.actor : null;
  const googleAccount = state.status === 'ready' ? state.session.googleAccountStatus : undefined;
  const canConfirmGoogle = state.status === 'ready' && state.session.googleConfirmationAvailable !== false;
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState(false);

  const linkGoogleAccount = async () => {
    setGoogleBusy(true);
    setGoogleError(false);
    try {
      const { data } = await api.startGoogleAccountLink();
      const url = new URL(data.authorizationUrl);
      if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth') throw new Error();
      window.location.assign(url.href);
    } catch {
      setGoogleError(true);
      setGoogleBusy(false);
    }
  };

  const scope = ['settings', state.status === 'ready' ? state.session.actor.id : '', project?.id ?? ''];
  const [name, setName] = useMemoryValue([...scope, 'name'], '');
  const [description, setDescription] = useMemoryValue([...scope, 'description'], '');
  const [projectVersion, setProjectVersion] = useMemoryValue([...scope, 'version'], project?.version ?? 0);
  const [projectConflict, setProjectConflict] = useMemoryValue([...scope, 'conflict'], false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The session is polled, so a colleague's rename arrives here: follow it only for fields the user has not edited.
  const seenRef = useMemoryRef<{ id?: string; name: string; description: string; version?: number }>(
    [...scope, 'baseline'],
    () => ({ name: '', description: '' }),
  );
  const projectProtection = memoryDrafts.protectFields(
    scope,
    { actorId: sessionActorId, projectId: project?.id },
    {
      name: { scope: [...scope, 'name'], base: () => seenRef.current.name, empty: '' },
      description: { scope: [...scope, 'description'], base: () => seenRef.current.description, empty: '' },
      defaultBoard: { scope: [...scope, 'default-board'], base: () => seenDefault.current, empty: '' },
    },
    () => {
      seenRef.current = { id: projectIdForDraft, name: '', description: '' };
      seenDefault.current = '';
      setProjectVersion(0);
      setProjectConflict(true);
    },
  );
  const projectIdForDraft = project?.id;
  useEffect(() => {
    if (project) {
      const restored = projectProtection.restore({
        name: project.name,
        description: project.description ?? '',
        defaultBoard: project.defaultBoardId ?? '',
      });
      if (restored) {
        seenRef.current = {
          id: project.id,
          name: project.name,
          description: project.description ?? '',
          version: project.version,
        };
        seenDefault.current = project.defaultBoardId ?? '';
        setProjectVersion(project.version);
        setProjectConflict(restored.retained);
        return;
      }
    }
    const prev = seenRef.current;
    const same = prev.id === project?.id;
    setName((n) => (!same || n === prev.name ? (project?.name ?? '') : n));
    setDescription((d) => (!same || d === prev.description ? (project?.description ?? '') : d));
    if (project) {
      const ownValuesSaved =
        name.trim() === project.name &&
        description.trim() === (project.description ?? '') &&
        defaultBoard === (project.defaultBoardId ?? '');
      if (
        !same ||
        ownValuesSaved ||
        (name === prev.name && description === prev.description && defaultBoard === seenDefault.current)
      ) {
        setProjectVersion(project.version);
        setProjectConflict(false);
      } else if (prev.version !== project.version) setProjectConflict(true);
    }
    seenRef.current = {
      id: project?.id,
      name: project?.name ?? '',
      description: project?.description ?? '',
      version: project?.version,
    };
  }, [project?.id, project?.name, project?.description, project?.version, project?.role, project?.isArchived]);
  usePollKeys(
    [
      ['boards', project?.id],
      ['project', project?.id],
    ],
    !!project,
  );
  const isOwner = role === 'owner';
  const [defaultBoard, setDefaultBoard] = useMemoryValue(
    [...scope, 'default-board'],
    project?.defaultBoardId ?? '',
  );
  const seenDefault = useMemoryRef([...scope, 'default-board-base'], () => project?.defaultBoardId ?? '');
  useEffect(() => {
    const next = project?.defaultBoardId ?? '';
    setDefaultBoard((value) => (value === seenDefault.current ? next : value));
    seenDefault.current = next;
  }, [project?.id, project?.defaultBoardId]);
  const defaultChanged = isOwner && !!project && defaultBoard !== (project.defaultBoardId ?? '');
  const dirty =
    !!project && (name !== project.name || description !== (project.description ?? '') || defaultChanged);

  const boards = useProjectBoards(project?.id ?? null);
  const [rememberedBoard, setRememberedBoard] = useMemoryValue([...scope, 'board-context'], '');
  const requestedBoard = params.get('board') ?? rememberedBoard;
  const availableBoards =
    boards.error instanceof ApiError && [401, 403, 404].includes(boards.error.status) ? [] : (boards.data ?? []);
  const board = requestedBoard ? availableBoards.find((b) => b.id === requestedBoard) : availableBoards[0];
  useEffect(() => {
    if (!rememberedBoard && board) setRememberedBoard(board.id);
  }, [rememberedBoard, board?.id]);
  const [boardName, setBoardName] = useMemoryValue([...scope, 'board', board?.id, 'name'], '');
  const [boardDescription, setBoardDescription] = useMemoryValue(
    [...scope, 'board', board?.id, 'description'],
    '',
  );
  const [boardVersion, setBoardVersion] = useMemoryValue(
    [...scope, 'board', board?.id, 'version'],
    board?.snapshotVersion ?? 0,
  );
  const [boardConflict, setBoardConflict] = useMemoryValue([...scope, 'board', board?.id, 'conflict'], false);
  const seenBoard = useMemoryRef<{ id?: string; name: string; description: string; version?: number }>(
    [...scope, 'board', board?.id, 'baseline'],
    () => ({ name: '', description: '' }),
  );
  const boardIdForDraft = board?.id;
  const boardScope = [...scope, 'board', boardIdForDraft];
  const boardProtection = memoryDrafts.protectFields(
    boardScope,
    { actorId: sessionActorId, projectId: projectIdForDraft, boardId: boardIdForDraft },
    {
      name: { scope: [...boardScope, 'name'], base: () => seenBoard.current.name, empty: '' },
      description: { scope: [...boardScope, 'description'], base: () => seenBoard.current.description, empty: '' },
    },
    () => {
      seenBoard.current = { id: boardIdForDraft, name: '', description: '' };
      setBoardVersion(0);
      setBoardConflict(true);
    },
  );
  useEffect(() => {
    if (board) {
      const restored = boardProtection.restore({ name: board.name, description: board.description ?? '' });
      if (restored) {
        seenBoard.current = {
          id: board.id,
          name: board.name,
          description: board.description ?? '',
          version: board.snapshotVersion,
        };
        setBoardVersion(board.snapshotVersion);
        setBoardConflict(restored.retained);
        return;
      }
    }
    const prev = seenBoard.current;
    setBoardName((value) => (prev.id !== board?.id || value === prev.name ? (board?.name ?? '') : value));
    setBoardDescription((value) =>
      prev.id !== board?.id || value === prev.description ? (board?.description ?? '') : value,
    );
    if (board) {
      if (
        prev.id !== board.id ||
        (boardName.trim() === board.name.trim() && boardDescription.trim() === (board.description ?? '').trim()) ||
        (boardName === prev.name && boardDescription === prev.description)
      ) {
        setBoardVersion(board.snapshotVersion);
        setBoardConflict(false);
      } else if (prev.version !== board.snapshotVersion) setBoardConflict(true);
    }
    seenBoard.current = {
      id: board?.id,
      name: board?.name ?? '',
      description: board?.description ?? '',
      version: board?.snapshotVersion,
    };
  }, [board?.id, board?.name, board?.description, board?.snapshotVersion]);
  const boardNameChanged = !!board && boardName.trim() !== board.name.trim();
  const boardDescriptionChanged = !!board && boardDescription.trim() !== (board.description ?? '').trim();
  const boardDirty = boardNameChanged || boardDescriptionChanged;
  const boardEditable = canEditBoardDetails(role, !!board?.isArchived, !!project?.isArchived);

  const [displayName, setDisplayName] = useMemoryValue(['profile', actor?.id ?? '', 'display-name'], '');
  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState('');
  const seenActor = useMemoryRef<{ id?: string; name: string }>(['profile', actor?.id ?? '', 'baseline'], () => ({
    name: '',
  }));
  const profileActorId = actor?.id;
  const profileProtection = memoryDrafts.protectFields(
    ['profile', profileActorId ?? ''],
    { actorId: profileActorId ?? '' },
    {
      name: {
        scope: ['profile', profileActorId ?? '', 'display-name'],
        base: () => seenActor.current.name,
        empty: '',
      },
    },
    () => {
      seenActor.current = { id: profileActorId, name: '' };
    },
  );
  useEffect(() => {
    if (actor) {
      const restored = profileProtection.restore({ name: actor.displayName });
      if (restored) {
        seenActor.current = { id: actor.id, name: actor.displayName };
        return;
      }
    }
    const prev = seenActor.current;
    setDisplayName((value) => (prev.id !== actor?.id || value === prev.name ? (actor?.displayName ?? '') : value));
    seenActor.current = { id: actor?.id, name: actor?.displayName ?? '' };
  }, [actor?.id, actor?.displayName]);
  const nameDirty = !!actor && displayName.trim() !== actor.displayName;
  const clearProjectDirty = useMemoryDirty([...scope, 'dirty'], dirty);
  const clearBoardDirty = useMemoryDirty([...scope, 'board', board?.id, 'dirty'], boardDirty);
  const clearNameDirty = useMemoryDirty(['profile', actor?.id ?? '', 'dirty'], nameDirty);
  const saveName = async (event: FormEvent) => {
    event.preventDefault();
    if (!actor || !nameDirty || nameBusy) return;
    const value = displayName.trim();
    if (!value) {
      setNameError('Enter a display name.');
      return;
    }
    if (/\p{Cc}/u.test(displayName)) {
      setNameError('A display name cannot contain line breaks or control characters.');
      return;
    }
    if (value.length > 80) {
      setNameError('A display name can be at most 80 characters.');
      return;
    }
    setNameBusy(true);
    setNameError('');
    try {
      await api.updateProfile({ displayName: value });
      // The name appears in the rail, people lists, comments and activity: refresh all cached data, not just the session.
      await queryClient.invalidateQueries();
      toast('Name updated', { icon: 'check' });
    } catch (err) {
      setNameError(describeError(err));
    } finally {
      setNameBusy(false);
    }
  };
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [leaveError, setLeaveError] = useState<unknown>(null);
  const leaveAttempt = useRef<string | null>(null);
  const leave = async () => {
    if (!project || leaveBusy) return;
    setLeaveBusy(true);
    setLeaveError(null);
    leaveAttempt.current ??= `idemp_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    try {
      await api.leaveProject(project.id, leaveAttempt.current);
      // Everything cached about the project is now off limits; the session lists what is left.
      queryClient.removeQueries({ predicate: (q) => JSON.stringify(q.queryKey).includes(project.id) });
      await queryClient.invalidateQueries({ queryKey: ['session'] });
      toast(`You left ${project.name}`, { icon: 'check' });
      setLeaveOpen(false);
      router.replace('/projects');
    } catch (err) {
      leaveAttempt.current = null;
      setLeaveError(err);
      refetch();
    } finally {
      setLeaveBusy(false);
    }
  };
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState('');
  const [columnsOpen, setColumnsOpen] = useState(false);
  // The columns dialog reads the board from the query cache, so make sure it is there on the Board tab.
  const snapshot = useQuery({
    ...boardQueryOptions(board?.id ?? null),
    enabled: !!board && tab === 'board',
  });
  // Integrations only needs the first column name for the sample prompt.
  const boardMetadata = useQuery({
    queryKey: ['board-metadata', board?.id],
    queryFn: async ({ signal }) => (await api.getBoardMetadata(board!.id, signal)).data,
    enabled: !!board && tab === 'integrations' && !board.isArchived && !project?.isArchived,
  });
  const changeLifecycle = async () => {
    if (!project) return;
    setLifecycleBusy(true);
    setLifecycleError('');
    try {
      if (project.isArchived) await api.reopenProject(project.id, project.version);
      else await api.archiveProject(project.id, project.version);
      toast(project.isArchived ? 'Project reopened' : 'Project archived. Its boards are now read-only.', {
        icon: 'check',
      });
      setArchiveOpen(false);
      await Promise.all([
        refetch(),
        queryClient.invalidateQueries({ queryKey: ['project', project.id] }),
        queryClient.invalidateQueries({ queryKey: ['boards', project.id] }),
      ]);
    } catch (err) {
      setLifecycleError(describeError(err));
      refetch();
    } finally {
      setLifecycleBusy(false);
    }
  };

  const saveProject = async (event: FormEvent) => {
    event.preventDefault();
    if (!project || !dirty || projectConflict || !editable || !actor || busy) return;
    if (!name.trim()) {
      setError('Enter a project name.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.updateProject(project.id, {
        name: name.trim(),
        description: description.trim() || null,
        expectedVersion: projectVersion,
        // Owner only: Managers leave the landing board to the Owner (the API refuses it with 403).
        ...(defaultChanged ? { defaultBoardId: defaultBoard || null } : {}),
      });
      toast('Project saved', { icon: 'check' });
      refetch();
    } catch (err) {
      setError(describeError(err));
      refetch();
    } finally {
      setBusy(false);
    }
  };
  const saveBoard = async (event: FormEvent) => {
    event.preventDefault();
    if (!board || !boardDirty || !boardEditable || boardConflict || !actor || busy) return;
    if (!boardName.trim()) {
      setError('Enter a board name.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.updateBoard(board.id, {
        ...(boardNameChanged ? { name: boardName.trim() } : {}),
        ...(boardDescriptionChanged ? { description: boardDescription.trim() || null } : {}),
        expectedVersion: boardVersion,
      });
      toast('Board saved', { icon: 'check' });
      await queryClient.invalidateQueries({ queryKey: ['boards', project?.id] });
    } catch (err) {
      setError(describeError(err));
      await queryClient.invalidateQueries({ queryKey: ['boards', project?.id] });
    } finally {
      setBusy(false);
    }
  };

  const [overview, setOverview] = useState<HTMLDivElement | null>(null);
  const [horizontal, setHorizontal] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 899px)');
    const sync = () => setHorizontal(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    if (horizontal) document.getElementById('tab-' + tab)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [horizontal, tab]);
  const choose = (id: Tab) => {
    setTab(id);
    setError('');
    const next = new URLSearchParams(params.toString());
    next.set('tab', id);
    router.replace('/settings?' + next);
  };
  const headings: Partial<Record<Tab, string>> = {
    account: 'You',
    project: project?.name || 'Project',
    integrations: 'Connections',
    workspace: 'Workspace',
  };
  const waiting = state.status === 'loading' || (tab === 'board' && !!project && boards.isPending && !boards.data);
  const badges: Partial<Record<Tab, string>> = {
    project: project ? (project.isArchived ? 'Archived' : ROLE_META[role].label) : undefined,
    board: board ? (board.isArchived || project?.isArchived ? 'Archived' : ROLE_META[role].label) : undefined,
  };
  const badge = badges[tab];
  const googleHasAction =
    googleAccount === 'linked' || (googleAccount === 'unlinked' && canConfirmGoogle);
  const googleHelp =
    googleAccount === 'linked' ? (
      <span role="status">Keep using the same Google account to sign in.</span>
    ) : googleAccount === 'unlinked' && canConfirmGoogle ? (
      <>
        <p>
          This happens on its own the next time you sign in with Google. Confirm now to protect your boards
          straight away.
        </p>
        {(googleError || params.get('google') === 'failed') && (
          <p className="field-error" role="alert">
            We couldn’t confirm your Google sign-in. Try again with the account shown above. If that still fails,
            contact Flowboard support while you’re signed in.
          </p>
        )}
      </>
    ) : googleAccount === 'unlinked' && !canConfirmGoogle ? (
      'Sign out and sign in with Google again to confirm this account.'
    ) : googleAccount === 'email_conflict' ? (
      <p className="note warn" role="status">
        Your Google email is already in use on another Flowboard account. Contact Flowboard support to update your
        email and accept invitations.
      </p>
    ) : undefined;
  const googleControl =
    googleAccount === 'linked' ? (
      <StatusPill tone="ok">Confirmed</StatusPill>
    ) : googleAccount === 'unlinked' && canConfirmGoogle ? (
      <button
        className="btn"
        type="button"
        onClick={() => void linkGoogleAccount()}
        disabled={googleBusy}
        aria-busy={googleBusy}
      >
        {googleBusy ? 'Opening Google…' : 'Confirm Google sign-in'}
      </button>
    ) : null;
  return (
    <>
      <header className="pref-head">
        <h1>Settings</h1>
        <div className="page-actions">
          {project && (
            <Link className="btn" href={`/project?id=${encodeURIComponent(project.id)}`}>
              <Icon name="folder" />
              Project overview
            </Link>
          )}
          {board && (
            <Link className="btn ghost" href={`/board?id=${encodeURIComponent(board.id)}`}>
              <Icon name="board" />
              Open board
            </Link>
          )}
        </div>
      </header>
      <div className="pref-layout">
        <div
          className="pref-nav"
          role="tablist"
          aria-label="Settings sections"
          aria-orientation={horizontal ? 'horizontal' : 'vertical'}
          onKeyDown={(event) => {
            const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
            if (!keys.includes(event.key)) return;
            event.preventDefault();
            const index = TABS.findIndex(([id]) => id === tab);
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? TABS.length - 1
                  : (index + (keys.indexOf(event.key) < 2 ? 1 : -1) + TABS.length) % TABS.length;
            const id = TABS[next][0];
            document.getElementById('tab-' + id)?.focus();
            choose(id);
          }}
        >
          {TABS.map(([id, label, icon]) => (
            <div role="presentation" key={id}>
              {headings[id] && (
                <span id={'group-' + id} title={headings[id]}>
                  {headings[id]}
                </span>
              )}
              <button
                className="btn ghost"
                role="tab"
                id={'tab-' + id}
                aria-controls={'panel-' + id}
                aria-describedby={headings[id] ? 'group-' + id : undefined}
                aria-selected={tab === id}
                tabIndex={tab === id ? 0 : -1}
                type="button"
                onClick={() => choose(id)}
              >
                <Icon name={icon} />
                {label}
              </button>
            </div>
          ))}
        </div>
        {TABS.filter(([id]) => id !== tab).map(([id]) => (
          <section role="tabpanel" key={id} hidden id={'panel-' + id} aria-labelledby={'tab-' + id} />
        ))}
        <section
          className="pref-content"
          role="tabpanel"
          tabIndex={0}
          id={'panel-' + tab}
          aria-labelledby={'tab-' + tab}
        >
          <header className="pref-title">
            <div>
              <h2>{TABS.find(([id]) => id === tab)?.[1]}</h2>
              {badge && <StatusPill>{badge}</StatusPill>}
            </div>
            <p>{descriptions[tab]}</p>
          </header>
          {waiting ? (
            <SectionSkeleton tab={tab} />
          ) : state.status !== 'ready' ? (
            <ErrorNote
              text={state.status === 'error' ? state.message : 'Sign in to view settings.'}
              onRetry={() => void refetch()}
            />
          ) : (
            <>
              {tab === 'releases' && <ReleaseNotesPanel />}
              {tab === 'integrations' && actor && (
                <div className="pref-integrations">
                  <div className="pref-overviews" ref={setOverview}>
                    {!canManageGithub ? (
                      <div className="pref-overview">
                        <strong>
                          <IntegrationMark name="GitHub" />
                          GitHub
                        </strong>
                        <p>
                          {project
                            ? 'Only owners and managers can set up pull requests.'
                            : 'Select a project to manage pull requests.'}
                        </p>
                        <StatusPill>Restricted</StatusPill>
                        <small>Activity unavailable</small>
                      </div>
                    ) : null}
                  </div>
                  <ConnectionsPanel
                    overview={overview}
                    key={actor.id}
                    actorId={actor.id}
                    githubBlock={githubPromptBlock(integration, !!project?.isArchived)}
                    together={
                      project && !project.isArchived
                        ? {
                            projectId: project.id,
                            projectName: project.name,
                            boards: availableBoards.filter((item) => !item.isArchived).map(({ id, name }) => ({ id, name })),
                            ...(board ? { boardId: board.id } : {}),
                            canManage: canManageGithub,
                            githubKnown: !!integration,
                          }
                        : undefined
                    }
                    projectName={project?.isArchived ? undefined : project?.name}
                    boardName={board?.isArchived || project?.isArchived ? undefined : board?.name}
                    columnName={
                      boardMetadata.isSuccess && !board?.isArchived && !project?.isArchived
                        ? [...boardMetadata.data.columns].sort((a, b) => a.position - b.position)[0]?.name
                        : undefined
                    }
                  />
                  {canManageGithub && (
                    <GithubPanel
                      overview={overview}
                      key={project.id}
                      projectId={project.id}
                      projectName={project.name}
                      github={github}
                      archived={!!project.isArchived}
                    />
                  )}
                </div>
              )}
              {tab === 'project' &&
                (!project ? (
                  <ErrorNote text="No project available." onRetry={() => void refetch()} />
                ) : (
                  <>
                    {!editable && (
                      <p className="pref-help">
                        {project.isArchived
                          ? 'This project is archived. Only the Owner can reopen it.'
                          : 'Only owners and managers can change project settings.'}
                      </p>
                    )}
                    <SettingsGroup title="General" help="These details appear in project lists and navigation.">
                      <form onSubmit={saveProject}>
                        {projectConflict && project && (
                          <div className="note warn">
                            <p>
                              The project changed. Your values are kept. Current: {project.name} ·{' '}
                              {project.description ?? 'No description'}
                            </p>
                            <button
                              className="btn"
                              type="button"
                              onClick={() => {
                                setProjectVersion(project.version);
                                setProjectConflict(false);
                              }}
                            >
                              Use latest project version, keep my values
                            </button>
                          </div>
                        )}
                        <SettingRow label="Project name" htmlFor="projectName">
                          <input
                            className="control"
                            id="projectName"
                            type="text"
                            maxLength={100}
                            value={name}
                            disabled={!editable || busy}
                            onChange={(event) => setName(event.target.value)}
                          />
                        </SettingRow>
                        <SettingRow
                          label="Description"
                          stacked
                          htmlFor="projectDescription"
                          help="Plain text, up to 2,000 characters."
                        >
                          <textarea
                            className="control textarea"
                            rows={3}
                            id="projectDescription"
                            maxLength={2000}
                            value={description}
                            disabled={!editable || busy}
                            onChange={(event) => setDescription(event.target.value)}
                          />
                        </SettingRow>
                        <SettingRow
                          label="Default board"
                          htmlFor="defaultBoard"
                          help={
                            isOwner
                              ? 'Opens first at sign-in and from the Board button, if the person has access.'
                              : 'Only the project Owner can choose the default board.'
                          }
                        >
                          <SelectMenu
                            id="defaultBoard"
                            label="Default board"
                            value={defaultBoard}
                            disabled={
                              !isOwner || !!project.isArchived || boards.isPending || boards.isError || busy
                            }
                            onChange={setDefaultBoard}
                            options={[
                              { value: '', label: 'None (open the board I used last)' },
                              ...availableBoards
                                .filter((b) => !b.isArchived)
                                .map((b) => ({ value: b.id, label: b.name })),
                            ]}
                          />
                          {boards.isError && (
                            <ErrorNote error={boards.error} onRetry={() => void boards.refetch()} />
                          )}
                        </SettingRow>
                        {error && (
                          <div className="note warn" role="alert">
                            <Icon name="alert" />
                            <span>{error}</span>
                          </div>
                        )}
                        <SaveBar
                          subject="project"
                          dirty={dirty}
                          busy={busy}
                          blocked={!editable || projectConflict}
                          discard={() => {
                            setName(project.name);
                            setDescription(project.description ?? '');
                            setDefaultBoard(project.defaultBoardId ?? '');
                            setProjectVersion(project.version);
                            setProjectConflict(false);
                            setError('');
                            clearProjectDirty();
                          }}
                        />
                      </form>
                    </SettingsGroup>
                    <SettingsGroup title="Danger zone" help="These actions affect access to this project." danger>
                      <SettingRow
                        label={project.isArchived ? 'Reopen project' : 'Archive project'}
                        action
                        help={
                          <>
                            <p>
                              {project.isArchived
                                ? 'Cards, boards and people cannot be changed until the Owner reopens it. Due dates keep counting.'
                                : 'Archived projects are read-only. Only the Owner can reopen them.'}
                            </p>
                            {!isOwner && <p>Only the project Owner can archive or reopen a project.</p>}
                          </>
                        }
                      >
                        <button
                          className={project.isArchived ? 'btn' : 'btn pref-danger'}
                          type="button"
                          disabled={!isOwner || !project || lifecycleBusy}
                          onClick={() => {
                            setLifecycleError('');
                            setArchiveOpen(true);
                          }}
                          title={isOwner ? undefined : 'Only the project Owner can archive or reopen a project'}
                        >
                          <Icon name="archive" />
                          {project?.isArchived ? 'Reopen project' : 'Archive project'}
                        </button>
                      </SettingRow>
                      <SettingRow
                        label="Leave this project"
                        action={canLeave(project)}
                        help={
                          canLeave(project)
                            ? `Leaving removes your access to ${project.name} and its boards. Your own projects are not affected.`
                            : 'You own this project, so you cannot leave it. Archive it if you no longer need it.'
                        }
                      >
                        {canLeave(project) ? (
                          <button
                            className="btn pref-danger"
                            type="button"
                            onClick={() => {
                              setLeaveError(null);
                              setLeaveOpen(true);
                            }}
                          >
                            <Icon name="arrow-left" />
                            Leave project
                          </button>
                        ) : null}
                      </SettingRow>
                    </SettingsGroup>
                  </>
                ))}
              {tab === 'board' &&
                (!project ? (
                  <ErrorNote text="No project available." onRetry={() => void refetch()} />
                ) : boards.isError ? (
                  <ErrorNote error={boards.error} onRetry={() => void boards.refetch()} />
                ) : !board ? (
                  <ErrorNote text="No board available." onRetry={() => void boards.refetch()} />
                ) : (
                  <>
                    {!boardEditable && (
                      <p className="pref-help">
                        {board.isArchived || project?.isArchived
                          ? 'Archived boards and projects are read-only.'
                          : 'Only the project Owner can change a board name or description.'}
                      </p>
                    )}
                    <SettingsGroup title="General" help={board.name}>
                      <form onSubmit={saveBoard}>
                        {boardConflict && board && (
                          <div className="note warn">
                            <p>
                              The board changed. Your values are kept. Current: {board.name} ·{' '}
                              {board.description ?? 'No description'}
                            </p>
                            <button
                              className="btn"
                              type="button"
                              onClick={() => {
                                setBoardVersion(board.snapshotVersion);
                                setBoardConflict(false);
                              }}
                            >
                              Use latest board version, keep my values
                            </button>
                          </div>
                        )}
                        <SettingRow label="Board name" htmlFor="boardName">
                          <input
                            className="control"
                            id="boardName"
                            type="text"
                            maxLength={100}
                            value={boardName}
                            disabled={!boardEditable || !board || busy}
                            onChange={(event) => setBoardName(event.target.value)}
                          />
                        </SettingRow>
                        <SettingRow
                          label="Description"
                          stacked
                          htmlFor="boardDescription"
                          help="Shown under the board title. Up to 2,000 characters."
                        >
                          <textarea
                            className="control textarea"
                            rows={3}
                            id="boardDescription"
                            maxLength={2000}
                            value={boardDescription}
                            disabled={!boardEditable || !board || busy}
                            onChange={(event) => setBoardDescription(event.target.value)}
                          />
                        </SettingRow>
                        {error && (
                          <div className="note warn" role="alert">
                            <Icon name="alert" />
                            <span>{error}</span>
                          </div>
                        )}
                        <SaveBar
                          subject="board"
                          dirty={boardDirty}
                          busy={busy}
                          blocked={!boardEditable || boardConflict}
                          discard={() => {
                            setBoardName(board.name);
                            setBoardDescription(board.description ?? '');
                            setBoardVersion(board.snapshotVersion);
                            setBoardConflict(false);
                            setError('');
                            clearBoardDirty();
                          }}
                        />
                      </form>
                    </SettingsGroup>
                    <SettingsGroup
                      title="Columns"
                      help={
                        editable
                          ? 'Arrange the stages of work from left to right.'
                          : 'Only owners and managers can edit columns.'
                      }
                      action={
                        <button
                          className="btn"
                          type="button"
                          disabled={!snapshot.isSuccess || !editable || board.isArchived}
                          onClick={() => setColumnsOpen(true)}
                          title={editable ? undefined : 'Only owners and managers can edit columns'}
                        >
                          <Icon name="columns" />
                          Edit columns
                        </button>
                      }
                    >
                      {snapshot.isPending ? (
                        <SettingsLoading />
                      ) : snapshot.isError ? (
                        <ErrorNote error={snapshot.error} onRetry={() => void snapshot.refetch()} />
                      ) : (
                        <ol className="pref-list">
                          {[...snapshot.data.columns]
                            .sort((a, b) => a.position - b.position)
                            .map((col) => (
                              <li key={col.id}>
                                <span
                                  className="pref-dot"
                                  aria-hidden="true"
                                  style={{ background: 'var(--dot-' + toneFor(col) + ')' }}
                                />
                                {col.name}
                                <span className="pref-meta">
                                  {{ todo: 'To do', active: 'In progress', done: 'Done' }[col.category] ??
                                    col.category}
                                </span>
                              </li>
                            ))}
                        </ol>
                      )}
                    </SettingsGroup>
                  </>
                ))}
              {tab === 'account' && actor && (
                <>
                  <SettingsGroup
                    title="Profile"
                    help="Your team sees this name and photo on cards, comments and activity."
                  >
                    <form onSubmit={saveName} noValidate>
                      <div className="pref-person">
                        <Avatar
                          id={actor.id}
                          name={actor.displayName}
                          avatarUrl={actor.avatarUrl}
                          className="xl"
                        />
                        <div>
                          <strong>{actor.displayName}</strong>
                          <p>Photo comes from Google</p>
                        </div>
                      </div>
                      <SettingRow
                        label="Display name"
                        htmlFor="accountDisplayName"
                        help={<span id="accountNameHelp">1 to 80 characters.</span>}
                      >
                        <input
                          className="control"
                          id="accountDisplayName"
                          disabled={nameBusy}
                          type="text"
                          autoComplete="name"
                          value={displayName}
                          maxLength={80}
                          aria-invalid={!!nameError}
                          aria-describedby={nameError ? 'accountNameError' : 'accountNameHelp'}
                          onChange={(event) => {
                            setDisplayName(event.target.value);
                            setNameError('');
                          }}
                        />
                        {nameError && (
                          <p className="field-error" id="accountNameError" role="alert">
                            {nameError}
                          </p>
                        )}
                      </SettingRow>
                      <SettingRow label="Email" help="Your photo and email refresh at sign-in.">
                        <div className="pref-inline">
                          <span>{actor.email}</span>
                          <span className="pref-tag">From Google</span>
                        </div>
                      </SettingRow>
                      {googleAccount && (
                        <SettingRow label="Google sign-in" action={googleHasAction} help={googleHelp}>
                          {googleControl}
                        </SettingRow>
                      )}
                      <SaveBar
                        subject="name"
                        dirty={nameDirty}
                        busy={nameBusy}
                        discard={() => {
                          setDisplayName(actor.displayName);
                          setNameError('');
                          clearNameDirty();
                        }}
                      />
                    </form>
                  </SettingsGroup>
                  {(summary.isPending || summary.isError || summary.data?.data.available) && (
                    <SettingsGroup
                      title="Email"
                      help="Get overdue cards, today’s deadlines and unread mentions and assignments in one email."
                    >
                      {summary.isPending ? (
                        <SettingsLoading rows={1} />
                      ) : summary.isError ? (
                        <ErrorNote error={summary.error} onRetry={() => void summary.refetch()} />
                      ) : (
                        <SettingRow
                          label="Daily summary"
                          help={
                            <div id="summaryHelp">
                              <p>Around 9 am, only when something needs you.</p>
                              {summary.data.data.enabled && (
                                <p>
                                  Uses your time zone from when you turned it on. This browser is on{' '}
                                  {Intl.DateTimeFormat().resolvedOptions().timeZone}.
                                </p>
                              )}
                              <p>If we hit the daily limit, anyone we skip gets priority tomorrow.</p>
                              {changeSummary.isError && (
                                <ErrorNote text="We couldn’t confirm the change. Please try again." />
                              )}
                            </div>
                          }
                        >
                          <Switch
                            label="Daily summary"
                            on={summary.data.data.enabled}
                            change={(value) => changeSummary.mutate(value)}
                            busy={changeSummary.isPending}
                            description="summaryHelp"
                          />
                        </SettingRow>
                      )}
                    </SettingsGroup>
                  )}
                  <SettingsGroup title="Your projects" help="Open a project or check your role.">
                    <ul className="pref-list projects-access" aria-label="Projects you can open">
                      {projects.map((p) => {
                        const mark = marks.get(p.id) ?? p.name.slice(0, 2).toUpperCase();
                        return (
                          <li key={p.id}>
                            <Link href={'/project?id=' + encodeURIComponent(p.id)}>
                              <span
                                className={`workspace-avatar${mark.length > 2 ? ' is-wide' : ''}`}
                                aria-hidden="true"
                              >
                                {mark}
                              </span>
                              <span className="pref-project-name">{p.name}</span>
                              <StatusPill>{ROLE_META[normalizeRole(p.role)].label}</StatusPill>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                    {!projects.length && <p className="pref-pad">You have no projects yet.</p>}
                  </SettingsGroup>
                  <SettingsGroup title="Sessions" help="Manage where you’re signed in.">
                    <SettingRow label="This browser" action>
                      <button className="btn" type="button" disabled={endingAll} onClick={() => void signOut()}>
                        Sign out
                      </button>
                    </SettingRow>
                    <SettingRow
                      label="All devices"
                      action
                      help={
                        <>
                          <p>
                            Sign out everywhere closes Flowboard in every browser, including this one. Disconnect
                            apps in Integrations to stop their access.
                          </p>
                          {endAllError && (
                            <p className="field-error" role="alert">
                              {endAllError}
                            </p>
                          )}
                        </>
                      }
                    >
                      <button
                        className="btn"
                        type="button"
                        disabled={endingAll}
                        aria-busy={endingAll}
                        onClick={() => void endAll()}
                      >
                        {endingAll ? 'Signing out…' : 'Sign out everywhere'}
                      </button>
                    </SettingRow>
                  </SettingsGroup>
                </>
              )}
              {tab === 'workspace' && (
                <WorkspacePreferences
                  actorId={actor?.id ?? ''}
                  workspaces={state.status === 'ready' ? state.session.ownedWorkspaces : []}
                  currentWorkspaceId={project?.workspaceId}
                />
              )}
              {tab === 'appearance' && (
                <>
                  <SettingsGroup title="Theme" help="Saved in this browser.">
                    <div className="pref-themes" role="group" aria-label="Theme">
                      {(['light', 'dark'] as const).map((choice) => (
                        <button
                          key={choice}
                          className="btn pref-theme"
                          type="button"
                          aria-pressed={shell.theme === choice}
                          onClick={() => {
                            if (shell.theme !== choice) shell.toggleTheme();
                          }}
                        >
                          <span className="pref-preview" data-theme={choice} aria-hidden="true">
                            <span />
                            {['backlog', 'progress', 'completed'].map((tone, index) => (
                              <span key={tone} style={{ background: 'var(--col-' + tone + ')' }}>
                                <i />
                                {index !== 1 && <i />}
                              </span>
                            ))}
                          </span>
                          <span className="pref-inline">
                            {choice === 'light' ? 'Light' : 'Dark'}
                            {shell.theme === choice && <Icon name="check-circle" />}
                          </span>
                        </button>
                      ))}
                    </div>
                  </SettingsGroup>
                  <SettingsGroup title="Keyboard" help="Choose whether a single key can run a command.">
                    <ShortcutPreference />
                  </SettingsGroup>
                </>
              )}
            </>
          )}
        </section>
      </div>
      {board && editable && (
        <ColumnsDialog
          readOnly={!!board.isArchived || !!project?.isArchived}
          boardId={board.id}
          open={columnsOpen}
          onClose={() => setColumnsOpen(false)}
        />
      )}
      <DialogLayer
        open={leaveOpen}
        onClose={() => {
          if (!leaveBusy) setLeaveOpen(false);
        }}
        labelledBy="leaveTitle"
        describedBy="leaveCopy"
        role="alertdialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-copy">
            <h2 id="leaveTitle">{leaveCopy(project?.name ?? 'this project').title}</h2>
          </div>
        </div>
        <div className="dialog-body">
          <p id="leaveCopy" className="confirm-copy">
            {leaveCopy(project?.name ?? 'this project').body}
          </p>
          {leaveError != null && (
            <ErrorNote error={leaveError} ctx={{ role }} focusOnMount onRetry={() => void leave()} />
          )}
        </div>
        <footer className="dialog-foot">
          <span className="spacer" />
          <button
            className="btn"
            type="button"
            data-autofocus
            onClick={() => setLeaveOpen(false)}
            disabled={leaveBusy}
          >
            Stay in project
          </button>
          <button className="btn danger" type="button" onClick={() => void leave()} disabled={leaveBusy}>
            {leaveBusy ? 'Leaving…' : leaveCopy(project?.name ?? '').confirm}
          </button>
        </footer>
      </DialogLayer>
      <DialogLayer
        open={archiveOpen}
        onClose={() => {
          if (!lifecycleBusy) setArchiveOpen(false);
        }}
        labelledBy="archiveTitle"
        describedBy="archiveCopy"
        role="alertdialog"
      >
        <div className="dialog-head">
          <div className="dialog-head-copy">
            <h2 id="archiveTitle">{project?.isArchived ? 'Reopen this project?' : 'Archive this project?'}</h2>
          </div>
        </div>
        <div className="dialog-body">
          <p id="archiveCopy" className="confirm-copy">
            {project?.isArchived
              ? `Reopening ${project?.name} lets people create, edit, move and comment on cards again.`
              : `${project?.name} becomes read-only. Everyone can still read its boards, cards, comments and images, but nobody can add or change anything, invite people or change settings until you reopen it. Due dates keep counting. Nothing is deleted.`}
          </p>
          {lifecycleError && (
            <p className="form-error" role="alert">
              {lifecycleError}
            </p>
          )}
        </div>
        <footer className="dialog-foot">
          <span className="spacer" />
          <button
            className="btn"
            type="button"
            data-autofocus
            onClick={() => setArchiveOpen(false)}
            disabled={lifecycleBusy}
          >
            Cancel
          </button>
          <button
            className={`btn ${project?.isArchived ? 'primary' : 'danger'}`}
            type="button"
            onClick={() => void changeLifecycle()}
            disabled={lifecycleBusy}
          >
            {lifecycleBusy ? 'Working…' : project?.isArchived ? 'Reopen project' : 'Archive project'}
          </button>
        </footer>
      </DialogLayer>
    </>
  );
}

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="pref-layout">
          <SettingsLoading rows={7} />
          <SectionSkeleton tab="project" />
        </div>
      }
    >
      <SettingsScreen />
    </Suspense>
  );
}
