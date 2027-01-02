'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CardSummary, SessionProjectSummary } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { MATCHES_PER_PROJECT, matchScore, MIN_CARD_QUERY } from '@/lib/search-palette';

export interface ProjectMatches { project: SessionProjectSummary; status: 'loading' | 'done' | 'error'; cards: CardSummary[]; matching: number; message?: string }
export interface CardSearch { query: string; settled: boolean; projects: ProjectMatches[] }

const EMPTY: CardSearch = { query: '', settled: true, projects: [] };
/** While a new answer is on its way, keep only the earlier cards whose title still matches what is typed now. */
const stillMatching = (entry: ProjectMatches | undefined, query: string) => (entry?.cards ?? []).filter((card) => matchScore(card.title, query) > 0);

/**
 * Server search for the palette: one request per project in `scope`, sent after a short pause in typing and cancelled when the text
 * changes or the palette closes. Results live only in this component, so nothing is left behind after sign-out or lost access.
 */
export function useCardSearch(text: string, scope: SessionProjectSummary[], attempt: number): CardSearch {
  const query = text.trim();
  const active = query.length >= MIN_CARD_QUERY;
  const [found, setFound] = useState<CardSearch>(EMPTY);
  const latest = useRef(found);
  latest.current = found;
  const scopeKey = scope.map((project) => project.id).join('|');

  useEffect(() => {
    if (!active) { setFound(EMPTY); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      const before = latest.current;
      // Asking for more projects keeps the answers already on screen; only new or failed ones are read.
      const answered = new Map(before.query === query ? before.projects.filter((entry) => entry.status === 'done').map((entry) => [entry.project.id, entry]) : []);
      setFound({
        query, settled: true,
        projects: scope.map((project) => answered.get(project.id)
          ?? { project, status: 'loading', matching: 0, cards: stillMatching(before.projects.find((entry) => entry.project.id === project.id), query) }),
      });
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

  return useMemo(() => {
    if (!active) return EMPTY;
    if (found.query !== query) return { query, settled: false, projects: found.projects.map((entry) => ({ ...entry, status: 'loading' as const, cards: stillMatching(entry, query) })) };
    return { ...found, settled: found.projects.every((entry) => entry.status !== 'loading') };
  }, [active, found, query]);
}
