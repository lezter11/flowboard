import assert from 'node:assert/strict';
import test from 'node:test';
import { createChangePoll, changeScope, type LiveKey } from '../src/lib/change-poll.ts';
import { createPoller } from '../src/lib/poller.ts';
import { api, ApiError } from '../src/lib/api.ts';
import type { ChangeCheck } from '@flowboard/contracts';

const board: LiveKey = { key: ['board', 'b'] };
const live: LiveKey[] = [
  { key: ['session'] }, { key: ['notifications', 'me'] }, { key: ['pinned-boards', 'me'] },
  { key: ['boards', 'p'] }, board, { key: ['project-overview', 'p'], boardIds: ['b'] },
];
function snapshot(): ChangeCheck {
  return { session: 's', pins: 'p', notifications: 'n', boards: { b: '1' }, projectBoards: { p: 'a' } };
}

test('after the first verified reads, one quiet minute costs four checks; edits, refusal and logout reach the next tick', async t => {
  const data = snapshot();
  const requests: string[] = [];
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.method ?? 'GET', 'GET');
    requests.push(String(url));
    return Response.json({data}, {status});
  });
  const poll = createChangePoll({
    check: api.checkChanges, held: () => false,
    refresh: async key => {
      requests.push(String(key[0]));
      if (key[0] === 'board' && data.boards.b === null) throw new ApiError(403, 'DENIED', 'Access removed');
      return true;
    },
  });
  await poll(live);
  assert.equal(requests.length, live.length + 1);
  const url = requests[0]!;
  assert.match(url, /\/api\/v1\/changes\?boards=b&projects=p$/);
  requests.length = 0;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const scheduler = createPoller({
    random: () => 0.5, isVisible: () => true,
    run: async () => {
      try { await poll(live); return 'ok'; }
      catch (error) {
        assert.ok(error instanceof ApiError && error.status === 401);
        return 'signedOut';
      }
    },
  });
  const tick = async () => {
    scheduler.activity();
    t.mock.timers.tick(15_000);
    await new Promise(resolve => setImmediate(resolve));
  };
  scheduler.start();
  for (let n = 0; n < 4; n++) await tick();
  assert.deepEqual(requests, Array(4).fill(url));
  assert.equal(scheduler.state.lastSuccessAt, Date.now());
  data.boards.b = '2';
  await tick();
  assert.deepEqual(requests.slice(4), [url, 'board']);
  data.boards.b = null;
  await tick();
  assert.deepEqual(requests.slice(6), [url, 'board']);
  await tick();
  assert.deepEqual(requests.slice(8), [url]);
  status = 401;
  await tick();
  assert.equal(scheduler.state.stopped, true);
  scheduler.stop();
});

test('a busy, failed or held read cannot consume a change, including edits during a read', async () => {
  const data = snapshot();
  let held = false;
  let reads = 0;
  const poll = createChangePoll({
    check: async () => structuredClone(data), held: () => held,
    refresh: async () => {
      reads++;
      if (reads === 1) return false;
      if (reads === 2) throw new Error('offline');
      if (reads === 3) held = true;
      if (reads === 4) data.boards.b = '2';
      return true;
    },
  });
  await poll([board]);
  // The check answered, so one failed read is tried again on the next tick instead of slowing every other read.
  assert.ok(await poll([board]) >= 1000);
  await poll([board]);
  held = false;
  await poll([board]);
  await poll([board]);
  await poll([board]);
  assert.equal(reads, 5);
});

test('filtered views and counts track their own reads, unmatched keys stay live, deadlines force refresh', async () => {
  let now = 0;
  const reads: unknown[] = [];
  const poll = createChangePoll({check: async () => snapshot(), held: () => false, now: () => now,
    refresh: async key => { reads.push(key[0]); return true; }});
  const keys = [...live, {key:['card','c']}, {key:['board-stats','b']}, {key:['boards','p','include-archived']}];
  await poll(keys);
  reads.length = 0;
  await poll([...keys, {key:['board','b','view',{q:'x'}]}]);
  assert.deepEqual(reads, ['card','board']);
  now = 300_000;
  reads.length = 0;
  await poll(keys);
  assert.deepEqual(reads, ['project-overview','card']);
  now = 600_000;
  reads.length = 0;
  await poll(keys);
  assert.equal(reads.length, keys.length);
});

test('overflow refreshes everyone and a missing endpoint switches to ordinary reads for the page', async () => {
  const many = Array.from({length:26}, (_,i) => ({key:['board',String(i)]}));
  assert.equal(changeScope(many), null);
  assert.equal(changeScope(many.map(({key}) => ({key:['boards',key[1]]}))), null);
  let checks = 0;
  let reads = 0;
  const poll = createChangePoll({check: async () => { checks++; throw {status:404}; },
    held: () => false, refresh: async () => { reads++; return true; }});
  await poll(many);
  await poll(live);
  await poll(live);
  assert.equal(checks, 1);
  assert.equal(reads, 26 + 2 * live.length);
});

test('a save starting during the check defers the read without advancing the age', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let busy = false;
  let checks = 0;
  let reads = 0;
  const poll = createChangePoll({
    held: () => busy,
    check: async () => {
      checks++;
      await Promise.resolve();
      if (checks === 1) busy = true;
      return snapshot();
    },
    refresh: async () => { reads++; return true; },
  });
  const scheduler = createPoller({
    isVisible: () => true, isHeld: () => busy, random: () => 0.5,
    run: async () => (await poll([board])) === 0 ? 'deferred' : 'ok',
  });
  scheduler.start();
  t.mock.timers.tick(15_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scheduler.state.lastSuccessAt, null);
  assert.equal(reads, 0);
  busy = false;
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 2);
  assert.equal(reads, 1);
  assert.equal(scheduler.state.lastSuccessAt, Date.now());
  scheduler.stop();
});

test('transport and server failures reach backoff and keep the previous check pending', async () => {
  let checks = 0;
  let reads = 0;
  const poll = createChangePoll({
    check: async () => {
      checks++;
      if (checks === 1) throw new TypeError('Disconnected');
      if (checks === 2) throw new ApiError(503, 'UNAVAILABLE', 'Try again');
      return snapshot();
    },
    held: () => false,
    refresh: async () => { reads++; return true; },
  });
  await assert.rejects(poll(live), /Disconnected/);
  await assert.rejects(poll(live), /Try again/);
  assert.equal(reads, 0);
  await poll(live);
  assert.equal(reads, live.length);
});

test('project totals wait a minute between refreshes on a busy board, then catch up', async () => {
  const data = snapshot();
  let clock = 0;
  const reads: string[] = [];
  const poll = createChangePoll({ check: async () => structuredClone(data), held: () => false, now: () => clock,
    refresh: async key => { reads.push(String(key[0])); return true; } });
  await poll(live);
  reads.length = 0;
  data.boards.b = '2'; clock = 15_000;
  assert.equal(await poll(live), 45_000);
  assert.deepEqual(reads, ['board']);
  clock = 60_000;
  await poll(live);
  assert.deepEqual(reads, ['board', 'project-overview']);
});
