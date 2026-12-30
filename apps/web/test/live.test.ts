import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createLive, liveAvailable, onLiveAvailability, readLiveHeader, watchedBoards, tabId, writeHeaders } from '../src/lib/live.ts';
import { createPoller } from '../src/lib/poller.ts';

class Socket {
  url: string;
  closed = false;
  sent: string[] = [];
  onopen = () => {};
  onmessage = (_event: { data: string }) => {};
  onclose = (_event: { code: number }) => {};
  constructor(url: string) { this.url = url; }
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; }
  receive(data: string) { this.onmessage({ data }); }
  drop(code = 1006) { this.onclose({ code }); }
}

const advance = async (ms: number) => {
  mock.timers.tick(ms);
  await Promise.resolve();
};

function setup(random = 0.5) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sockets: Socket[] = [];
  const runs: number[] = [];
  let visible = true, online = true, held = false, available = true;
  let finish: (() => void) | undefined;
  const poller = createPoller({
    isVisible: () => visible, isHeld: () => held, random: () => random,
    run: async () => {
      runs.push(Date.now());
      if (finish) await new Promise<void>(resolve => { finish = resolve; });
      return 'ok';
    },
  });
  poller.start();
  const live = createLive({
    connect: url => { const socket = new Socket(url); sockets.push(socket); return socket as unknown as WebSocket; },
    visible: () => visible, online: () => online, available: () => available, random: () => random,
    healthy: poller.setLive, nudge: poller.nudge,
  });
  return { sockets, live, poller, runs,
    visible(value: boolean) { visible = value; live.sync(); },
    online(value: boolean) { online = value; live.sync(); },
    available(value: boolean) { available = value; live.sync(); },
    hold(value: boolean) { held = value; },
    block() { finish = () => {}; },
    release() { finish?.(); finish = undefined; },
  };
}
test.afterEach(() => mock.timers.reset());

test('scope uses sorted unique boards including overview, with a hard cap', () => {
  assert.equal(watchedBoards([{ key: ['project-overview','p'], boardIds: ['b','a'] }, { key: ['board','a'] }]), 'a,b');
  const keys = Array.from({ length: 26 }, (_, i) => ({ key: ['board', String(i)] }));
  assert.equal(watchedBoards(keys), null);
  assert.equal(watchedBoards(keys.slice(1))?.split(',').length, 25);
  assert.equal(writeHeaders({ method: 'POST' }).get('X-Flowboard-Tab'), tabId());
  assert.equal(writeHeaders({}).has('X-Flowboard-Tab'), false);
});

test('one quiet second to switch, hidden and offline gates, sign-out cancels all work', async () => {
  const t = setup();
  t.visible(false);
  t.live.watch('a');
  await advance(1000);
  assert.equal(t.sockets.length, 0);
  t.visible(true);
  await advance(1000);
  const first = t.sockets[0]!;
  assert.ok(first.url.endsWith('boards=a&tab=' + tabId()));
  first.onopen();
  t.visible(false);
  t.live.watch('b');
  await advance(1500);
  assert.equal(first.closed, false);
  assert.equal(t.sockets.length, 1);
  t.visible(true);
  t.live.watch('c');
  await advance(999);
  t.live.watch('c');
  await advance(1);
  assert.equal(first.closed, false);
  t.sockets[1]!.onopen();
  assert.equal(first.closed, true);
  t.online(false);
  assert.equal(t.sockets[1]!.closed, true);
  await advance(2000);
  assert.equal(t.sockets.length, 2);
  t.online(true);
  await advance(1000);
  t.sockets[2]!.onopen();
  t.live.watch(null);
  assert.ok(t.sockets[2]!.closed);
  t.live.watch('');
  await advance(1000);
  t.live.stop();
  assert.ok(t.sockets[3]!.closed);
  await advance(600000);
  assert.equal(t.sockets.length, 4);
});

test('open checks once, messages spread and group with a trailing check during a read and hold', async () => {
  const t = setup();
  t.live.watch('');
  await advance(1000);
  const s = t.sockets[0]!;
  s.onopen();
  await advance(13999);
  assert.deepEqual(t.runs, [], 'a short visit does not read the page twice');
  await advance(1);
  assert.deepEqual(t.runs, [15000]);
  await advance(3100);
  t.block();
  s.receive('changed');
  await advance(549);
  assert.equal(t.runs.length, 1);
  await advance(1);
  assert.equal(t.runs.length, 2);
  s.receive('changed');
  s.receive('changed');
  await advance(900);
  t.release();
  await advance(0);
  t.hold(true);
  await advance(2100);
  assert.equal(t.runs.length, 2);
  t.hold(false);
  await advance(1000);
  assert.equal(t.runs.length, 3);
  s.receive('changed');
  await advance(2999);
  assert.equal(t.runs.length, 3);
  await advance(1);
  assert.equal(t.runs.length, 4);
});

test('ping after 30s, pong buys another cycle, timeout restores active polling immediately', async () => {
  const t = setup();
  t.live.watch('');
  await advance(1000);
  const s = t.sockets[0]!;
  s.onopen();
  await advance(0);
  await advance(30000);
  assert.deepEqual(s.sent, ['ping']);
  assert.equal(t.runs.length, 1);
  s.receive('pong');
  await advance(30000);
  assert.equal(t.runs.length, 1);
  t.poller.activity();
  await advance(9999);
  assert.equal(s.closed, false);
  await advance(1);
  assert.ok(s.closed);
  await advance(5000);
  assert.equal(t.runs.length, 2);
});

test('healthy safety check capped at 60s, idle nudge leaves idle cadence intact', async () => {
  const t = setup(1);
  t.poller.setLive(true);
  t.poller.poke();
  await advance(0);
  await advance(59999);
  assert.equal(t.runs.length, 1);
  await advance(1);
  t.poller.nudge();
  await advance(1000);
  t.poller.setLive(false);
  await advance(18000);
  assert.equal(t.runs.length, 3);
  t.poller.poke();
  await advance(0);
  await advance(18000);
  assert.equal(t.runs.length, 5);
});

test('three failed handshakes pause for ten minutes even across scope changes', async () => {
  const t = setup();
  t.live.watch('');
  await advance(1000);
  for (let i = 0; i < 3; i++) {
    t.sockets[i]!.drop();
    if (i < 2) await advance(5000);
  }
  t.live.watch('b');
  await advance(599999);
  assert.equal(t.sockets.length, 3);
  await advance(1);
  assert.equal(t.sockets.length, 4);
});

test('short opens keep backing off, stable open resets, access loss checks immediately', async () => {
  const t = setup(1);
  t.live.watch('');
  await advance(1000);
  for (let i = 0; i < 10; i++) {
    const socket = t.sockets[i]!;
    socket.onopen();
    socket.drop();
    const wait = Math.min(300000, 2000 * 2 ** i);
    await advance(wait - 1);
    assert.equal(t.sockets.length, i + 1);
    await advance(1);
  }
  const s = t.sockets.at(-1)!;
  s.onopen();
  await advance(0);
  await advance(30000);
  s.receive('pong');
  s.drop();
  await advance(2000);
  assert.equal(t.sockets.length, 12);
  t.sockets.at(-1)!.onopen();
  await advance(0);
  await advance(1500);
  const before = t.runs.length;
  t.sockets.at(-1)!.drop(4001);
  await advance(0);
  assert.equal(t.runs.length, before + 1);
  await advance(1000);
  assert.equal(t.sockets.length, 13);
});

test('input after an idle disconnect restores the 15 second rhythm', async () => {
  const t = setup();
  t.poller.setLive(true);
  t.poller.nudge(0, true);
  await advance(0);
  await advance(60000);
  t.poller.setLive(false);
  t.poller.activity();
  await advance(15000);
  assert.equal(t.runs.length, 3);
});

test('a late pong cannot save a dead connection and hidden tabs wait for visibility', async () => {
  const t = setup();
  t.live.watch('');
  await advance(1000);
  const socket = t.sockets[0]!;
  socket.onopen();
  await advance(0);
  t.visible(false);
  await advance(30000);
  assert.deepEqual(socket.sent, ['ping']);
  await advance(10000);
  assert.equal(socket.closed, true);
  await advance(60000);
  assert.equal(t.sockets.length, 1);
  t.visible(true);
  await advance(0);
  assert.equal(t.sockets.length, 2);
});

test('a reopened connection checks at once, because a change may have been missed', async () => {
  for (const lose of ['drop', 'offline'] as const) {
    const t = setup();
    t.live.watch('');
    await advance(1000);
    t.sockets[0]!.onopen();
    await advance(20000);
    if (lose === 'drop') t.sockets[0]!.drop();
    else { t.online(false); t.online(true); }
    await advance(1500);
    const before = t.runs.length;
    t.sockets[1]!.onopen();
    await advance(1000);
    assert.equal(t.runs.length, before + 1, lose);
    mock.timers.reset();
  }
});

test('a tab connects only while the server says instant updates are on', async () => {
  const t = setup();
  t.available(false);
  t.live.watch('a');
  await advance(3_600_000);
  assert.equal(t.sockets.length, 0);
  t.available(true);
  await advance(1000);
  t.sockets[0]!.onopen();
  t.available(false);
  assert.equal(t.sockets[0]!.closed, true);
  await advance(600_000);
  assert.equal(t.sockets.length, 1);

  let told = 0;
  onLiveAvailability(() => { told++; });
  const on = new Headers({ 'X-Flowboard-Live': 'on' });
  readLiveHeader('/api/v1/boards/a', on);
  assert.equal(liveAvailable(), false);
  readLiveHeader('/api/v1/session', on);
  readLiveHeader('/api/v1/changes?boards=a', on);
  assert.deepEqual([liveAvailable(), told], [true, 1]);
  readLiveHeader('/api/v1/changes?boards=a', new Headers());
  assert.deepEqual([liveAvailable(), told], [false, 2]);
});

test('a tab over the limit keeps checking and does not push out another tab', async () => {
  const t = setup();
  t.live.watch('a');
  await advance(1000);
  t.sockets[0]!.onopen();
  await advance(40_000);
  t.sockets[0]!.receive('pong');
  const before = t.runs.length;
  t.sockets[0]!.drop(4002);
  t.poller.activity();
  await advance(16_000);
  assert.ok(t.runs.length > before);
  await advance(583_999);
  assert.equal(t.sockets.length, 1);
  await advance(1);
  assert.equal(t.sockets.length, 2);
});

test('a connection that never opens is given up after 20 seconds', async () => {
  const t = setup();
  t.live.watch('a');
  await advance(1000);
  await advance(19_999);
  assert.equal(t.sockets[0]!.closed, false);
  await advance(1);
  assert.equal(t.sockets[0]!.closed, true);
  await advance(2000);
  assert.equal(t.sockets.length, 2);
  t.sockets[1]!.onopen();
  await advance(25_000);
  assert.equal(t.sockets[1]!.closed, false);
});
