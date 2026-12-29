import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { markStarted, START_RETRY_KEY, START_RETRY_SCRIPT } from '../src/lib/start-retry.ts';

function open(store = new Map<string, string>(), blocked = false) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const resources: object[] = [];
  const timers: Array<{ run: () => void; ms: number }> = [];
  const seen = { reloads: 0, text: '' };
  const root = { dataset: {} as Record<string, string> };
  vm.runInNewContext(START_RETRY_SCRIPT, {
    addEventListener: (name: string, listener: (event: unknown) => void) => { listeners[name] = listener; },
    setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }),
    performance: { getEntriesByType: () => resources },
    location: { origin: 'https://app.test', reload: () => { seen.reloads++; } },
    sessionStorage: blocked ? { getItem() { throw new Error('blocked'); } } : { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    document: { documentElement: root, createElement: () => ({ setAttribute() {}, style: {}, textContent: '' }), body: { replaceChildren: (p: { textContent: string }) => { seen.text = p.textContent; } } },
  });
  const fail = (target: object) => listeners['error']!({ target });
  return { root, seen, timers, store, resources, load: () => listeners['load']!({}), script: (src = 'https://app.test/_next/static/chunks/a.js') => fail({ tagName: 'SCRIPT', src }),
    link: (rel: string) => fail({ tagName: 'LINK', rel, href: 'https://app.test/_next/static/css/a.css' }) };
}

test('a file missing at the start is tried three times, waiting longer each time, then explained', () => {
  const store = new Map<string, string>();
  for (const ms of [2000, 5000, 10000]) {
    const page = open(store);
    page.script(); page.script();
    assert.deepEqual(page.timers.map(t => t.ms), [ms], 'one reload for many missing files');
    page.timers[0]!.run();
    assert.equal(page.seen.reloads, 1);
  }
  const last = open(store);
  last.script();
  last.timers[0]!.run();
  assert.equal(last.seen.reloads, 0);
  assert.match(last.seen.text, /reload the page/);
});

test('a running app, other files and prefetches are left alone', () => {
  const running = open();
  running.root.dataset['started'] = '1';
  running.script();
  const page = open();
  page.script('https://elsewhere.test/a.js');
  page.link('prefetch');
  assert.equal(running.timers.length + page.timers.length, 0);
  assert.equal(page.store.has(START_RETRY_KEY), false);
  const late = open();
  late.script();
  late.root.dataset['started'] = '1';
  late.timers[0]!.run();
  assert.equal(late.seen.reloads, 0, 'the app started after all');
});

test('a file that failed before the script ran is found when the page has loaded', () => {
  const page = open();
  page.resources.push({ initiatorType: 'script', name: 'https://app.test/_next/static/chunks/a.js', responseStatus: 200 },
    { initiatorType: 'link', name: 'https://app.test/_next/static/chunks/next-page.js', responseStatus: 404 });
  page.load();
  assert.equal(page.timers.length, 0);
  page.resources.push({ initiatorType: 'script', name: 'https://app.test/_next/static/chunks/b.js', responseStatus: 404 });
  page.load();
  page.timers[0]!.run();
  assert.equal(page.seen.reloads, 1);
});

test('a missing stylesheet reloads, and blocked storage never loops', () => {
  const page = open();
  page.link('stylesheet');
  page.timers[0]!.run();
  assert.equal(page.seen.reloads, 1);
  const blocked = open(undefined, true);
  blocked.script();
  blocked.timers[0]!.run();
  assert.equal(blocked.seen.reloads, 0);
  assert.match(blocked.seen.text, /reload the page/);
});

test('a style file that stays missing stops after three reloads although the app starts each time', () => {
  const store = new Map<string, string>();
  const started = (page: ReturnType<typeof open>) => {
    Object.assign(globalThis, { document: { documentElement: page.root }, sessionStorage: { removeItem: (k: string) => store.delete(k) } });
    try { markStarted(); } finally { Reflect.deleteProperty(globalThis, 'document'); Reflect.deleteProperty(globalThis, 'sessionStorage'); }
  };
  let reloads = 0;
  for (let again = true; again && reloads < 20;) {
    const page = open(store);
    page.link('stylesheet');
    started(page);
    page.timers.forEach(timer => timer.run());
    again = page.seen.reloads > 0;
    reloads += page.seen.reloads;
    assert.equal(page.seen.text, '', 'a running app is never replaced by the message');
  }
  assert.equal(reloads, 3);
  started(open(store));
  assert.equal(store.has(START_RETRY_KEY), false, 'a good load gives the three tries back');
});
