import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Hono } from 'hono';
import { createApp } from '../src/http/app.ts';
import { HttpError } from '../src/http/errors.ts';
import { correlationMiddleware } from '../src/http/middleware/correlation.ts';
import { errorHandler } from '../src/http/middleware/error-handler.ts';
import { logSlowRequest, safeRoute } from '../src/http/middleware/failure-log.ts';

function app(error: () => unknown) {
  const made = new Hono<{ Variables: { requestId: string } }>();
  made.use('*', correlationMiddleware);
  made.get('*', () => { throw error(); });
  made.onError(errorHandler);
  return made;
}
function capture(t: TestContext) {
  const lines: string[] = [];
  t.mock.method(console, 'error', (line: string) => { lines.push(line); });
  return lines;
}

test('an unexpected error is logged once with the reference the person sees, and nothing private', async (t) => {
  const lines = capture(t);
  const secret = 'postgres://app:hunter2@db.example.test/x';
  const response = await app(() => Object.assign(new Error(`connect failed ${secret}\n    at secret-value (mei@example.test)`), { code: 'ECONNREFUSED' }))
    .request('/api/v1/invitations/Zk93_tokenValue/accept?email=mei@example.test');
  const body = await response.json() as { error: { requestId: string; message: string } };
  assert.equal(response.status, 500);
  assert.equal(body.error.message, 'Internal server error.');
  assert.equal(lines.length, 1);
  const line = JSON.parse(lines[0]!);
  assert.equal(line.requestId, body.error.requestId);
  assert.equal(line.requestId, response.headers.get('X-Request-Id'));
  assert.deepEqual([line.event, line.status, line.method, line.route, line.errorClass, line.code], ['request_failed', 500, 'GET', '/api/v1/invitations/:x/accept', 'Error', 'ECONNREFUSED']);
  assert.ok(line.at.some((place: string) => /failure-log\.test\.ts:\d+/.test(place)), 'says where it happened');
  assert.doesNotMatch(lines[0]!, /hunter2|example\.test|Zk93|connect failed|secret-value/);
});

test('refusals are not logged as failures; timeouts and unavailable answers are', async (t) => {
  const lines = capture(t);
  for (const [error, status] of [[HttpError.unauthorized(), 401], [new SyntaxError('bad json'), 400], [Object.assign(new Error('x'), { code: '57014' }), 503], [Object.assign(new Error('x'), { status: 504 }), 504]] as const) {
    assert.equal((await app(() => error).request('/api/v1/boards')).status, status);
  }
  assert.deepEqual(lines.map((line) => JSON.parse(line).status), [503, 504]);
});

test('a route keeps plain words only', () => {
  assert.equal(safeRoute('/api/v1/boards/brd_784cfabd-efbb-4fc9-af3b-3e920d2d4e29/card-import-template'), '/api/v1/boards/:x/card-import-template');
  assert.equal(safeRoute('/api/v1/x/mei@example.test/%20/ABC'), '/api/v1/x/:x/:x/:x');
});

test('only slow requests are logged, files get longer, and nothing private is written', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'warn', (line: string) => { lines.push(line); });
  const made = new Hono<{ Variables: { requestId: string } }>();
  made.use('*', correlationMiddleware);
  let took = 0;
  made.get('*', (c) => { logSlowRequest(c, took); return c.body(null, 204); });
  for (const [path, ms] of [['/api/v1/boards/b1', 999], ['/api/v1/images/i1/content', 9_999], ['/api/v1/boards/b1/card-import-previews', 9_999]] as const) { took = ms; await made.request(path); }
  assert.deepEqual(lines, []);
  took = 1_234.6;
  await made.request('/api/v1/boards/brd_1/cards?titleQuery=salary');
  took = 10_000; await made.request('/api/v1/images/i1/content');
  assert.equal(lines.length, 2);
  const line = JSON.parse(lines[0]!);
  assert.deepEqual([line.event, line.method, line.route, line.durationMs], ['request_slow', 'GET', '/api/v1/boards/:x/cards', 1235]);
  assert.match(line.requestId, /./);
  assert.doesNotMatch(lines.join(), /salary|titleQuery/);
});

test('a 5xx that a route or a check answers itself is logged once with the same reference, and waiting before the route counts', async (t) => {
  const lines = capture(t); const slow: string[] = [];
  t.mock.method(console, 'warn', (line: string) => { slow.push(line); });
  const failures = () => lines.map((line) => JSON.parse(line)).filter((line) => line.event === 'request_failed');
  const down = createApp(async () => { throw new Error('postgres://secret'); }, { rateLimitBindingsRequired: true, windowCounter: () => ({ consume: async () => { await new Promise((resolve) => setTimeout(resolve, 1_100)); throw new Error('counter down'); } }), rateLimiter: () => ({ limit: async () => ({ success: true }) }) });
  const ready = await down.request('/health/ready');
  assert.equal(ready.status, 503);
  assert.deepEqual(failures().map((line) => [line.status, line.route, line.requestId]), [[503, '/health/ready', (await ready.json() as any).error.requestId]]);
  const start = await down.request('/api/v1/auth/google/start', { headers: { 'cf-connecting-ip': '192.0.2.9' } });
  assert.equal(start.status, 503);
  assert.equal(failures().length, 2); assert.equal(failures()[1].requestId, (await start.json() as any).error.requestId);
  const waited = slow.map((line) => JSON.parse(line)).find((line) => line.event === 'request_slow');
  assert.ok(waited.durationMs >= 1_050, 'the limit check is part of the wait');
  assert.doesNotMatch([...lines, ...slow].join(), /secret/);
});
