'use client';

import '../desktop-pages.css';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingRows } from '@/components/ui/loading-rows';
import { toneFor } from '@/lib/board-model';
import { DateField } from '@/components/ui/date-field';
import { SelectMenu } from '@/components/ui/select-menu';
import { Suspense, useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Card } from '@flowboard/contracts';
import { api, ApiError } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { can, normalizeRole, ROLE_META } from '@/lib/roles';
import { boardQueryOptions } from '@/lib/queries';
import { cardForms } from '@/lib/create-card-state';
import { ErrorNote } from '@/components/ui/error-note';
import { useAssignablePeople } from '@/lib/assignee-people';
import { EMPTY_ASSIGNEES, assignableList, canAddAssignee, describeIneligible, ineligibleFromFailure, peopleLoadError, pickerState } from '@/lib/assignees';
import { formatPersonName } from '@/lib/person-name';
import { useSession } from '@/lib/session';
import { Icon } from '@/components/ui/icon';
import { Avatar } from '@/components/ui/avatar';

function AddCardScreen() {
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const { state } = useSession();
  const boardId = params.get('board');
  const actorId=state.status==='ready'?state.session.actor.id:'';
  const board = useQuery({...boardQueryOptions(boardId),enabled:!!boardId&&!!actorId});
  const snapshot = board.data;
  const project = state.status === 'ready' ? state.session.accessibleProjects.find((p) => p.id === snapshot?.board.projectId) : undefined;
  const role = normalizeRole(project?.role);
  const columns = [...(snapshot?.columns ?? [])].sort((a, b) => a.position - b.position);
  // Candidates are the project's people, not the snapshot's (which lists only people already on cards, so a fresh board would offer nobody).
  const projectPeople = useAssignablePeople(snapshot?.board.projectId, snapshot?.board.id, true);
  const assignable = assignableList(projectPeople.data);
  const picker = pickerState(projectPeople, assignable);

  const form=useMemo(()=>cardForms.forBoard(actorId,boardId??'',params.get('column')??''),[actorId,boardId]);
  const formState=useSyncExternalStore(form.subscribe,form.get,form.get);
  const {title,description,columnId,priority,due,assignees}=formState.draft;
  const setTitle=(title:string)=>form.edit({title});const setDescription=(description:string)=>form.edit({description});
  const setColumnId=(columnId:string)=>form.edit({columnId});const setPriority=(priority:string)=>form.edit({priority});const setDue=(due:string)=>form.edit({due});
  const setAssignees=(next:string[]|((old:string[])=>string[]))=>form.edit({assignees:typeof next==='function'?next(form.get().draft.assignees):next});
  const [errors, setErrors] = useState<{ title?: string; priority?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ ids: string[]; error: unknown } | null>(null);
  const [formFailure, setFormFailure] = useState<unknown>(null);
  const created=useQuery({queryKey:['card',formState.createdId,actorId],queryFn:({signal})=>api.getCard(formState.createdId!,signal).then((r)=>r.data),enabled:!!formState.createdId&&!!actorId,retry:false});
  const saved=formState.createdId?created.data:undefined;
  const startAnother=()=>{if(form.startAnother()){setErrors({});setFormFailure(null);setRefused(null);}};
  const locked=busy||form.command.unresolved();
  const dirty = !!(title || description || priority || due || assignees.length);

  const column = columns.find((c) => c.id === columnId) ?? columns[0];
  const backHref = boardId ? `/board?id=${encodeURIComponent(boardId)}` : '/projects';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if(busy||formState.createdId||!actorId)return;
    const next: typeof errors = {};
    if (!form.command.unresolved()&&!title.trim()) next.title = 'Enter a title with 1 to 200 characters.';
    if (!form.command.unresolved()&&!priority) next.priority = 'Choose a priority before saving the card.';
    setErrors(next); setRefused(null); setFormFailure(null);
    if (next.title || next.priority || !snapshot || !column) return;
    setBusy(true);
    try {
      const original=form.get().request??{boardId:snapshot.board.id,input:{
        title: title.trim(), description: description.trim(), priority: priority as Card['priority'], columnId: column.id,
        dueDate: due || null, assigneeIds: assignees, placement: 'first' as const, expectedBoardVersion: snapshot.board.structureVersion,
      }};
      form.request(original);
      const res=await form.command.run(original,(request,key)=>api.createCard(request.boardId,request.input,key));
      form.created(res.data.id);
      void queryClient.invalidateQueries({ queryKey: ['board', boardId] });
    } catch (error) {
      if(!form.command.unresolved())form.request(null);
      const ids = error instanceof ApiError ? ineligibleFromFailure(error) : null;
      if (ids) { setRefused({ ids: ids.length ? ids : assignees, error }); setFormFailure(null); setErrors({}); }
      else { setRefused(null); setFormFailure(error); setErrors({}); }
    } finally { setBusy(false); }
  };

  if (!boardId) return <section className="state-note"><h1>Choose a board first</h1><p>Open a board and use Add card.</p><Link className="btn" href="/projects">Browse projects</Link></section>;
  if (board.isPending) return <LoadingRows label="Loading board…" rows={3} />;
  if (board.isError || !snapshot) return <section role="alert" className="state-note"><h1>Board unavailable</h1><p>{describeError(board.error)}</p><Link className="btn" href="/projects">Back to projects</Link></section>;
  if (!can(role, 'edit') || snapshot.board.isArchived || project?.isArchived) {
    return <section className="state-note"><h1>You cannot create cards here</h1><p>Viewers, archived boards and archived projects are read-only.</p><Link className="btn" href={backHref}>Back to board</Link></section>;
  }

  if(formState.createdId&&!saved)return <section className="panel"><div className="panel-body stack"><h1>Card created</h1><p>Your card is saved. Its details {created.isPending?'are loading.':'could not be loaded.'} Saving again will not create another card.</p>{created.error&&<ErrorNote error={created.error} onRetry={()=>void created.refetch()} />}<Link className="btn primary" href={`/board?id=${encodeURIComponent(boardId)}&card=${encodeURIComponent(formState.createdId)}`}>Open created card</Link><Link className="btn" href={backHref}>Back to board</Link><button className="btn" type="button" onClick={startAnother}>Create another card</button></div></section>;
  return (
    <div id="addContent">
      <div className="page-head">
        <div className="page-head-copy">
          <h1>New card</h1>
          <p className="page-sub">{project?.name} · {snapshot.board.name}</p>
        </div>
        <div className="page-actions"><Link className="btn" href={backHref}><Icon name="arrow-left" />Back to board</Link></div>
      </div>
      {saved ? (
        <section id="savedState">
          <div className="panel success-panel">
            <div className="success-head">
              <span className="success-icon"><Icon name="check" /></span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <p className="eyebrow" style={{ marginBottom: 4 }}>Card saved {saved.key && <span className="badge accent">{saved.key}</span>}</p>
                <h2>{saved.title}</h2>
                <p>The card is on the board. You can add images and comments now.</p>
                <div className="success-meta">
                  <span className="badge">{columns.find((c) => c.id === saved.columnId)?.name}</span>
                  <span className="badge">{saved.priority === 'none' ? 'No priority' : saved.priority.replace(/^./, letter => letter.toUpperCase())}</span>
                  <span className="badge">{saved.dueDate ?? 'No due date'}</span>
                  <span className="badge">{saved.assigneeIds.length ? `${saved.assigneeIds.length} assigned` : 'Unassigned'}</span>
                </div>
              </div>
            </div>
            <div className="form-actions" style={{ padding: 14 }}>
              <Link className="btn primary" href={`/board?id=${encodeURIComponent(boardId)}&card=${encodeURIComponent(saved.id)}`}><Icon name="board" />Open card</Link>
              <Link className="btn" href={backHref}>Back to board</Link>
              <button className="btn" type="button" onClick={startAnother}>Create another card</button>
            </div>
            <div className="note" style={{ margin: 14 }}><Icon name="image" /><span>Add images and the first comment in the card drawer.</span></div>
          </div>
        </section>
      ) : (
        <form id="addCardForm" noValidate onSubmit={submit}>
          {formState.receipts.length>0&&<p className="note">Previously created: {formState.receipts.map((id,index)=><Link key={id} href={`/board?id=${encodeURIComponent(boardId??'')}&card=${encodeURIComponent(id)}`}>Card {index+1}{index<formState.receipts.length-1?', ':''}</Link>)}</p>}
          {form.command.unresolved()&&<p className="note" role="status">This card may already be saved. Try again to check; you will not get a second copy.</p>}
          <fieldset disabled={locked} style={{border:0,padding:0,margin:0,minWidth:0}}>
          <div className="card-entry">
            <div className="stack">
              <section className="form-section" aria-labelledby="detailsTitle">
                <h2 className="sr-only" id="detailsTitle">Card details</h2>
                <div className="form-grid card-properties">
                  <div className="field">
                    <label className="field-label" htmlFor="cardTitle">Title <span className="required" aria-hidden="true">*</span></label>
                    <input className="control" id="cardTitle" type="text" maxLength={200} autoComplete="off" placeholder="What needs to be done?" autoFocus value={title} onChange={(event) => setTitle(event.target.value)} aria-invalid={errors.title ? true : undefined} />
                    <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}><span /><span className="char-count">{title.length} / 200</span></div>
                    <p className="form-error" role="alert" hidden={!errors.title}>{errors.title}</p>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cardDescription">Description <span className="faint">(optional)</span></label>
                    <textarea className="control textarea" id="cardDescription" maxLength={20000} placeholder="Add details or a link" value={description} onChange={(event) => setDescription(event.target.value)} />
                    <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}><span /><span className="char-count">{description.length.toLocaleString()} / 20,000</span></div>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cardColumn">Column</label>
                    <SelectMenu variant="field" id="cardColumn" value={column?.id ?? ''} onChange={value => setColumnId(value)} options={columns.map((c) => ({ value: c.id, label: c.name, dot: `var(--dot-${toneFor(c)})` }))} />
                    <p className="field-help">The card appears at the top of this column.</p>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cardPriority">Priority <span className="required" aria-hidden="true">*</span></label>
                    <SelectMenu variant="field" id="cardPriority" required value={priority} onChange={value => setPriority(value)} describedBy="priorityError" options={[{ value: "", label: 'Choose priority…' }, { value: "low", label: 'Low', dot: 'var(--priority-dot-low)' }, { value: "medium", label: 'Medium', dot: 'var(--priority-dot-medium)' }, { value: "high", label: 'High', dot: 'var(--priority-dot-high)' }, { value: "urgent", label: 'Urgent', dot: 'var(--priority-dot-urgent)' }]} />
                    <p className="form-error" id="priorityError" role="alert" hidden={!errors.priority}>{errors.priority}</p>
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cardDue">Due date <span className="faint">(optional)</span></label>
                    <DateField id="cardDue" label="Due date" className="control" value={due} onChange={setDue} />
                  </div>
                </div>
              </section>
              <section className="form-section" aria-labelledby="assignTitle">
                <div className="form-section-head"><div><h2 id="assignTitle">Assignees</h2><p>Choose people who can edit cards.</p></div></div>
                <div className="assignee-list">
                  {picker === 'loading' && <LoadingRows label="Loading people…" rows={3} />}
                  {picker === 'error' && <p className="small muted" role="alert">{peopleLoadError(projectPeople.error as { code?: string } | null)} {(projectPeople.error as { code?: string } | null)?.code === 'BOARD_REQUIRED' ? <button className="btn sm" type="button" onClick={() => window.location.reload()}>Reload</button> : <button className="btn sm" type="button" onClick={() => void projectPeople.refetch()}>Try again</button>}</p>}
                  {picker === 'empty' && <EmptyState icon="users">{EMPTY_ASSIGNEES}</EmptyState>}
                  {assignable.map((person) => (
                    <label key={person.id} className="check-row assignee-option">
                      <input type="checkbox" checked={assignees.includes(person.id)} disabled={!assignees.includes(person.id) && !canAddAssignee(assignees.length)} onChange={(event) => setAssignees((prev) => event.target.checked ? [...prev, person.id] : prev.filter((id) => id !== person.id))} />
                      <Avatar id={person.id} name={formatPersonName(person)} avatarUrl={person.avatarUrl} />
                      <span>{formatPersonName(person)}</span>
                      {person.scopedRole && <span className="badge">{ROLE_META[person.scopedRole].label}</span>}
                    </label>
                  ))}
                </div>
                {refused && (
                  <ErrorNote className="assignee-failure" error={refused.error} ctx={{ role, ownerName: null, boardName: snapshot.board.name, names: refused.ids.map((id) => formatPersonName(assignable.find((p) => p.id === id), 'A person')) }} focusOnMount>
                    <div className="error-note-actions"><button className="btn sm" type="button" onClick={() => { setAssignees((prev) => prev.filter((id) => !refused.ids.includes(id))); setRefused(null); }}>Remove them</button></div>
                  </ErrorNote>
                )}
                {assignees.length > 0 && <div className="selection-summary" style={{ marginTop: 8 }}>{assignees.length} assigned</div>}
              </section>
            </div>
          </div>
          </fieldset>
          {errors.form && <ErrorNote text={errors.form} />}
          {formFailure != null && <ErrorNote error={formFailure} ctx={{ role, boardName: snapshot.board.name }} focusOnMount onRetry={() => void submit({ preventDefault() {} } as FormEvent)} />}
          <div className="sticky-actions">
            <span className={`dirty-note${dirty ? ' is-dirty' : ''}`}><span className="dot" />{dirty ? 'Unsaved changes' : 'No unsaved changes'}</span>
            <span className="spacer" />
            <Link className="btn" href={backHref}>Cancel</Link>
            <button className="btn primary" type="submit" disabled={busy} aria-busy={busy}><Icon name="plus" />{busy ? 'Saving…' : form.command.unresolved()?'Try again':'Save card'}</button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function AddCardPage() {
  return <Suspense fallback={<LoadingRows label="Loading…" rows={3} />}><AddCardScreen /></Suspense>;
}
