import { LIVE_CLOSE_ACCESS, LIVE_CLOSE_TABS, LIVE_PING, LIVE_PONG } from '@flowboard/contracts';
import { decisions, liveSessions, type LiveScope, type LiveViewer } from '../services/live.ts';

interface Socket extends WebSocket {
  serializeAttachment(value: LiveViewer): void;
  deserializeAttachment(): LiveViewer;
}
interface State {
  getWebSockets(tag?: string): Socket[];
  acceptWebSocket(socket: Socket, tags: string[]): void;
  setWebSocketAutoResponse(pair: unknown): void;
}
declare const WebSocketPair: new () => [Socket, Socket];
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown;

const userTag = (id: string) => 'u:' + id;
const sessionTag = (digest: string) => 's:' + digest;

function openedAt(socket: Socket) {
  try { return socket.deserializeAttachment().opened; } catch { return 0; }
}

function close(socket: Socket, code: number) {
  try { socket.close(code); } catch { /* Already disconnected. */ }
}

// Only the private namespace binding can call this object. Never forward public headers here.
export class LiveHub {
  private ctx: State;
  constructor(ctx: State) {
    this.ctx = ctx;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG));
  }

  async fetch(request: Request) {
    if (new URL(request.url).pathname === '/publish') {
      const scope = await request.json() as LiveScope;
      const now = Date.now();
      const decide = decisions(scope);
      const sockets = new Set<Socket>();
      for (const user of new Set(scope.users)) for (const socket of this.ctx.getWebSockets(userTag(user))) sockets.add(socket);
      for (const digest of liveSessions(scope)) for (const socket of this.ctx.getWebSockets(sessionTag(digest))) sockets.add(socket);
      for (const socket of sockets) {
        try {
          const action = decide(socket.deserializeAttachment(), now);
          if (action === LIVE_CLOSE_ACCESS) close(socket, action);
          else if (action) socket.send(action);
        } catch { close(socket, 1011); }
      }
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'GET' || !request.headers.has('X-Viewer')) return new Response(null, { status: 404 });
    const viewer = JSON.parse(decodeURIComponent(request.headers.get('X-Viewer')!)) as LiveViewer;
    if (viewer.expires <= Date.now()) return new Response(null, { status: 401 });
    const mine = this.ctx.getWebSockets(userTag(viewer.user));
    if (this.ctx.getWebSockets().length >= 5000) return new Response(null, { status: 503 });
    if (mine.length >= 20) {
      close(mine.sort((a, b) => openedAt(a) - openedAt(b))[0]!, LIVE_CLOSE_TABS);
    }
    const [client, server] = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [userTag(viewer.user), sessionTag(viewer.session)]);
    server.serializeAttachment(viewer);
    // Pages middleware can return this response directly when HSTS is already set.
    return new Response(null, { status: 101, webSocket: client,
      headers: { 'Strict-Transport-Security': 'max-age=31536000', 'X-Request-Id': request.headers.get('X-Request-Id') ?? '' } } as ResponseInit);
  }

  webSocketMessage(socket: Socket) { close(socket, 1008); }
  webSocketError(socket: Socket) { close(socket, 1011); }
  webSocketClose(socket: Socket) { close(socket, 1000); }
}
