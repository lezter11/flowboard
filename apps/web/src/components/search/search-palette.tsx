'use client';

import { practiceAction } from '@/lib/practice-state';

import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import type { Board, CardSummary } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { OPEN_SEARCH_EVENT, requestNewCard } from '@/lib/app-events';
import { useActiveProject } from '@/lib/active-project';
import { isComposingInput } from '@/lib/comment-state';
import { useRouter } from '@/lib/guarded-router';
import { dialogStack } from '@/lib/inert-lock';
import { readPortfolioBoards } from '@/lib/portfolio-state';
import { can, normalizeRole, ROLE_META } from '@/lib/roles';
import {
  bestCards, cardKeyOf, describeKeyLookup, describeScope, highlightParts, isSearchShortcut, MIN_CARD_QUERY, paletteGate,
  PROJECTS_PER_STEP, rankByName, searchOrder,
} from '@/lib/search-palette';
import { useSession } from '@/lib/session';
import { newCardBoard } from '@/lib/sidebar-items';
import { hasUnacknowledgedUnsaved } from '@/lib/unsaved';
import { useCardSearch } from '@/lib/use-card-search';
import { useShell } from '@/components/shell/shell-context';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { Icon } from '@/components/ui/icon';
import { useToast } from '@/components/ui/toasts';

interface Option { id: string; icon: string; label: string; detail?: string; tag?: string; quiet?: boolean; keepOpen?: boolean; run: () => void }
interface Group { id: string; title: string; options: Option[]; busy?: boolean; note?: string }

/** Cmd/Ctrl+K anywhere, or the `flowboard:open-search` window event from the sidebar. Mounted once in the app shell. */
export function SearchPalette() {
  const { state } = useSession();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const ready = state.status === 'ready';

  useEffect(() => {
    if (!ready) { setOpen(false); return; }
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const request = (toggle: boolean) => {
      const gate = paletteGate({ open: openRef.current, dialogOpen: !!dialogStack.top(), drawerOpen: !!document.querySelector('#cardDrawer.is-open'), unsaved: hasUnacknowledgedUnsaved() });
      if (gate === 'open') setOpen(true);
      else if (gate === 'close' && toggle) setOpen(false);
      else if (gate === 'unsaved') toast('Save or close this card first, then search.', { icon: 'info' });
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!isSearchShortcut(event, mac)) return;
      event.preventDefault();
      request(true);
    };
    const onOpen = () => request(false);
    document.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen);
    return () => { document.removeEventListener('keydown', onKey); window.removeEventListener(OPEN_SEARCH_EVENT, onOpen); };
  }, [ready, toast]);

  if (!open || !ready) return null;
  return (
    <DialogLayer open onClose={() => setOpen(false)} labelledBy="paletteTitle" className="palette">
      <PaletteBody onClose={() => setOpen(false)} />
    </DialogLayer>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  return <>{highlightParts(text, query).map((part, at) => (part.hit ? <b key={at}>{part.text}</b> : <Fragment key={at}>{part.text}</Fragment>))}</>;
}

function PaletteBody({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const shell = useShell();
  const client = useQueryClient();
  const { state } = useSession();
  const { projectId: routeProjectId, boardId } = useActiveProject();
  const baseId = useId();
  const [text, setText] = useState('');
  const query = text.trim();
  const [steps, setSteps] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const session = state.status === 'ready' ? state.session : null;
  const last = session?.lastLocation ?? null;
  const currentId = routeProjectId ?? last?.projectId ?? null;
  const projects = useMemo(() => searchOrder(session?.accessibleProjects ?? [], [currentId, last?.projectId]), [session?.accessibleProjects, currentId, last?.projectId]);
  const scope = useMemo(() => projects.slice(0, steps * PROJECTS_PER_STEP), [projects, steps]);
  const current = projects.find((project) => project.id === currentId) ?? (projects.length === 1 ? projects[0]! : null);

  // The current project's boards are listed straight away; the other searched projects' boards are read once something is typed.
  const listed = query ? scope : scope.filter((project) => project.id === current?.id);
  const boardQueries = useQueries({ queries: listed.map((project) => ({
    queryKey: ['boards', project.id],
    queryFn: () => readPortfolioBoards(client, project.id, () => api.listProjectBoards(project.id)),
    staleTime: 60_000,
  })) });
  const boardsOf = new Map<string, Board[]>();
  listed.forEach((project, at) => boardsOf.set(project.id, (boardQueries[at]?.data ?? []).filter((board) => !board.isArchived)));
  const boardName = new Map(boardQueries.flatMap((entry) => entry.data ?? []).map((board) => [board.id, board.name]));
  const currentBoards = current ? boardsOf.get(current.id) ?? [] : [];
  const keyBoards = useMemo(() => [...currentBoards].sort((a, b) => Number(b.id === boardId) - Number(a.id === boardId)), [currentBoards.map((board) => board.id).join('|'), boardId]); // eslint-disable-line react-hooks/exhaustive-deps
  const search = useCardSearch(text, scope, keyBoards, attempt);
  const searched = query.length >= MIN_CARD_QUERY && search.settled && search.projects.some(entry => entry.status === 'done');
  useEffect(() => {
    if (searched) practiceAction({ type: 'search' });
  }, [searched, query]);


  const go = useCallback((href: string) => { onClose(); router.push(href); }, [onClose, router]);
  const openCard = (card: CardSummary) => {
    // On the card's own board keep the view and filters in the address; anywhere else open that board.
    const params = new URLSearchParams(pathname === '/board' && boardId === card.boardId ? window.location.search : '');
    if (!params.has('boards')) params.set('id', card.boardId); else params.set('cardBoard', card.boardId);
    params.set('card', card.id);
    go(`/board?${params.toString()}`);
  };

  // Adding a card needs one definite board where this person may edit.
  const addBoardId = (() => {
    if (!current || !can(normalizeRole(current.role), 'edit')) return null;
    if (currentBoards.some((board) => board.id === boardId)) return boardId;
    return newCardBoard(currentBoards, current.defaultBoardId ?? null, last?.projectId === current.id ? last.boardId : null);
  })();
  // An open board has its own quick form; it opens once this window has gone and given the focus back.
  const addCard = (id: string) => { onClose(); window.setTimeout(() => { if (pathname !== '/board' || !requestNewCard()) router.push(`/add-card?board=${encodeURIComponent(id)}`); }, 80); };
  const settingsHref = current ? `/settings?project=${encodeURIComponent(current.id)}${boardId ? `&board=${encodeURIComponent(boardId)}` : ''}` : '/settings';
  const actions: Option[] = [
    ...(addBoardId ? [{ id: 'add-card', icon: 'plus', label: 'Add a card', detail: boardName.get(addBoardId), run: () => addCard(addBoardId) }] : []),
    { id: 'my-tasks', icon: 'user-check', label: 'My work', run: () => go('/my-tasks') },
    { id: 'inbox', icon: 'inbox', label: 'Inbox', run: () => go('/inbox') },
    { id: 'integrations', icon: 'settings', label: 'Integrations', detail: 'GitHub and Claude',
      run: () => go(settingsHref + (current ? '&' : '?') + 'tab=integrations') },
    { id: 'settings', icon: 'settings', label: 'Settings', run: () => go(settingsHref) },
    { id: 'theme', icon: shell.theme === 'dark' ? 'sun' : 'moon', label: shell.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', run: () => { shell.toggleTheme(); onClose(); } },
  ];

  const boardOptions = rankByName(listed.flatMap((project) => (boardsOf.get(project.id) ?? []).map((board) => ({ board, project }))), query, (entry) => entry.board.name);
  const projectOptions = rankByName(projects, query, (project) => project.name);
  const actionOptions = rankByName(actions, query, (action) =>
    action.id === 'integrations' ? 'Integrations GitHub Claude' : action.label);
  const local: Array<Group & { score: number }> = [
    { id: 'boards', title: query || !current ? 'Boards' : `Boards in ${current.name}`, score: boardOptions[0]?.score ?? 0,
      options: boardOptions.slice(0, query ? 6 : 8).map(({ item: { board, project } }) => ({ id: `board-${board.id}`, icon: 'board', label: board.name, detail: query ? project.name : undefined, tag: board.id === boardId && pathname === '/board' ? 'Open now' : undefined, run: () => go(`/board?id=${encodeURIComponent(board.id)}`) })) },
    { id: 'actions', title: 'Actions', score: actionOptions[0]?.score ?? 0, options: actionOptions.map((entry) => entry.item) },
    { id: 'projects', title: 'Projects', score: projectOptions[0]?.score ?? 0,
      options: projectOptions.slice(0, query ? 6 : 5).map(({ item: project }) => ({ id: `project-${project.id}`, icon: 'folder', label: project.name, detail: ROLE_META[normalizeRole(project.role)].label, run: () => go(`/project?id=${encodeURIComponent(project.id)}`) })) },
  ];
  if (query) local.sort((a, b) => b.score - a.score);

  const groups: Group[] = local.filter((group) => group.options.length > 0);
  const lookup = search.keyLookup;
  if (query.length >= MIN_CARD_QUERY) {
    const cardOption = (card: CardSummary, projectName: string): Option => ({ id: `card-${card.id}`, icon: 'file', label: card.title, tag: card.key, detail: [boardName.get(card.boardId), scope.length > 1 ? projectName : null].filter(Boolean).join(' · '), run: () => openCard(card) });
    const seen = new Set<string>();
    const options: Option[] = [];
    if (lookup?.card) { seen.add(lookup.card.id); options.push(cardOption(lookup.card, current?.name ?? '')); }
    for (const entry of search.projects) for (const card of bestCards(entry.cards, query)) if (!seen.has(card.id)) { seen.add(card.id); options.push(cardOption(card, entry.project.name)); }
    const matching = search.projects.reduce((sum, entry) => sum + entry.matching, 0);
    const shown = options.length - (lookup?.card ? 1 : 0);
    const failed = search.projects.filter((entry) => entry.status === 'error');
    const remaining = projects.length - scope.length;
    const note = search.settled ? [
      matching > shown ? `Showing the best ${shown} of ${matching} matching cards. Type more to narrow it down.` : '',
      lookup?.status === 'done' && !(lookup.card && !lookup.boards.length) ? describeKeyLookup({ ...lookup, found: !!lookup.card }) : '',
      cardKeyOf(query) && (!lookup || lookup.status === 'error') ? `Couldn’t look up ${cardKeyOf(query)} by its ID. ${lookup ? 'Try again in a moment.' : 'Open its project first.'}` : '',
      describeScope({ searched: search.projects.filter((entry) => entry.status === 'done').map((entry) => entry.project.name), failed: failed.map((entry) => entry.project.name), remaining }),
    ].filter(Boolean).join(' ') : '';
    if (search.settled && failed.length) options.push({ id: 'retry', icon: 'refresh', label: 'Try the search again', quiet: true, keepOpen: true, run: () => setAttempt((n) => n + 1) });
    if (search.settled && remaining > 0) options.push({ id: 'more-projects', icon: 'search', label: `Search ${Math.min(remaining, PROJECTS_PER_STEP)} more ${Math.min(remaining, PROJECTS_PER_STEP) === 1 ? 'project' : 'projects'}`, quiet: true, keepOpen: true, run: () => setSteps((n) => n + 1) });
    groups.push({ id: 'cards', title: 'Cards', options, busy: !search.settled, note });
  }

  const flat = groups.flatMap((group) => group.options);
  const active = flat.find((option) => option.id === activeId) ?? flat[0] ?? null;
  const optionDomId = (id: string) => `${baseId}-${id}`;
  const cardCount = groups.find((group) => group.id === 'cards')?.options.filter((option) => option.id.startsWith('card-')).length ?? 0;
  const searching = query.length >= MIN_CARD_QUERY && !search.settled;

  useEffect(() => { if (active) document.getElementById(optionDomId(active.id))?.scrollIntoView({ block: 'nearest' }); }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (delta: number) => {
    if (!flat.length) return;
    const at = active ? flat.indexOf(active) : -1;
    setActiveId(flat[(at + delta + flat.length) % flat.length]!.id);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isComposingInput(event.nativeEvent)) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
    else if (event.key === 'Enter') { event.preventDefault(); active?.run(); }
  };

  const row = (option: Option): ReactNode => (
    <div key={option.id} id={optionDomId(option.id)} role="option" aria-selected={active?.id === option.id}
      className={`palette-option${active?.id === option.id ? ' is-active' : ''}${option.quiet ? ' is-quiet' : ''}`}
      onPointerMove={(event) => { if (event.pointerType === 'mouse' && active?.id !== option.id) setActiveId(option.id); }}
      onMouseDown={(event) => event.preventDefault()} onClick={option.run}>
      <span className="palette-icon" aria-hidden="true"><Icon name={option.icon} /></span>
      <span className="palette-text">
        <span className="palette-label"><Highlight text={option.label} query={option.quiet ? '' : query} /></span>
        {option.detail && <><span className="sr-only">, </span><span className="palette-detail">{option.detail}</span></>}
      </span>
      {option.tag && <span className={`palette-tag${option.id.startsWith('card-') ? ' is-key' : ''}`}>{option.tag}</span>}
      <Icon name="arrow-right" className="palette-go" />
    </div>
  );

  return (
    <>
      <h2 className="sr-only" id="paletteTitle">Search Flowboard</h2>
      <div className="palette-field">
        <Icon name="search" />
        <input className="palette-input" data-autofocus type="text" role="combobox" aria-expanded={flat.length > 0} aria-controls={`${baseId}-list`} aria-autocomplete="list"
          aria-activedescendant={active ? optionDomId(active.id) : undefined} aria-label="Search boards, projects and cards" placeholder="Search boards, projects and cards…"
          autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" maxLength={100} value={text}
          onChange={(event) => { setText(event.target.value); setActiveId(null); setSteps(1); listRef.current?.scrollTo({ top: 0 }); }} onKeyDown={onKeyDown} />
        {searching && <span className="palette-spinner" aria-hidden="true" />}
        <button className="palette-close" type="button" aria-label="Close search" onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="palette-results" ref={listRef}>
        <div id={`${baseId}-list`} role="listbox" aria-label="Results" aria-busy={searching}>
          {groups.filter((group) => group.options.length > 0).map((group) => (
            <div key={group.id} role="group" aria-labelledby={`${baseId}-group-${group.id}`} className="palette-group">
              <div className="palette-heading" id={`${baseId}-group-${group.id}`}>{group.title}</div>
              {group.options.map(row)}
            </div>
          ))}
        </div>
        {searching && cardCount === 0 && <div className="palette-skeleton" aria-hidden="true"><i /><i /><i /></div>}
        {query && !searching && cardCount === 0 && (
          <p className="palette-empty">{query.length < MIN_CARD_QUERY ? 'Type one more letter to search cards.' : flat.some((option) => !option.quiet) ? `No cards found for “${query}”.` : `Nothing found for “${query}”.`}</p>
        )}
        {groups.map((group) => group.note && <p key={group.id} className="palette-note"><Icon name="info" />{group.note}</p>)}
      </div>
      <div className="palette-foot" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>↵</kbd> to open</span><span><kbd>esc</kbd> to close</span></div>
      <span className="sr-only" role="status">{searching ? 'Searching cards…' : query.length >= MIN_CARD_QUERY ? `${cardCount} ${cardCount === 1 ? 'card' : 'cards'} found. ${groups.find((group) => group.id === 'cards')?.note ?? ''}` : ''}</span>
    </>
  );
}
