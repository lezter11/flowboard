import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api, ApiError } from '../src/lib/api.ts';
import { timeLimited } from '../src/lib/error-codes.ts';
import { withGrant, withRead, withRole } from '../src/lib/instant-updates.ts';
import { hasHiddenDetails, prepareImage, type ImageEnv } from '../src/lib/image-prepare.ts';

const bytes = (...parts: Array<number[] | string>) => new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part)));
const SOF = [0xff, 0xc0, 0, 11, 8, 0, 60, 0, 80, 1, 1, 0x11, 0];
const plain = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0], SOF, [0xff, 0xda]);
const located = bytes([0xff, 0xd8, 0xff, 0xe1, 0, 10], 'Exif', [0, 0, 1, 1], SOF, [0xff, 0xda]);

test('hidden photo details are found in every accepted format, and clean files are left alone', () => {
  assert.equal(hasHiddenDetails(plain), false);
  assert.equal(hasHiddenDetails(located), true);
  const png = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
  assert.equal(hasHiddenDetails(bytes(png, [0, 0, 0, 0], 'IDAT', [0, 0, 0, 0])), false);
  assert.equal(hasHiddenDetails(bytes(png, [0, 0, 0, 1], 'IHDR', [9, 0, 0, 0, 0], [0, 0, 0, 0], 'eXIf', [0, 0, 0, 0])), true);
  assert.equal(hasHiddenDetails(bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [1, 0, 0, 0], [8, 0], 'EXIF', [0, 0, 0, 0])), true);
  assert.equal(hasHiddenDetails(bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8 ', [2, 0, 0, 0], [8, 0])), false);
  assert.equal(hasHiddenDetails(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff])), false, 'a broken file ends the search');
});

test('a small photo with a location is redrawn, a small clean photo is sent as it is', async () => {
  const drawn = new Blob([new Uint8Array(400)], { type: 'image/webp' });
  const env: ImageEnv = { decode: async () => ({ width: 80, height: 60 }), hasAlpha: async () => false, encode: async () => drawn, sha256: async () => 'x' };
  const cleaned = await prepareImage(new File([located], 'home.jpg', { type: 'image/jpeg' }), env);
  assert.equal(cleaned.blob, drawn); assert.equal(cleaned.filename, 'home.webp'); assert.match(cleaned.note, /hidden photo details removed/);
  assert.equal((await prepareImage(new File([plain], 'home.jpg', { type: 'image/jpeg' }), env)).outcome, 'unchanged');
});

test('a request that never answers ends with a clear message; a cancelled one stays a cancel', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  const slow = api.getCard('crd_1');
  t.mock.timers.tick(30_000);
  await assert.rejects(slow, (error: unknown) => error instanceof ApiError && error.status === 0 && error.code === 'REQUEST_TIMEOUT');
  const control = new AbortController();
  const cancelled = api.getCard('crd_1', control.signal);
  control.abort();
  await assert.rejects(cancelled, (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
});

test('a finished request leaves no timer or listener behind', () => {
  const control = new AbortController();
  const limit = timeLimited(control.signal, 5);
  limit.done(); control.abort();
  assert.equal(limit.signal.aborted, false); assert.equal(limit.timedOut(), false);
});

test('a click shows at once in every loaded page, and never touches the old list', () => {
  const feed = { pages: [{ data: [{ id: 'a', read: false }, { id: 'b', read: true }], nextCursor: 'n' }, { data: [{ id: 'c', read: false }], nextCursor: null }], pageParams: [null, 'n'] };
  const states = (value: ReturnType<typeof withRead<{ id: string; read: boolean }>>) => value!.pages.flatMap((page) => page.data.map((item) => item.read));
  assert.deepEqual(states(withRead(feed, 'c')), [false, true, true]);
  assert.deepEqual(states(withRead(feed, null)), [true, true, true]);
  assert.deepEqual(states(feed), [false, true, false]);
  assert.equal((withRead(feed, 'c') as typeof feed).pages[0]!.nextCursor, 'n');
  assert.equal(withRead(undefined, 'a'), undefined);
});

test('a role or board access change shows for that person only', () => {
  const members = [{ id: 'm1', userId: 'u1', role: 'member', version: 3 }, { id: 'm2', userId: 'u2', role: 'viewer', version: 1 }];
  assert.deepEqual(withRole(members, 'u1', 'manager')!.map((m) => [m.role, m.version]), [['manager', 3], ['viewer', 1]]);
  const access = { accessRevision: 7, grants: [{ userId: 'u1' }] };
  assert.deepEqual(withGrant(access, 'u2', true, { userId: 'u2' }), { accessRevision: 7, grants: [{ userId: 'u1' }, { userId: 'u2' }] });
  assert.deepEqual(withGrant(access, 'u1', true, { userId: 'u1' })!.grants, [{ userId: 'u1' }]);
  assert.deepEqual(withGrant(access, 'u1', false, { userId: 'u1' })!.grants, []);
});
