'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useRouter } from '@/lib/guarded-router';
import { placeGuide } from '@/lib/guide-state';
import type { usePractice } from '@/lib/use-practice';

type Practice = ReturnType<typeof usePractice>;

const lessons = {
  project: ['Create a sample project', 'Give your practice space a name. Only you can delete it at the end.'],
  board: ['Create a board', 'Choose New board in your sample project. Name it and choose a template with at least two columns.'],
  columns: ['Make the board yours', 'Columns are the stages of your work. Choose Board options → Edit columns, add or rename one, then close the editor.'],
  card: ['Add a card', 'Choose New card. Type “Plan a picnic”, pick High priority, choose yourself under Assignees, then press Add card.'],
  assignee: ['Assign your card', 'Open the card. Choose yourself under Assignees and save changes.'],
  priority: ['Set a priority', 'Open the card, choose High under Priority and save changes.'],
  due: ['Set a due date', 'Open the card, choose a due date and save changes. You’ll see it on the calendar.'],
  move: ['Move your card', 'Choose Move card and pick another column, or drag the card across the board.'],
  invite: ['Choose a teammate’s role', 'Open People → Invite people and choose a role. Sending an invitation sends a real email. You can skip this step.'],
  connections: ['Try an AI app', 'In Settings → Connections, copy the Flowboard URL. An AI app can find and create cards in a project you approve. Connecting is optional.'],
  import: ['Import three sample cards', 'Download the file, then open Import. Pick the file, press Check file, look at the preview and confirm. Nothing is added before you confirm.'],
  inbox: ['Check your Inbox', 'Open Inbox to catch up on mentions, assignments and due dates.'],
  tasks: ['Find your work', 'Open My tasks to see cards assigned to you across boards.'],
  activity: ['See what changed', 'Open Activity to see who changed what in the project.'],
  search: ['Find a card', 'Open Search and type at least two letters of a card, board or project name.'],
  calendar: ['Plan by date', 'On a board, choose Calendar to see cards by due date. On a phone, open View first.'],
  finish: ['Practice complete', 'Keep your sample for later or delete it and everything inside it.'],
} as const;

const targets: Record<string, string> = {
  board: '[data-tour="create-board"]', columns: '[aria-label="Board options"]',
  card: '[data-tour="new-card"]', assignee: '[data-tour="card"]', priority: '[data-tour="card"]',
  due: '[data-tour="card"]', move: '[data-tour="move"]', invite: '[data-tour="people"]',
  connections: '#connectorUrl', import: '[data-tour="import"]', inbox: '[data-tour="inbox"]',
  tasks: 'a[href^="/my-tasks"]', activity: '[data-tour="activity"]', search: '[data-tour="search"]',
  calendar: '[data-tour="layout"],[data-tour="view"]',
};

export function PracticePanel({ run }: { run: Practice }) {
  const { step, projectId, boardId, sampleName, readOnly, busy, error } = run;
  const path = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const panel = useRef<HTMLElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [title, body] = lessons[step as keyof typeof lessons];
  const project = encodeURIComponent(projectId);
  const board = encodeURIComponent(boardId);
  const routes: Record<string, string> = {
    board: '/project?id=' + project, invite: '/people?project=' + project,
    connections: '/settings?tab=connections', import: '/import?project=' + project + '&board=' + board,
    inbox: '/inbox', tasks: '/my-tasks?project=' + project, activity: '/activity?project=' + project,
    calendar: board ? '/board?id=' + board : '',
  };
  const destination = step === 'finish' || step === 'search' ? '' : routes[step] ?? (board ? '/board?id=' + board : '');
  const [route, query] = destination.split('?');
  const offRoute = path !== route || Array.from(new URLSearchParams(query)).some(([key, value]) =>
    value && params.get(key) !== value);
  useLayoutEffect(() => {
    const box = panel.current;
    if (!box) return;
    box.style.removeProperty('max-height');
    let marked: HTMLElement | undefined;
    function position() {
      if (!box) return;
      const modal = document.querySelector('[data-tour-block],[role=dialog]:not([hidden]),[role=alertdialog]:not([hidden]),dialog[open],[aria-modal=true],[role=menu]:not([hidden]),[popover]:popover-open');
      if (box.hidden !== !!modal) box.hidden = !!modal;
      if (modal) {
        marked?.removeAttribute('data-guided');
        marked = undefined;
        return;
      }
      const focus = document.activeElement;
      const selector = offRoute && destination ? '[data-practice-link]' : targets[step];
      const cardTarget = !offRoute && run.cardId && ['assignee', 'priority', 'due', 'move'].includes(step)
        ? '[data-card-id="' + CSS.escape(run.cardId) + '"] ' : '';
      const target = Array.from(document.querySelectorAll<HTMLElement>(selector ? cardTarget + selector : '[data-practice-start]'))
        .find(el => el.offsetWidth && el.offsetHeight && !el.closest('[inert],[aria-hidden=true]') &&
          (!el.checkVisibility || el.checkVisibility({visibilityProperty:true})) && el.getBoundingClientRect().right > 0 && el.getBoundingClientRect().left < innerWidth);
      if (marked !== target) {
        marked?.removeAttribute('data-guided');
        marked = target;
        marked?.setAttribute('data-guided', '');
      }
      const focusedControl = focus instanceof HTMLElement && !box.contains(focus) &&
        focus.matches('button,a,input,select,textarea,[contenteditable]');
      const anchor = focusedControl ? focus : target;
      const bounds = anchor && !box.contains(anchor) ? anchor.getBoundingClientRect() : undefined;
      const rect = bounds && bounds.bottom > 0 && bounds.top < innerHeight ? bounds : undefined;
      const size = box.getBoundingClientRect();
      let point = placeGuide(innerWidth, innerHeight, size, rect);
      if (!point && rect) {
        // Leave the target exposed even when the role list fills a short phone.
        const above = rect.top - 26;
        const below = innerHeight - rect.bottom - 26;
        const available = Math.max(above, below);
        if (available >= 72) {
          box.style.maxHeight = Math.min(available, innerHeight * 0.6) + 'px';
          point = placeGuide(innerWidth, innerHeight, box.getBoundingClientRect(), rect);
        }
      }
      point ??= placeGuide(innerWidth, innerHeight, size);
      if (point) {
        box.style.left = point.left + 'px';
        box.style.top = point.top + 'px';
      }
    }
    position();
    if (!box.hidden && (confirm || (step === 'project' && document.activeElement === document.body))) {
      (box.querySelector<HTMLElement>('input') ?? box).focus({ preventScroll: true });
    }
    const observer = new ResizeObserver(position);
    observer.observe(box);
    const changes = new MutationObserver(position);
    changes.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['aria-modal', 'open', 'hidden', 'inert', 'aria-expanded', 'data-state'] });
    window.addEventListener('scroll', position, true);
    window.addEventListener('focusin', position);
    window.addEventListener('resize', position);
    return () => {
      marked?.removeAttribute('data-guided');
      observer.disconnect();
      changes.disconnect();
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('focusin', position);
      window.removeEventListener('resize', position);
    };
  }, [step, path, collapsed, confirm, run.cardId, offRoute, destination]);

  return <aside data-guide="" data-practice={step} ref={panel} tabIndex={-1} aria-label="Walkthrough"
    onKeyDown={event => { if (['n', 'N', '/'].includes(event.key)) event.stopPropagation(); }}>
    <div aria-live="polite" aria-atomic="true">
      <small>{readOnly ? 'Read-only walkthrough' : 'Hands-on walkthrough'}</small>
      <strong>{confirm ? 'Delete this sample project?' : title}</strong>
      {!collapsed && <p>{confirm ? 'Everyone will lose access. Deleting the sample and its boards, cards and files cannot be undone.' :
        offRoute && destination && !readOnly && ['columns', 'card', 'assignee', 'priority', 'due', 'move'].includes(step)
          ? 'Open the sample board to practise here. Changes on other boards won’t count.' :
        step === 'activity' && readOnly ? 'Owners and managers use Activity to check who changed a project and when. If you can’t open it, skip this step.' :
        step === 'calendar' && !boardId ? 'Calendar shows cards on their due dates. When you have board access, open View and choose Calendar. Skip this step to finish.' :
        step === 'finish' && !sampleName ? 'You’ve reached the end of the walkthrough.' : body}</p>}
    </div>
    {!collapsed && step === 'invite' && <ul>
      <li><b>Owner:</b> full control, including people and settings.</li>
      <li><b>Manager:</b> runs the project and invites people.</li>
      <li><b>Member:</b> works on cards on boards shared with them.</li>
      <li><b>Viewer:</b> reads cards and comments only.</li>
    </ul>}
    {!collapsed && step === 'import' && <a href="/Practice.xlsx" download>Download Practice.xlsx</a>}
    {error && <p role="alert">{error}</p>}
    {confirm && <label>Type <b>{sampleName}</b> to confirm
      <input className="control" value={name} onChange={event => setName(event.target.value)} autoComplete="off" />
    </label>}
    <div className="guide-actions">
      {confirm ? <>
        <button disabled={busy} onClick={() => { setConfirm(false); setName(''); }}>Cancel</button>
        <button disabled={busy || !sampleName || name !== sampleName} onClick={() => {
          if (name === sampleName) void run.remove();
        }}>Delete permanently</button>
      </> : step === 'finish' ? <>
        {sampleName && <button disabled={busy} onClick={() => { setName(''); setConfirm(true); }}>Delete sample project</button>}
        <button className="guide-primary" disabled={busy} onClick={run.end}>{sampleName ? 'Keep it' : 'Finish'}</button>
      </> : <>
        <button onClick={() => setCollapsed(!collapsed)}>{collapsed ? 'Show instructions' : 'Minimise'}</button>
        {!collapsed && step === 'project' && <button data-practice-start="" className="guide-primary" disabled={busy} onClick={run.create}>Create sample project</button>}
        {!collapsed && step !== 'project' && destination && offRoute &&
          <button data-practice-link="" className="guide-primary" onClick={() => router.push(destination)}>Open {step === 'board' ? 'sample project' : routes[step] ? titleFor(step) : 'sample board'}</button>}
      </>}
    </div>
    <div className="guide-actions">
      <button disabled={busy} onClick={run.skip}>Skip this step</button>
      <button disabled={busy} onClick={run.end}>End walkthrough</button>
    </div>
  </aside>;
}

function titleFor(step: string) {
  return ({ invite: 'People', connections: 'Connections', import: 'Import', inbox: 'Inbox', tasks: 'My tasks',
    activity: 'Activity', calendar: 'board' } as Record<string, string>)[step];
}
