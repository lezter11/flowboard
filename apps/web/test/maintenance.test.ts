import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../maintenance/_middleware.js', import.meta.url), 'utf8').replace("import page from './page.js';", "const page = '<h1>screen</h1>';");
const { onRequest } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
const ask = (path: string, init: RequestInit = {}) => {
  const passed: Request[] = [];
  const env = { API: { fetch: async (request: Request) => { passed.push(request); return new Response('api'); } } };
  return onRequest({ request: new Request(`https://app.test${path}`, init), env, next: async () => new Response('file') }).then(async (response: Response) => ({ status: response.status, text: await response.text(), passed }));
};

test('every page is the maintenance screen, also when returning from Google sign-in', async () => {
  for (const path of ['/', '/board?id=1', '/invitation?token=1', '/api/v1/auth/google/callback?code=1']) {
    const answer = await ask(path, { headers: { accept: 'text/html' } });
    assert.deepEqual([answer.status, answer.text, answer.passed.length], [503, '<h1>screen</h1>', 0], path);
  }
});

test('nothing reaches the API except a health check without the visitor\'s cookie', async () => {
  for (const [method, path] of [['GET', '/api/v1/session'], ['POST', '/api/v1/cards'], ['POST', '/api/v1/mcp'], ['DELETE', '/api/v1/cards/1'], ['POST', '/health/ready'], ['POST', '/_next/static/a.js']]) {
    const answer = await ask(path!, { method: method!, headers: { cookie: 'session=1' } });
    assert.deepEqual([answer.status, JSON.parse(answer.text).error.code, answer.passed.length], [503, 'SERVICE_UNAVAILABLE', 0], `${method} ${path}`);
  }
  const health = await ask('/health/ready', { headers: { cookie: 'session=1' } });
  assert.equal(health.text, 'api');
  assert.equal(health.passed[0]!.headers.get('cookie'), null);
});

test('open tabs keep their files and see that an update is running', async () => {
  assert.equal((await ask('/_next/static/chunks/a.js')).text, 'file');
  assert.deepEqual(JSON.parse((await ask('/release-status.json')).text), { active: true });
});
