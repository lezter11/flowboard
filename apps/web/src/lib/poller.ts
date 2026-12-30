/**
 * Foreground polling scheduler. Pure (timers and clocks are injected) so it can be tested with fake timers.
 * One tick = one `run()`. Runs every ~15 s while active and ~60 s after a minute without input.
 * Applies +-20% jitter, backs off x2 up to 2 min after
 * failures, resets on success, and stops for good when `run` reports the session ended.
 */
export type TickResult = 'ok' | 'failed' | 'signedOut' | 'deferred' | 'held' | 'partial';

export interface PollerOptions {
  run: () => Promise<TickResult>;
  isVisible: () => boolean;
  /** True while something (a drag, a save in flight) must not be disturbed; the tick is retried shortly. */
  isHeld?: () => boolean;
  /** The next safety read may be due before the next jittered tick. */
  maxWait?: () => number;
  intervalMs?: number;
  jitter?: number;
  maxBackoffMs?: number;
  /** Minimum gap between two runs, so focus + visibility events firing together cause one refetch. */
  minGapMs?: number;
  random?: () => number;
  now?: () => number;
  onChange?: (state: PollerState) => void;
}

export interface PollerState {
  /** Epoch ms of the last successful tick, or null before the first. */
  lastSuccessAt: number | null;
  /** Consecutive failed ticks. */
  failures: number;
  stopped: boolean;
}

export const POLL_INTERVAL_MS = 15_000;
const IDLE_AFTER_MS = 60_000;
const IDLE_INTERVAL_MS = 60_000;
export const POLL_MAX_BACKOFF_MS = 120_000;

/** Delay before the next tick: interval x2^failures (capped), with +-jitter around it. */
export function nextDelay(failures: number, opts: { intervalMs: number; jitter: number; maxBackoffMs: number; random: () => number }): number {
  const base = Math.min(opts.intervalMs * 2 ** failures, opts.maxBackoffMs);
  const spread = 1 + (opts.random() * 2 - 1) * opts.jitter;
  return Math.round(base * spread);
}

export function createPoller(options: PollerOptions) {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const jitter = options.jitter ?? 0.2;
  const maxBackoffMs = options.maxBackoffMs ?? POLL_MAX_BACKOFF_MS;
  const minGapMs = options.minGapMs ?? 1000;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;

  const state: PollerState = { lastSuccessAt: null, failures: 0, stopped: false };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let retryMs = 1000;
  let running = false;
  let wakePending = false;
  let started = false;
  let lastRunAt = -Infinity;
  let lastActivityAt = now();
  let idleTimer = false;
  let scheduledAt = Infinity;

  let live = false;
  let nudgeAt = Infinity;
  let lastNudgeAt = -Infinity;

  const emit = () => options.onChange?.({ ...state });
  const clear = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  const schedule = (ms: number, idle = false) => {
    clear();
    idleTimer = idle;
    if (state.stopped || !started) return;
    ms = Math.max(0, Math.min(ms, nudgeAt - now()));
    scheduledAt = now() + ms;
    timer = setTimeout(tick, ms);
  };

  async function tick() {
    timer = null;
    if (state.stopped || !started || running) return;
    // Hidden tab: do nothing now; the visibility handler restarts polling.
    if (!options.isVisible()) return;
    if (options.isHeld?.()) {
      if (nudgeAt !== Infinity) nudgeAt = now() + 1000;
      schedule(1000);
      return;
    }
    running = true;
    lastRunAt = now();
    if (nudgeAt !== Infinity) {
      lastNudgeAt = lastRunAt;
      nudgeAt = Infinity;
    }
    let result: TickResult;
    try { result = await options.run(); } catch { result = 'failed'; }
    running = false;
    if (state.stopped || !started) return;
    if (result === 'signedOut') { state.stopped = true; emit(); return; }
    const wake = wakePending;
    wakePending = false;
    if (result === 'held') { schedule(1000); return; }
    if (result === 'deferred') {
      schedule(retryMs);
      retryMs = Math.min(15_000, retryMs * 2);
      return;
    }
    retryMs = 1000;
    const recovered = state.failures > 0 && result === 'ok';
    if (result === 'ok') { state.failures = 0; state.lastSuccessAt = now(); } else if (result === 'failed') state.failures += 1;
    emit();
    if (wake && result !== 'failed' && options.isVisible()) {
      schedule(Math.max(0, lastRunAt + minGapMs - now()));
      return;
    }
    const idle = !recovered && result !== 'failed' && now() - lastActivityAt >= IDLE_AFTER_MS;
    if (live) {
      // Keep the early half of the usual jitter. Access checks must never slip past a minute.
      const delay = nextDelay(0, { intervalMs: IDLE_INTERVAL_MS, jitter, maxBackoffMs, random });
      schedule(Math.min(delay, IDLE_INTERVAL_MS, options.maxWait?.() ?? Infinity));
      return;
    }
    const interval = idle ? Math.max(intervalMs, IDLE_INTERVAL_MS) : intervalMs;
    const delay = nextDelay(result === 'failed' ? state.failures : 0, { intervalMs: interval, jitter, maxBackoffMs, random });
    schedule(result === 'failed' ? delay : Math.min(delay, options.maxWait?.() ?? Infinity), idle);
  }

  return {
    get state(): PollerState { return { ...state }; },
    start() { if (started || state.stopped) return; started = true; schedule(nextDelay(0, { intervalMs, jitter, maxBackoffMs, random })); },
    stop() { started = false; clear(); },
    /** Resume the normal cadence once, without postponing ticks on repeated input. */
    activity() {
      lastActivityAt = now();
      if (!live && idleTimer && timer !== null && options.isVisible()) {
        schedule(Math.max(0, Math.min(scheduledAt, lastRunAt + intervalMs) - lastActivityAt));
      }
    },
    setLive(healthy: boolean) {
      if (live === healthy) return;
      live = healthy;
      if (!live && timer !== null) {
        if (now() - lastActivityAt >= IDLE_AFTER_MS) {
          idleTimer = true;
          return;
        }
        schedule(Math.max(0, Math.min(scheduledAt, lastRunAt + intervalMs) - now()));
      }
    },
    /** Keep the earliest pending check, even if a read is still running. */
    nudge(delayMs = 0, opening = false) {
      if (state.stopped || !started || !options.isVisible()) return;
      const due = Math.max(now() + delayMs, opening ? 0 : lastNudgeAt + 3000, lastRunAt + minGapMs);
      nudgeAt = Math.min(nudgeAt, due);
      if (!running && (timer === null || nudgeAt < scheduledAt)) schedule(nudgeAt - now());
    },
    /** Run soon (visibility, focus, after the user's own save). Respects the minimum gap and a hidden tab. */
    poke(delayMs = 0) {
      if (state.stopped || !started || !options.isVisible()) return;
      if (running) { wakePending = true; return; }
      lastActivityAt = now();
      const wait = Math.max(delayMs, lastRunAt + minGapMs - lastActivityAt, 0);
      schedule(wait);
    },
    /** The tab was hidden: stop the timer so nothing runs in the background. */
    pause() { clear(); },
    /** Marks a tick result that happened outside the scheduler (e.g. a manual refresh). */
    reset() { state.stopped = false; state.failures = 0; emit(); },
  };
}

/** Show the "can't refresh" banner: offline, or two polls in a row failed. */
export function isTrouble(failures: number, online: boolean): boolean { return !online || failures >= 2; }

/** "Updated just now" / "Updated 12s ago" / "Updated 3 min ago". */
export function describeAge(lastSuccessAt: number | null, nowMs: number): string {
  if (lastSuccessAt === null) return '';
  const s = Math.max(0, Math.round((nowMs - lastSuccessAt) / 1000));
  if (s < 5) return 'Updated just now';
  if (s < 60) return `Updated ${Math.round(s / 5) * 5}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `Updated ${m} min ago` : 'Updated over an hour ago';
}
