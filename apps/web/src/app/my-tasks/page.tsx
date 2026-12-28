'use client';
import '../desktop-pages.css';
import { SelectMenu } from '@/components/ui/select-menu';
import { LoadingRows } from '@/components/ui/loading-rows';
import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { CardSummary, MyTasksQuery } from '@flowboard/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { boardQueryOptions } from '@/lib/queries';
import { normalizeRole } from '@/lib/roles';
import { CardDetailDrawer } from '@/components/board/card-detail-drawer';
import { clearOtherWorkPages, isStaleWorkPage, resetWorkPages } from '@/lib/work-pages';
import { workGroups } from '@/lib/work-groups';
import { api, ApiError } from '@/lib/api';
import { useCursorFeed } from '@/lib/cursor-feed';
import { selectedTaskProject } from '@/lib/task-scope';
import { formatShort } from '@/lib/dates';
import { useSession } from '@/lib/session';
import { usePollKeys } from '@/components/polling';
import { FeedControls } from '@/components/ui/feed-controls';
import { Icon } from '@/components/ui/icon';

type Task = CardSummary & {projectName?:string;boardName?:string;columnTitle?:string};
function MyTasksScreen() {
  const {state}=useSession(); const params=useSearchParams();
  const [selection,setSelection]=useState<string|null>(null);
  const projects=state.status==='ready'?state.session.accessibleProjects:[];
  const actorId=state.status==='ready'?state.session.actor.id:'';
  const requested=selection??params.get('project');
  const project=requested ? selectedTaskProject(projects,requested) : null;
  const enabled=!!actorId && (!requested || !!project);
  const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [chosen,setOpened]=useState<Task|null>(null);
  const [q,setQ]=useState(''); const [priority,setPriority]=useState<MyTasksQuery['priority']>();
  const initialDue=params.get('due');
  const [due,setDue]=useState<MyTasksQuery['due']>(initialDue && ['overdue','today','upcoming','none'].includes(initialDue)?initialDue as MyTasksQuery['due']:undefined);
  const key=useMemo(()=>['my-tasks',requested,actorId,{due,priority,timezone}] as const,[requested,actorId,due,priority,timezone]);
  const feed=useCursorFeed<Task,Awaited<ReturnType<typeof api.listMyTasks>>>(key,(cursor,signal)=>api.listMyTasks(requested||null,{cursor,signal,due,priority,timezone}),enabled);
  usePollKeys([key],enabled);
  const client=useQueryClient();
  const stale=isStaleWorkPage(feed.error);
  const refused=feed.error instanceof ApiError && [401,403,404].includes(feed.error.status);
  const hidden=!enabled||stale||refused;
  useEffect(()=>{
    if (stale) void resetWorkPages(client);
    else if (refused) clearOtherWorkPages(client, key);
    if (hidden || (feed.isError && !feed.items.length)) setOpened(null);
  },[client,hidden,stale,refused,key,feed.isError,feed.items.length]);
  const opened=!hidden && feed.items.length ? chosen : null;
  const board=useQuery({...boardQueryOptions(opened?.boardId??null),refetchOnMount:'always'});
  const snapshot=board.isFetchedAfterMount && !board.isError && board.data?.board.id===opened?.boardId
    ? board.data : undefined;
  const source=projects.find(p=>p.id===snapshot?.board.projectId && !p.isArchived);
  const needle=q.trim().toLowerCase();
  const waiting=enabled&&(feed.isPending||stale);
  const visible=!hidden ? feed.items.filter((card)=>!needle||`${card.title} ${card.key??''} ${card.projectName??''} ${card.boardName??''} ${card.columnTitle??''}`.toLowerCase().includes(needle)) : [];
  const summaryPage=!hidden ? feed.data?.pages[0] : undefined;
  const filtered=!!(needle||priority||due||requested);
  const clear=()=>{setSelection('');setQ('');setPriority(undefined);setDue(undefined);};
  return <>
    <header className="work-heading"><div><h1>My work</h1><p className="work-sub">{project?`Open cards assigned to you in ${project.name}.`:'Open cards assigned to you across projects.'}</p></div><Link className="btn work-board-link" href="/projects"><Icon name="board" />Browse projects</Link></header>
    <section className="queue" aria-labelledby="queueTitle">
      <div className="queue-header"><div><h2 id="queueTitle">Your queue</h2><p>{summaryPage ? <> Today is {formatShort(summaryPage.asOfDate)} ({summaryPage.timezone}).</> : null}</p></div><span className="queue-total">{waiting||refused?'—':feed.items.length} {feed.items.length===1?'task':'tasks'}{!refused&&feed.hasNextPage?' shown':''}</span></div>
      <div className="queue-toolbar">
        <label className="queue-search" htmlFor="taskSearch"><Icon name="search" /><span className="sr-only">Search tasks</span><input className="control" type="search" id="taskSearch" placeholder="Search tasks" autoComplete="off" value={q} onChange={(e)=>setQ(e.target.value)} /></label>
        <label className="filter-field"><span className="sr-only">Project</span><SelectMenu variant="toolbar" label="Select project" value={requested??''} onChange={value=>{setSelection(value);setQ('');}} options={[{ value: "", label: 'All projects' }, ...(requested&&!project ? [{ value: requested, label: 'Unavailable project', disabled: true }] : []), ...projects.filter((p)=>!p.isArchived).map((p)=> ({ value: p.id, label: p.name }))]} /></label>
        <label className="filter-field"><span className="sr-only">Priority</span><SelectMenu variant="toolbar" label="Filter by priority" value={priority??''} onChange={value=>setPriority((value||undefined) as MyTasksQuery['priority'])} options={[{ value: "", label: 'All priorities' }, { value: "urgent", label: 'Urgent', dot: 'var(--priority-dot-urgent)' }, { value: "high", label: 'High', dot: 'var(--priority-dot-high)' }, { value: "medium", label: 'Medium', dot: 'var(--priority-dot-medium)' }, { value: "low", label: 'Low', dot: 'var(--priority-dot-low)' }, { value: "none", label: 'No priority' }]} /></label>
        <label className="filter-field"><span className="sr-only">Due date</span><SelectMenu variant="toolbar" label="Filter by due date" value={due??''} onChange={value=>setDue((value||undefined) as MyTasksQuery['due'])} options={[{ value: "", label: 'Any due date' }, { value: "overdue", label: 'Overdue' }, { value: "today", label: 'Due today' }, { value: "upcoming", label: 'After today' }, { value: "none", label: 'No due date' }]} /></label>
        <button className="clear-filters" type="button" hidden={!filtered} onClick={clear}>Clear filters</button>
      </div>
      <div className="queue-results"><span aria-live="polite">{waiting||refused?'—':`${visible.length} ${visible.length===1?'task':'tasks'}${filtered?' found':''}${feed.hasNextPage?' · load more to see the rest':''}`}</span><span>Weeks start on Monday</span></div>
      <div className="queue-list">
        {!enabled && <div className="queue-empty" role="status"><strong>{projects.length?'This project is unavailable or archived.':'No active projects yet'}</strong><span>Select All projects to see your work.</span></div>}
        {waiting&&<LoadingRows label="Loading tasks…" />}
        {enabled&&feed.isSuccess&&!visible.length&&<div className="queue-empty"><Icon name="check-circle" /><strong>{filtered?'No matching tasks':'No open tasks'}</strong><span>{feed.hasNextPage?'More tasks are available below.':filtered?'Try another filter.':'Assigned tasks will appear here.'}</span></div>}
        {summaryPage && workGroups(visible,summaryPage.asOfDate).map(group=>(
          <section key={group.label} className="work-group" data-group={group.label==='This week'?'week':group.label.toLowerCase()} aria-label={group.label}>
            <div className="work-group-heading"><h3>{group.label}</h3></div>
            {group.cards.map(card=>(
              <article key={card.id} className="work-row">
                <span className="row-marker" aria-hidden="true"><Icon name="board" /></span>
                <div className="work-row-main"><div className="work-row-title"><button type="button" aria-haspopup="dialog" onClick={()=>setOpened(card)}>{card.title}</button>{card.key&&<span className="work-key">{card.key}</span>}</div><div className="work-row-context"><span>{card.projectName??project?.name}</span><span aria-hidden="true">/</span><span>{card.boardName}</span><span aria-hidden="true">·</span><span>{card.columnTitle}</span></div></div>
                <div className="work-row-meta"><span className={`priority-label priority-${card.priority}`}>{card.priority==='none'?'No priority':card.priority.charAt(0).toUpperCase()+card.priority.slice(1)}</span><span className="due-label"><Icon name="calendar" />{card.dueDate?`Due ${formatShort(card.dueDate)}`:'No due date'}</span></div>
                <button type="button" className="work-open" aria-haspopup="dialog" onClick={()=>setOpened(card)} aria-label={`Open ${card.title}`}><Icon name="arrow-right" /></button>
              </article>
            ))}
          </section>
        ))}
      </div>
      {enabled&&!stale&&<FeedControls name="tasks" queryKey={key} feed={feed} loaded={feed.items.length} />}
    </section>
    {opened && (snapshot && source && !snapshot.board.isArchived ? (
      <CardDetailDrawer key={opened.id} cardId={opened.id} expectedBoardId={opened.boardId}
        known={opened} columns={snapshot.columns} people={new Map(snapshot.people.map(person=>[person.id,person]))}
        role={normalizeRole(source.role)} boardName={snapshot.board.name}
        structureVersion={snapshot.board.structureVersion} asOfDate={summaryPage?.asOfDate??null}
        onClose={()=>setOpened(null)} onChanged={()=>{void feed.refetch();void board.refetch();}} />
    ) : <div role="status">{board.isFetching?'Opening card…':'This card is unavailable.'}
      <button className="btn" type="button" onClick={()=>setOpened(null)}>Close</button></div>)}
  </>;
}
export default function MyTasksPage(){return <Suspense fallback={<LoadingRows label="Loading tasks…" title />}><MyTasksScreen /></Suspense>;}
