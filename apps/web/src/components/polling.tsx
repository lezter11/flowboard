'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { createLive, liveAvailable, onLiveAvailability, watchedBoards } from '@/lib/live';
import { createChangePoll, initialSnapshot } from '@/lib/change-poll';
import { api, ApiError } from '@/lib/api';
import { createPoller, describeAge, isTrouble, type PollerState, type TickResult } from '@/lib/poller';
import { useSession } from '@/lib/session';

/**
 * Foreground polling, configured once. Screens declare which query keys are live with `usePollKeys`; this provider
 * refetches exactly those, only while the tab is visible and the user is signed in (see lib/poller.ts for timing).
 */
interface PollingValue {
  state: PollerState;
  online: boolean;
  register: (keys: readonly QueryKey[]) => () => void;
  hold: () => () => void;
}

const PollingContext = createContext<PollingValue | null>(null);
const FALLBACK: PollingValue = { state: { lastSuccessAt: null, failures: 0, stopped: false }, online: true, register: () => () => {}, hold: () => () => {} };

export function PollingProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { state: session } = useSession();
  const signedIn = session.status === 'ready';
  // The session is always live: role changes, removal and project archive reach open screens through it.
  const keys = useRef(new Map<string, { key: QueryKey; count: number }>([[JSON.stringify(['session']), { key: ['session'], count: 1 }]]));
  const holds = useRef(0);
  const [pollState, setPollState] = useState<PollerState>({ lastSuccessAt: null, failures: 0, stopped: false });
  const [online, setOnline] = useState(true);
  const scopeChanged = useRef<() => void>(() => {});
  const pollerRef = useRef<ReturnType<typeof createPoller> | null>(null);

  useEffect(() => {
    if (!signedIn) return;
    let disposed = false;
    const held = () => disposed || holds.current > 0 || document.visibilityState !== 'visible' || queryClient.isMutating() > 0;
    const poll = createChangePoll({
      check: api.checkChanges,
      held,
      refresh: async key => {
        const filters = { queryKey: key, exact: true, type: 'active' as const };
        const query = queryClient.getQueryCache().find(filters);
        // Joining an older fetch could mark stale data as current.
        if (!query?.isActive()) return false;
        if (query.state.fetchStatus !== 'idle') return false;
        await queryClient.refetchQueries(filters, { throwOnError: true, cancelRefetch: false });
        return query.state.fetchStatus === 'idle' && query.state.status === 'success' && !query.state.isInvalidated;
      },
    });
    function liveKeys() {
      const active = Array.from(keys.current.values()).filter(({ key }) =>
        queryClient.getQueryCache().find({ queryKey: key, exact: true })?.isActive());
      return active.map(({ key }) => {
        const query = queryClient.getQueryCache().find({queryKey:key, exact:true});
        const fresh = query?.state.status === 'success' && !query.state.isInvalidated && query.state.fetchStatus === 'idle';
        const value = fresh ? query.state.data : undefined;
        if (key[0] === 'notifications') {
          const feed = queryClient.getQueryData<{ pages: { data: unknown[] }[] }>(key);
          const pages = feed?.pages;
          return { key, pages, initial: fresh && pages?.length === 1 ? initialSnapshot(pages[0]) : undefined };
        }
        if (key[0] !== 'project-overview') return { key, initial: initialSnapshot(value) };
        const boards = queryClient.getQueryData<{ id: string; isArchived: boolean }[]>(['boards', key[1]]);
        // Project totals include activity no change token covers, so their first check always reads them again.
        return { key, boardIds: boards?.filter(board => !board.isArchived).map(board => board.id) };
      });
    }
    let maxWait = Infinity;
    const poller = createPoller({
      maxWait: () => maxWait,
      isVisible: () => document.visibilityState === 'visible',
      isHeld: held,
      onChange(state) { setPollState(state); if (state.stopped) connection.stop(); },
      run: async (): Promise<TickResult> => {
        try {
          const tick = await poll(liveKeys());
          maxWait = tick.maxWait;
          return tick.result;
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) {
            if (!disposed) void queryClient.invalidateQueries({ queryKey: ['session'] });
            return 'signedOut';
          }
          return 'failed';
        }
      },
    });
    const connection = createLive({
      connect: path => new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path),
      visible: () => document.visibilityState === 'visible',
      online: () => navigator.onLine,
      available: liveAvailable,
      healthy: poller.setLive,
      nudge: poller.nudge,
    });
    onLiveAvailability(connection.sync);
    scopeChanged.current = () => connection.watch(watchedBoards(liveKeys()));
    scopeChanged.current();
    const unsubscribe = queryClient.getQueryCache().subscribe(event => {
      if (event.type === 'observerAdded' || event.type === 'observerRemoved' ||
          event.type === 'observerOptionsUpdated' || (event.type === 'updated' && event.query.queryKey[0] === 'boards')) {
        scopeChanged.current();
      }
    });
    pollerRef.current = poller;
    poller.start();
    const wake = () => { connection.sync(); if (document.visibilityState === 'visible') poller.poke(); else poller.pause(); };
    const goOnline = () => { setOnline(true); connection.sync(); poller.poke(); };
    const goOffline = () => { setOnline(false); connection.sync(); };
    setOnline(navigator.onLine);
    const inputs = ['pointerdown', 'keydown', 'scroll', 'pointermove'];
    for (const event of inputs) window.addEventListener(event, poller.activity, { capture: true, passive: true });
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      disposed = true;
      unsubscribe();
      onLiveAvailability(() => {});
      scopeChanged.current = () => {};
      poller.stop();
      connection.stop();
      for (const event of inputs) window.removeEventListener(event, poller.activity, true);
      pollerRef.current = null;
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [signedIn, queryClient]);

  const register = useCallback((list: readonly QueryKey[]) => {
    const ids = list.map((key) => JSON.stringify(key));
    list.forEach((key, i) => { const entry = keys.current.get(ids[i]!); if (entry) entry.count += 1; else keys.current.set(ids[i]!, { key, count: 1 }); });
    scopeChanged.current();
    return () => {
      ids.forEach((id) => { const entry = keys.current.get(id); if (!entry) return; entry.count -= 1; if (entry.count <= 0) keys.current.delete(id); });
      scopeChanged.current();
    };
  }, []);
  const hold = useCallback(() => {
    holds.current += 1;
    let released = false;
    return () => { if (released) return; released = true; holds.current -= 1; if (holds.current === 0) pollerRef.current?.poke(1000); };
  }, []);
  const value = useMemo(() => ({ state: pollState, online, register, hold }), [pollState, online, register, hold]);
  return <PollingContext.Provider value={value}>{children}</PollingContext.Provider>;
}

export function usePolling(): PollingValue { return useContext(PollingContext) ?? FALLBACK; }

/** Marks query keys as live while the calling component is mounted (and `enabled`). */
export function usePollKeys(keys: readonly QueryKey[], enabled = true) {
  const { register } = usePolling();
  const signature = JSON.stringify(keys);
  useEffect(() => {
    if (!enabled) return;
    return register(JSON.parse(signature) as QueryKey[]);
  }, [register, signature, enabled]);
}

/** Pauses polling while true (a drag, a move in flight); polling resumes ~1 s after release. */
export function usePollHold(active: boolean) {
  const { hold } = usePolling();
  useEffect(() => (active ? hold() : undefined), [active, hold]);
}

/**
 * Quiet freshness pill next to the board title: a dot and "Updated 12s ago". It is an image with a stable label, not a live
 * region, because the number changes every few seconds. Width is reserved so the title never shifts.
 */
export function PollAge() {
  const { state } = useNow();
  const age = describeAge(state.lastSuccessAt, state.now);
  if (!age) return null;
  return (
    <span className="poll-pill" role="img" aria-label={`Board ${age.charAt(0).toLowerCase()}${age.slice(1)}`}>
      <i aria-hidden="true" />
      <span className="poll-pill-text" key={age} aria-hidden="true">{age}</span>
    </span>
  );
}

function useNow() {
  const { state } = usePolling();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  return { state: { ...state, now } };
}

/** App-wide banner when polls keep failing or the browser is offline. The live region only speaks on trouble and recovery. */
export function PollBanner() {
  const { online } = usePolling();
  const { state } = useNow();
  const trouble = isTrouble(state.failures, online);
  const wasTrouble = useRef(false);
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (trouble && !wasTrouble.current) setAnnounce(online ? 'Live updates are paused. Retrying.' : 'You are offline. Changes will refresh when you reconnect.');
    else if (!trouble && wasTrouble.current) setAnnounce('Live updates resumed.');
    wasTrouble.current = trouble;
  }, [trouble, online]);
  return (
    <>
      {trouble && (
        <p className="poll-banner" role="note">
          {online ? 'Can’t refresh right now. What you see may be out of date; we’ll keep trying.' : 'You’re offline. What you see may be out of date.'}
          {state.lastSuccessAt !== null && <> {describeAge(state.lastSuccessAt, state.now)}.</>}
        </p>
      )}
      <span className="sr-only" aria-live="polite">{announce}</span>
    </>
  );
}
