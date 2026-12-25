'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Board, BoardSnapshotData, CardSummary, SessionProjectSummary } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { cardKeyOf, findCardByKey, MATCHES_PER_PROJECT, matchScore, MIN_CARD_QUERY, type KeyLookupResult } from '@/lib/search-palette';

export interface ProjectMatches { project: SessionProjectSummary; status: 'loading' | 'done' | 'error'; cards: CardSummary[]; matching: number; message?: string }
export interface CardSearch { query: string; settled: boolean; projects: ProjectMatches[]; keyLookup: (KeyLookupResult & { key: string; status: 'loading' | 'done' | 'error' }) | null }

const EMPTY: CardSearch = { query: '', settled: true, projects: [], keyLookup: null };
/** While a new answer is on its way, keep only the earlier cards whose title still matches what is typed now. */
const stillMatching = (entry: ProjectMatches | undefined, query: string) => (entry?.cards ?? []).filter((card) => matchScore(card.title, query) > 0);

/**
 * Server search for the palette: one request per project in `scope`, sent after a short pause in typing and cancelled when the text
 * changes or the palette closes. Results live only in this component, so nothing is left behind after sign-out or lost access.
 */
export function useCardSearch(text: string, scope: SessionProjectSummary[], boards: Board[] | undefined, attempt: number): CardSearch {
  const client = useQueryClient();
  const query = text.trim();
  const active = query.length >= MIN_CARD_QUERY;
  const [found, setFound] = useState<CardSearch>(EMPTY);
  const latest = useRef(found);
  latest.current = found;
  const scopeKey = scope.map((project) => project.id).join('|');
  const boardsKey = boards?.map((board) => board.id).join('|') ?? null;
  const key = cardKeyOf(query);

  useEffect(() => {
    if (!active) { setFound(EMPTY); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      const before = latest.current;
      // Asking for more projects keeps the answers already on screen; only new or failed ones are read.
      const answered = new Map(before.query === query ? before.projects.filter((entry) => entry.status === 'done').map((entry) => [entry.project.id, entry]) : []);
      setFound((old) => ({
        query, settled: true, keyLookup: old.query === query ? old.keyLookup : null,
        projects: scope.map((project) => answered.get(project.id)
          ?? { project, status: 'loading', matching: 0, cards: stillMatching(before.projects.find((entry) => entry.project.id === project.id), query) }),
      }));
      for (const project of scope) {
        if (answered.has(project.id)) continue;
        const update = (patch: Partial<ProjectMatches>) => setFound((old) => (old.query !== query ? old : { ...old, projects: old.projects.map((entry) => (entry.project.id === project.id ? { ...entry, ...patch } : entry)) }));
        api.searchProjectCards(project.id, query, MATCHES_PER_PROJECT, signal)
          .then((page) => update({ status: 'done', cards: page.data, matching: page.matchingCardCount ?? page.data.length }))
          .catch((error: unknown) => { if (!signal.aborted) update({ status: 'error', cards: [], message: describeError(error) }); });
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, query, scopeKey, attempt]);

  // The search endpoint does not look at card IDs, so WEB-101 is looked up in the current project's board lists.
  useEffect(() => {
    if (!key || !boards?.length) return;
    const controller = new AbortController();
    const show = (keyLookup: CardSearch['keyLookup']) => { if (!controller.signal.aborted) setFound((old) => (old.query === query ? { ...old, keyLookup } : old)); };
    const timer = window.setTimeout(() => {
      const empty = { key, card: null, boards: [], cards: 0, complete: false };
      const onScreen = client.getQueriesData<BoardSnapshotData>({ queryKey: ['board'] })
        .flatMap(([, snapshot]) => snapshot?.columns?.flatMap((column) => column.cards) ?? []).find((card) => card.key?.toUpperCase() === key);
      if (onScreen) { show({ ...empty, card: onScreen, status: 'done' }); return; }
      show({ ...empty, status: 'loading' });
      findCardByKey(key, boards, (boardId, cursor) => api.listBoardCards(boardId, { limit: 100, cursor }, controller.signal))
        .then((result) => show({ ...result, key, status: 'done' }))
        .catch(() => show({ ...empty, status: 'error' }));
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, query, boardsKey, attempt, client]);

  return useMemo(() => {
    if (!active) return EMPTY;
    if (found.query !== query) return { query, settled: false, keyLookup: null, projects: found.projects.map((entry) => ({ ...entry, status: 'loading' as const, cards: stillMatching(entry, query) })) };
    return { ...found, settled: found.projects.every((entry) => entry.status !== 'loading') && found.keyLookup?.status !== 'loading' };
  }, [active, found, query]);
}
