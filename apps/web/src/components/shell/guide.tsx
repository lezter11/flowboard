'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { GuideId } from '@flowboard/contracts';
import { useActiveProject } from '@/lib/active-project';
import { api } from '@/lib/api';
import { useRouter } from '@/lib/guarded-router';
import { hasUnsaved, subscribeUnsaved } from '@/lib/unsaved';
import { guideAction, allowedStep, chooseGuide, placeGuide, remember, remembered, type Outcome } from '@/lib/guide-state';
import { tours, type TourStep } from '@/lib/tours';
import { useToast } from '../ui/toasts';
import { continuation, guideHidden, preparationState, waitingForBoard, hasUsableBoard, restoreGuideFocus, retireStep, setupTarget } from '@/lib/guide-state';
import { useShell } from './shell-context';
import { PracticePanel } from './practice';
import { usePractice } from '@/lib/use-practice';
import './guide.css';

function typing() {
  const field = document.activeElement;
  return field instanceof HTMLElement && !field.closest('[data-guide]') &&
    (field.matches('input,textarea,select') || field.isContentEditable);
}

function blocked() {
  return hasUnsaved() || !!document.querySelector('[data-tour-block],[aria-modal=true],dialog[open],[role=menu]:not([hidden]),[role=dialog]:not([hidden]),[role=alertdialog]:not([hidden]),[popover]:popover-open');
}

function visible(name?: string, exclude?: HTMLElement) {
  if (!name) return;
  return Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)).find(node =>
    node !== exclude && !node.closest('[inert],[aria-hidden=true],:disabled') && node.checkVisibility({visibilityProperty:true, opacityProperty:name !== 'move'})
    && node.offsetWidth && node.offsetHeight);
}

const projectTargets = new Set(['overview', 'boards', 'create-board']);
const closedProject = () => document.querySelector<HTMLButtonElement>('#rail [data-current-project][aria-expanded="false"]');

function resolveSteps(steps: readonly TourStep[]) {
  const edit = !!document.querySelector('[data-tour-edit=true]');
  const manage = !!document.querySelector('[data-tour-manage=true]');
  return steps.flatMap(step => {
    if (!allowedStep(step, edit, manage)) return [];
    const direct = visible(step.target);
    const node = direct ?? visible(step.fallback);
    return node ? [{ ...step, node, body: direct ? step.body : step.fallbackBody ?? step.body }] : [];
  });
}

export function Guide({ actor }: { actor: string }) {
  const { closeNav, overlay, menuRef } = useShell();
  const toast = useToast();
  const path = usePathname();
  const run = usePractice(actor);
  const router = useRouter();
  const { projects, projectId, boards, boardsLoaded, boardId } = useActiveProject();
  const [offer, setOffer] = useState<GuideId | null>(null);
  const [active, setActive] = useState<GuideId | null>(null);
  const [index, setIndex] = useState(-1);
  const [steps, setSteps] = useState<ReturnType<typeof resolveSteps>>([]);
  const panel = useRef<HTMLElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const replaying = useRef(false);
  const current = steps[index];
  const [paused, setPaused] = useState(false);
  const hops = useRef(0);
  // True after Back or Next, until the page changes. Those may lead to a board step from another page.
  const stepped = useRef(false);
  useEffect(() => { stepped.current = false; }, [path]);

  function restoreFocus() {
    const replay = replaying.current;
    replaying.current = false;
    if (typing()) return;
    // Navigation can replace the rail, and a phone drawer becomes inert when closed.
    const back = replay
      ? visible('account') ?? menuRef.current
      : origin.current;
    if (back?.isConnected && !back.closest('[inert],[aria-hidden=true],:disabled') &&
        back.checkVisibility({visibilityProperty:true, opacityProperty:true})) {
      back.focus({preventScroll:true});
    }
    if (!back || document.activeElement !== back) document.getElementById('main')?.focus({preventScroll:true});
  }

  const busy = useRef(false);
  const [resume, setResume] = useState(false);
  useEffect(() => {
    if (resume && path === '/board' && hasUsableBoard(boardsLoaded, boards)) {
      setActive('welcome');
      setIndex(0);
    }
  }, [resume, path, boardsLoaded, boards]);

  useEffect(() => {
    let cancelled = false;
    void api.guides().then(({ data }) => {
      if (cancelled || busy.current || run.step) return;
      if (data.available) {
        for (const id of Object.keys(tours) as GuideId[]) {
          const outcome = remembered(actor, id);
          if (outcome && !data.seen.includes(id)) void api.saveGuide(id, outcome).catch(() => {});
        }
      }
      setOffer(chooseGuide(actor, data));
    }).catch(() => {}); // Only the server can tell who joined before release.
    return () => { cancelled = true; };
  }, [actor]);

  useEffect(() => {
    function replay(event: Event) {
      const id = (event as CustomEvent<GuideId>).detail;
      const practice = event.type === 'start-practice';
      if (!practice && !Object.hasOwn(tours, id)) return;
      if (hasUnsaved()) {
        toast('Save or discard your draft before starting the tour.');
        return;
      }
      setResume(false);
      busy.current = true;
      replaying.current = true;
      hops.current = 0;
      if (overlay) closeNav(false);
      setSteps([]);
      setOffer(null);
      setPaused(false);
      if (practice) {
        setActive(null);
        if (!run.step) run.start();
        return;
      }
      if (run.step) run.end();
      setActive(id);
      setIndex(0);
    }
    window.addEventListener('start-practice', replay);
    window.addEventListener('take-tour', replay);
    return () => { window.removeEventListener('take-tour', replay); window.removeEventListener('start-practice', replay); };
  }, [closeNav, overlay, toast, run]);

  useEffect(() => {
    if (run.step === 'board' && run.projectId === projectId) closedProject()?.click();
    const id = active ?? offer;
    if (!id || guideHidden(path) || run.step) return;
    let navigating = false;
    let empty = 0;
    let searching = 0;
    function prepare() {
      if (!id || navigating || blocked() || typing()) return;
      if (paused && index < 0) {
        setPaused(false);
        return;
      }
      if (!active) {
        if (path === '/board' && !document.querySelector('[data-tour-edit]')) return;
        // Someone in several projects has not chosen one yet. Wait, or they would only see the steps that need no board.
        if (id !== 'welcome' && !projectId && projects.some(item => !item.isArchived)) return;
        if (remembered(actor, id)) return;
        if (id !== 'welcome' && !resolveSteps(tours[id]).length && !(projectId && hasUsableBoard(boardsLoaded, boards))) return;
        origin.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement : document.getElementById('main');
        setActive(id);
        return;
      }
      if (index < 0 || (steps.length && !paused)) return;
      // Resolve the walkthrough against visible links, even after a saved collapse.
      const toggle = closedProject();
      if (toggle && tours[id].some(step => projectTargets.has(step.target))) {
        toggle.click();
        return;
      }
      const state = preparationState(paused, resume, searching);
      if (state === 'search') searching++;
      if (state === 'expired') {
        setActive(null);
        setOffer(null);
        setPaused(false);
        setSteps([]);
        setIndex(-1);
        restoreGuideFocus(panel.current, document.activeElement, restoreFocus);
        return;
      }
      if (projectId && !boardsLoaded) return;
      // A board that is still loading has no known project yet. Leaving now would bounce between pages.
      if (path === '/board' && boardId && !boardsLoaded) return;
      const board = boards.find(item => item.id === boardId && !item.isArchived) ?? boards.find(item => !item.isArchived);
      const destination = board ? '/board' : projectId ? '/project' : '/projects';
      if (paused) {
        // A dialog can replace the whole board. Resolve fresh nodes in catalogue order.
        const target = id === 'welcome'
          ? continuation(current?.target, !!projects.length, !!board, steps.find(step => step.target.startsWith('create-'))?.target)
          : current?.target;
        if (id === 'board-management' && path === '/project') {
          if (!document.querySelector('#projectContent[data-tour-ready=true]')) return;
        } else if (waitingForBoard(target, path, !!board, !!document.querySelector('[data-tour-edit]'))) {
          if (stepped.current && board && path !== '/board') {
            navigating = true;
            router.push('/board?id=' + encodeURIComponent(board.id));
          }
          return;
        }
        const catalogue: readonly TourStep[] = tours[id];
        const start = catalogue.findIndex(step => step.target === target);
        const resolved = resolveSteps(catalogue.filter(step => setupTarget(id, step.target, !!board, !!projects.length)));
        const next = resolved.findIndex(step => catalogue.findIndex(item => item.target === step.target) >= start);
        if (next < 0 || (target?.startsWith('create-') && resolved[next]?.target !== target)) return;
        setSteps(resolved);
        setIndex(next);
        setPaused(false);
        return;
      }
      if (destination !== path) {
        // One start may need a page change, never a stream of them. The search limit then ends the tour.
        if (hops.current >= 2) return;
        hops.current++;
        navigating = true;
        router.push(destination + (destination === '/projects' ? '' : '?id=' + encodeURIComponent(board?.id ?? projectId!)));
        return;
      }
      if (board && !document.querySelector('[data-tour-edit]')) return;
      const targets = resolveSteps(tours[id]).filter(step =>
        setupTarget(id, step.target, !!board, !!projects.length));
      if (targets.length) {
        setResume(false);
        setSteps(targets);
      } else if (replaying.current && !board && ++empty > 5) {
        // Most release tours describe cards, so say why nothing opens instead of closing quietly.
        toast(projects.length ? 'Open a board first to see this tour.' : 'Create a board first to see this tour.');
        setActive(null);
        setIndex(-1);
        restoreFocus();
      }
    }
    if ((steps.length && !paused) || (resume && path !== '/board')) return;
    prepare();
    const check = window.setInterval(prepare, 300);
    return () => clearInterval(check);
  }, [run.step, run.projectId, paused, current, resume, active, offer, actor, path, index, steps, boards, boardId, boardsLoaded, projectId, projects, router, toast]);

  // The project list can refresh after its form has closed and the tour is back on a later step.
  // Look again as soon as the first project or board exists, so its steps are not lost.
  const setupStep = active === 'welcome' ? steps.find(step => step.target.startsWith('create-'))?.target : undefined;
  const setupDone = !!setupStep && continuation(setupStep, !!projects.length, hasUsableBoard(boardsLoaded, boards)) !== setupStep;
  useEffect(() => {
    if (setupDone) setPaused(true);
  }, [setupDone, steps]);

  function finish(outcome: Outcome) {
    if (!active) return;
    busy.current = true;
    const engaged = !!current || panel.current?.contains(document.activeElement);
    const waiting = !replaying.current && active === 'welcome' && outcome === 'completed' && steps.some(step => step.target.startsWith('create-'));
    if (waiting) {
      setResume(true);
      setActive(null);
      setOffer(null);
      setSteps([]);
      setIndex(-1);
      restoreFocus();
      return;
    }
    setResume(false);
    remember(actor, active, outcome);
    void api.saveGuide(active, outcome).catch(() => {});
    setActive(null);
    setOffer(null);
    setSteps([]);
    setIndex(-1);
    if (engaged) restoreFocus();
  }

  useLayoutEffect(() => {
    const card = panel.current;
    if (!card || !active || paused) return;
    const target = current?.node;
    if (target && !target.isConnected) {
      setPaused(true);
      return;
    }
    if (target) {
      target.scrollIntoView({ block:'nearest', inline:'nearest', behavior:'instant' });
    }
    let retired = false;
    let retry: number | undefined;
    let settled = false;
    function position() {
      if (!card || retired) return;
      if (blocked() || (current && typing())) {
        retired = true;
        card.style.display = 'none';
        setPaused(true);
        return;
      }
      const rect = target?.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const setup = steps.find(step => step.target.startsWith('create-'));
      const bottom = placeGuide(innerWidth, innerHeight, box);
      const outside = rect && (rect.bottom <= 0 || rect.right <= 0 ||
        rect.top >= innerHeight || rect.left >= innerWidth);
      const point = outside ? bottom : setup && setup !== current && rect && bottom && rect.bottom + 14 <= bottom.top
        ? bottom : placeGuide(innerWidth, innerHeight, box, rect);
      if (target && (!point || !rect || !target.isConnected || !rect.width || !rect.height ||
          target.closest('[inert],[aria-hidden=true],:disabled') ||
          // Move is transparent until hover or highlight, so its opacity says nothing.
          !target.checkVisibility({visibilityProperty:true, opacityProperty:current?.target !== 'move'}))) {
        // Let the rail transition and React's inert update settle before dropping a step.
        target.removeAttribute('data-guided');
        if (retry === undefined) {
          card.style.visibility = 'hidden';
          retry = window.setTimeout(() => {
            settled = true;
            position();
          }, 350);
          return;
        }
        if (!settled) return;
        retired = true;
        const replacement = visible(current?.target, target) ?? visible(current?.fallback, target);
        if (replacement || (current && projectTargets.has(current.target) && closedProject())) {
          setPaused(true);
          return;
        }
        const { remaining, outcome } = retireStep(steps, index);
        if (outcome) finish(outcome);
        else setSteps(remaining);
        return;
      }
      clearTimeout(retry);
      retry = undefined;
      settled = false;
      // Keep the same step while the user scrolls. Only highlight an on-screen control.
      if (outside) target?.removeAttribute('data-guided');
      else if (target && !target.hasAttribute('data-guided')) target.setAttribute('data-guided', '');
      card.style.visibility = '';
      if (point) {
        card.style.left = point.left + 'px';
        card.style.top = point.top + 'px';
      }
    }
    // React portals and draft edits can appear without a scroll or resize.
    const unsubscribe = subscribeUnsaved(position);
    const dialogs = new MutationObserver(() => {
      if (blocked() || (current && typing())) position();
    });
    dialogs.observe(document.body, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['aria-modal', 'open', 'role', 'hidden', 'data-state'],
    });
    document.addEventListener('focusin', position, true);
    document.addEventListener('toggle', position, true);
    position();
    if (current && retry === undefined && !retired && !blocked() && !typing()) card.focus({preventScroll:true});
    const observer = new ResizeObserver(position);
    observer.observe(card);
    if (target) observer.observe(target);
    const timer = window.setInterval(position, 250);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    function escape(event: KeyboardEvent) {
      // While a finger drags a card, Escape belongs to the drag.
      if (event.key === 'Escape' && !document.querySelector('[data-touch-dragging]') && retry === undefined && !retired && !blocked() && !typing() && (current || card?.contains(document.activeElement))) {
        event.stopPropagation();
        finish(current ? 'skipped' : 'dismissed');
      }
    }
    window.addEventListener('keydown', escape, true);
    return () => {
      target?.removeAttribute('data-guided');
      unsubscribe();
      document.removeEventListener('focusin', position, true);
      document.removeEventListener('toggle', position, true);
      dialogs.disconnect();
      observer.disconnect();
      clearTimeout(retry);
      clearInterval(timer);
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('keydown', escape, true);
    };
  }, [active, current, index, steps, paused, path, boardId]);

  if (run.step && !guideHidden(path)) return <PracticePanel key={run.step} run={run} />;
  if (guideHidden(path) || paused || !active || (index >= 0 && !current)) return null;
  const action = guideAction(index, steps.length);
  return <aside data-guide="" role="region" ref={panel} tabIndex={-1}
    aria-labelledby="guide-title" aria-describedby="guide-copy"
    onKeyDown={event => { if (['n','N','/'].includes(event.key)) event.stopPropagation(); }}>
    <div aria-live="polite" aria-atomic="true">
      {current && <small>{index + 1} of {steps.length}</small>}
      <strong id="guide-title">{current?.title ?? 'Want a quick look around?'}</strong>
      <p id="guide-copy">{current?.body ?? (active === 'welcome' ? 'Try the walkthrough to practise in a sample project. Choose Start for a quick tour.' : 'About a minute.')}</p>
    </div>
    <div className="guide-actions">
      <button onClick={() => finish(current ? 'skipped' : 'dismissed')}>{current ? 'Skip tour' : 'Not now'}</button>
      {current && <button disabled={!index} onClick={() => { stepped.current = true; setIndex(index - 1); }}>Back</button>}
      {!current && active === 'welcome' && <button className="guide-primary" onClick={() => {
        busy.current = true;
        setActive(null);
        setOffer(null);
        run.start();
      }}>Try the walkthrough</button>}
      <button className={!current && active === 'welcome' ? '' : 'guide-primary'} onClick={() => { if (action === 'Finish') finish('completed'); else { stepped.current = true; setIndex(index + 1); } }}>
        {action}
      </button>
    </div>
  </aside>;
}
