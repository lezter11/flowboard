import { LIVE_CHANGED, LIVE_CLOSE_ACCESS, LIVE_CLOSE_TABS, LIVE_HEADER, LIVE_PING, LIVE_PONG, LIVE_TAB_HEADER, MAX_CHANGE_CHECK_IDS } from '@flowboard/contracts';
import { POLL_INTERVAL_MS } from './poller.ts';
import { changeScope, type LiveKey } from './change-poll.ts';

// A duplicated tab gets its own module instance, even when the browser copies session storage.
let id: string | undefined;
export function tabId() { return id ??= crypto.randomUUID(); }

export function writeHeaders(options: RequestInit) {
  const headers = new Headers(options.headers);
  if ((options.method ?? 'GET').toUpperCase() !== 'GET') headers.set(LIVE_TAB_HEADER, tabId());
  return headers;
}

// The server says whether to connect at all, so a switched-off feature costs no failed attempts.
let available = false;
let availabilityChanged = () => {};
export const liveAvailable = () => available;
export const onLiveAvailability = (listener: () => void) => { availabilityChanged = listener; };
export function readLiveHeader(path: string, headers: Headers) {
  if (path !== '/api/v1/session' && !path.startsWith('/api/v1/changes')) return;
  const next = headers.get(LIVE_HEADER) === 'on';
  if (next === available) return;
  available = next;
  availabilityChanged();
}

export function watchedBoards(keys: LiveKey[]) {
  const boards = changeScope(keys).flatMap(part => part.boards);
  return boards.length > MAX_CHANGE_CHECK_IDS ? null : boards.join(',');
}

type Socket = Pick<WebSocket, 'send' | 'close' | 'onopen' | 'onmessage' | 'onclose'>;
type Timer = ReturnType<typeof setTimeout>;

export function createLive(options: {
  connect: (path: string) => Socket;
  visible: () => boolean;
  online: () => boolean;
  /** False while the server has instant updates switched off. */
  available: () => boolean;
  healthy: (value: boolean) => void;
  nudge: (delay: number, opening?: boolean) => void;
  random?: () => number;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  let boards: string | null = null;
  let subscribed = '';
  let active: Socket | undefined;
  let opening: Socket | undefined;
  let retry: Timer | undefined;
  let heartbeat: Timer | undefined;
  let deadline: Timer | undefined;
  let handshake: Timer | undefined;
  let stopped = false;
  let failures = 0;
  let opened = false;
  // After a lost connection a change may have been missed. A first or widened connection has fresh page data,
  // so its catch-up check waits for the usual 15 seconds and a short visit costs nothing extra.
  let missed = false;
  let retryAt = 0;
  let stableAt = Infinity;

  function retire(socket?: Socket) {
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
  }

  function disconnect() {
    if (active) missed = true;
    clearTimeout(heartbeat);
    clearTimeout(deadline);
    retire(active);
    active = undefined;
    options.healthy(false);
  }

  function sync() {
    clearTimeout(retry);
    if (stopped || boards === null || !options.online() || !options.available()) {
      retire(opening);
      opening = undefined;
      disconnect();
      return;
    }
    if (!options.visible() || opening || (active && subscribed === boards)) return;
    retry = setTimeout(connect, Math.max(0, retryAt - now()));
  }

  function failed() {
    failures++;
    const ceiling = Math.min(300_000, 2000 * 2 ** (failures - 1));
    const delay = !opened && failures >= 3 ? 600_000 : 1000 + random() * (ceiling - 1000);
    retryAt = now() + Math.round(delay);
    sync();
  }

  function lost(socket: Socket, code = 0) {
    if (opening === socket) {
      retire(opening);
      opening = undefined;
    } else if (active === socket) {
      if (now() >= stableAt) failures = 0;
      disconnect();
    } else return;
    if (code === LIVE_CLOSE_ACCESS) {
      options.nudge(0, true);
      retryAt = now() + 1000;
      sync();
    } else if (code === LIVE_CLOSE_TABS) {
      // Trying again at once would only push out another of this person's tabs.
      retryAt = now() + 600_000;
      sync();
    } else failed();
  }

  function ping() {
    const socket = active;
    if (!socket) return;
    deadline = setTimeout(() => lost(socket), 10_000);
    try { socket.send(LIVE_PING); }
    catch { lost(socket); }
  }

  function connect() {
    if (stopped || boards === null || !options.online() || !options.available() || !options.visible()) return;
    const scope = boards;
    let socket: Socket;
    try { socket = options.connect('/api/v1/live?boards=' + scope + '&tab=' + tabId()); }
    catch { failed(); return; }
    opening = socket;
    clearTimeout(handshake);
    handshake = setTimeout(() => { if (opening === socket) lost(socket); }, 20_000);
    socket.onclose = event => lost(socket, event.code);
    socket.onopen = () => {
      opening = undefined;
      clearTimeout(handshake);
      retire(active);
      clearTimeout(heartbeat);
      clearTimeout(deadline);
      deadline = undefined;
      active = socket;
      subscribed = scope;
      opened = true;
      stableAt = now() + 30_000;
      retryAt = 0;
      options.healthy(true);
      options.nudge(missed ? 0 : POLL_INTERVAL_MS, true);
      missed = false;
      heartbeat = setTimeout(ping, 30_000);
    };
    socket.onmessage = ({ data }) => {
      if (active !== socket) return;
      if (data === LIVE_CHANGED) options.nudge(Math.round(200 + random() * 700));
      if (data === LIVE_PONG && deadline !== undefined) {
        clearTimeout(deadline);
        deadline = undefined;
        heartbeat = setTimeout(ping, 30_000);
      }
    };
  }

  return {
    sync,
    watch(next: string | null) {
      if (next === boards || stopped) return;
      boards = next;
      retire(opening);
      opening = undefined;
      if (active) options.healthy(subscribed === boards);
      retryAt = Math.max(retryAt, now() + 1000);
      sync();
    },
    stop() { stopped = true; sync(); },
  };
}
