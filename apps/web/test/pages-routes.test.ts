import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import test from 'node:test';

const source = new URL('../public/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, source), 'utf8');
const routes = JSON.parse(read('_routes.json')) as { version: number; include: string[]; exclude: string[] };

test('only the static assets and exact page prefetch files bypass Pages Functions', () => {
  assert.equal(routes.version, 1);
  assert.deepEqual(routes.include, ['/*']);
  const rules = [...routes.include, ...routes.exclude];
  assert.ok(rules.length <= 100 && rules.every(rule => rule.length <= 100));

  const pages = readdirSync(new URL('../src/app/', import.meta.url), { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('page.tsx'))
    .map(file => file === 'page.tsx' ? '/index.txt' : '/' + file.replace('/page.tsx', '.txt'));
  const assets = ['/favicon.svg', '/apple-touch-icon.png', '/Practice.xlsx', '/release-status.json',
    '/email/flowboard-lockup-dark.png', '/email/invite-board-hero.png'];
  for (const asset of assets) assert.ok(statSync(new URL(asset.slice(1), source)).isFile());
  assert.deepEqual([...routes.exclude].sort(), ['/_next/static/*', ...assets, ...pages].sort());
});

test('static responses keep transport security, content policy and fresh release status', () => {
  const headers = read('_headers');
  const global = headers.split('\n\n')[0]!;
  assert.match(global, /^\/\*\n/);
  assert.match(global, /Strict-Transport-Security: max-age=31536000/);
  assert.match(global, /Content-Security-Policy:.*default-src 'self'/);
  for (const path of ['/release-status.json', '/connect.txt', '/request.txt']) {
    assert.ok(headers.includes(`${path}\n  Cache-Control: no-store`));
  }
});

// The deploy script copies the entire export into stage/out after staging Functions.
if (process.env.NEXT_EXPORT === 'true') {
  test('the production export contains the Pages rules, headers and every excluded file', () => {
    const out = new URL('../out/', import.meta.url);
    for (const file of ['_routes.json', '_headers']) {
      assert.equal(readFileSync(new URL(file, out), 'utf8'), read(file));
    }
    for (const rule of routes.exclude) {
      const path = new URL(rule.slice(1), out);
      if (rule === '/_next/static/*') {
        assert.ok(readdirSync(new URL('./', path), { recursive: true }).length > 0);
      } else {
        assert.ok(statSync(path).isFile(), rule);
      }
    }
  });
}
