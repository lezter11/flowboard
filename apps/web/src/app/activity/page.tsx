'use client';
import '../desktop-pages.css';
import { SelectMenu } from '@/components/ui/select-menu';
import { LoadingRows } from '@/components/ui/loading-rows';
import {Suspense,useMemo,useRef,useState} from 'react';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import type {ActivityItem} from '@flowboard/contracts';
import {api} from '@/lib/api';
import {useSession} from '@/lib/session';
import {useActiveProject} from '@/lib/active-project';
import {useCursorFeed} from '@/lib/cursor-feed';
import {auditServerFilters,EMPTY_AUDIT_FILTERS,type AuditFilters} from '@/lib/audit-filters';
import {activityActor,isGithubEvent,describeActivity} from '@/lib/activity';
import {Popover} from '@/components/ui/popover';
import {Avatar} from '@/components/ui/avatar';
import {ActivityDetails} from '@/components/board/activity-details';
import {formatPersonName} from '@/lib/person-name';
import {relativeTime} from '@/lib/dates';
import {usePollKeys} from '@/components/polling';
import {FeedControls} from '@/components/ui/feed-controls';
import {ErrorNote} from '@/components/ui/error-note';
import {Icon} from '@/components/ui/icon';

function dayName(iso: string) {
  const date = new Date(iso), now = new Date();
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/** "card_moved" in the same words as the list: "Moved a card". */
const changeName=(action:string)=>{const text=describeActivity({action,safeChanges:{}},'a card').text;return text.charAt(0).toUpperCase()+text.slice(1);};

function ActivityScreen(){
  const {state}=useSession();const params=useSearchParams();const actorId=state.status==='ready'?state.session.actor.id:'';
  const projects=state.status==='ready'?state.session.accessibleProjects:[];
  const workspaces=state.status==='ready'?state.session.ownedWorkspaces:[];
  const [mode,setMode]=useState<'project'|'workspace'>(params.get('scope')==='workspace'?'workspace':'project');
  const [projectId,setProjectId]=useState<string|null>(null),[workspaceId,setWorkspaceId]=useState<string|null>(null);
  const explicitProject=projectId??params.get('project');const {projectId:current}=useActiveProject();
  const project=explicitProject?projects.find((p)=>p.id===explicitProject):projects.find((p)=>p.id===current)??projects[0];
  const explicitWorkspace=workspaceId??params.get('workspace');
  const workspace=explicitWorkspace?workspaces.find((w)=>w.id===explicitWorkspace):workspaces.find((w)=>w.id===project?.workspaceId)??workspaces[0];
  const projectAllowed=project?.role==='owner'||project?.role==='manager';
  const enabled=!!actorId&&(mode==='workspace'?!!workspace:!!project&&projectAllowed);
  const [draft,setDraft]=useState<AuditFilters>(EMPTY_AUDIT_FILTERS),[applied,setApplied]=useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [q,setQ]=useState(''),[filterError,setFilterError]=useState('');
  const filters=useMemo(()=>auditServerFilters(applied),[applied]);
  const key=useMemo(()=>[mode==='workspace'?'workspace-activity':'project-activity',mode==='workspace'?workspace?.id:project?.id,actorId,filters]as const,[mode,workspace?.id,project?.id,actorId,filters]);
  const feed=useCursorFeed<ActivityItem>(key,(cursor,signal)=>{if(mode==='workspace')return api.listWorkspaceActivity(workspace!.id,{...filters,cursor,signal});const {projectId:_scope,...scoped}=filters;return api.listProjectActivity(project!.id,50,cursor,signal,scoped);},enabled);
  usePollKeys([key],enabled);
  const items=feed.items.map((item)=>({item,view:describeActivity(item,'a card')}));
  const needle=q.trim().toLowerCase();const visible=items.filter(({item,view})=>!needle||`${activityActor(item,formatPersonName(item.actor))} ${view.text} ${view.category} ${item.cardKey ?? ''} ${item.cardTitle ?? ''}`.toLowerCase().includes(needle));
  const narrowed=!!needle||Object.values(applied).some(Boolean);
  // While a filter is on, the lists keep the choices it has hidden.
  const place=JSON.stringify([mode,mode==='workspace'?workspace?.id:project?.id,actorId,enabled]);
  const known=useRef({place,people:new Map<string,string>(),changes:new Set<string>()});
  // With no person or change chosen, the lists are made again from the rows on screen, so a name goes when access to its rows goes.
  if(known.current.place!==place||(!applied.actorId&&!applied.action))known.current={place,people:new Map(),changes:new Set()};
  for(const {item} of items){if(!isGithubEvent(item)&&item.actorId)known.current.people.set(item.actorId,formatPersonName(item.actor,'Former member'));known.current.changes.add(item.action);}
  const actors=[...known.current.people].sort((a,b)=>a[1].localeCompare(b[1]));
  const actions=[...known.current.changes].sort((a,b)=>changeName(a).localeCompare(changeName(b)));
  const reset=()=>{setDraft(EMPTY_AUDIT_FILTERS);setApplied(EMPTY_AUDIT_FILTERS);setQ('');setFilterError('');};
  const update=(key:keyof AuditFilters,value:string)=>setDraft((old)=>({...old,[key]:value}));
  return <>
    <header className="activity-heading"><div><h1>Activity</h1><p className="activity-sub">{mode==='workspace'?'Activity across the projects you own.':'Project activity for Owners and Managers.'}</p></div><Link className="btn" href="/projects">Browse projects</Link></header>
    <section className="activity-queue" aria-labelledby="feedTitle"><h2 className="sr-only" id="feedTitle">Recorded changes</h2>
      <div className="activity-toolbar"><label className="activity-filter">Scope<SelectMenu variant="toolbar" label="Activity scope" value={mode} onChange={value=>{setMode(value as 'project'|'workspace');reset();}} options={[{ value: "project", label: 'Project activity' }, ...(!!workspaces.length ? [{ value: "workspace", label: 'All my projects' }] : [])]} /></label>
        {mode==='workspace'?<label className="activity-filter">Your workspace<SelectMenu variant="toolbar" label="Activity workspace" value={workspace?.id??''} onChange={value=>{setWorkspaceId(value);reset();}} options={[...(!workspace ? [{ value: "", label: 'Unavailable workspace' }] : []), ...workspaces.map((w)=> ({ value: w.id, label: w.name }))]} /></label>:<label className="activity-filter">Project<SelectMenu variant="toolbar" label="Activity project" value={project?.id??''} onChange={value=>{setProjectId(value);reset();}} options={[...(!project ? [{ value: "", label: 'Unavailable project' }] : []), ...projects.map((p)=> ({ value: p.id, label: p.name }))]} /></label>}
        {enabled && <Popover align="end" className="btn" panelClassName="audit-panel" label="Filters" button={<><Icon name="filter" />Filters{Object.values(applied).some(Boolean) ? ' (on)' : ''}</>}>
          {close => (
        <form className="audit-fields" onSubmit={(event)=>{event.preventDefault();try{auditServerFilters(draft);setApplied({...draft});setFilterError('');close();}catch{setFilterError('The end date must be the same as the start date or later.');}}}>
          {mode==='workspace'&&<label className="activity-filter">Project filter<SelectMenu variant="toolbar" label="Filter by project" value={draft.projectId} onChange={value=>update('projectId',value)} options={[{ value: "", label: 'All projects in this workspace' }, ...projects.filter((p)=>p.workspaceId===workspace?.id&&p.role==='owner').map((p)=> ({ value: p.id, label: p.name }))]} /></label>}
          <label className="activity-filter">Card ID<input className="control" value={draft.cardId} onChange={(e)=>update('cardId',e.target.value)} /></label>
          <label className="activity-filter">Person<SelectMenu variant="toolbar" label="Filter by person" value={draft.actorId} onChange={value=>update('actorId',value)} options={[{ value: '', label: 'Anyone' }, ...actors.map(([value,label])=>({ value, label }))]} /></label>
          <label className="activity-filter">Change<SelectMenu variant="toolbar" label="Filter by change" value={draft.action} onChange={value=>update('action',value)} options={[{ value: '', label: 'Any change' }, ...actions.map((value)=>({ value, label: changeName(value) }))]} /></label>
          <label className="activity-filter">From (UTC)<input className="control" type="date" value={draft.fromDate} onChange={(e)=>update('fromDate',e.target.value)} /></label>
          <label className="activity-filter">To (UTC)<input className="control" type="date" value={draft.toDate} onChange={(e)=>update('toDate',e.target.value)} /></label>
          <button className="btn primary" type="submit">Apply filters</button><button className="btn" type="button" onClick={()=>{reset();close();}}>Clear filters</button>
          {filterError&&<ErrorNote text={filterError} focusOnMount />}
        </form>
          )}
        </Popover>}
        {enabled && <label className="activity-search" htmlFor="activitySearch"><Icon name="search" /><span className="sr-only">Search the activity shown</span><input className="control" id="activitySearch" type="search" placeholder="Search the activity shown" value={q} onChange={(e)=>setQ(e.target.value)} /></label>}
      </div>
      {!enabled&&<div className="activity-empty" role="status"><Icon name="lock" /><strong>{mode==='workspace'?'Only the workspace Owner can see this activity.':'Only the project Owner and Managers can see all project activity.'}</strong><span>You can still open Activity inside any card you can see.</span></div>}
      {enabled&&<>
        <div className="activity-results"><span>{feed.isPending?'—':visible.length} {visible.length===1?'change':'changes'} shown{feed.hasNextPage?' · more below':''}</span><span>Newest first</span></div>
        {feed.isPending&&<LoadingRows label="Loading activity…" />}{feed.isSuccess&&!visible.length&&<div className="activity-empty"><strong>{narrowed?'No matching activity':'No activity yet'}</strong><span>{feed.hasNextPage?'Load more to look further back.':narrowed?'Try other filters or another search.':'When people add, move or change cards, it shows here.'}</span></div>}
        {visible.map(({item,view}, index)=>{
          const actor = activityActor(item, formatPersonName(item.actor, 'Former member'));
          const previous = visible[index - 1]?.item;
          const day = new Date(item.createdAt).toDateString();
          const card = item.boardId && item.cardId && (
            <Link className="event-card" href={`/board?id=${encodeURIComponent(item.boardId)}&card=${encodeURIComponent(item.cardId)}`}>
              {item.cardKey ?? 'Card'} {item.cardTitle ?? ''}
            </Link>
          );
          const [start, end] = view.text.split('a card', 2);
          return <div key={item.id} className="activity-day">
            {(!previous || new Date(previous.createdAt).toDateString() !== day) && <h3>{dayName(item.createdAt)}</h3>}
            <article className="activity-event">
              <Avatar id={isGithubEvent(item) ? 'github' : item.actorId} name={actor} avatarUrl={isGithubEvent(item) ? null : item.actor?.avatarUrl} />
              <div className="event-body">
                <p className="event-title"><strong>{actor}</strong> {card && end !== undefined ? <>{start}{card}{end}</> : <>{view.text} {card}</>}</p>
                <ActivityDetails item={item} />
                <div className="event-context">{projects.find((p)=>p.id===item.projectId)?.name ?? 'Project'} · {view.category}</div>
              </div>
              <time className="event-time" dateTime={item.createdAt}>{relativeTime(item.createdAt)}</time>
            </article>
          </div>;
        })}
        <FeedControls name="activity" queryKey={key} feed={feed} loaded={feed.items.length} />
      </>}
    </section>
  </>;
}
export default function ActivityPage(){return <Suspense fallback={<LoadingRows label="Loading activity…" title />}><ActivityScreen /></Suspense>;}
