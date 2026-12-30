import { fixedWindow } from './support/fixed-window.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/http/app.ts';
import { RATE_LIMIT_BINDINGS, type RateLimitBinding, type WindowBucket, type WindowCounter } from '../src/services/rate-limit.ts';
import { limitPerson } from '../src/http/middleware/rate-limit.ts';
import { WINDOW_BUCKETS, windowBucketsFor } from '../src/services/rate-limit.ts';

const CLIENT = { 'cf-connecting-ip': '203.0.113.7' };

// Soft (Cloudflare) limiter fake: records (binding, key) and answers per binding.
function fakeSoft(allow: (binding: RateLimitBinding) => boolean = () => true) {
  const calls: Array<{ binding: RateLimitBinding; key: string }> = [];
  const resolve = (_c: unknown, binding: RateLimitBinding) => ({
    limit: async (key: string) => {
      calls.push({ binding, key });
      return { success: allow(binding) };
    },
  });
  return { calls, resolve };
}

// Window (PostgreSQL) counter fake: records buckets and keys; answers with a fixed count.
function fakeWindow(count = 1, retryAfterSeconds = 17) {
  const calls: Array<{ bucket: WindowBucket; key: string; windowSeconds: number }> = [];
  const counter: WindowCounter = {
    consume: async (bucket, key, windowSeconds) => {
      calls.push({ bucket, key, windowSeconds });
      return { count, retryAfterSeconds };
    },
  };
  return { calls, resolve: () => counter };
}

// Soft limiter allows everything and no window counter is needed: the default app for most tests.
const allowAll = { rateLimiter: fakeSoft().resolve, windowCounter: fakeWindow().resolve };

test('soft limit: a refused general write returns 429 TOO_MANY_REQUESTS with Retry-After 60', async () => {
  const app = createApp(async () => {}, { ...allowAll, rateLimiter: fakeSoft((b) => b !== 'FB_RL_WRITES').resolve });
  const res = await app.request('/api/v1/session/logout', { method: 'POST', headers: CLIENT });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '60');
  const body = (await res.json()) as { error: { code: string; requestId: string } };
  assert.equal(body.error.code, 'RATE_LIMITED');
  assert.ok(body.error.requestId.length > 0);
});

test('soft limit: a throwing binding fails open and logs the error class only', async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => logged.push(line);
  try {
    const app = createApp(async () => {}, {
      ...allowAll,
      rateLimiter: () => ({ limit: async () => { throw new TypeError('secret 203.0.113.7'); } }),
    });
    const baseline = await createApp(async () => {}, { ...allowAll, rateLimiter: () => undefined })
      .request('/api/v1/session/logout', { method: 'POST', headers: CLIENT });
    const res = await app.request('/api/v1/session/logout', { method: 'POST', headers: CLIENT });
    assert.equal(res.status, baseline.status);
  } finally {
    console.error = original;
  }
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [
    { level: 'error', event: 'rate_limit_error', binding: 'FB_RL_WRITES', errorClass: 'TypeError' },
  ]);
  assert.ok(!logged.join('').includes('203.0.113.7'));
});

test('limits: health probes are never counted by either limiter', async () => {
  const soft = fakeSoft(() => false);
  const window = fakeWindow(99999);
  const app = createApp(async () => {}, { rateLimiter: soft.resolve, windowCounter: window.resolve });
  for (const path of ['/health/live', '/health/ready']) {
    const res = await app.request(path, { headers: CLIENT });
    assert.notEqual(res.status, 429, path);
  }
  assert.equal(soft.calls.length, 0);
  assert.equal(window.calls.length, 0);
});

test('limits: the key is the Cloudflare client IP and ignores spoofable forwarding headers', async () => {
  const window = fakeWindow();
  const app = createApp(async () => {}, { ...allowAll, windowCounter: window.resolve });
  await app.request('/api/v1/auth/google', { headers: { ...CLIENT, 'x-forwarded-for': '198.51.100.1' }, redirect: 'manual' });
  await app.request('/api/v1/auth/google', { headers: { 'x-forwarded-for': '198.51.100.9' }, redirect: 'manual' });
  await app.request('/api/v1/auth/google', { headers: { 'cf-connecting-ip': 'not an address; drop table' }, redirect: 'manual' });
  assert.deepEqual(window.calls.map((c) => c.key), ['203.0.113.7']);
});

test('limits: reads outside Google sign-in are not counted', async () => {
  const window = fakeWindow(99999);
  const soft = fakeSoft(() => false);
  const app = createApp(async () => {}, { rateLimiter: soft.resolve, windowCounter: window.resolve });
  const res = await app.request('/api/v1/session', { headers: CLIENT });
  assert.notEqual(res.status, 429);
  assert.equal(window.calls.length, 0);
  assert.equal(soft.calls.length, 0);
});

test('buckets: each sensitive route family maps to its bucket and nothing else', () => {
  const cases: Array<[string, string, WindowBucket[]]> = [
    ['GET', '/api/v1/auth/google', ['auth']],
    ['GET', '/api/v1/auth/google/callback', ['auth-callback']],
    ['POST', '/api/v1/auth/google/link', ['auth']],
    ['POST', '/api/v1/projects/p1/invitations', ['invite']],
    ['POST', '/api/v1/boards/b1/imports', ['import']],
    ['POST', '/api/v1/boards/b1/card-imports', ['import']],
    ['POST', '/api/v1/card-imports/i1/commit', ['import']],
    ['POST', '/api/v1/imports/i1/commit', ['import']],
    ['POST', '/api/v1/cards/c1/image-uploads', ['upload']],
    ['POST', '/api/v1/image-uploads/u1/finalize', ['upload-finalize']],
    ['PUT', '/api/v1/image-uploads/u1/content', ['upload-content']],
    ['PATCH', '/api/v1/cards/c1', []],
    ['GET', '/api/v1/session', []],
    ['GET', '/health/live', []],
  ];
  for (const [method, path, expected] of cases) {
    assert.deepEqual(windowBucketsFor(method, path), expected, `${method} ${path}`);
  }
});

test('window: a count over the limit returns 429 with Retry-After from the counter', async () => {
  const window = fakeWindow(2001, 17);
  const app = createApp(async () => {}, { ...allowAll, windowCounter: window.resolve });
  const res = await app.request('/api/v1/auth/google', { headers: CLIENT, redirect: 'manual' });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '17');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = (await res.json()) as { error: { code: string; requestId: string } };
  assert.equal(body.error.code, 'RATE_LIMITED');
  assert.ok(body.error.requestId.length > 0);
});

test('window: a count within the limit reaches the route', async () => {
  const window = fakeWindow(600);
  const app = createApp(async () => {}, { ...allowAll, windowCounter: window.resolve });
  const res = await app.request('/api/v1/auth/google', { headers: CLIENT, redirect: 'manual' });
  assert.notEqual(res.status, 429);
  assert.deepEqual(window.calls, [{ bucket: 'auth', key: '203.0.113.7', windowSeconds: 60 }]);
});

test('window: the invitation route counts in the invite bucket with its 60-second window', async () => {
  const window = fakeWindow(1);
  const app = createApp(async () => {}, { ...allowAll, windowCounter: window.resolve });
  await app.request('/api/v1/projects/p1/invitations', { method: 'POST', headers: CLIENT });
  assert.deepEqual(window.calls.map((c) => [c.bucket, c.windowSeconds]), [['invite', 60]]);
});

test('window: when the counter throws, the request fails closed with 503 and the route is not reached', async () => {
  const logged: string[] = [];
  const original = console.error; let requestId = '';
  console.error = (line: string) => logged.push(line);
  try {
    const app = createApp(async () => {}, {
      ...allowAll,
      windowCounter: () => ({ consume: async () => { throw new Error('connection refused 203.0.113.7'); } }),
    });
    const res = await app.request('/api/v1/auth/google', { headers: CLIENT, redirect: 'manual' });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '1');
    const body = (await res.json()) as { error: { code: string; requestId: string } };
    requestId = body.error.requestId;
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
  } finally {
    console.error = original;
  }
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [
    { level: 'error', event: 'rate_limit_store_error', bucket: 'auth', errorClass: 'Error' },
    // The line support looks for: it carries the reference the person sees.
    { level: 'error', event: 'request_failed', requestId, status: 503, method: 'GET', route: '/api/v1/auth/google', errorClass: 'answered', at: [] },
  ]);
  assert.ok(!logged.join('').includes('203.0.113.7'));
});

test('window: no database pool on a Worker fails closed; on Node a request without a client address is not counted', async () => {
  const worker = createApp(async () => {}, { rateLimiter: fakeSoft().resolve, windowCounter: () => undefined, rateLimitBindingsRequired: true });
  const denied = await worker.request('/api/v1/auth/google', { headers: CLIENT, redirect: 'manual' });
  assert.equal(denied.status, 503);

  const counted = fakeWindow(99999);
  const node = createApp(async () => {}, { rateLimiter: fakeSoft().resolve, windowCounter: counted.resolve });
  const unlimited = await node.request('/api/v1/auth/google', { redirect: 'manual' });
  assert.notEqual(unlimited.status, 429);
  assert.equal(counted.calls.length, 0);
});

test('window: on the Worker a missing client address uses the shared fallback key and logs it without a value', async () => {
  const logged: string[] = [];
  const original = console.warn;
  console.warn = (line: string) => logged.push(line);
  const window = fakeWindow(1);
  try {
    const app = createApp(async () => {}, { ...allowAll, windowCounter: window.resolve, rateLimitBindingsRequired: true });
    await app.request('/api/v1/auth/google', { redirect: 'manual' });
  } finally {
    console.warn = original;
  }
  assert.deepEqual(window.calls.map((c) => c.key), ['unknown-client']);
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ level: 'warn', event: 'rate_limit_client_ip_missing' }]);
});

test('soft binding: on the Worker an absent binding is logged loudly and the request still passes', async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => logged.push(line);
  try {
    const app = createApp(async () => {}, { ...allowAll, rateLimiter: () => undefined, rateLimitBindingsRequired: true });
    const res = await app.request('/api/v1/session/logout', { method: 'POST', headers: CLIENT });
    assert.notEqual(res.status, 429);
  } finally {
    console.error = original;
  }
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [
    { level: 'error', event: 'rate_limit_binding_absent', binding: 'FB_RL_WRITES' },
  ]);
});

test('soft binding: the default resolver reads the Cloudflare binding from the Worker environment', async () => {
  const seen: Array<{ key: string }> = [];
  const env = {
    FB_RL_WRITES: { limit: async (options: { key: string }) => { seen.push(options); return { success: false }; } },
  };
  const app = createApp(async () => {}, { windowCounter: fakeWindow().resolve });
  const denied = await app.request('/api/v1/session/logout', { method: 'POST', headers: CLIENT }, env);
  assert.equal(denied.status, 429);
  assert.deepEqual(seen, [{ key: '203.0.113.7' }]);
});

test('binding status: booleans for the Cloudflare binding the runtime can see', async () => {
  const { rateLimitBindingStatus } = await import('../src/adapters/rate-limit-cloudflare.ts');
  assert.deepEqual(rateLimitBindingStatus({ FB_RL_WRITES: { limit: async () => ({ success: true }) } }), { FB_RL_WRITES: true, FB_RL_WEBHOOKS: false });
});

test('admin status route reports the binding and needs the admin secret', async () => {
  const secret = 'a'.repeat(32);
  const fakePool = { query: async () => ({ rows: [] }) } as unknown as import('pg').Pool;
  const app = createApp(async () => {}, { pool: fakePool });
  const env = { DEV_LOGIN_SECRET: secret, FB_RL_WRITES: { limit: async () => ({ success: true }) } };
  assert.equal((await app.request('/api/v1/system/status', {}, env)).status, 403);
  const allowed = await app.request('/api/v1/system/status', { headers: { 'x-dev-secret': secret } }, env);
  assert.equal(allowed.status, 200);
  const body = (await allowed.json()) as { data: { rateLimitBindings: Record<string, boolean> } };
  assert.deepEqual(body.data.rateLimitBindings, { FB_RL_WRITES: true, FB_RL_WEBHOOKS: false });
});

test('config: wrangler declares the two shared soft bindings and the live connection limit, with the documented limits, in production and UAT', () => {
  const configPath = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url));
  const source = readFileSync(configPath, 'utf8').split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  const config = JSON.parse(source) as {
    ratelimits: Array<{ name: string; namespace_id: string; simple: { limit: number; period: number } }>;
    env: { uat: { ratelimits: typeof config.ratelimits } };
  };
  for (const [environment, limiters] of Object.entries({ production: config.ratelimits, uat: config.env.uat.ratelimits })) {
    assert.deepEqual(limiters.map((l) => l.name), [...Object.keys(RATE_LIMIT_BINDINGS), 'FB_RL_LIVE'], environment);
    assert.deepEqual(limiters.map((l) => l.simple), [{ limit: 6000, period: 60 }, { limit: 300, period: 60 }, { limit: 60, period: 60 }], environment);
  }
  const namespaces = [...config.ratelimits, ...config.env.uat.ratelimits].map((l) => l.namespace_id);
  assert.equal(new Set(namespaces).size, namespaces.length);
});

// The per-address numbers only stop floods. They allow for 500 people at a busy but real pace, not every
// person at their personal maximum at once; the per-person limits do the everyday work.
test('one office and shared Claude servers have room for 500 people while actor limits stay lower', () => {
  for (const name of ['auth','auth-callback','mcp-oauth-token','mcp-oauth-authorize',
    'mcp-oauth-consent','mcp-oauth-revoke','mcp-oauth-register-hour'] as const) {
    assert.ok(WINDOW_BUCKETS[name].limit >= 500, name);
  }
  assert.ok(WINDOW_BUCKETS['mcp-oauth-register'].limit >= 60);
  assert.ok(RATE_LIMIT_BINDINGS.FB_RL_WRITES.limit >= 500 * 12);
  for (const [action, person] of [['import','person-import'],['upload','person-upload']] as const) {
    assert.ok(WINDOW_BUCKETS[action].limit >= 500 && WINDOW_BUCKETS[action].limit > WINDOW_BUCKETS[person].limit);
  }
  assert.ok(WINDOW_BUCKETS['mcp-protocol-user'].limit < 20 * WINDOW_BUCKETS['mcp-protocol'].limit);
  assert.ok(WINDOW_BUCKETS['mcp-create-user'].limit < 20 * WINDOW_BUCKETS['mcp-create'].limit);
  assert.ok(WINDOW_BUCKETS['invite-inviter-hour'].limit >= 600);
  assert.ok(WINDOW_BUCKETS['invite-project-hour'].limit >= 600);
});

test('600 seats and 600 pending invitations retain independent overrides', async () => {
  const {limitsFromEnv} = await import('../src/services/limits.ts');
  const limits = limitsFromEnv({});
  assert.equal(limits.membersPerProject, 600);
  assert.equal(limits.pendingInvitesPerProject, 600);
  assert.equal(limitsFromEnv({FB_LIMIT_MEMBERS_PER_PROJECT:'40'}).membersPerProject, 40);
});

test('a shared office can upload and import per person, even after a colleague hits their limit', async () => {
  for (const [path, action] of [['/api/v1/cards/c/image-uploads','person-upload'],['/api/v1/image-uploads/u/finalize','person-upload-finalize'],
    ['/api/v1/image-uploads/u/content','person-upload-content'],['/api/v1/boards/b/imports','person-import']] as const) {
    const counts = new Map<string, number>();
    const personCounter: WindowCounter = {
      async consume(bucket, person) {
        const key = bucket + ':' + person;
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return {count, retryAfterSeconds: 30};
      },
    };
    const write = async (id: string) => {
      const state: Record<string, unknown> = {actor:{id}, personCounter};
      const context = {req:{path, method:path.endsWith('/content') ? 'PUT' : 'POST'}, get:(key:string)=>state[key],
        set:(key:string, value:unknown)=>{state[key]=value;}};
      await limitPerson(context as unknown as Parameters<typeof limitPerson>[0]);
      await limitPerson(context as unknown as Parameters<typeof limitPerson>[0]);
    };
    for (let index = 0; index < WINDOW_BUCKETS[action].limit; index++) await write('heavy');
    await assert.rejects(write('heavy'),{ status:429 });
    for (let index = 0; index < 500; index++) await write('person-' + index);
    assert.equal(counts.get(action + ':person-499'), 1);
    assert.equal(counts.get('person-write:person-499'), 1);
  }
});

test('buckets: invitation resend shares the fail-closed invite IP bucket', () => {
  assert.deepEqual(windowBucketsFor('POST', '/api/v1/projects/p1/invitations/inv1/resend'), ['invite']);
});

test('the shared PUT ceiling refuses content before authentication or buffering', async () => {
  const ip = fakeWindow(WINDOW_BUCKETS['upload-content'].limit + 1);
  const app = createApp(undefined, { ...allowAll, windowCounter: ip.resolve });
  const request = new Request('http://localhost/api/v1/image-uploads/u/content', {
    method: 'PUT', headers: CLIENT, body: new Uint8Array([1, 2, 3]),
  });
  const response = await app.fetch(request);
  assert.equal(response.status, 429);
  assert.equal(request.bodyUsed, false);
  assert.deepEqual(ip.calls, [{ bucket: 'upload-content', key: CLIENT['cf-connecting-ip'], windowSeconds: 60 }]);
});

test('two full batches fit independently in each upload phase', () => {
  for (const bucket of ['upload', 'upload-content', 'upload-finalize'] as const) {
    assert.ok(WINDOW_BUCKETS[`person-${bucket}`].limit >= 20);
    assert.equal(WINDOW_BUCKETS[bucket].limit, 1200);
  }
});

test('the same actor cannot buffer a 21st PUT even when changing IP or upload id', async () => {
  // Only session lookup is available. A small body reaches the missing storage check,
  // while a rate-limited body must never be read.
  const pool = { query: async (sql: string) => {
    assert.match(sql, /FROM sessions s/);
    return { rows: [{ session_id: 'session', user_id: 'actor', email: 'actor@example.test',
      display_name: 'Test Actor', expires_at: new Date(Date.now() + 60000), session_created_at: new Date() }] };
  } } as unknown as import('pg').Pool;
  const clock = fixedWindow();
  const app = createApp(undefined, { ...clock, pool });
  const put = (address: string, id: string) => new Request('http://localhost/api/v1/image-uploads/' + id + '/content', {
    method: 'PUT', headers: { 'cf-connecting-ip': address, cookie: 'flowboard_session=synthetic',
      'content-type': 'application/octet-stream' },
    body: new Uint8Array([1]),
  });
  for (let i = 0; i < 20; i++) {
    const request = put('192.0.2.10', 'same');
    const response = await app.fetch(request);
    assert.equal(response.status, 503, await response.clone().text());
    assert.equal(request.bodyUsed, true);
    assert.equal(((await response.json()) as any).error.code, 'CONFIG_ERROR');
  }
  const next = put('192.0.2.11', 'other');
  assert.equal((await app.fetch(next)).status, 429);
  assert.equal(next.bodyUsed, false);
  clock.advanceMinute();
  assert.equal((await app.fetch(put('192.0.2.11', 'other'))).status, 503);
});

test('limitPerson checks everyday write limit before sensitive import/upload quotas and still fails closed', async () => {
  for (const [path, action] of [
    ['/api/v1/boards/b/imports', 'person-import'],
    ['/api/v1/cards/c/image-uploads', 'person-upload'],
    ['/api/v1/image-uploads/u/content', 'person-upload-content'],
    ['/api/v1/image-uploads/u/finalize', 'person-upload-finalize'],
  ] as const) {
    const order: string[] = [];
    const overWriteCounter: WindowCounter = {
      async consume(bucket) {
        order.push(bucket);
        return { count: bucket === 'person-write' ? WINDOW_BUCKETS['person-write'].limit + 1 : 1, retryAfterSeconds: 30 };
      },
    };
    const state1: Record<string, unknown> = { actor: { id: 'actor-1' }, personCounter: overWriteCounter };
    const ctx1 = { req: { path, method: path.endsWith('/content') ? 'PUT' : 'POST' }, get: (k: string) => state1[k], set: (k: string, v: unknown) => { state1[k] = v; } };
    await assert.rejects(limitPerson(ctx1 as unknown as Parameters<typeof limitPerson>[0]), { status: 429 });
    assert.deepEqual(order, ['person-write']);

    // Even when person-write fails open, sensitive counter outage must still fail closed with 503.
    const logged: string[] = [];
    const original = console.error;
    console.error = (line: string) => logged.push(line);
    try {
      const failingOrder: string[] = [];
      const failingCounter: WindowCounter = {
        async consume(bucket) {
          failingOrder.push(bucket);
          throw new Error('db down');
        },
      };
      const state2: Record<string, unknown> = { actor: { id: 'actor-2' }, personCounter: failingCounter };
      const ctx2 = { req: { path, method: path.endsWith('/content') ? 'PUT' : 'POST' }, get: (k: string) => state2[k], set: (k: string, v: unknown) => { state2[k] = v; } };
      await assert.rejects(limitPerson(ctx2 as unknown as Parameters<typeof limitPerson>[0]), { status: 503, code: 'SERVICE_UNAVAILABLE' });
      assert.deepEqual(failingOrder, ['person-write', action]);
    } finally {
      console.error = original;
    }
    assert.deepEqual(logged.map((line) => JSON.parse(line).event), ['person_limit_error', 'rate_limit_store_error']);
  }
});
