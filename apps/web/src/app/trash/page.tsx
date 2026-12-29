'use client';

import { useActiveProject } from '@/lib/active-project';
import '../desktop-pages.css';
import { SelectMenu } from '@/components/ui/select-menu';
import { LoadingRows } from '@/components/ui/loading-rows';
import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TrashRow, TrashListResponse } from '@flowboard/contracts';
import { api, ApiError } from '@/lib/api';
import { useCursorFeed } from '@/lib/cursor-feed';
import { usePollKeys } from '@/components/polling';
import { FeedControls } from '@/components/ui/feed-controls';
import { ErrorNote } from '@/components/ui/error-note';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { defaultRestoreColumn, restoreColumns, trashEmptyState, type ColumnOption } from '@/lib/restore-destination';
import { canInitiateTrashRestore } from '@/lib/trash-restore';
import { toastFailure } from '@/lib/toast-failure';
import { describeError } from '@/lib/errors';
import { can, normalizeRole } from '@/lib/roles';
import { useProjectBoards } from '@/lib/portfolio';
import { useSession } from '@/lib/session';
import { Icon } from '@/components/ui/icon';
import { useToast } from '@/components/ui/toasts';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const dateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function windowState(remaining: number): 'expired' | 'soon' | 'available' {
  return remaining <= 0 ? 'expired' : remaining <= 3_600_000 ? 'soon' : 'available';
}

function timeLeft(remaining: number): string {
  if (remaining <= 0) return 'Recovery window ended';
  const minutes = Math.max(1, Math.ceil(remaining / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m remaining` : `${minutes}m remaining`;
}

function TrashScreen() {
  const { state } = useSession();
  const actorId=state.status==='ready'?state.session.actor.id:'';
  const toast = useToast();
  const queryClient = useQueryClient();
  const projects = useMemo(() => (state.status === 'ready' ? state.session.accessibleProjects : []).filter((p) => can(normalizeRole(p.role), 'manageBoard')), [state]);
  const asked = useSearchParams().get('project');
  const [projectId, setProjectId] = useState('');
  const { projectId: sidebarId } = useActiveProject();
  // A project named in the address never falls back to another project's trash.
  const project = projectId || asked ? projects.find((p) => p.id === (projectId || asked)) : projects.find((p) => p.id === sidebarId) ?? projects[0];
  const [q, setQ] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(id); }, []);

  const queryKey=useMemo(()=>['trash',project?.id,actorId] as const,[project?.id,actorId]);
  const trash=useCursorFeed<TrashRow,TrashListResponse & {receivedAt:number}>(queryKey,async(cursor,signal)=>({...await api.listProjectTrash(project!.id,{cursor,signal}),receivedAt:Date.now()}),!!project&&!!actorId);
  usePollKeys([queryKey],!!project&&!!actorId);
  const boards = useProjectBoards(project?.id ?? null);
  const boardName = (id: string) => boards.data?.find((b) => b.id === id)?.name ?? 'Board';
  const clock = trash.data?.pages.at(-1);
  const skew = clock ? new Date(clock.serverNow).getTime()-clock.receivedAt : 0;
  const rows = trash.items.slice().sort((a, b) => new Date(a.restoreUntil).getTime() - new Date(b.restoreUntil).getTime());
  const remainingOf = (row: TrashRow) => new Date(row.restoreUntil).getTime() - (now + skew);
  const needle = q.trim().toLowerCase();
  const filtered = rows.filter((row) => !needle || `${row.title} ${boardName(row.boardId)} ${project?.name ?? ''}`.toLowerCase().includes(needle));
  const restorable = rows.filter((r) => remainingOf(r) > 0).length;
  const expiring = rows.filter((r) => windowState(remainingOf(r)) === 'soon').length;

  // A card whose column was deleted needs a destination: the picker opens, preselecting the first column.
  const [pick, setPick] = useState<{ row: TrashRow; columns: ColumnOption[]; columnId: string } | null>(null);
  const [pickFailure, setPickFailure] = useState<unknown>(null);
  const restore = useMutation({
    mutationFn: (arg: { row: TrashRow; toColumnId?: string }) => api.restoreCard(arg.row.id, { expectedVersion: arg.row.version, expectedBoardVersion: arg.row.structureVersion, ...(arg.toColumnId ? { toColumnId: arg.toColumnId } : {}) }),
    onSuccess: (_d, { row }) => { setPick(null); setPickFailure(null); toast(`“${row.title}” restored`, { icon: 'restore' }); void queryClient.invalidateQueries({ queryKey: ['trash'] }); void queryClient.invalidateQueries({ queryKey: ['board'] }); },
    onError: async (error, { row, toColumnId }) => {
      void queryClient.invalidateQueries({ queryKey: ['trash'] });
      if (error instanceof ApiError && (error.code === 'RESTORE_DESTINATION_REQUIRED' || (toColumnId && error.code === 'INVALID_DESTINATION'))) {
        let columns = restoreColumns(error.details, undefined);
        if (!columns.length) {
          try { columns = restoreColumns(undefined, (await api.getBoardSnapshot(row.boardId, { cardLimitPerColumn: 1 })).data.columns); } catch { /* the picker explains below */ }
        }
        setPickFailure(toColumnId ? error : null);
        setPick({ row, columns, columnId: defaultRestoreColumn(columns) });
        return;
      }
      toastFailure(toast, error, { item: row.title, role: normalizeRole(project?.role), boardName: boardName(row.boardId) });
    },
  });

  const empty = trashEmptyState({ ready: state.status === 'ready', projects: state.status === 'ready' ? state.session.accessibleProjects.length : 0, manageable: projects.length });
  if (empty === 'no-projects' || empty === 'not-allowed') {
    return (
      <div className="recovery-denied">
        <div className="ph-empty">
          <span className="ph-empty-mark" aria-hidden="true"><Icon name={empty === 'no-projects' ? 'folder' : 'lock'} /></span>
          <h3>{empty === 'no-projects' ? 'You have no projects yet' : 'Trash is for Owners and Managers'}</h3>
          <p>{empty === 'no-projects' ? 'Deleted cards from your projects will show up here.' : 'Ask an Owner or Manager if a card was deleted by mistake.'}</p>
          <Link className="btn" href="/projects">Browse projects</Link>
        </div>
      </div>
    );
  }

  const waiting = !!project && trash.isPending;
  return (
    <div id="trashContent">
      <header className="recovery-heading"><div><h1>Trash</h1><p>Restore cards within 24 hours of deletion.</p></div><Link className="btn recovery-project-link" href="/projects"><Icon name="folder" />Browse projects</Link></header>
      <section className="recovery-overview" aria-label="Recovery overview">
        <span className="overview-mark"><Icon name="restore" /></span>
        <div className="overview-copy"><strong>{waiting ? '—' : rows.length}</strong><span>deleted cards</span></div>
        <div className="overview-separator" aria-hidden="true" />
        <div className="overview-metric available"><Icon name="check-circle" /><span><strong>{waiting ? '—' : restorable}</strong> within window</span></div>
        <div className={`overview-metric soon${expiring ? ' is-active' : ''}`}><Icon name="clock" /><span><strong>{waiting ? '—' : expiring}</strong> expiring soon</span></div>
      </section>
      <section className="recovery-queue" aria-labelledby="trashTitle">
        <div className="recovery-queue-head"><div><h2 id="trashTitle">Deleted cards</h2></div><span className="recovery-count">{waiting ? '—' : filtered.length} {filtered.length === 1 ? 'card' : 'cards'}</span></div>
        <div className="recovery-toolbar">
          <label className="recovery-search" htmlFor="trashSearch"><Icon name="search" /><span className="sr-only">Search deleted cards</span><input className="control" type="search" id="trashSearch" placeholder="Search deleted cards" autoComplete="off" value={q} onChange={(event) => setQ(event.target.value)} /></label>
          <label className="recovery-filter"><span className="sr-only">Project</span>
            <SelectMenu variant="toolbar" id="trashProject" label="Filter by project" value={project?.id ?? ''} onChange={value => { setProjectId(value); setQ(''); }} options={projects.map((p) => ({ value: p.id, label: p.name }))} />
          </label>
          <button className="btn ghost recovery-clear" type="button" hidden={!needle} onClick={() => setQ('')}>Clear filters</button>
        </div>
        <div className="recovery-results"><span aria-live="polite">{needle ? `${filtered.length} matching ${filtered.length === 1 ? 'card' : 'cards'}` : 'Deleted cards'}</span><span>Nearest deadline first</span></div>
        <div id="trashList">
          {trash.isPending && project && <LoadingRows label="Loading deleted cards…" />}
          {trash.isError && <ErrorNote error={trash.error} ctx={{ role: normalizeRole(project?.role) }} onRetry={() => void trash.refetch()} />}
          {trash.isSuccess && filtered.length === 0 && (
            <div className="recovery-empty"><Icon name="trash" /><strong>{needle ? 'No matching cards' : 'Trash is empty'}</strong><span>{needle ? 'Try a different search.' : 'Nothing has been deleted in this project recently.'}</span>{needle && <button type="button" onClick={() => setQ('')}>Clear filters</button>}</div>
          )}
          {filtered.map((row) => {
            const remaining = remainingOf(row);
            const key = windowState(remaining);
            const label = key === 'expired' ? 'Window ended' : key === 'soon' ? 'Expiring soon' : 'Within window';
            const pct = Math.max(0, Math.min(100, (remaining / WINDOW_MS) * 100));
            return (
              <article key={row.id} className="recovery-row" data-status={key}>
                <span className="item-mark" aria-hidden="true"><Icon name="trash" /></span>
                <div className="item-main">
                  <div className="item-title"><strong>{row.title}</strong>{row.key && <span className="item-key">{row.key}</span>}</div>
                  <div className="item-context"><span>{project?.name}</span><span aria-hidden="true">/</span><span>{boardName(row.boardId)}</span><span aria-hidden="true">·</span><span>Deleted by {row.actor?.displayName ?? 'Unknown'}</span></div>
                  <div className="item-deadline"><Icon name="calendar" /><span>Deleted {dateTime(row.deletedAt)}</span><span aria-hidden="true">·</span><span>Deadline {dateTime(row.restoreUntil)}</span></div>
                </div>
                <div className="item-window"><span className="window-status"><Icon name="clock" />{label}</span><strong>{timeLeft(remaining)}</strong><span className="window-track" aria-hidden="true"><span style={{ width: `${pct}%` }} /></span></div>
                <button className="restore-preview" type="button" disabled={!canInitiateTrashRestore(row, remaining, !!project?.isArchived) || restore.isPending} title={row.blockedReason === 'destination_missing' ? 'Choose a column to restore into' : row.blockedReason ? `Cannot restore: ${row.blockedReason.replace(/_/g, ' ')}` : undefined} onClick={() => restore.mutate({ row })}><Icon name="restore" /> Restore</button>
              </article>
            );
          })}
        </div>
        <FeedControls name="deleted cards" queryKey={queryKey} feed={trash} loaded={rows.length} />
      </section>
            <p className="recovery-foot"><Icon name="info" />Restored cards return to their original board. Search looks only at the cards loaded here.</p>
      <DialogLayer open={!!pick && pick.row.projectId===project?.id && !!actorId} onClose={() => { if (!restore.isPending) setPick(null); }} labelledBy="restoreTitle" describedBy="restoreCopy">
        {pick && (
          <>
            <div className="dialog-head"><div className="dialog-head-copy"><h2 id="restoreTitle">Pick a column to restore into</h2><p id="restoreCopy">“{pick.row.title}” was in a column that no longer exists. Choose where it should go.</p></div></div>
            <div className="dialog-body">
              {pick.columns.length > 0 ? (
                <div className="dialog-field">
                  <label htmlFor="restoreColumn">Column</label>
                  <SelectMenu variant="field" id="restoreColumn" autoFocus value={pick.columnId} onChange={value => setPick({ ...pick, columnId: value })} options={pick.columns.map((c) => ({ value: c.id, label: c.name }))} />
                </div>
              ) : <ErrorNote text="This board has no columns to restore into. Add a column on the board, then try again." />}
              {pickFailure != null && <ErrorNote error={pickFailure} ctx={{ item: pick.row.title }} focusOnMount />}
            </div>
            <footer className="dialog-foot">
              <span className="spacer" />
              <button className="btn" type="button" onClick={() => setPick(null)} disabled={restore.isPending}>Cancel</button>
              <button className="btn primary" type="button" disabled={!pick.columnId || restore.isPending} onClick={() => restore.mutate({ row: pick.row, toColumnId: pick.columnId })}>{restore.isPending ? 'Restoring…' : 'Restore card'}</button>
            </footer>
          </>
        )}
      </DialogLayer>
    </div>
  );
}

export default function TrashPage() {
  return <Suspense fallback={<LoadingRows label="Loading trash…" title />}><TrashScreen /></Suspense>;
}
