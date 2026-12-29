import assert from 'node:assert/strict';
import test from 'node:test';
import { updateReloadWait } from '../src/lib/update-reload.ts';

const memory = () => { const map = new Map<string, string>(); return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }; };
const missing = Object.assign(new Error('Loading chunk 4662 failed.'), { name: 'ChunkLoadError' });

test('a page from before a deploy reloads at once, a late file is tried again more slowly, then the error shows', () => {
  const store = memory();
  assert.equal(updateReloadWait(missing, store, 1_000_000), 0);
  assert.equal(updateReloadWait(missing, store, 1_003_000), 4_000);
  assert.equal(updateReloadWait(missing, store, 1_010_000), 10_000);
  assert.equal(updateReloadWait(missing, store, 1_023_000), 20_000);
  assert.equal(updateReloadWait(missing, store, 1_046_000), null, 'no reload loop');
  assert.equal(updateReloadWait(missing, store, 1_121_000), 0, 'a later deploy starts over');
  assert.equal(updateReloadWait(new Error('Loading CSS chunk 12 failed.'), memory(), 1_000_000), 0);
});

test('a tab that reloaded with the earlier version still recovers', () => {
  const store = memory();
  store.setItem('flowboard.update-reload.v1', '1000000');
  assert.equal(updateReloadWait(missing, store, 1_010_000), 0);
});

test('other errors and blocked storage never reload', () => {
  assert.equal(updateReloadWait(new TypeError('x is undefined'), memory(), 1_000_000), null);
  assert.equal(updateReloadWait(missing, null, 1_000_000), null);
  assert.equal(updateReloadWait(missing, { getItem: () => { throw new Error('blocked'); }, setItem() {} }, 1_000_000), null);
});
