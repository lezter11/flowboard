'use client';

import { writeClipboard } from '@/lib/write-clipboard';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import { cardDraftSessions, cardFieldsDirty, cardFieldsInput, type CardDraft } from '@/lib/card-drafts';
import { PRIORITIES, unsavedFields, unsavedSummary } from '@/lib/card-fields';
import { discardRefusedRows } from '@/lib/feed-state';
import { dialogStack, pageInertLock, pickFocusTarget } from '@/lib/inert-lock';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActivityItem, Card, CardSummary, ColumnSummary, PersonDisplay, UpdateCardInput } from '@flowboard/contracts';
import { api, ApiError } from '@/lib/api';
import { toastFailure } from '@/lib/toast-failure';
import { describeError, describeFailure, isStale } from '@/lib/errors';
import { ErrorNote } from '@/components/ui/error-note';
import { usePollKeys } from '@/components/polling';
import { dueInfo, formatShort, relativeTime } from '@/lib/dates';
import { activityActor, describeCardActivity, groupCardActivity } from '@/lib/activity';
import { DateField } from '@/components/ui/date-field';
import { ActivityDetails } from './activity-details';
import { can, ROLE_META, normalizeRole, type Role } from '@/lib/roles';
import { CardApproval } from './card-approval';
import { useAssignablePeople, useProjectPeople } from '@/lib/assignee-people';
import { EMPTY_ASSIGNEES, MAX_ASSIGNEES, NO_ACCESS_HINT, assignableList, canAddAssignee, describeIneligible, ineligibleFromFailure, peopleLoadError, ineligibleIds, namesFor, noBoardAccess, pickerState, saveBarText } from '@/lib/assignees';
import { Icon } from '@/components/ui/icon';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ActionMenu, type MenuItem } from '@/components/ui/action-menu';
import { SelectMenu } from '@/components/ui/select-menu';
import { CardExtras } from './card-additions';
import { LoadingRows } from '@/components/ui/loading-rows';
import { CardDescription } from './card-description';
import { useTickSave } from '@/lib/tick-save';
import { branchName } from '@/lib/card-copy';
import { CardImages } from './card-images';
import { columnDot, priorityDot, PropertyRow, ReadOnlyProperties, UnsavedMark } from './card-properties';
import { CardDocumentLinks } from './card-document-links';
import { CardPullRequests } from './card-pull-requests';
import { formatPersonName } from '@/lib/person-name';
import { useSession } from '@/lib/session';
import { Avatar } from '@/components/ui/avatar';
import { CardComments } from './card-comments';
import { commentSessions } from '@/lib/comment-state';
import { useCursorFeed } from '@/lib/cursor-feed';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { ChooseOriginalDialog } from './duplicate-card-dialogs';
import { useToast } from '@/components/ui/toasts';

/** How long the drawer takes to slide out; the same as its transition in detail.css. */
const DRAWER_SLIDE_MS = 160;

interface Props {
  cardId: string;
  expectedBoardId: string;
  /** What the board already shows for this card, so the drawer opens with it. Never used for editing or saving. */
  known?: CardSummary | null;
  asOfDate?:string|null;
  columns: ColumnSummary[];
  people: Map<string, PersonDisplay>;
  role: Role;
  boardName: string;
  structureVersion: number;
  onClose: () => void;
  onChanged: () => void;
  onRequestMove?: ((card: CardSummary) => void) | undefined;
}

type Draft = CardDraft;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Card detail drawer; markup follows index.html #cardDrawer and detail.js. */
export function CardDetailDrawer(props: Props) {
  const { cardId, columns, people, role, boardName, structureVersion, onClose, onChanged } = props;
  const { state: sessionState } = useSession();
  const draftActorId = sessionState.status === 'ready' ? sessionState.session.actor.id : '';
  const cardKey=useMemo(()=>['card',cardId,draftActorId] as const,[cardId,draftActorId]);
  const client=useQueryClient();
  const cardQuery = useQuery({
    queryKey: cardKey,
    queryFn: async ({signal}) => (await api.getCard(cardId,signal)).data,
    enabled:!!draftActorId,
    retry: (count, error) => !(error instanceof ApiError && [401, 403, 404].includes(error.status)) && count < 1,
  });
  usePollKeys([cardKey],!!draftActorId);
  useEffect(()=>{discardRefusedRows(client,cardKey,cardQuery.error);},[client,cardKey,cardQuery.error]);
  const panelRef = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const hasUnsavedFields = useCallback(() => cardDraftSessions.hasUnsaved(draftActorId, cardId), [draftActorId, cardId]);
  const commentSession = useMemo(() => commentSessions.forCard(draftActorId, cardId), [draftActorId, cardId]);
  const commentDirty = useSyncExternalStore(commentSession.subscribe, commentSession.hasUnsaved, commentSession.hasUnsaved);
  const [confirm, setConfirm] = useState<null | 'discard' | 'delete'>(null);

  useEffect(() => {
    const remembered=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const release=pageInertLock.acquire(document.querySelector('.app'));
    const raf = requestAnimationFrame(() => setOpen(true));
    document.body.style.overflow = 'hidden';
    return () => { cancelAnimationFrame(raf); document.body.style.overflow = ''; release(); requestAnimationFrame(()=>pickFocusTarget(remembered,()=>document.querySelector<HTMLElement>(`.card[data-card-id="${CSS.escape(cardId)}"] .card-open`),()=>document.getElementById('boardTitle'))?.focus({preventScroll:true})); };
  }, []);

  useEffect(()=>{if(!open)return;const frame=requestAnimationFrame(()=>panelRef.current?.focus({preventScroll:true}));return()=>cancelAnimationFrame(frame);},[open]);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  const finishClose = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    commentSession.close();
    setOpen(false);
    closeTimer.current = window.setTimeout(onClose, DRAWER_SLIDE_MS);
  }, [commentSession, onClose]);
  const requestClose = useCallback(() => { if (hasUnsavedFields() || commentSession.hasUnsaved()) setConfirm('discard'); else finishClose(); }, [finishClose, commentSession, hasUnsavedFields]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && !confirm && !event.defaultPrevented) { event.preventDefault(); requestClose(); return; }
    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };

  const denied=cardQuery.error instanceof ApiError&&[401,403,404].includes(cardQuery.error.status);
  const wrongBoard = !!cardQuery.data && cardQuery.data.boardId !== props.expectedBoardId;
  const visibleCard = draftActorId && !denied && !wrongBoard ? cardQuery.data : undefined;
  const gone = wrongBoard || (cardQuery.error instanceof ApiError && [403, 404].includes(cardQuery.error.status));
  const trashed = !!visibleCard && (visibleCard.state !== 'active' || visibleCard.deletedAt !== null);
  const card = trashed ? undefined : visibleCard;
  const known = draftActorId && props.known?.id === cardId && props.known.boardId === props.expectedBoardId ? props.known : null;
  const toast = useToast();
  const leftRef = useRef(false);
  useEffect(() => {
    if (leftRef.current || !open || !(gone || trashed) || hasUnsavedFields() || commentDirty) return;
    leftRef.current = true;
    setConfirm(null);
    toast(trashed ? 'This card was moved to the trash.' : 'This card was removed or you no longer have access to it.', { icon: 'alert' });
    onChanged();
    finishClose();
  }, [gone, trashed, open, commentDirty, toast, onChanged, finishClose, hasUnsavedFields]);

  if(typeof document==='undefined')return null;
  return createPortal(
    <>
      <div className={`scrim${open ? ' is-open' : ''}`} id="drawerScrim" onClick={requestClose} />
      <aside
        ref={panelRef}
        className={`drawer${open ? ' is-open' : ''}`}
        id="cardDrawer"
        role="dialog"
        aria-modal="true"
        aria-label={card ?? (cardQuery.isPending && known) ? `Card details: ${(card ?? known)!.title}` : 'Card details'}
        aria-hidden={!open}
        aria-busy={cardQuery.isPending || undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        {card ? (
          <DrawerBody
            key={`${draftActorId}:${card.id}`}
            card={card}
            asOfDate={props.asOfDate??null}
            columns={columns}
            people={people}
            role={role}
            boardName={boardName}
            commentDirty={commentDirty}
            requestClose={requestClose}
            requestDelete={() => setConfirm('delete')}
            onRequestMove={props.onRequestMove}
            onSaved={() => { void cardQuery.refetch(); onChanged(); }}
          />
        ) : (
          <>
            <header className="drawer-head">
              <div className="drawer-crumb">{cardQuery.isPending && known?.key && <><strong>{known.key}</strong><span className="sep">/</span></>}<span>{boardName}</span></div>
              <div className="drawer-head-actions">
                <button className="drawer-close" type="button" onClick={requestClose} aria-label="Close card details"><Icon name="x" className="icon-lg" /></button>
              </div>
            </header>
            <div className="drawer-scroll">
              {cardQuery.isPending && <KnownCard card={known} columns={columns} people={people} asOfDate={props.asOfDate??null} />}
              {gone || trashed ? <p role="alert" className="field-error">{trashed ? 'This card was moved to the trash.' : 'This card is no longer available on this board.'}{(hasUnsavedFields() || commentDirty) && ' Your drafts are kept in this tab.'}</p> : cardQuery.isError && <p role="alert" className="field-error">{describeError(cardQuery.error)}</p>}
            </div>
          </>
        )}
      </aside>

      <DiscardDeleteDialog
        kind={confirm}
        onCancel={() => setConfirm(null)}
        card={card ?? null}
        structureVersion={structureVersion}
        onDiscard={() => {
          cardDraftSessions.acknowledge(draftActorId, cardId);
          commentSession.acknowledge();
          setConfirm(null);
          finishClose();
        }}
        onDeleted={() => { setConfirm(null); onChanged(); finishClose(); }}
      />
    </>, document.body
  );
}

/** The card as the board knows it, while the full card loads. Text only: nothing here can be edited, so an old version can never be saved. */
function KnownCard({ card, columns, people, asOfDate }: { card: CardSummary | null; columns: ColumnSummary[]; people: Map<string, PersonDisplay>; asOfDate: string | null }) {
  return (
    <>
      <p role="status" className="sr-only">Loading card…</p>
      {card ? <>
        <div className="detail-heading">
          <div className="detail-title">{card.title}</div>
          <div className="detail-context">
            <span><i className="bone is-half" aria-hidden="true" /></span>
            <span><Icon name="clock" />Updated {relativeTime(card.updatedAt)}</span>
          </div>
        </div>
        <ReadOnlyProperties values={card} columns={columns} names={people} asOfDate={asOfDate} />
      </> : <div className="loading-block" aria-hidden="true">
        <div className="detail-heading"><i className="bone is-title" /><div className="detail-context"><i className="bone is-half" /><i className="bone is-short" /></div></div>
        <div className="prop-list">{['Status', 'Priority', 'Assignees', 'Due date'].map(label =>
          <div className="prop-row" key={label}><span className="prop-label">{label}</span><div className="prop-value"><i className="bone is-half" /></div></div>)}</div>
      </div>}
      <div className="drawer-placeholder loading-block" aria-hidden="true">
        {(!card || card.descriptionExcerpt) && <div className="detail-section"><i className="bone is-short" /><i className="bone" /><i className="bone is-half" /></div>}
        {card?.checklist && <div className="detail-section"><i className="bone is-short" />{Array.from({ length: Math.min(5, card.checklist.total) }, (_, index) => <i key={index} className="bone is-half" />)}</div>}
        {!!card?.imageCount && <div className="detail-section"><i className="bone is-short" /><div className="image-grid">{Array.from({ length: Math.min(3, card.imageCount) }, (_, index) => <i key={index} className="bone is-image" />)}</div></div>}
        {card?.approval && <div className="detail-section"><i className="bone is-short" /><i className="bone is-half" /></div>}
        <div className="detail-section placeholder-tools">{[!card?.descriptionExcerpt, !card?.checklist, !card?.imageCount, true, !card?.approval].map((empty, key) => empty && <i key={key} className="bone" />)}</div>
        <div className="detail-section"><i className="bone placeholder-tabs" /></div>
      </div>
      <LoadingRows label="Loading comments…" rows={2} />
    </>
  );
}

function DiscardDeleteDialog({ kind, onCancel, card, structureVersion, onDiscard, onDeleted }: {
  kind: null | 'discard' | 'delete'; onCancel: () => void; card: Card | null; structureVersion: number; onDiscard: () => void; onDeleted: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!card) return;
    setBusy(true);
    try {
      await api.softDeleteCard(card.id, { expectedVersion: card.version, expectedBoardVersion: structureVersion });
      toast('Card moved to trash.', { icon: 'trash' });
      onDeleted();
    } catch (error) {
      toastFailure(toast, error);
    } finally { setBusy(false); }
  };
  const isDelete = kind === 'delete';
  return (
    <DialogLayer open={kind !== null} onClose={onCancel} labelledBy="confirmTitle" describedBy="confirmCopy" role="alertdialog" className="confirm">
      <div className="dialog-head">
        <div className="dialog-head-copy">
          <div className={`confirm-icon${isDelete ? '' : ' is-calm'}`}><Icon name={isDelete ? 'alert' : 'edit'} /></div>
          <h2 id="confirmTitle">{isDelete ? 'Delete this card?' : 'Close this card?'}</h2>
          <p className="confirm-copy" id="confirmCopy">{isDelete ? `“${card?.title ?? 'This card'}” moves to the trash and can be restored for 24 hours. Comments, images and document links stay with it.` : 'What you typed stays in this tab and will be here when you open the card again. Reloading or closing the tab can lose it.'}</p>
        </div>
      </div>
      <footer className="dialog-foot">
        <span className="spacer" />
        <button className="btn" type="button" onClick={onCancel} data-autofocus>{isDelete ? 'Cancel' : 'Keep editing'}</button>
        <button className={isDelete ? 'btn danger' : 'btn'} type="button" disabled={busy} onClick={isDelete ? () => void remove() : onDiscard}>{isDelete ? 'Delete' : 'Close and keep drafts'}</button>
      </footer>
    </DialogLayer>
  );
}

function DrawerBody({ card, asOfDate, columns, people, role, boardName, commentDirty, requestClose, requestDelete, onRequestMove, onSaved }: {
  card: Card; asOfDate:string|null; columns: ColumnSummary[]; people: Map<string, PersonDisplay>; role: Role; boardName: string; commentDirty: boolean;
  requestClose: () => void; requestDelete: () => void; onRequestMove?: ((card: CardSummary) => void) | undefined; onSaved: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const {state}=useSession();const actorId=state.status==='ready'?state.session.actor.id:'';
  const session=useMemo(()=>cardDraftSessions.forCard(actorId,card),[actorId,card.id]);
  const snapshot=useSyncExternalStore(session.subscribe,session.get,session.get);
  useEffect(()=>session.observe(card),[card,session]);
  const {base,draft,conflict}=snapshot;
  const setDraft=(patch:Partial<Omit<Draft, 'columnId'>>)=>session.edit(patch);
  const unresolved=session.fields.unresolved()||session.move.unresolved();
  const [error, setError] = useState('');
  const [closedEdits, setClosedEdits] = useState(0);
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => { if (!justSaved) return; const timer = window.setTimeout(() => setJustSaved(false), 2500); return () => window.clearTimeout(timer); }, [justSaved]);
  const [duplicatePickerOpen, setDuplicatePickerOpen] = useState(false);
  const duplicatePending = snapshot.duplicatePending;
  const duplicateUnresolved = session.duplicate.unresolved();
  const duplicateLocked = duplicatePending || duplicateUnresolved;
  const duplicateMarked = !!card.duplicateOfCardId;
  const discussionRole = duplicateMarked || duplicateLocked ? 'viewer' : role;
  const [tab, setTab] = useState<'comments' | 'activity'>('comments');
  const { tick, tickPending } = useTickSave(session, (input, key) => api.updateCard(card.id, input, key), {
    saved: () => { setSaveFailure(null); setJustSaved(true); onSaved(); },
    failed: (failure) => { setSaveFailure(failure); onSaved(); },
  });
  // A tick sends the description alone, so the rest of the card stays open for editing while it saves.
  const editable = !!actorId && can(role, 'edit') && (!unresolved || tickPending) && !duplicateLocked && !duplicateMarked;
  const [assignOpen, setAssignOpen] = useState(false);
  const [assigneeFilter, setAssigneeFilter] = useState('');
  const assignButton = useRef<HTMLButtonElement>(null);
  const assignSearch = useRef<HTMLInputElement>(null);
  const assignPanel = useRef<HTMLDivElement>(null);
  const assignPanelId = useId();
  const closeAssignees = useCallback(() => { setAssignOpen(false); setAssigneeFilter(''); }, []);
  useEffect(() => {
    if (!assignOpen || !editable) return;
    assignSearch.current?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      const path = event.composedPath();
      if (!path.some((item) => item === assignPanel.current || item === assignButton.current)) closeAssignees();
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [assignOpen, editable, closeAssignees]);
  useEffect(() => { if (!editable) closeAssignees(); }, [editable, closeAssignees]);
  const fieldsDirty=cardFieldsDirty(draft,base);
  const dirty=fieldsDirty||session.fields.unresolved()||session.move.unresolved()&&!snapshot.movingTo;
  const set = <K extends keyof Omit<Draft, 'columnId'>>(key: K, value: Draft[K]) => setDraft({ [key]: value });

  const status = snapshot.movingTo ?? snapshot.moveInput?.toColumnId ?? base.columnId;
  const currentColumn = columns.find((c) => c.id === base.columnId);
  const moving = snapshot.movingTo !== null;
  const done = currentColumn?.category === 'done';
  const due = dueInfo(draft.dueDate || null, done,asOfDate);
  // Candidates come from the card's own project, not from the board snapshot (which only knows people already on cards).
  const projectPeople = useAssignablePeople(card.projectId, card.boardId, editable);
  // Owners and Managers also see who is blocked only by a missing board grant (the project-wide list minus the board's).
  const canSeeBlocked = editable && (role === 'owner' || role === 'manager');
  const projectWide = useProjectPeople(card.projectId, canSeeBlocked);
  const blocked = useMemo(() => (canSeeBlocked && projectPeople.isSuccess && projectWide.isSuccess ? noBoardAccess(projectWide.data, projectPeople.data) : []), [canSeeBlocked, projectWide.data, projectWide.isSuccess, projectPeople.data, projectPeople.isSuccess]);
  const assignable = useMemo(() => assignableList(projectPeople.data), [projectPeople.data]);
  const picker = pickerState(projectPeople, assignable);
  const normalizedFilter = assigneeFilter.trim().toLocaleLowerCase();
  const matchesFilter = (person: PersonDisplay) => formatPersonName(person).toLocaleLowerCase().includes(normalizedFilter);
  const shownAssignable = assignable.filter(matchesFilter);
  const shownBlocked = blocked.filter(matchesFilter);
  const names = useMemo(() => namesFor(namesFor(people, projectWide.data), projectPeople.data), [people, projectWide.data, projectPeople.data]);
  // Cards saved before viewers were refused may still list one (or someone since removed). The server rejects them on save, so say so up front.
  const ineligible = ineligibleIds(draft.assigneeIds, assignable, projectPeople.isSuccess, people);

  const [assigneeFailure, setAssigneeFailure] = useState<{ ids: string[]; error: unknown } | null>(null);
  const [saveFailure, setSaveFailure] = useState<unknown>(null);
  // The open drawer says “All changes saved” for a moment, so a toast would only repeat it.
  const footerSaysSaved = () => !!document.querySelector('#cardDrawer.is-open') && !session.hasUnsaved();
  const save = useMutation({
    // Status movement is deliberately a separate operation; a field save never performs a hidden move.
    mutationFn: async (override?: string[]) => {
      const { fieldInput, draft, version, base } = session.get();
      const input = fieldInput ?? cardFieldsInput(draft, version, override, base);
      session.intent({fieldInput:input});
      return session.fields.run(input,(original,key)=>api.updateCard(card.id,original,key));
    },
    onSuccess: (res) => {session.fieldsSaved(res.data.version, res.data.documentLinks);setError('');setSaveFailure(null);setAssigneeFailure(null);setClosedEdits((n)=>n+1);setJustSaved(true);if (!footerSaysSaved()) toast('Card saved',{icon:'check'});onSaved();},
    onError: (err) => {
      if(!session.fields.unresolved())session.intent({fieldInput:null});
      const refused = err instanceof ApiError ? ineligibleFromFailure(err) : null;
      if (refused) {
        setAssigneeFailure({ ids: refused.length ? refused : draft.assigneeIds.filter((id) => !assignable.some((p) => p.id === id)), error: err });
        setSaveFailure(null); setError('');
        void projectPeople.refetch();
        return;
      }
      setAssigneeFailure(null); setError('');
      setSaveFailure(err); onSaved(); },
  });

  const statusMove = useMutation({
    mutationFn: async (columnId: string) => {
      const { moveInput, version } = session.get();
      session.beginMove(columnId);
      if (moveInput) return session.move.retry((original, key) => api.moveCard(card.id, original, key));
      const { data: placement } = await api.getCardPlacement(card.boardId, columnId, { movingCardId: card.id, at: 'last' });
      const input = { toColumnId: placement.toColumnId, previousCardId: placement.previousCardId, nextCardId: placement.nextCardId,
        expectedVersion: version, expectedBoardVersion: placement.structureVersion };
      session.intent({ moveInput: input });
      return session.move.run(input, (original, key) => api.moveCard(card.id, original, key));
    },
    onSuccess: (res) => { session.moved(res.data.version); toast('Card moved', { icon: 'move' }); onSaved(); },
    onError: (error) => {
      session.moveFailed();
      toast(session.move.unresolved() ? 'We could not confirm the move. Open the card to try again.' : describeError(error), { icon: 'alert' });
      onSaved();
    },
  });
  const canResolveDuplicate = !!actorId && can(role, 'manageBoard');
  const duplicateWorkPending = save.isPending || moving;
  const markBlocked = fieldsDirty || commentDirty || unresolved || duplicateWorkPending;
  const duplicateChange = useMutation({
    mutationFn: async (originalId: string | null | undefined) => {
      const send = (input: UpdateCardInput, key: string) => api.updateCard(card.id, input, key);
      return originalId === undefined
        ? session.duplicate.retry(send)
        : session.duplicate.run({ expectedVersion: session.get().version, duplicateOfCardId: originalId }, send);
    },
    onSuccess: (result) => {
      setDuplicatePickerOpen(false);
      toast(result.data.duplicateOfCardId ? 'Card marked as duplicate.' : 'Card reopened.', { icon: 'check' });
    },
    onSettled: async () => {
      void queryClient.invalidateQueries({ queryKey: ['duplicate-card-list', actorId, card.boardId] });
      void queryClient.invalidateQueries({ queryKey: ['card-activity', card.id, actorId] });
      onSaved();
      try {
        // Re-read canonical status before releasing controls, including after an idempotent replay.
        await queryClient.refetchQueries({ queryKey: ['card', card.id, actorId], exact: true }, { cancelRefetch: false });
      } finally { session.setDuplicatePending(false); }
    },
  });
  const changeDuplicate = (originalId: string | null | undefined) => {
    if (!canResolveDuplicate || session.get().duplicatePending) return;
    if (originalId === null && duplicateWorkPending) return;
    if (typeof originalId === 'string' && (markBlocked || session.hasUnsaved() || commentSessions.forCard(actorId, card.id).hasUnsaved())) return;
    if (originalId === undefined && !session.duplicate.unresolved()) return;
    session.setDuplicatePending(true);
    duplicateChange.mutate(originalId);
  };

  const selectStatus = (columnId: string) => {
    if (!actorId || duplicateMarked || duplicateLocked || !can(role, 'move') || columnId === base.columnId || session.get().movingTo || save.isPending || unresolved) return;
    statusMove.mutate(columnId);
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if(!actorId||duplicateMarked||duplicateLocked||!can(role,'edit')||save.isPending||tickPending||moving||session.move.unresolved())return;
    if(session.fields.unresolved()){save.mutate(undefined);return;}
    if(conflict){setError('Review the current card version before saving. Your edits are kept.');return;}
    if (!draft.title.trim() || draft.title.trim().length > 200) { setError('Enter a title with 1 to 200 characters.'); return; }
    if (draft.description.length > 20000) { setError('Description must be 20,000 characters or fewer.'); return; }
    if (ineligible.length > 0) { setError('Remove the assignees marked “can’t be assigned” first. Only owners, managers and members can be assigned.'); return; }
    setError(''); setSaveFailure(null); setAssigneeFailure(null);
    save.mutate(undefined);
  };
  const failedNames = (assigneeFailure?.ids ?? []).map((id) => formatPersonName(names.get(id), 'A person'));
  const removeAndSave = () => { const keep = draft.assigneeIds.filter((id) => !(assigneeFailure?.ids ?? []).includes(id)); setDraft({ assigneeIds: keep }); setAssigneeFailure(null); setError(''); setSaveFailure(null); save.mutate(keep); };
  const ownerName = [...names.values()].find((p) => p.scopedRole === 'owner')?.displayName ?? null;
  const noteCtx = { role, ownerName, names: failedNames, boardName, item: card.title, resource: 'card' } as const;

  const mayEdit = !!actorId && can(role, 'edit') && !duplicateMarked;
  const unsaved = unsavedFields(draft, base);
  // A refused tick leaves its error in saveFailure; Save changes has its own.
  const saveFailed = (save.isError || saveFailure != null) && fieldsDirty;
  const saveBar = !duplicateMarked && (fieldsDirty || session.fields.unresolved() || save.isPending || justSaved);
  // Save, Discard and the notes above them go away once used. When that takes the focus with it, keep the keyboard inside the drawer.
  useEffect(() => { if (document.activeElement === document.body && !dialogStack.top()) document.querySelector<HTMLElement>('#cardDrawer.is-open')?.focus({ preventScroll: true }); });
  // Once the newer version is on screen, the conflict note says it all; the refused save underneath would only repeat it.
  const showSaveFailure = saveFailure != null && !(conflict && isStale(saveFailure));
  const fieldsLocked = !editable;
  const saveText = session.fields.unresolved() && !save.isPending && !tickPending ? 'Not sure this saved' : saveBarText({ saving: save.isPending || tickPending, failed: saveFailed, dirty:fieldsDirty, reason: saveFailed ? describeFailure(save.error ?? saveFailure, noteCtx).title : undefined });
  /** Only the tick itself is on its way: nothing for the person to save or discard. */
  const tickOnly = tickPending && [...unsaved].every((field) => field === 'description');
  const structureLocked = unresolved || save.isPending || moving || duplicateLocked;
  const copyText = async (text: string, what: string) => {
    try { await writeClipboard(text); toast(`${what} copied: ${text}`, { icon: 'copy' }); }
    catch { toast(`Your browser blocked copying. ${what}: ${text}`, { icon: 'alert' }); }
  };
  const cardKey = card.key;
  const menu: MenuItem[] = [
    ...(cardKey ? [
      { kind: 'button' as const, label: 'Copy card key', icon: 'key', onSelect: () => void copyText(cardKey, 'Card key') },
      { kind: 'button' as const, label: 'Copy branch name', icon: 'copy', onSelect: () => void copyText(branchName(cardKey, base.title), 'Branch name') },
    ] : []),
    ...(canResolveDuplicate && !duplicateMarked && !duplicateUnresolved ? [{ kind: 'button' as const, label: 'Mark as duplicate', icon: 'copy', disabled: markBlocked || duplicatePending,
      hint: fieldsDirty || commentDirty ? 'Save or discard your changes first' : undefined, onSelect: () => { duplicateChange.reset(); setDuplicatePickerOpen(true); } }] : []),
    ...(can(role, 'manageBoard') ? [{ kind: 'button' as const, label: 'Delete card', icon: 'trash', disabled: structureLocked, onSelect: requestDelete }] : []),
  ];
  const statusOptions = [
    ...(columns.some((c) => c.id === status) ? [] : [{ value: status, label: 'Unavailable column', disabled: true }]),
    ...columns.map((c) => ({ value: c.id, label: c.name, dot: columnDot(c) })),
  ];

  return (
    <>
      <header className="drawer-head">
        <div className="drawer-crumb">{card.key && <><strong>{card.key}</strong><span className="sep">/</span></>}<span>{boardName}</span></div>
        <div className="drawer-head-actions">
          {!duplicateMarked && onRequestMove && can(role, 'move') && (
            <button className="btn ghost sm" type="button" aria-label="Move card" disabled={structureLocked} onClick={() => {
              const current = session.get();
              onRequestMove({ ...card, columnId: current.base.columnId, version: current.version });
            }}><Icon name="move" /><span aria-hidden="true">Move</span></button>
          )}
          {menu.length > 0 && <ActionMenu label="More card actions" items={menu} />}
          <button className="drawer-close" type="button" onClick={requestClose} aria-label="Close card details"><Icon name="x" className="icon-lg" /></button>
        </div>
      </header>

      <div className="drawer-scroll">
        <div className="detail-heading">
          <label className="sr-only" htmlFor="detailTitle">Card title</label>
          <textarea className="control detail-title" id="detailTitle" rows={1} maxLength={200} value={draft.title} readOnly={!editable} onChange={(event) => set('title', event.target.value.replace(/\n/g, ' '))} />
          <div className="detail-context">
            <span title={new Date(card.createdAt).toLocaleString()}>{card.createdBy ? <Avatar id={card.createdBy.id} name={formatPersonName(card.createdBy)} avatarUrl={card.createdBy.avatarUrl} /> : <Icon name="users" />}
              <span>{card.createdBy ? `Created by ${formatPersonName(card.createdBy)}` : 'Created'} on <time dateTime={card.createdAt} title={new Date(card.createdAt).toLocaleString()}>{new Date(card.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</time></span>
            </span>
            <span title={new Date(card.updatedAt).toLocaleString()}><Icon name="clock" /><time dateTime={card.updatedAt} title={new Date(card.updatedAt).toLocaleString()}>Updated {relativeTime(card.updatedAt)}</time></span>
            <UnsavedMark show={unsaved.has('title')}>Title not saved</UnsavedMark>
          </div>
        </div>

        {duplicateMarked && (
          <div className="field-note card-duplicate-notice">
            <p><strong>Marked as duplicate.</strong>{' '}
              {card.duplicateOriginal
                ? <Link href={`/board?id=${encodeURIComponent(card.boardId)}&card=${encodeURIComponent(card.duplicateOriginal.id)}`}>Open original: {card.duplicateOriginal.title}</Link>
                : 'The original card is unavailable.'}
            </p>
            {canResolveDuplicate && !duplicateUnresolved && <button className="btn sm" type="button" disabled={duplicateWorkPending || duplicatePending}
              onClick={() => changeDuplicate(null)}>Reopen card</button>}
          </div>
        )}
        {!duplicatePickerOpen && duplicateUnresolved && <div className="field-note" role="status">
          The duplicate change may have been saved. {canResolveDuplicate && <button className="btn sm" type="button" disabled={duplicatePending}
            onClick={() => changeDuplicate(undefined)}>Try again</button>}
        </div>}
        {!duplicatePickerOpen && duplicateChange.error != null && <ErrorNote error={duplicateChange.error} />}
        {duplicatePickerOpen && <ChooseOriginalDialog actorId={actorId} boardId={card.boardId} cardId={card.id}
          busy={duplicatePending} retry={duplicateUnresolved} error={duplicateChange.error} onClose={() => setDuplicatePickerOpen(false)}
          onConfirm={(targetId) => changeDuplicate(targetId)} />}

        {!mayEdit ? <ReadOnlyProperties values={{ ...draft, columnId: status }} columns={columns} names={names} asOfDate={asOfDate} unsaved={unsaved} /> : <div className="prop-list">
          <PropertyRow label="Status" htmlFor="detailStatus">
            <SelectMenu id="detailStatus" className="prop-control" value={status} options={statusOptions} disabled={!actorId||duplicateMarked||duplicateLocked||!can(role, 'move')||unresolved||save.isPending||moving} onChange={selectStatus} />
            {moving && <p className="field-help" role="status">Moving card…</p>}
            {session.move.unresolved() && !moving && !duplicateMarked && !duplicateLocked && can(role, 'move') && <button className="btn sm" type="button" onClick={() => statusMove.mutate(status)}>Try the move again</button>}
            {statusMove.error&&<ErrorNote error={statusMove.error} focusOnMount />}
          </PropertyRow>
          <PropertyRow label="Priority" htmlFor="detailPriority" unsaved={unsaved.has('priority')}>
            <SelectMenu id="detailPriority" className="prop-control" value={draft.priority} options={PRIORITIES.map((option) => ({ ...option, dot: priorityDot(option.value) }))} disabled={fieldsLocked} onChange={(value) => set('priority', value)} />
          </PropertyRow>
          <PropertyRow label="Assignees" className="assignee-field" unsaved={unsaved.has('assigneeIds')} onBlur={(event) => {
            if (event.relatedTarget instanceof Node && event.relatedTarget !== assignButton.current && !assignPanel.current?.contains(event.relatedTarget)) closeAssignees();
          }} onKeyDown={(event) => {
            if (event.key !== 'Escape' || !assignOpen) return;
            event.preventDefault(); event.stopPropagation(); closeAssignees(); assignButton.current?.focus();
          }}>
            <div className="assignee-control">
              <div className="assignee-chips">
                {draft.assigneeIds.length === 0 && <span className="hint">Unassigned</span>}
                {draft.assigneeIds.map((id) => {
                  const name = formatPersonName(names.get(id), 'Unknown member');
                  return (
                    <span key={id} className="assignee-chip" title={ineligible.includes(id) ? 'This person can no longer be assigned to cards' : undefined}>
                      <Avatar id={id} name={name} avatarUrl={names.get(id)?.avatarUrl} />
                      {name}{ineligible.includes(id) && <span className="role-mini"> · can’t be assigned</span>}
                      {editable && <button className="icon-btn remove-assignee" type="button" aria-label={`Unassign ${name}`} onClick={() => set('assigneeIds', draft.assigneeIds.filter((a) => a !== id))}><Icon name="x" /></button>}
                    </span>
                  );
                })}
              </div>
              {editable && (
                <>
                  <button ref={assignButton} className="btn ghost sm add-assignee" type="button" aria-expanded={assignOpen} aria-controls={assignPanelId} onClick={() => assignOpen ? closeAssignees() : setAssignOpen(true)}><Icon name="plus" />Assign</button>
                  {assignOpen && <div ref={assignPanel} className="assignee-menu" id={assignPanelId} role="group" aria-labelledby={`${assignPanelId}-title`}>
                    <div className="assignee-menu-head">
                      <div className="menu-title" id={`${assignPanelId}-title`}>Assign people</div>
                      <span className="assignee-selection-count">{draft.assigneeIds.length} of {MAX_ASSIGNEES} selected</span>
                    </div>
                    <input ref={assignSearch} type="search" className="control assignee-search" placeholder="Search by name" aria-label="Search people by name" value={assigneeFilter} onChange={(event) => setAssigneeFilter(event.target.value)} />
                    <div className="assignee-results">
                      {picker === 'loading' && <div className="menu-note" role="status">Loading people…</div>}
                      {picker === 'error' && <div className="menu-note" role="alert">{peopleLoadError(projectPeople.error as { code?: string } | null)} {(projectPeople.error as { code?: string } | null)?.code === 'BOARD_REQUIRED' ? <button className="btn sm" type="button" onClick={() => window.location.reload()}>Reload</button> : <button className="btn sm" type="button" onClick={() => void projectPeople.refetch()}>Try again</button>}</div>}
                      {picker === 'empty' && <div className="menu-note" role="status">{EMPTY_ASSIGNEES}</div>}
                      {picker === 'ready' && shownAssignable.length === 0 && shownBlocked.length === 0 && <div className="menu-note" role="status">No matching people.</div>}
                      {picker === 'ready' && shownAssignable.map((person) => {
                        const checked = draft.assigneeIds.includes(person.id);
                        return (
                          <label key={person.id} className={`assignee-option${checked ? ' is-selected' : ''}`}>
                            <input type="checkbox" checked={checked} disabled={!checked && !canAddAssignee(draft.assigneeIds.length)} onChange={(event) => set('assigneeIds', event.target.checked ? [...draft.assigneeIds, person.id] : draft.assigneeIds.filter((a) => a !== person.id))} />
                            <Avatar id={person.id} name={formatPersonName(person)} avatarUrl={person.avatarUrl} />
                            <span className="assignee-option-name" title={formatPersonName(person)}>{formatPersonName(person)}</span>
                            {person.scopedRole && <span className="role-mini">{person.scopedRole}</span>}
                          </label>
                        );
                      })}
                      {shownBlocked.length > 0 && (
                        <div className="assignee-blocked" aria-label="No access to this board">
                          <div className="menu-title">No access to this board</div>
                          {shownBlocked.map((person) => (
                            <div key={person.id} className="assignee-option is-disabled" aria-disabled="true">
                              <Avatar id={person.id} name={formatPersonName(person)} avatarUrl={person.avatarUrl} />
                              <span className="assignee-option-name" title={formatPersonName(person)}>{formatPersonName(person)}</span>
                              {person.scopedRole && <span className="role-mini">{person.scopedRole}</span>}
                            </div>
                          ))}
                          <div className="menu-note">{NO_ACCESS_HINT} {role === 'owner' ? <Link href={`/people?project=${encodeURIComponent(card.projectId)}`}>Open People for this project</Link> : 'Ask the project Owner.'}</div>
                        </div>
                      )}
                    </div>
                    <div className="menu-note assignee-menu-foot">Viewer roles can’t be assigned. Apply selections with Save changes.</div>
                  </div>}
                </>
              )}
            </div>
            {assigneeFailure && (
              <ErrorNote className="assignee-failure" error={assigneeFailure.error} ctx={noteCtx} focusOnMount>
                {failedNames.length > 0 && <div className="error-note-actions"><button className="btn sm" type="button" disabled={save.isPending} onClick={removeAndSave}>Remove them and save</button></div>}
              </ErrorNote>
            )}
          </PropertyRow>
          <PropertyRow label="Due date" htmlFor="detailDue" unsaved={unsaved.has('dueDate')}>
            <div className="date-row">
              <DateField id="detailDue" label="Due date" className="prop-control" today={asOfDate}
                value={draft.dueDate} disabled={fieldsLocked}
                onChange={dueDate => setDraft({ dueDate, ...(!dueDate && draft.repeat ? { repeat: null } : {}) })} />
            </div>
            {due?.state === 'overdue' && <span className="due-flag">{due.detail ?? 'Overdue'}</span>}
          </PropertyRow>
          {(draft.dueDate || draft.repeat) && base.repeat !== undefined && (
            <PropertyRow label="Repeat" htmlFor="detailRepeat" unsaved={unsaved.has('repeat')}>
              <SelectMenu id="detailRepeat" className="prop-control" disabled={fieldsLocked} value={draft.repeat ?? 'off'}
                options={[{ value: 'off', label: 'Off' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }] as const}
                onChange={value => set('repeat', value === 'off' ? null : value)} />
            </PropertyRow>
          )}
        </div>}

        <CardExtras>
          <CardDescription saved={base.description} value={draft.description} unsaved={unsaved.has('description')} mayEdit={mayEdit} locked={fieldsLocked} closed={closedEdits} onChange={(value) => set('description', value)} onTick={tick} />

          <CardImages cardId={card.id} boardId={card.boardId} role={discussionRole} count={card.imageCount} />

          {card.documentLinks !== undefined && <CardDocumentLinks
            links={can(role, 'edit') ? draft.documentLinks : base.documentLinks}
            editable={!!actorId && !duplicateMarked && !duplicateLocked && can(role, 'edit')}
            disabled={!editable || save.isPending || moving}
            onChange={(links) => set('documentLinks', links)}
          />}

          <CardApproval names={names} key={card.id} card={card} actorId={actorId} editable={editable} saved={onSaved} />
          <CardPullRequests cardId={card.id} cardKey={card.key} actorId={actorId}
            undo={editable && !markBlocked && !moving && can(role,'move') ? async move => {
              try {
                const result = await api.undoCardMove(card.id, { expectedVersion:move.version, expectedBoardVersion:move.boardVersion }, crypto.randomUUID());
                session.moved(result.data.version, result.data.columnId ?? move.columnId);
                void queryClient.invalidateQueries({ queryKey:['card-activity',card.id,actorId] });
              } finally { onSaved(); }
            } : undefined} />
        </CardExtras>

        <section className="detail-section" aria-label="Discussion and activity">
          <SegmentedControl as="tabs" className="discussion-tabs" label="Card discussion" value={tab} onChange={setTab} segments={[
            { value: 'comments', label: 'Comments', count: card.commentCount, id: 'commentsTab', controls: 'commentsPanel' },
            { value: 'activity', label: 'Activity', id: 'activityTab', controls: 'activityPanel' },
          ]} />
          <div hidden={tab !== 'comments'} className="tab-panel" id="commentsPanel" role="tabpanel" aria-labelledby="commentsTab">
              <CardComments cardId={card.id} projectId={card.projectId} boardId={card.boardId} people={people} role={discussionRole} onChanged={onSaved} />
            </div>
            <div hidden={tab !== 'activity'} className="tab-panel" id="activityPanel" role="tabpanel" aria-labelledby="activityTab">
              {tab === 'activity' && <CardActivity cardId={card.id} people={people} />}
            </div>
        </section>
      </div>

      {(conflict || error || showSaveFailure) && <div className="drawer-alerts">
        {conflict && <div role="status" className="field-note conflict-note">
          <p><strong>Someone else changed this card.</strong> Your edits are kept. Check what is saved now before you save.</p>
          <details open>
            <summary>See what is saved now</summary>
            <dl>
              <dt>Title</dt><dd>{base.title}</dd>
              <dt>Status</dt><dd>{columns.find((c)=>c.id===base.columnId)?.name??'Unavailable column'}</dd>
              <dt>Priority</dt><dd>{PRIORITIES.find((option)=>option.value===base.priority)?.label}</dd>
              <dt>Assignees</dt><dd>{base.assigneeIds.map((id)=>formatPersonName(names.get(id),'Unknown member')).join(', ')||'Unassigned'}</dd>
              <dt>Due date</dt><dd>{base.dueDate?formatShort(base.dueDate):'No due date'}</dd>
              <dt>Description</dt><dd>{base.description||'No description'}</dd>
              <dt>Links</dt><dd>{base.documentLinks.map((link) => link.title).join(', ') || 'No links'}</dd>
            </dl>
          </details>
          <button className="btn sm" type="button" disabled={unresolved} onClick={()=>session.review()}>Use latest version, keep my edits</button>
        </div>}
        {error && <ErrorNote text={error} />}
        {showSaveFailure && <ErrorNote error={saveFailure} ctx={noteCtx} focusOnMount onRetry={() => submit()} />}
      </div>}

      {duplicateMarked || !(can(role, 'edit') || can(role, 'move')) ? (
        <footer className="drawer-foot"><div className="readonly-foot"><Icon name="lock" />Read-only</div></footer>
      ) : <>
        {/* The message element stays in the page while the bar is folded away, so screen readers hear it change. */}
        <footer className="drawer-foot is-save" data-idle={!saveBar || undefined}>
          <span className={`save-state${save.isError && dirty ? ' is-error' : dirty ? ' is-dirty' : ''}`}>{saveBar && <span className="dot" aria-hidden="true" />}<span role="status">{saveBar ? `${saveText}${fieldsDirty && !saveFailed && !save.isPending && !tickPending && !session.fields.unresolved() ? `: ${unsavedSummary(unsaved)}` : ''}` : ''}</span></span>
          {saveBar && (dirty || save.isPending) && !tickOnly && <div className="foot-actions">
              <button className="btn ghost" type="button" disabled={!dirty||unresolved||save.isPending||moving||duplicateLocked} onClick={() => {session.discard();setClosedEdits((n)=>n+1);setError('');setSaveFailure(null);}}>Discard</button>
              <button className="btn primary" type="button" disabled={!actorId||duplicateLocked||!can(role,'edit')||(!fieldsDirty&&!session.fields.unresolved())||save.isPending||tickPending||moving||session.move.unresolved()||(conflict&&!session.fields.unresolved())} onClick={() => submit()}>{save.isPending ? 'Saving…' : session.fields.unresolved() ? 'Try again' : save.isError && fieldsDirty ? 'Try again' : 'Save changes'}</button>
          </div>}
        </footer>
      </>}
    </>
  );
}

function CardActivity({ cardId, people }: { cardId: string; people: Map<string, PersonDisplay> }) {
  const { state } = useSession();
  const actorId = state.status === 'ready' ? state.session.actor.id : '';
  const queryClient = useQueryClient();
  const queryKey = ['card-activity', cardId, actorId] as const;
  const feed = useCursorFeed<ActivityItem>(queryKey, (cursor, signal) => api.listCardActivity(cardId, 50, cursor, signal));
  usePollKeys([queryKey]);
  const unavailable = feed.error && typeof feed.error === 'object' && 'status' in feed.error && [401, 403, 404].includes(Number(feed.error.status));
  const stale = feed.error && typeof feed.error === 'object' && 'code' in feed.error && feed.error.code === 'STALE_CURSOR';
  const items = unavailable ? [] : feed.items;
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  // The cursor walks forward from creation. Preserve the cache and reverse all loaded pages together.
  const groups = groupCardActivity([...items].reverse());
  return (
    <div className="activity-list" aria-busy={feed.isFetching}>
      {feed.isPending && <LoadingRows label="Loading activity…" rows={3} title />}
      {stale ? <ErrorNote text="The history list changed. Your drafts are kept."><button className="btn sm" type="button" onClick={() => void queryClient.resetQueries({ queryKey, exact: true })}>Reload history</button></ErrorNote> : feed.isError && <ErrorNote error={feed.error} onRetry={() => void (feed.isFetchNextPageError ? feed.fetchNextPage() : feed.refetch())} />}
      {feed.isSuccess && !items.length && <div className="discussion-empty"><Icon name="activity" /><strong>No activity yet.</strong><p>Changes to this card will appear here.</p></div>}
      {!unavailable && !stale && feed.hasNextPage && <button className="btn sm" type="button" disabled={feed.isFetching} onClick={() => void feed.fetchNextPage()}>{feed.isFetchingNextPage ? 'Loading more…' : 'Load newer activity'}</button>}
      {groups.map((group, index) => {
        const first = group[0]!;
        const person = first.actor ?? people.get(first.actorId);
        const name = activityActor(first, formatPersonName(person, 'Former member'));
        const date = new Date(first.createdAt);
        const day = date.toDateString();
        const previous = groups[index - 1]?.[0];
        const heading = day === today.toDateString() ? 'Today' : day === yesterday.toDateString() ? 'Yesterday'
          : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
        return <div key={first.id} className="history-group">
          {(!previous || day !== new Date(previous.createdAt).toDateString()) && <h3>{heading}</h3>}
          <article className="activity-item">
            <span className="history-actor">
              <Avatar id={name === 'GitHub' ? 'github' : first.actorId} name={name} avatarUrl={name === 'GitHub' ? null : person?.avatarUrl} />
              <span className="activity-icon"><Icon name={describeCardActivity(first).icon} /></span>
            </span>
            <div className="activity-main">
              <div className="history-head"><strong>{name}</strong>
                <time className="activity-time" dateTime={first.createdAt} title={date.toLocaleString()}>{date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>
              </div>
              {group.map(event => <div className="history-change" key={event.id}>
                {event !== first && <time className="history-edit-time" dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>{new Date(event.createdAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>}
                <div className="activity-text">{describeCardActivity(event).text}</div>
                <ActivityDetails item={event} />
              </div>)}
            </div>
          </article>
        </div>;
      })}
    </div>
  );
}
