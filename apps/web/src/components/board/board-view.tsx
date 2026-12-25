'use client';

import { pickFocusTarget } from '@/lib/inert-lock';
import { projectAccess } from '@/lib/project-access';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useRouter } from '@/lib/guarded-router';
import { useRememberLocation } from '@/lib/last-location';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BoardSnapshotData, CardSummary, ColumnSummary, CreateCardInput, PersonDisplay, PlacementInput } from '@flowboard/contracts';
import { api, ApiError } from '@/lib/api';
import { NEW_CARD_EVENT } from '@/lib/app-events';
import { singleKeysEnabled } from '@/lib/shortcuts';
import { undoSessions, type UndoRequest } from '@/lib/move-undo-state';
import { quickAddSessions } from '@/lib/quick-add-state';
import { useAssignablePeople } from '@/lib/assignee-people';
import { BoardDuplicatesDialog } from './duplicate-card-dialogs';
import { SavedBoardViews } from './saved-board-views';
import { savedBoardViewsKey } from '@/lib/saved-board-views';
import { originalUndoInput } from '@/lib/card-drafts';
import { discardRefusedRows } from '@/lib/feed-state';
import { createRetainedCommand } from '@/lib/retained-command';
import { toastFailure } from '@/lib/toast-failure';
import { describeError } from '@/lib/errors';
import { boardQueryOptions } from '@/lib/queries';
import { applyBoardPages, boardPageGeneration, columnPageKey, mergeColumnCards, placementAtIndex, serverBoardFilters, type ColumnPages } from '@/lib/board-pages';
import { BoardLifecycleDialog } from './board-lifecycle-dialog';
import { daysUntil } from '@/lib/dates';
import { EMPTY_FILTERS, filtersActive, neighbours, optimisticMove, sortedCards, toneFor, type Filters } from '@/lib/board-model';
import { can, normalizeRole, ROLE_META } from '@/lib/roles';
import { formatBoardsParam, parseBoardsParam, readMemory, resolveSelection, sectionPermissions, showSwitcher, writeMemory } from '@/lib/board-selection';
import { BoardSwitcher } from './board-switcher';
import { addTarget, addableBoards, boardTone, cardBoardMap, mergeColumns, planMove, type MergeSource, type MergedColumn } from '@/lib/board-merge';
import { useSession } from '@/lib/session';
import { Icon } from '@/components/ui/icon';
import { formatPersonName } from '@/lib/person-name';
import { NewBoardDialog } from '@/components/ui/new-board-dialog';
import { EditBoardDialog } from '@/components/ui/edit-board-dialog';
import { InviteDialog } from '@/components/ui/invite-dialog';
import { ColumnsDialog } from './columns-dialog';
import { ActionMenu } from '@/components/ui/action-menu';
import { Avatar } from '@/components/ui/avatar';
import { useToast } from '@/components/ui/toasts';
import { PollAge, usePolling, usePollHold, usePollKeys } from '@/components/polling';
import { useShell } from '@/components/shell/shell-context';
import { CardDetailDrawer } from '@/components/board/card-detail-drawer';
import { BoardColumn, type DropTarget } from './board-column';
import { MoveDialog } from './move-dialog';
import type { CardStyle } from './board-card';

/** Cards in display order. A merged column is already ordered (board, then position); a single board sorts as it always did. */
const displayCards = (column: ColumnSummary, merged: boolean) => (merged ? column.cards : sortedCards(column));

interface WorkspaceProps { boardIds: string[]; toolbarLead?: ReactNode }

/**
 * One board, or several merged into one set of columns (matched by column name). With one board every rule below
 * collapses to the old single-board behaviour. In a merged view each card still belongs to exactly one board: edits,
 * moves, comments, versions, permissions and polling all go through that board.
 */
function BoardWorkspace({ boardIds, toolbarLead }: WorkspaceProps) {
  const merged = boardIds.length > 1;
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const shell = useShell();
  const { state } = useSession();
  const cardId = params.get('card');
  const view: 'board' | 'list' = params.get('view') === 'list' ? 'list' : 'board';
  const cardStyle: CardStyle = params.get('cards') === 'glass' ? 'glass' : 'focus';

  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [queryText, setQueryText] = useState('');
  useEffect(() => { const timer = window.setTimeout(() => setQueryText(filters.q.trim()), 200); return () => window.clearTimeout(timer); }, [filters.q]);
  const queryFilters = useMemo(() => serverBoardFilters({ ...filters, q: queryText }), [queryText, filters.priority, filters.assignees, filters.due]);
  const [columnPages, setColumnPages] = useState<ColumnPages>({});
  const pageControllers = useRef(new Map<string, AbortController>());
  const [optimistic, setOptimistic] = useState<{ card: CardSummary; boardId: string; toColumnId: string; index: number } | null>(null);
  const filterIdentity = JSON.stringify(queryFilters);
  useEffect(() => () => { pageControllers.current.forEach((controller) => controller.abort()); pageControllers.current.clear(); }, [filterIdentity]);
  // "/" focuses the card search on this board, unless one-letter shortcuts are turned off in Settings.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (!singleKeysEnabled() || event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || el?.closest('input, textarea, select, [contenteditable="true"], dialog, [role="dialog"]')) return;
      event.preventDefault();
      document.getElementById('searchInput')?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const wantsSearch = params.get('search') === '1';
  useEffect(() => {
    if (!wantsSearch) return;
    const timer = window.setTimeout(() => {
      document.getElementById('searchInput')?.focus();
      const next = new URLSearchParams(window.location.search); next.delete('search');
      window.history.replaceState(null, '', `${pathname}?${next.toString()}`);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [wantsSearch, pathname]);
  const [menu, setMenu] = useState<null | 'assignee' | 'due'>(null);
  const [composerColumn, setComposerColumn] = useState<string | null>(null);
  const [addBoardPick, setAddBoardPick] = useState<string | null>(null);
  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [editBoardOpen, setEditBoardOpen] = useState(false);
  const [lifecycleOpen, setLifecycleOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const duplicateTrigger = useRef<HTMLButtonElement>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [quickAddBusy, setQuickAddBusy] = useState(false);
  const [quickAddError, setQuickAddError] = useState('');
  const actorId=state.status==='ready'?state.session.actor.id:'';
  const boardIdentity=JSON.stringify(boardIds);
  const viewsKey = savedBoardViewsKey(actorId, boardIds);
  const quickSession=useMemo(()=>quickAddSessions.forBoards(actorId,boardIds),[actorId,boardIdentity]);
  const undoSession=useMemo(()=>undoSessions.forBoards(actorId,boardIds),[actorId,boardIdentity]);
  const undoRequest=useSyncExternalStore(undoSession.subscribe,undoSession.get,undoSession.get);
  const [undoBusy,setUndoBusy]=useState(false);
  const quickState=useSyncExternalStore(quickSession.subscribe,quickSession.get,quickSession.get);
  const quickDrafts=quickState.drafts;const quickAddUnresolved=quickState.unresolved;
  const setQuickDrafts=quickSession.setDrafts;const setQuickAddUnresolved=quickSession.setUnresolved;
  const [draftRecoveryColumn,setDraftRecoveryColumn]=useState('');
  const quickAddCommands={current:quickSession.commands};
  const [moveCard, setMoveCard] = useState<CardSummary | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [dropHint, setDropHint] = useState('');
  const returnFocus = useRef<HTMLElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // The sidebar's New card button and the N key open the quick add here. Set on each render once the board is usable.
  const newCard = useRef<(() => void) | null>(null);
  newCard.current = null;
  useEffect(() => {
    const onNewCard = (event: Event) => { if (!newCard.current) return; event.preventDefault(); newCard.current(); };
    window.addEventListener(NEW_CARD_EVENT, onNewCard);
    return () => window.removeEventListener(NEW_CARD_EVENT, onNewCard);
  }, []);
  /** Matching cards in the result on screen; null without filters. It waits for the next result, like the cards do. */
  const settledMatch = useRef<number | null>(null);
  useEffect(() => {
    if (!dropHint) return;
    const timer = window.setTimeout(() => setDropHint(''), 6000);
    return () => window.clearTimeout(timer);
  }, [dropHint]);

  const { pokeSoon } = usePolling();
  const boardQueries = useQueries({ queries: boardIds.map((id) => ({...boardQueryOptions(id, queryFilters),enabled:state.status==='ready'})) });
  const boardQuery = boardQueries[0]!;
  const snapshot = state.status==='ready' && !(boardQuery.error instanceof ApiError&&[401,403,404].includes(boardQuery.error.status)) ? boardQuery.data : undefined;
  const boardId = boardIds[0]!;
  useRememberLocation(snapshot?.board.projectId, snapshot?.board.id ?? null);
  const filtersPending = filters.q.trim() !== queryText || boardQueries.some((query) => query.isPlaceholderData);
  const refresh = useCallback((id?: string) => {
    if (id) void queryClient.invalidateQueries({ queryKey: ['board', id] });
    else for (const each of boardIds) void queryClient.invalidateQueries({ queryKey: ['board', each] });
    pokeSoon(1000);
  }, [queryClient, boardIds, pokeSoon]);

  usePollKeys(boardIds.map((id) => boardQueryOptions(id, queryFilters).queryKey), state.status==='ready');

  const project = state.status === 'ready' ? state.session.accessibleProjects.find((p) => p.id === snapshot?.board.projectId) : undefined;
  const role = normalizeRole(project?.role);
  const projectArchived = !!project?.isArchived;
  const filterPeopleQueries = useQueries({ queries: boardIds.map((id) => ({
    queryKey: ['board-filter-people', id, state.status === 'ready' ? state.session.actor.id : ''],
    queryFn: async () => (await api.listProjectPeople(snapshot!.board.projectId, 'assignee', { boardId: id })).data,
    enabled: !!snapshot && state.status === 'ready',
    staleTime: 30_000,
  })) });
  // Own drafts live separately; a refused read must erase the protected board even while a draft is unsaved.
  const lostOf = (q: (typeof boardQueries)[number]) => q.error instanceof ApiError && [401, 403, 404].includes(q.error.status);

  const refusedKeys=boardQueries.flatMap((q,index)=>lostOf(q)?[boardQueryOptions(boardIds[index]!,queryFilters).queryKey]:[]);
  const refusedSignature=JSON.stringify(refusedKeys);
  useEffect(()=>{for(const key of JSON.parse(refusedSignature))queryClient.getQueryCache().find({queryKey:key,exact:true})?.setState({data:undefined});if(refusedSignature!=='[]'||state.status!=='ready'){setColumnPages({});setOptimistic(null);}},[refusedSignature,state.status,queryClient]);

  // Boards that have data and are still reachable; a board that failed or vanished never blanks the others.
  const live = boardQueries.map((q, i) => ({ id: boardIds[i]!, index: i, query: q, data: q.data, lost: q.isError && lostOf(q) })).filter((b) => state.status==='ready'&&b.data&&!b.lost);
  const dataKey = live.map((b) => `${b.id}:${b.query.dataUpdatedAt}`).join('|');
  const boardInfo = useMemo(() => {
    const map = new Map<string, { id: string; name: string; index: number; snap: BoardSnapshotData; canEdit: boolean; canMove: boolean; isArchived: boolean }>();
    for (const b of live) {
      const archived = !!b.data!.board.isArchived || projectArchived;
      const perms = sectionPermissions(can(role, 'edit'), can(role, 'move'), !!b.data!.board.isArchived, projectArchived);
      let snap = applyBoardPages(b.data!, columnPages, queryFilters);
      if (optimistic?.boardId === b.id && snap.columns.find((column) => column.id === optimistic.card.columnId)?.cards.some((card) => card.id === optimistic.card.id && card.version === optimistic.card.version)) snap = optimisticMove(snap, optimistic.card, optimistic.toColumnId, optimistic.index);
      map.set(b.id, { id: b.id, name: snap.board.name, index: b.index, snap, isArchived: archived, ...perms });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey, role, projectArchived, columnPages, queryFilters, optimistic]);
  const infos = [...boardInfo.values()];
  const sources: MergeSource[] = useMemo(() => infos.map((i) => ({ id: i.id, name: i.name, isArchived: i.isArchived, columns: i.snap.columns })), [infos]);
  const columns: MergedColumn[] = useMemo(() => (sources.length ? mergeColumns(sources) : []), [sources]);
  const boardOfCard = useMemo(() => cardBoardMap(sources), [sources]);
  const cardIndex = useMemo(() => {
    const map = new Map<string, { card: CardSummary; boardId: string; column: MergedColumn }>();
    for (const column of columns) for (const card of column.cards) map.set(card.id, { card, boardId: boardOfCard.get(card.id) ?? boardId, column });
    return map;
  }, [columns, boardOfCard, boardId]);
  const people = useMemo(() => {
    const map = new Map<string, PersonDisplay>();
    for (const i of infos) for (const p of i.snap.people) if (!map.has(p.id) || p.activeInProject) map.set(p.id, p);
    for (const query of filterPeopleQueries) if (!query.isError) for (const p of query.data ?? []) map.set(p.id, p);
    return map;
  }, [infos, filterPeopleQueries]);
  const canEditCard = useCallback((card: CardSummary) => boardInfo.get(boardOfCard.get(card.id) ?? boardId)?.canEdit ?? false, [boardInfo, boardOfCard, boardId]);
  const canMoveCard = useCallback((card: CardSummary) => boardInfo.get(boardOfCard.get(card.id) ?? boardId)?.canMove ?? false, [boardInfo, boardOfCard, boardId]);
  const addBoards = useMemo(() => addableBoards(infos, (i) => i.canEdit), [infos]);
  const draftedBoardId = composerColumn ? quickDrafts[composerColumn]?.assignment?.boardId : undefined;
  const addBoardId = addBoards.find((b) => b.id === draftedBoardId)?.id
    ?? addBoards.find((b) => b.id === addBoardPick)?.id ?? addBoards[0]?.id ?? null;
  const canEdit = addBoards.length > 0;
  const quickPeople = useAssignablePeople(snapshot?.board.projectId, addBoardId, canEdit && composerColumn !== null);
  const canMove = infos.some((i) => i.canMove);
  const filtering = filtersActive(filters);
  const chipFor = (card: CardSummary) => {
    if (!merged) return null;
    const info = boardInfo.get(boardOfCard.get(card.id) ?? '');
    return info ? { name: info.name, tone: boardTone(info.index) } : null;
  };

  useEffect(() => {
    const onDown = (event: MouseEvent) => { if (!(event.target as Element).closest('.filter-wrap')) setMenu(null); };
    document.addEventListener('click', onDown);
    return () => document.removeEventListener('click', onDown);
  }, []);

  const setParam = useCallback((key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value); else next.delete(key);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [params, pathname, router]);

  const snapOf = useCallback((id: string) => {
    const base = queryClient.getQueryData<BoardSnapshotData>(boardQueryOptions(id, queryFilters).queryKey);
    return base ? applyBoardPages(base, columnPages, queryFilters) : undefined;
  }, [queryClient, queryFilters, columnPages]);

  const moveMutation = useMutation({
    mutationFn: async ({ card, boardId: id, toColumnId, placement }: { card: CardSummary; boardId: string; toColumnId: string; index: number; placement: PlacementInput }) => {
      const canonical = (await api.getCardPlacement(id, toColumnId, placement)).data;
      return api.moveCard(card.id, {
        toColumnId: canonical.toColumnId, previousCardId: canonical.previousCardId, nextCardId: canonical.nextCardId,
        expectedVersion: card.version, expectedBoardVersion: canonical.structureVersion,
      });
    },
    onMutate: async (intent) => {
      await queryClient.cancelQueries({ queryKey: ['board', intent.boardId] });
      setOptimistic(intent);
    },
    onError: (error) => { toastFailure(toast, error, { role, projectName: project?.name }); },
    onSettled: async (_data, _error, vars) => {
      try { await queryClient.invalidateQueries({ queryKey: ['board', vars.boardId] }); }
      finally { setOptimistic(null); pokeSoon(1000); }
    },
  });

  // Do not swap the board under a drag or an optimistic move; the poll result is applied after the drop.
  usePollHold(dragId !== null || moveMutation.isPending);

  const retryUndo=useCallback(async(request:UndoRequest)=>{setUndoBusy(true);try{await request.command.run(request.input,(original,key)=>api.undoCardMove(request.cardId,original,key));undoSession.set(null);toast('Move undone.');refresh(request.boardId);}catch(error){if(request.command.unresolved())undoSession.set(request);else undoSession.set(null);toastFailure(toast,error,{role,projectName:project?.name});refresh(request.boardId);}finally{setUndoBusy(false);}},[undoSession,toast,refresh,role,project?.name]);

  /** Moves a card inside its own board: `toColumnId` is that board's own column id, `index` counts that column's cards without the moving one. */
  const performMove = useCallback(async (card: CardSummary, id: string, toColumnId: string, index: number, placement?: PlacementInput) => {
    const snap = snapOf(id);
    const from = snap?.columns.find((column) => column.id === card.columnId);
    const dest = snap?.columns.find((column) => column.id === toColumnId);
    if (!snap || !from || !dest || filtersPending || undoRequest || undoBusy) throw new Error('Wait for the current board to finish loading.');
    const moved = await moveMutation.mutateAsync({ card, boardId: id, toColumnId, index, placement: placement ?? placementAtIndex(dest, card.id, index, filtering) });
    window.setTimeout(() => pickFocusTarget(null, () => document.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(card.id)}"] .card-open`), () => document.getElementById('boardTitle'))?.focus({ preventScroll: true }), 100);
    const originalVersion=moved.data.version;
    const undoCommand=createRetainedCommand<{expectedVersion:number;expectedBoardVersion:number}>();
    toast(`${card.title} moved to ${dest.name}`, { icon: 'move', undo: typeof originalVersion==='number' ? () => {
      const boardVersion=snapOf(id)?.board.structureVersion;
      if(boardVersion===undefined){toast('Reload this board before undoing the move.',{icon:'alert'});return;}
      const input=originalUndoInput(originalVersion,boardVersion)!;
      void retryUndo({cardId:card.id,boardId:id,input,command:undoCommand});
    } : undefined });
  }, [snapOf, filtering, filtersPending, moveMutation, toast, refresh, role, project?.name, retryUndo, undoRequest, undoBusy]);

  /** A card dropped on a (merged) column: map it to its own board's column of that name, or say why not. */
  const dropCard = useCallback((cardIdToMove: string, columnId: string, index: number) => {
    const entry = cardIndex.get(cardIdToMove);
    const target = columns.find((c) => c.id === columnId);
    if (!entry || !target || !boardInfo.get(entry.boardId)?.canMove || moveMutation.isPending || filtersPending) return;
    const info = boardInfo.get(entry.boardId)!;
    const others = displayCards(target, merged).filter((c) => c.id !== cardIdToMove);
    const plan = planMove({ card: entry.card, boardId: entry.boardId, boardName: info.name, target, others, index, boardOf: (id) => boardOfCard.get(id) });
    if (!plan.ok) { setDropHint(plan.hint); return; }
    setDropHint('');
    // Back in the same visible place: saving would move the card past cards the filter hides.
    const own = displayCards(target, merged).filter((c) => boardOfCard.get(c.id) === entry.boardId);
    if (filtering && plan.toColumnId === entry.card.columnId && own[plan.index]?.id === cardIdToMove) return;
    void performMove(entry.card, plan.boardId, plan.toColumnId, plan.index).catch(() => undefined);
  }, [cardIndex, columns, boardInfo, merged, boardOfCard, filtering, performMove]);

  const addCard = useCallback(async (columnId: string, title: string, priority: string, assigneeIds: string[]) => {
    const info = boardInfo.get(addBoardId ?? '');
    const column = columns.find((c) => c.id === columnId);
    if (!info || !column) return;
    const target = merged ? addTarget(info.snap.columns, column.name) : { columnId, columnName: column.name, fallback: false };
    if (!target) return;
    setQuickAddBusy(true);
    setQuickAddError('');
    let command = quickAddCommands.current.get(columnId);
    if (!command) { command = createRetainedCommand(); quickAddCommands.current.set(columnId, command); }
    try {
      const res = await command.run({ boardId: info.id, input: {
        title,
        description: '',
        priority: priority as CardSummary['priority'],
        columnId: target.columnId,
        dueDate: null,
        assigneeIds,
        placement: 'first',
        expectedBoardVersion: info.snap.board.structureVersion,
      } }, (original, key) => api.createCard(original.boardId, original.input, key));
      setQuickAddUnresolved(null);
      setQuickDrafts((all) => ({ ...all, [columnId]: { title: '', priority: '' } }));
      setComposerColumn(null);
      refresh(info.id);
      toast(merged ? `Card added to ${info.name}, in ${target.columnName}${target.fallback ? ` (it has no “${column.name}” column)` : ''}` : `Card added to ${target.columnName}`, {
        icon: 'check',
        undo: can(role, 'manageBoard') ? () => {
          const board = snapOf(info.id)?.board ?? info.snap.board;
          api.softDeleteCard(res.data.id, { expectedVersion: res.data.version ?? 1, expectedBoardVersion: board.structureVersion })
            .then(() => { toast('Card removed.'); refresh(info.id); })
            .catch((error) => { toastFailure(toast, error, { role, projectName: project?.name }); refresh(info.id); });
        } : undefined,
      });
    } catch (error) {
      const unresolved = command.unresolved();
      setQuickAddUnresolved(unresolved ? columnId : null);
      setQuickAddError(unresolved ? `${describeError(error)} This card may already be saved. Try again before you edit it; you will not get a second copy.` : describeError(error));
      refresh(info.id);
    } finally {
      setQuickAddBusy(false);
    }
  }, [boardInfo, addBoardId, columns, merged, refresh, toast, snapOf]);

  // Drag and drop: the position comes from the pointer; the API receives previous/next neighbours.
  // The dragged id lives in a ref so dragover/drop work even before React re-renders; state only drives visuals.
  const dragRef = useRef<string | null>(null);
  const onDragStart = (card: CardSummary, event: DragEvent<HTMLElement>) => {
    if (moveMutation.isPending || filtersPending) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', card.id);
    dragRef.current = card.id;
    requestAnimationFrame(() => setDragId(dragRef.current));
  };
  const clearDrag = () => { dragRef.current = null; setDragId(null); setDrop(null); };
  const indexFromY = (zone: HTMLElement, clientY: number) => {
    const others = Array.from(zone.querySelectorAll<HTMLElement>('.card')).filter((el) => el.dataset.cardId !== dragRef.current);
    for (let i = 0; i < others.length; i += 1) {
      const rect = others[i]!.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return i;
    }
    return others.length;
  };
  const indexFromPointer = (zone: HTMLElement, event: DragEvent<HTMLElement>) => indexFromY(zone, event.clientY);
  const draggedMovable = () => { const entry = dragRef.current ? cardIndex.get(dragRef.current) : null; return !!entry && canMoveCard(entry.card); };
  const onDragOverZone = (columnId: string, event: DragEvent<HTMLElement>) => {
    if (!dragRef.current || !draggedMovable()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const index = indexFromPointer(event.currentTarget, event);
    setDrop((current) => (current?.columnId === columnId && current.index === index ? current : { columnId, index }));
  };
  const onDragLeaveColumn = (columnId: string, event: DragEvent<HTMLElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDrop((current) => (current?.columnId === columnId ? null : current));
  };
  const onDropZone = (columnId: string, event: DragEvent<HTMLElement>) => {
    const id = dragRef.current;
    if (!id || !draggedMovable()) return;
    event.preventDefault();
    const index = indexFromPointer(event.currentTarget, event);
    clearDrag();
    dropCard(id, columnId, index);
  };

  // Proposed enhancement (docs/UI_PARITY_REPORT.md P-033): long-press drag for touch screens, opt-in with ?touchdrag=1.
  // HTML5 drag-and-drop does not start from touch, so this drives the same drop state from pointer events.
  // The Move dialog stays the default touch path.
  const touchEnabled = params.get('touchdrag') === '1' && canMove && !moveMutation.isPending && !filtersPending && view === 'board';
  const touchRef = useRef<{ cardId: string; x: number; y: number; timer: number | null; active: boolean; ghost: HTMLElement | null; cardEl: HTMLElement } | null>(null);
  const endTouch = useCallback(() => {
    const t = touchRef.current;
    if (!t) return;
    if (t.timer) window.clearTimeout(t.timer);
    t.ghost?.remove();
    t.cardEl.removeAttribute('data-touch-drag');
    t.cardEl.setAttribute('draggable', 'true');
    touchRef.current = null;
    dragRef.current = null;
    setDragId(null);
    setDrop(null);
  }, []);
  useEffect(() => {
    if (!touchEnabled) return;
    // Once a drag is active the page must not scroll under the finger.
    const block = (event: TouchEvent) => { if (touchRef.current?.active) event.preventDefault(); };
    document.addEventListener('touchmove', block, { passive: false });
    return () => { document.removeEventListener('touchmove', block); endTouch(); };
  }, [touchEnabled, endTouch]);
  const touchTarget = (x: number, y: number) => {
    const column = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('section.column');
    return column ? { column, columnId: column.dataset.columnId ?? '' } : null;
  };
  const onBoardPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (!touchEnabled || event.pointerType !== 'touch') return;
    const target = event.target as HTMLElement;
    const cardEl = target.closest<HTMLElement>('.card');
    if (!cardEl || target.closest('button.card-move')) return;
    const touchedId = cardEl.dataset.cardId;
    if (!touchedId) return;
    const touched = cardIndex.get(touchedId);
    if (!touched || !canMoveCard(touched.card)) return;
    cardEl.setAttribute('data-touch-drag', 'pending');
    cardEl.setAttribute('draggable', 'false'); // keep native drag from competing with the long-press
    const state = { cardId: touchedId, x: event.clientX, y: event.clientY, timer: null as number | null, active: false, ghost: null as HTMLElement | null, cardEl };
    touchRef.current = state;
    state.timer = window.setTimeout(() => {
      state.active = true;
      dragRef.current = touchedId;
      setDragId(touchedId);
      navigator.vibrate?.(10);
      const rect = cardEl.getBoundingClientRect();
      const ghost = cardEl.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, margin: '0', pointerEvents: 'none', zIndex: '120', opacity: '0.92', boxShadow: 'var(--shadow-lg)', transform: 'rotate(1.5deg)' });
      ghost.removeAttribute('data-card-id');
      ghost.removeAttribute('draggable');
      document.body.appendChild(ghost);
      state.ghost = ghost;
      cardEl.setAttribute('data-touch-drag', 'active');
    }, 380);
  };
  const onBoardPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const t = touchRef.current;
    if (!t || event.pointerType !== 'touch') return;
    if (!t.active) {
      if (Math.hypot(event.clientX - t.x, event.clientY - t.y) > 10) endTouch(); // the finger is scrolling
      return;
    }
    if (t.ghost) {
      t.ghost.style.transform = `translate(${event.clientX - t.x}px, ${event.clientY - t.y}px) rotate(1.5deg)`;
    }
    const hit = touchTarget(event.clientX, event.clientY);
    if (!hit) { setDrop(null); return; }
    const index = indexFromY(hit.column, event.clientY);
    setDrop((current) => (current?.columnId === hit.columnId && current.index === index ? current : { columnId: hit.columnId, index }));
  };
  const onBoardPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    const t = touchRef.current;
    if (!t || event.pointerType !== 'touch') return;
    if (!t.active) { endTouch(); return; }
    const hit = touchTarget(event.clientX, event.clientY);
    const touchedId = t.cardId;
    const index = hit ? indexFromY(hit.column, event.clientY) : 0;
    endTouch();
    if (hit) dropCard(touchedId, hit.columnId, index);
  };

  const openCard = (card: CardSummary, trigger: HTMLElement) => {
    returnFocus.current = trigger;
    const next = new URLSearchParams(params.toString());
    next.set('card', card.id);
    if (merged) next.set('cardBoard', card.boardId);
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const closeCard = useCallback(() => {
    const next = new URLSearchParams(params.toString());
    next.delete('card');
    next.delete('cardBoard');
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    // A deep link (?card=) has no remembered trigger: fall back to the card's own button, then the board heading.
    const remembered = returnFocus.current;
    const closing = cardId;
    requestAnimationFrame(() => pickFocusTarget(
      remembered,
      () => (closing ? document.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(closing)}"] .card-open`) : null),
      () => document.getElementById('boardTitle'),
    )?.focus({ preventScroll: true }));
  }, [params, pathname, router, cardId]);

  if (boardQueries.every((q) => q.isPending)) return <div role="status" className="state-note">Loading board…</div>;
  const lostAccess = boardQuery.error instanceof ApiError && [401, 403, 404].includes(boardQuery.error.status);
  // A failed background poll keeps the board on screen (the status banner explains it); only a lost board or a first-load failure replaces it.
  // The session is polled: removed from the project while looking at its board.
  if (snapshot && state.status === 'ready' && projectAccess(state.session.accessibleProjects, snapshot.board.projectId).kind === 'removed') {
    return (
      <section role="alert" className="board-unavailable" style={{ display: 'block' }}>
        <h1>You no longer have access</h1>
        <p>You were removed from this project, so its boards are not available to you anymore.</p>
        <Link className="btn" href="/projects">Back to projects</Link>
      </section>
    );
  }
  if (!infos.length || (!merged && (!snapshot || (boardQuery.isError && lostAccess)))) {
    const status = boardQuery.error instanceof ApiError ? boardQuery.error.status : 0;
    return (
      <section role="alert" className="board-unavailable" style={{ display: 'block' }}>
        <h1>{status === 401 ? 'You are signed out' : 'Board unavailable'}</h1>
        <p>{status === 401 ? 'Sign in to open this board.' : status === 403 || status === 404 ? 'This board is not available to your current account or project.' : describeError(boardQuery.error)}</p>
        {status === 401 ? <Link className="btn" href="/signin">Sign in</Link> : <Link className="btn" href="/projects">Back to projects</Link>}
        {status !== 401 && status !== 403 && status !== 404 && <button type="button" className="btn" onClick={() => void boardQuery.refetch()}>Try again</button>}
      </section>
    );
  }

  const first = infos[0]!;
  const primarySnap = first.snap;
  // An archived project freezes every board in it, exactly like an archived board.
  const board = projectArchived ? { ...primarySnap.board, isArchived: true } : primarySnap.board;
  const allCards = columns.flatMap((c) => c.cards);
  const total = merged ? infos.reduce((n, i) => n + i.snap.totals.activeCardCount, 0) : primarySnap.totals.activeCardCount;
  const notDone = allCards.filter((c) => cardIndex.get(c.id)?.column.category !== 'done');
  const sumTotal = (key: 'overdueCount' | 'dueSoonCount', fallback: number) => (infos.every((i) => i.snap.totals[key] != null) ? infos.reduce((n, i) => n + (i.snap.totals[key] ?? 0), 0) : fallback);
  const overdue = sumTotal('overdueCount', notDone.filter((c) => c.dueDate && (daysUntil(c.dueDate,boardInfo.get(c.boardId)?.snap.asOfDate??null) ?? 0) < 0).length);
  const soon = sumTotal('dueSoonCount', notDone.filter((c) => c.dueDate && (daysUntil(c.dueDate,boardInfo.get(c.boardId)?.snap.asOfDate??null) ?? -1) >= 0 && (daysUntil(c.dueDate,boardInfo.get(c.boardId)?.snap.asOfDate??null) ?? 99) <= 7).length);
  const visibleColumns = columns.filter((column) => !filters.column || column.name.trim().toLowerCase() === filters.column);
  const visibleCount = visibleColumns.reduce((sum, column) => sum + column.matchingCardCount, 0);
  const strandedDrafts = Object.entries(quickDrafts).filter(([id, draft]) => (draft.title || draft.priority) && !columns.some((column) => column.id === id));
  const selectedAssignees = filters.assignees;
  const assignable = [...people.values()].filter((p) => p.activeInProject);
  const quickAddFirst = columns[0]?.id ?? null;
  const unhealthy = boardQueries.map((q, i) => ({ id: boardIds[i]!, name: boardInfo.get(boardIds[i]!)?.name ?? 'A board', lost: q.isError && lostOf(q), error: q.isError })).filter((b) => b.error);
  const addNoteFor = (column: ColumnSummary) => {
    if (!merged || !addBoardId) return '';
    const info = boardInfo.get(addBoardId);
    const t = info ? addTarget(info.snap.columns, column.name) : null;
    return info && t?.fallback ? `${info.name} has no “${column.name}” column. The card will go to its first column, “${t.columnName}”.` : '';
  };
  const moveInfo = moveCard ? boardInfo.get(boardOfCard.get(moveCard.id) ?? moveCard.boardId) : null;
  const moveColumns = moveInfo ? [...moveInfo.snap.columns].sort((a, b) => a.position - b.position) : [];
  const drawerInfo = cardId ? boardInfo.get(params.get('cardBoard') ?? boardOfCard.get(cardId) ?? boardId) ?? first : null;

  const loadMore = async (id: string, columnId: string) => {
    const snap = snapOf(id); const column = snap?.columns.find((candidate) => candidate.id === columnId);
    if (!snap || !column?.nextCursor || pageControllers.current.has(columnPageKey(id, columnId))) return;
    const key = columnPageKey(id, columnId); const generation = boardPageGeneration(snap, queryFilters);
    const previous = columnPages[key]?.generation === generation ? columnPages[key] : undefined;
    const controller = new AbortController(); pageControllers.current.set(key, controller);
    setColumnPages((all) => ({ ...all, [key]: { generation, cards: previous?.cards ?? [], nextCursor: column.nextCursor, pending: true } }));
    try {
      const page = await api.listBoardCards(id, { columnId, query: queryFilters.titleQuery, priority: queryFilters.priority, assigneeId: queryFilters.assigneeId, due: queryFilters.due as 'overdue' | 'today' | 'upcoming' | 'none' | undefined, cursor: column.nextCursor, limit: 50 }, controller.signal);
      if (page.nextCursor === column.nextCursor) throw new ApiError(409, 'STALE_CURSOR', 'The card cursor did not advance.');
      const current = queryClient.getQueryData<BoardSnapshotData>(boardQueryOptions(id, queryFilters).queryKey);
      if (!current || boardPageGeneration(current, queryFilters) !== generation) return;
      setColumnPages((all) => ({ ...all, [key]: { generation, cards: mergeColumnCards(previous?.cards ?? [], page.data), nextCursor: page.nextCursor, pending: false } }));
    } catch (error) {
      if (controller.signal.aborted) {
        setColumnPages((all) => all[key]?.generation === generation ? { ...all, [key]: { ...all[key]!, pending: false } } : all);
        return;
      }
      setColumnPages((all) => ({ ...all, [key]: { generation, cards: previous?.cards ?? [], nextCursor: column.nextCursor, pending: false, error } }));
    } finally { if (pageControllers.current.get(key) === controller) pageControllers.current.delete(key); }
  };
  // The Clear filters buttons disappear once used, so focus goes to the board title instead of being lost.
  const clearFilters = () => { setFilters(EMPTY_FILTERS); document.getElementById('boardTitle')?.focus({ preventScroll: true }); };
  const clearDisabled = quickAddBusy || !!quickAddUnresolved;
  const moveLocked = moveMutation.isPending || filtersPending;
  if (!filtersPending) settledMatch.current = filtering ? visibleCount : null;
  const matching = settledMatch.current;
  const boardEmpty = filtering && matching === 0 && total > 0 && !composerColumn;
  const reloadBoard = (id: string) => {
    setColumnPages((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !key.startsWith(`${id}:`))));
    refresh(id);
  };

  const openComposer = (columnId: string, trigger?: HTMLElement) => {
    if (!canEdit || quickAddBusy) return;
    if (quickAddUnresolved) {
      setComposerColumn(quickAddUnresolved);
      requestAnimationFrame(() => document.getElementById(`quickAdd-${quickAddUnresolved}`)?.focus());
      return;
    }
    if (trigger) returnFocus.current = trigger;
    setQuickAddError('');
    setComposerColumn(columnId);
  };

  if (canEdit && quickAddFirst) newCard.current = () => { if (filtering) setFilters(EMPTY_FILTERS); openComposer(quickAddFirst, document.activeElement instanceof HTMLElement ? document.activeElement : undefined); };

  return (
    <>
      {undoRequest&&<p className="note" role="status">We could not confirm that Undo worked. Try it again before you move another card. <button className="btn sm" type="button" disabled={undoBusy||state.status!=='ready'} onClick={()=>void retryUndo(undoRequest)}>Try Undo again</button></p>}
      <NewBoardDialog readOnly={projectArchived} projectId={board.projectId} role={role} open={newBoardOpen} onClose={() => setNewBoardOpen(false)} />
      {can(role, 'invite') && !board.isArchived && <InviteDialog projectId={board.projectId} projectName={project?.name ?? 'this project'} actorRole={role} open={inviteOpen} onClose={() => setInviteOpen(false)} />}
      {!merged && can(role, 'manageBoard') && <ColumnsDialog readOnly={board.isArchived} boardId={board.id} open={columnsOpen} onClose={() => setColumnsOpen(false)} />}
      {!merged && can(role, 'manageBoard') && <BoardLifecycleDialog board={primarySnap.board} open={lifecycleOpen} projectArchived={projectArchived} onClose={() => setLifecycleOpen(false)} onChanged={() => { refresh(board.id); void queryClient.invalidateQueries({ queryKey: ['boards', board.projectId] }); }} />}
      {!merged && role === 'owner' && <EditBoardDialog readOnly={board.isArchived} board={board} open={editBoardOpen} onClose={() => setEditBoardOpen(false)} />}
      {duplicatesOpen && actorId && infos.length > 0 && <BoardDuplicatesDialog actorId={actorId}
        boards={infos.map((info) => ({ id: info.id, name: info.name }))}
        onClose={() => setDuplicatesOpen(false)} onOpenCard={(card) => {
          const trigger = duplicateTrigger.current;
          if (!trigger) return;
          setDuplicatesOpen(false);
          openCard(card, trigger);
        }} />}
      <section className="board-head" aria-labelledby="boardTitle">
        <div className="board-title-row">
          <div className="board-heading">
            <button className="icon-btn menu-btn" ref={shell.menuRef} type="button" aria-label={shell.navVisible ? 'Hide navigation' : 'Show navigation'} aria-controls="rail" aria-expanded={shell.navVisible} title={shell.navVisible ? 'Hide navigation' : 'Show navigation'} onClick={shell.toggleNav}>
              <Icon name="menu" />
            </button>
            <h1 id="boardTitle" tabIndex={-1} title={merged ? infos.map((i) => i.name).join(', ') : board.name}>{merged ? `${infos.length} boards merged` : board.name}</h1>
            <PollAge />
            {board.isArchived && !merged && <span id="boardReadOnly">{projectArchived ? 'Project archived · read-only' : 'Archived · read-only'}</span>}
            {!merged && role === 'owner' && !board.isArchived && (
              <button className="icon-btn edit-board-btn" type="button" aria-label="Edit board name and description" title="Edit board" onClick={() => setEditBoardOpen(true)}>
                <Icon name="edit" />
              </button>
            )}
          </div>
          <div className="board-actions">
            <div className="view-switch" role="group" aria-label="Card view" data-view={view}>
              <button type="button" aria-label="List view" aria-pressed={view === 'list'} aria-controls="board" onClick={() => setParam('view', 'list')}>
                <Icon name="list" /><span className="view-label">List</span>
              </button>
              <button type="button" aria-label="Board view" aria-pressed={view === 'board'} aria-controls="board" onClick={() => setParam('view', null)}>
                <Icon name="board" /><span className="view-label">Board</span>
              </button>
            </div>
            <span className="sr-only" aria-live="polite">{view === 'list' ? 'List' : 'Board'} view</span>
            {canEdit && (
              <button className="btn primary" type="button" aria-label="Add card" title="Add card" onClick={(event) => { if (filtering) setFilters(EMPTY_FILTERS); if (quickAddFirst) openComposer(quickAddFirst, event.currentTarget); }}>
                <Icon name="plus" /><span className="action-label">Add card</span>
              </button>
            )}
            <ActionMenu
              label="Board actions"
              triggerRef={shell.fullscreenRef}
              items={[
                ...(can(role, 'manageBoard') && !board.isArchived ? [{ kind: 'button' as const, label: 'New board', icon: 'plus', onSelect: () => setNewBoardOpen(true) }] : []),
                ...(!merged && can(role, 'manageBoard') && !board.isArchived ? [{ kind: 'button' as const, label: 'Edit columns', icon: 'columns', onSelect: () => setColumnsOpen(true) }] : []),
                ...(!merged && can(role, 'manageBoard') ? [{ kind: 'button' as const, label: primarySnap.board.isArchived ? 'Reopen board' : 'Archive board', icon: 'archive', disabled: projectArchived, hint: projectArchived ? 'Reopen the project first.' : undefined, onSelect: () => setLifecycleOpen(true) }] : []),
                { kind: 'link' as const, label: 'Project overview', icon: 'folder', href: `/project?id=${encodeURIComponent(board.projectId)}` },
                ...(can(role, 'invite') && !board.isArchived ? [{ kind: 'button' as const, label: 'Invite people', icon: 'user-plus', onSelect: () => setInviteOpen(true) }] : []),
                { kind: 'button' as const, label: shell.fullscreen ? 'Exit fullscreen' : 'Fullscreen', icon: shell.fullscreen ? 'minimize' : 'maximize', onSelect: () => shell.toggleFullscreen() },
              ]}
            />
          </div>
        </div>

        {!merged && board.description && <p className="board-description" id="boardDescription">{board.description}</p>}

        {merged && (
          <ul className="board-legend" aria-label="Boards in this view">
            {boardIds.map((id, i) => {
              const info = boardInfo.get(id);
              const bad = unhealthy.find((u) => u.id === id);
              return (
                <li key={id} className="board-legend-item" data-tone={boardTone(i)}>
                  <i aria-hidden="true" />
                  <span className="board-legend-name">{info?.name ?? 'Board'}</span>
                  <span className="board-legend-count">{info ? `${info.snap.totals.activeCardCount} cards` : ''}</span>
                  {info && !can(role, 'edit') ? <span className="role-chip">{ROLE_META[role].label}</span> : null}
                  {info?.isArchived ? <span className="role-chip">Read-only</span> : null}
                  {bad ? <span className="board-legend-warn" role="status">{bad.lost ? 'No longer available' : 'Could not refresh'}</span> : null}
                </li>
              );
            })}
          </ul>
        )}

        <div className="toolbar" aria-label="Board tools" ref={toolbarRef}>
          {toolbarLead}
          <div className={`search-field${filters.q ? ' has-value' : ''}`}>
            <Icon name="search" className="icon-sm" />
            <label className="sr-only" htmlFor="searchInput">Search cards</label>
            <input id="searchInput" type="search" placeholder="Search titles…" maxLength={100} autoComplete="off" disabled={quickAddBusy || !!quickAddUnresolved} value={filters.q} onChange={(event) => setFilters((f) => ({ ...f, q: event.target.value }))} />
            <button className="clear-search" type="button" disabled={quickAddBusy || !!quickAddUnresolved} aria-label="Clear search" onClick={() => setFilters((f) => ({ ...f, q: '' }))}><Icon name="x" className="icon-sm" /></button>
          </div>

          <div className="filter-wrap">
            <button className={`filter-btn${selectedAssignees.length ? ' has-active' : ''}`} type="button" aria-label={`Filter by assignee${selectedAssignees.length ? `, ${selectedAssignees.length} selected` : ''}`} title="Filter by assignee" aria-expanded={menu === 'assignee'} aria-controls="assigneeMenu" onClick={() => setMenu((m) => (m === 'assignee' ? null : 'assignee'))}>
              <Icon name="users" /><span className="sr-only">Assignees</span>
              <span className="badge" hidden={selectedAssignees.length === 0}>{selectedAssignees.length}</span>
              <Icon name="chevron-down" className="icon-sm" />
            </button>
            <div className="filter-menu" id="assigneeMenu" hidden={menu !== 'assignee'}>
              <h2>Assigned to</h2>
              {assignable.map((person) => (
                <label key={person.id} className="filter-option">
                  <input type="radio" name="boardAssigneeFilter" disabled={quickAddBusy || !!quickAddUnresolved} checked={selectedAssignees.includes(person.id)} onChange={() => setFilters((f) => ({ ...f, assignees: [person.id] }))} />{' '}
                  <Avatar id={person.id} name={formatPersonName(person)} avatarUrl={person.avatarUrl} /> {formatPersonName(person)}
                </label>
              ))}
              <label className="filter-option"><input type="radio" name="boardAssigneeFilter" disabled={quickAddBusy || !!quickAddUnresolved} checked={!selectedAssignees.length} onChange={() => setFilters((f) => ({ ...f, assignees: [] }))} />Anyone</label>
            </div>
          </div>

          <div className="filter-wrap">
            <button className={`filter-btn${filters.due !== 'any' ? ' has-active' : ''}`} type="button" aria-label="Filter by due date" title="Filter by due date" aria-expanded={menu === 'due'} aria-controls="dueMenu" onClick={() => setMenu((m) => (m === 'due' ? null : 'due'))}>
              <Icon name="calendar" /><span className="sr-only">Due date</span>
              <span className="badge" hidden={filters.due === 'any'}>1</span>
              <Icon name="chevron-down" className="icon-sm" />
            </button>
            <div className="filter-menu" id="dueMenu" hidden={menu !== 'due'}>
              <h2>Due date</h2>
              {([['any', 'Any date'], ['overdue', 'Overdue'], ['today', 'Due today'], ['upcoming', 'After today'], ['none', 'No due date']] as const).map(([value, label]) => (
                <label key={value} className="filter-option"><input type="radio" name="dueFilter" disabled={quickAddBusy || !!quickAddUnresolved} checked={filters.due === value} onChange={() => setFilters((f) => ({ ...f, due: value }))} /> {label}</label>
              ))}
            </div>
          </div>

          <label className="card-style-control"><span>Priority</span><select aria-label="Filter by priority" value={filters.priority} disabled={quickAddBusy || !!quickAddUnresolved} onChange={(event) => setFilters((f) => ({ ...f, priority: event.target.value as Filters['priority'] }))}>
            <option value="any">Any priority</option>{['none', 'low', 'medium', 'high', 'urgent'].map((priority) => <option key={priority} value={priority}>{priority[0]!.toUpperCase() + priority.slice(1)}</option>)}
          </select></label>
          <label className="card-style-control"><span>Column</span><select aria-label="Filter by column" value={filters.column} disabled={quickAddBusy || !!quickAddUnresolved} onChange={(event) => setFilters((f) => ({ ...f, column: event.target.value }))}>
            <option value="">All columns</option>{columns.map((column) => <option key={column.id} value={column.name.trim().toLowerCase()}>{column.name}</option>)}
          </select></label>
          {actorId && <SavedBoardViews key={viewsKey} storageKey={viewsKey} filters={filters}
            columnNames={columns.map((column) => column.name.trim().toLowerCase())}
            disabled={quickAddBusy || !!quickAddUnresolved} onApply={setFilters} />}
          {actorId && infos.length > 0 && <button ref={duplicateTrigger} className="btn ghost sm" type="button"
            disabled={quickAddBusy || !!quickAddUnresolved} onClick={() => setDuplicatesOpen(true)}>
            <Icon name="copy" />Duplicates
          </button>}
          <div className="toolbar-spacer" />
          {view === 'board' && (
            <label className="card-style-control">
              <span>Cards</span>
              <select aria-label="Card appearance" value={cardStyle} onChange={(event) => setParam('cards', event.target.value === 'glass' ? 'glass' : null)}>
                <option value="focus">Focus</option>
                <option value="glass">Soft glass</option>
              </select>
            </label>
          )}
          <button className="clear-filters" disabled={clearDisabled} type="button" data-idle={!filtering || undefined} onClick={clearFilters}>Clear all</button>
          <div className="board-status" role="group" aria-label="Cards in this view">
            <span className="board-busy" aria-hidden="true" data-idle={!moveLocked || undefined}>Updating</span>
            <div className="summary-overview"><h2>{matching === null ? <><span>{total}</span> cards</> : <><strong>{matching}</strong> of {total} match</>}</h2></div>
            <span className="sr-only" aria-live="polite">{matching === null ? '' : `${matching} of ${total} cards match`}</span>
            <div className="distribution" role="group" aria-label={columns.map((c) => `${c.name}: ${c.activeCardCount}`).join(', ')}>
              {columns.filter((c) => c.activeCardCount > 0).map((c) => {
                const detail = `${c.name}\n${c.activeCardCount} card${c.activeCardCount === 1 ? '' : 's'} · ${Math.round((c.activeCardCount / Math.max(total, 1)) * 1000) / 10}% of all ${total} cards`;
                return <span key={c.id} className={`dist-${toneFor(c)}`} style={{ flex: c.activeCardCount }} tabIndex={0} role="img" aria-label={detail} data-tooltip={detail} />;
              })}
            </div>
            <div className="summary-health">
              {overdue > 0 && <span className="summary-note is-overdue" role="img" tabIndex={0} aria-label={`${overdue} overdue card${overdue === 1 ? '' : 's'}`} data-tooltip={`${overdue} overdue card${overdue === 1 ? '' : 's'}`}><Icon name="clock-alert" /><span>{overdue}</span></span>}
              {soon > 0 && <span className="summary-note" role="img" tabIndex={0} aria-label={`${soon} cards due in the next 7 days`} data-tooltip={`${soon} cards due in the next 7 days`}><Icon name="calendar-clock" /><span>{soon}</span></span>}
            </div>
          </div>
        </div>
        <p className="drop-hint" role="status" hidden={!dropHint}>{dropHint}</p>
      </section>
      {boardEmpty && (
        <div className="board-no-match"><div>
          <strong>No cards match your filters</strong>
          <button className="btn sm" type="button" disabled={clearDisabled} onClick={clearFilters}>Clear filters</button>
        </div></div>
      )}

      <section
        className={`board${view === 'list' ? ' is-list' : ''}`}
        id="board"
        data-card-style={cardStyle}
        aria-label={`${merged ? 'Merged boards' : board.name} ${view === 'list' ? 'list' : 'board'}`}
        onPointerDown={onBoardPointerDown}
        onPointerMove={onBoardPointerMove}
        onPointerUp={onBoardPointerUp}
        onPointerCancel={endTouch}
      >
        {visibleColumns.map((column) => (
          <BoardColumn
            key={column.id}
            column={column}
            asOfDateForCard={(card)=>boardInfo.get(card.boardId)?.snap.asOfDate??null}
            shown={displayCards(column, merged)}
            filtering={filtering}
            view={view}
            cardStyle={cardStyle}
            people={people}
            canEdit={canEdit}
            canMove={canMove}
            canMoveCard={canMoveCard}
            moveLocked={moveLocked}
            boardEmpty={boardEmpty}
            clearDisabled={clearDisabled}
            onClearFilters={clearFilters}
            cardChip={chipFor}
            addBoards={merged ? addBoards.map((b) => ({ id: b.id, name: b.name })) : undefined}
            addBoardId={addBoardId ?? undefined}
            onAddBoard={(id) => {
              if (id === addBoardId) return;
              setAddBoardPick(id);
              setQuickDrafts((all) => {
                const draft = all[column.id];
                return draft?.assignment ? { ...all, [column.id]: { ...draft, assignment: undefined } } : all;
              });
            }}
            quickPeople={quickPeople.data}
            quickPeoplePending={quickPeople.isPending}
            quickPeopleError={quickPeople.isError}
            onRetryQuickPeople={() => void quickPeople.refetch()}
            pageSources={[...column.sources.entries()].filter(([, source]) => !!source.nextCursor).map(([id, source]) => {
              const info = boardInfo.get(id)!; const page = columnPages[columnPageKey(id, source.id)]; const current = page?.generation === boardPageGeneration(info.snap, queryFilters) ? page : undefined;
              return { boardId: id, columnId: source.id, name: info.name, pending: filtersPending || (current?.pending ?? false), error: current?.error };
            })}
            onLoadMore={(id, columnId) => void loadMore(id, columnId)}
            onReloadBoard={reloadBoard}
            pagesReset={Array.from(column.sources.keys()).some((id) => { const info = boardInfo.get(id)!; const source = column.sources.get(id)!; const previous = columnPages[columnPageKey(id, source.id)]; return !!previous && previous.generation !== boardPageGeneration(info.snap, queryFilters); })}
            addNote={addNoteFor(column)}
            dragId={dragId}
            drop={drop}
            composerOpen={composerColumn === column.id}
            quickAddBusy={quickAddBusy}
            quickAddUnresolved={quickAddUnresolved === column.id}
            quickAddError={composerColumn === column.id ? quickAddError : ''}
            quickAddDraft={quickDrafts[column.id] ?? { title: '', priority: '' }}
            onQuickAddDraft={(patch) => setQuickDrafts((all) => ({ ...all, [column.id]: { ...(all[column.id] ?? { title: '', priority: '' }), ...patch } }))}
            onOpenComposer={openComposer}
            onCloseComposer={() => { setComposerColumn(null); const t = returnFocus.current; requestAnimationFrame(() => (t?.isConnected ? t : document.querySelector<HTMLElement>(`[data-column-id="${CSS.escape(column.id)}"] [data-add-card]`))?.focus({ preventScroll: true })); }}
            onQuickAdd={(columnId, title, priority, ids) => void addCard(columnId, title, priority, ids)}
            onOpenCard={openCard}
            onMoveCard={(card, trigger) => { returnFocus.current = trigger; setMoveCard(card); }}
            onDragStart={onDragStart}
            onDragEnd={clearDrag}
            onDragOverZone={onDragOverZone}
            onDragLeaveColumn={onDragLeaveColumn}
            onDropZone={onDropZone}
          />
        ))}
      </section>
      {columns.length === 0 && <p className="state-note">This board has no columns yet.</p>}
      {strandedDrafts.map(([id, draft]) => <section key={id} className="state-note" aria-label="Retained new-card draft">
        <h2>New-card draft kept</h2><p>Its original column is no longer available. Copy the text or choose a current column before creating it.</p>
        <label>Draft title<textarea className="control" readOnly value={draft.title} /></label><p>Priority: {draft.priority || 'not selected'}</p>
        {canEdit && columns.length > 0 && <><label>Destination column<select className="control" value={draftRecoveryColumn || columns[0]!.id} onChange={(event) => setDraftRecoveryColumn(event.target.value)}>{columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}</select></label>
          <button className="btn" type="button" disabled={!!quickAddUnresolved} onClick={(event) => {
            const target = columns.some((column) => column.id === draftRecoveryColumn) ? draftRecoveryColumn : columns[0]!.id;
            if (quickDrafts[target]?.title || quickDrafts[target]?.priority) { setDropHint('The destination already has a new-card draft. Finish or cancel that draft first.'); return; }
            setQuickDrafts((all) => { const next = { ...all, [target]: draft }; delete next[id]; return next; });
            setFilters(EMPTY_FILTERS); openComposer(target, event.currentTarget);
          }}>Use draft in selected column</button></>}
      </section>)}

      <footer className="board-foot">
        <span className="foot-role">{ROLE_META[role].label} · {ROLE_META[role].description}</span>
        <span className="sep" aria-hidden="true" />
        <span>{!canMove ? 'Open a card to view its details' : view === 'list' ? 'Use Move to change a card’s column' : merged ? 'Drag a card to another column of its own board, or use Move' : 'Drag cards, or use Move with the keyboard'}</span>
      </footer>

      <MoveDialog
        card={moveCard}
        boardId={moveInfo?.id ?? boardId}
        columns={moveColumns}
        busy={moveMutation.isPending}
        onClose={() => { setMoveCard(null); const t = returnFocus.current; requestAnimationFrame(() => t?.isConnected && t.focus({ preventScroll: true })); }}
        onConfirm={async (card, toColumnId, placement) => {
          const dest = moveColumns.find((column) => column.id === toColumnId);
          const count = dest ? sortedCards(dest).filter((candidate) => candidate.id !== card.id).length : 0;
          await performMove(card, moveInfo?.id ?? boardId, toColumnId, placement.at === 'first' ? 0 : count, placement);
          setMoveCard(null);
        }}
      />

      {cardId && drawerInfo && (
        <CardDetailDrawer
          key={cardId}
          cardId={cardId}
          expectedBoardId={drawerInfo.id}
          columns={[...drawerInfo.snap.columns].sort((a, b) => a.position - b.position)}
          people={people}
          role={drawerInfo.isArchived ? 'viewer' : role}
          boardName={drawerInfo.name}
          structureVersion={drawerInfo.snap.board.structureVersion}
          asOfDate={drawerInfo.snap.asOfDate??null}
          onClose={closeCard}
          onChanged={() => refresh(drawerInfo.id)}
          onRequestMove={(card) => { setMoveCard(card); }}
        />
      )}
    </>
  );
}

/**
 * Chooses which boards to show: one board as before, or two to six merged into one set of columns (BoardWorkspace).
 */
export function BoardView() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { state } = useSession();
  const idParam = params.get('id');
  const boardsParam = params.get('boards');
  const view: 'board' | 'list' = params.get('view') === 'list' ? 'list' : 'board';
  const cardStyle: CardStyle = params.get('cards') === 'glass' ? 'glass' : 'focus';
  const shell = useShell();

  const firstId = parseBoardsParam(boardsParam)[0] ?? idParam;
  const firstBoard = useQuery(boardQueryOptions(firstId));
  const projectId = firstBoard.data?.board.projectId ?? null;
  const signedIn = state.status === 'ready';
  const boardsQuery = useQuery({
    queryKey: ['boards', projectId],
    queryFn: async () => (await api.listProjectBoards(projectId!)).data,
    enabled: !!projectId && signedIn,
  });
  usePollKeys([['boards', projectId]], !!projectId && signedIn);
  const boards = boardsQuery.data ?? null;
  const defaultBoardId = state.status === 'ready' ? state.session.accessibleProjects.find((p) => p.id === projectId)?.defaultBoardId ?? null : null;
  const [remembered, setRemembered] = useState<string[]>([]);
  const [memoryReady, setMemoryReady] = useState(false);
  useEffect(() => { if (projectId) { setRemembered(readMemory(projectId)); setMemoryReady(true); } }, [projectId]);

  // Until the board list and the memory are known, the single ?id= is used: today's behaviour, no waiting.
  const selection = useMemo(
    () => resolveSelection({ idParam, boardsParam, remembered, boards: memoryReady ? boards : null, defaultBoardId }),
    [idParam, boardsParam, remembered, boards, memoryReady, defaultBoardId],
  );

  const write = useCallback((ids: string[], extra?: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(window.location.search);
    next.set('id', ids[0]!);
    if (ids.length > 1) next.set('boards', formatBoardsParam(ids)); else next.delete('boards');
    next.delete('card'); next.delete('cardBoard');
    extra?.(next);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }, [pathname, router]);
  // The latest choice is kept in a ref: router.replace lands a moment later, and a second quick click must build on the first.
  const latest = useRef<string[]>(selection);
  const selectionKey = formatBoardsParam(selection);
  useEffect(() => { latest.current = selection; }, [selectionKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = useCallback((ids: string[]) => { latest.current = ids; setRemembered(ids.length >= 2 ? ids : []); if (projectId) writeMemory(projectId, ids); write(ids); }, [projectId, write]);
  const update = useCallback((fn: (previous: string[]) => string[]) => choose(fn(latest.current)), [choose]);

  // Normalise the address bar once the list is known (stale ids dropped, remembered view restored) without adding history entries.
  const canonical = formatBoardsParam(selection);
  useEffect(() => {
    if (!memoryReady || !boards || !selection.length) return;
    const current = parseBoardsParam(boardsParam);
    // ?boards= with one board is an explicit choice (a board in the sidebar): leave the combined view and forget it.
    if (current.length === 1 && selection.length === 1) { setRemembered((old) => (old.length ? [] : old)); if (projectId) writeMemory(projectId, selection); write(selection); return; }
    const wantsParam = selection.length > 1;
    const same = wantsParam ? formatBoardsParam(current) === canonical && idParam === selection[0] : !boardsParam && idParam === selection[0];
    if (!same) write(selection);
    if (projectId && wantsParam) writeMemory(projectId, selection);
  }, [memoryReady, boards, selection, canonical, boardsParam, idParam, projectId, write]);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value); else next.delete(key);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  if (!selection.length) {
    return <section className="state-note"><h1>No board selected</h1><Link className="btn" href="/projects">Back to projects</Link></section>;
  }
  const switcher = showSwitcher(boards) && boards
    ? <BoardSwitcher boards={boards} selected={selection} onSwitch={(id) => choose([id])} onChange={update} />
    : null;

  return <BoardWorkspace key={formatBoardsParam(selection)} boardIds={selection} toolbarLead={switcher} />;
}
