import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldReloadForUpdate } from '../src/lib/update-reload.ts';

const memory = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }; };
const missing = Object.assign(new Error('Loading chunk 4662 failed.'), { name: 'ChunkLoadError' });

test('a page from before a deploy reloads once, then shows the error', () => {
  const store = memory();
  assert.equal(shouldReloadForUpdate(missing, store, 1_000_000), true);
  assert.equal(shouldReloadForUpdate(missing, store, 1_030_000), false, 'no reload loop');
  assert.equal(shouldReloadForUpdate(missing, store, 1_070_000), true, 'a later deploy');
  assert.equal(shouldReloadForUpdate(new Error('Loading CSS chunk 12 failed.'), memory(), 1_000_000), true);
});

test('other errors and blocked storage never reload', () => {
  assert.equal(shouldReloadForUpdate(new TypeError('x is undefined'), memory(), 1_000_000), false);
  assert.equal(shouldReloadForUpdate(missing, null, 1_000_000), false);
  assert.equal(shouldReloadForUpdate(missing, { getItem: () => { throw new Error('blocked'); }, setItem() {} }, 1_000_000), false);
});
