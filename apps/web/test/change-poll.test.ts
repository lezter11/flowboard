import assert from 'node:assert/strict';
import test from 'node:test';
import { createChangePoll, changeScope, initialSnapshot, rememberSnapshot, type LiveKey } from '../src/lib/change-poll.ts';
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
  assert.deepEqual(requests.slice(6), [url, 'board', 'project-overview']);
  await tick();
  assert.deepEqual(requests.slice(9), [url]);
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
  await assert.rejects(poll([board]), /offline/);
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

test('a missing endpoint is checked again after ten minutes', async () => {
  let now = 0;
  let checks = 0;
  let reads = 0;
  const poll = createChangePoll({now: () => now, check: async () => { checks++; throw {status:404}; },
    held: () => false, refresh: async () => { reads++; return true; }});
  await poll([board]);
  await poll(live);
  await poll(live);
  assert.equal(checks, 1);
  assert.equal(reads, 1 + 2 * live.length);
  now = 600_000;
  await poll(live);
  assert.equal(checks, 2);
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
    run: async () => (await poll([board])).result,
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
  assert.equal((await poll(live)).maxWait, 45_000);
  assert.deepEqual(reads, ['board']);
  clock = 60_000;
  await poll(live);
  assert.deepEqual(reads, ['board', 'project-overview']);
});

test('busy queries back off, reset after success and cost no checks during a hold', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let checks = 0;
  let held = false;
  const poll = createChangePoll({
    check: async () => { checks++; return snapshot(); },
    held: () => held, refresh: async () => checks === 7,
  });
  const scheduler = createPoller({
    isVisible: () => true, isHeld: () => held, random: () => 0.5,
    run: async () => (await poll([{ key: ['card', 'c'] }])).result,
  });
  scheduler.start();
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  let expected = 0;
  for (const seconds of [15, 1, 2, 4, 8, 15, 15]) {
    await advance(seconds * 1000 - 1);
    assert.equal(checks, expected);
    await advance(1);
    assert.equal(checks, ++expected);
  }
  scheduler.activity();
  held = true;
  await advance(15_000);
  assert.equal(checks, 7);
  held = false;
  await advance(1000);
  assert.equal(checks, 8);
  await advance(1000);
  assert.equal(checks, 9);
  scheduler.stop();
});

test('partial reads preserve age and failures, retry at normal speed and only retry the broken key', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reads: unknown[] = [];
  const poll = createChangePoll({ check: async () => snapshot(), held: () => false,
    refresh: async key => {
      reads.push(key[0]);
      if (key[0] === 'board') throw {status: 503};
      return true;
    } });
  let ticks = 0;
  const scheduler = createPoller({ isVisible: () => true, random: () => 0.5,
    run: async () => ++ticks === 1 ? 'failed' : (await poll([board, {key:['session']}])).result });
  scheduler.start();
  for (const ms of [15000, 30000, 15000]) {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduler.state.lastSuccessAt, null);
    assert.equal(scheduler.state.failures, 1);
  }
  assert.deepEqual(reads, ['board', 'session', 'board']);
  scheduler.stop();
  const legacy = createChangePoll({ check: async () => { throw {status:404}; }, held: () => false,
    refresh: async () => { throw new Error('offline'); } });
  await assert.rejects(legacy(live), /offline/);
});

test('older notification pages keep refreshing beyond the token window', async () => {
  let reads = 0;
  const poll = createChangePoll({check: async () => snapshot(), held: () => false,
    refresh: async () => { reads++; return true; }});
  for (const lengths of [[50,50], [50,51], [1,1,1]]) {
    const feed = { key: ['notifications','me'], pages: lengths.map(n => ({data: Array(n)})) };
    await poll([feed]);
    await poll([feed]);
  }
  assert.equal(reads, 5);
});

test('a refused project overview stays quiet until access returns', async () => {
  const data = snapshot();
  data.projectBoards.p = null;
  let reads = 0;
  const poll = createChangePoll({check: async () => data, held: () => false,
    refresh: async () => { reads++; throw {status:404}; }});
  await poll([live[5]!]);
  await poll([live[5]!]);
  assert.equal(reads, 1);
});

test('large checks wait for all parts and never apply an incomplete response', async () => {
  const ids = Array.from({ length: 26 }, (_, i) => String(i));
  const keys = ids.flatMap(id => [{key:['board',id]}, {key:['boards',id]}]);
  assert.deepEqual(changeScope(keys)?.map(part => [part.boards.length,part.projects.length]), [[25,25],[1,1]]);
  let reads = 0;
  let answered = 0;
  let fail = true;
  const poll = createChangePoll({held: () => false, check: async scope => {
    if (scope.boards.length === 1 && fail) throw new Error('second part failed');
    await new Promise(resolve => setImmediate(resolve));
    answered++;
    return {...snapshot(), boards: Object.fromEntries(scope.boards.map(id => [id,id])),
      projectBoards: Object.fromEntries(scope.projects.map(id => [id,id]))};
  }, refresh: async () => { assert.equal(answered, 2); reads++; return true; }});
  await assert.rejects(poll(keys), /second part failed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  fail = false;
  answered = 0;
  await poll(keys);
  await poll(keys);
  assert.equal(reads, 52);
});

test('losing a board or a role refreshes project totals at once, inside the one-minute wait', async () => {
  for (const change of [(data: ChangeCheck) => { data.boards.b = null; }, (data: ChangeCheck) => { data.session = 'demoted'; }]) {
    const data = snapshot();
    const reads: string[] = [];
    const poll = createChangePoll({ check: async () => structuredClone(data), held: () => false, now: () => 0,
      refresh: async key => { reads.push(String(key[0])); return true; } });
    await poll(live);
    reads.length = 0;
    change(data);
    await poll(live);
    assert.ok(reads.includes('project-overview'));
  }
});

test('with the check switched off, heavy board counts refresh every two minutes and the rest every tick', async () => {
  let clock = 0;
  const reads: string[] = [];
  const poll = createChangePoll({ held: () => false, now: () => clock,
    check: async () => { throw new ApiError(404, 'NOT_FOUND', 'Off'); },
    refresh: async key => { reads.push(String(key[0])); return true; } });
  const keys: LiveKey[] = [{ key: ['session'] }, { key: ['board-stats', 'b'] }];
  for (clock = 0; clock <= 120_000; clock += 15_000) await poll(keys);
  assert.equal(reads.filter(key => key === 'session').length, 9);
  assert.equal(reads.filter(key => key === 'board-stats').length, 2);
});

test('an ID the server would refuse does not switch the check off for the other keys', () => {
  assert.deepEqual(changeScope([{ key: ['board', 'bad!'] }, board]), [{ boards: ['b'], projects: [] }]);
});

const revision = (letter: string) => letter.repeat(32);
/** One first check of a page that was read with this header. Says whether the page was read again. */
async function firstCheck(key: LiveKey['key'], page: object, data: ChangeCheck) {
  let reads = 0;
  const poll = createChangePoll({ check: async () => data, held: () => false, refresh: async () => { reads++; return true; } });
  await poll([{ key, initial: initialSnapshot(page) }]);
  return reads;
}

test('the first check trusts only the exact page on screen', async () => {
  const now = { ...snapshot(), session: revision('a'), boards: { b: revision('b') } };
  const read = (token: string | null) => { const page = { data: { id: 'b' } }; rememberSnapshot(page, token, Date.now()); return page; };
  assert.equal(await firstCheck(['board', 'b'], read(revision('b')), now), 0, 'unchanged since the read');
  assert.equal(await firstCheck(['board', 'b'], read(revision('b')).data, now), 0, 'the same page without its envelope');
  assert.equal(await firstCheck(['board', 'b'], read(revision('c')), now), 1, 'a teammate changed the board after the read');
  assert.equal(await firstCheck(['board', 'b'], read(null), now), 1, 'an older API sends no header');
  assert.equal(await firstCheck(['board', 'b'], read('unexpected value'), now), 1, 'a header this website cannot read');
  // An older answer that arrives last is the page on screen, so its own older revision counts.
  const newer = read(revision('b')), older = read(revision('c'));
  assert.equal(await firstCheck(['board', 'b'], newer, now), 0);
  assert.equal(await firstCheck(['board', 'b'], older, now), 1);
  assert.equal(await firstCheck(['board', 'b'], structuredClone(newer), now), 1, 'an optimistic copy is not the page the server sent');
  // Another person's session has another revision, even for equal content.
  assert.equal(await firstCheck(['session'], read(revision('d')), now), 1, 'someone else signed in');
});

test('My work and Activity are read again only when something moved, or the day did', async t => {
  const data: ChangeCheck = { ...snapshot(), tasks: 't1', activity: 'a1' };
  const asked: unknown[] = [];
  const reads: string[] = [];
  const poll = createChangePoll({ check: async scope => { asked.push(scope.feeds); return data; }, held: () => false,
    refresh: async key => { reads.push(String(key[0])); return true; } });
  const zone = { timezone: 'Asia/Kolkata' };
  const feeds: LiveKey[] = [{ key: ['my-tasks', null, 'me', zone] }, { key: ['project-activity', 'p', 'me', {}] }, { key: ['workspace-activity', 'w', 'me', {}] }];
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T18:20:00Z') });
  await poll(feeds);
  await poll(feeds);
  assert.deepEqual(asked, [['activity', 'tasks'], ['activity', 'tasks']]);
  assert.equal(reads.length, 3, 'one first read each, then none');
  data.tasks = 't2';
  await poll(feeds);
  assert.deepEqual(reads.slice(3), ['my-tasks']);
  data.activity = 'a2';
  await poll(feeds);
  assert.deepEqual(reads.slice(4).sort(), ['project-activity', 'workspace-activity']);
  // Ten minutes later it is tomorrow in India, and "Due today" means another day.
  t.mock.timers.setTime(Date.parse('2027-01-02T18:29:00Z'));
  await poll(feeds);
  assert.equal(reads.length, 6);
  t.mock.timers.setTime(Date.parse('2027-01-02T18:31:00Z'));
  await poll(feeds);
  assert.ok(reads.slice(6).includes('my-tasks'));
  // An older server sends no token: both lists are read every time, as before.
  delete data.tasks; delete data.activity; reads.length = 0;
  await poll(feeds); await poll(feeds);
  assert.equal(reads.length, 6);
  assert.deepEqual(changeScope([{ key: ['board', 'b'] }]), [{ boards: ['b'], projects: [] }], 'other screens do not ask');
});

test('an API that does not know the list tokens is asked again without them, and nothing else stops', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T10:00:00Z') });
  let knows = false;
  const asked: unknown[] = [], reads: string[] = [];
  const poll = createChangePoll({ held: () => false, refresh: async key => { reads.push(String(key[0])); return true; },
    check: async scope => {
      asked.push(scope.feeds ?? null);
      if (scope.feeds && !knows) throw new ApiError(422, 'VALIDATION_ERROR', 'Unknown field');
      return knows ? { ...snapshot(), tasks: 't1' } : snapshot();
    } });
  const keys: LiveKey[] = [{ key: ['session'] }, { key: ['my-tasks', null, 'me', { timezone: 'UTC' }] }];
  assert.equal((await poll(keys)).result, 'ok');
  await poll(keys);
  assert.deepEqual(asked, [['tasks'], null, null], 'asked once, then left alone for ten minutes');
  assert.deepEqual(reads, ['session', 'my-tasks', 'my-tasks'], 'the session keeps its check; the list is read each time');
  knows = true;
  t.mock.timers.setTime(Date.parse('2027-01-02T10:10:01Z'));
  await poll(keys);
  assert.deepEqual(asked.at(-1), ['tasks']);
});
