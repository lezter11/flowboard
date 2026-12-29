import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runMigrations } from '../src/adapters/migrations.ts';
import { runIsolated } from '../src/runtime/worker.ts';
import { recordJobRuns } from '../src/services/job-health.ts';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
// @ts-expect-error plain script without types
import { checksVerdict } from '../../../scripts/lib/checks-verdict.mjs';

test('a stopped or failing job is noticed, before and after migration 0035', async (t) => {
  const f = await lifecycleFixture(t, 34);
  t.mock.method(console, 'error', () => {});
  const health = async () => { const response = await f.app.request('http://localhost/health/jobs'); return [response.status, (await response.json() as any).data?.status ?? 'late']; };
  const run = (mailWorks: boolean) => runIsolated([
    { name: 'outbox', run: async () => { if (!mailWorks) throw new Error('mail down'); } },
    { name: 'trash-purge', run: async () => {} },
  ], (results) => recordJobRuns(f.pool, results));
  await run(true);
  assert.deepEqual(await health(), [200, 'unknown'], 'calm before the table exists');
  assert.deepEqual((await runMigrations(f.pool)).applied.map((item) => item.version), ['0035', '0036', '0037', '0038', '0039', '0040', '0041', '0042', '0043', '0044', '0045', '0046', '0047', '0048']);
  assert.deepEqual(await health(), [503, 'late'], 'nothing has run yet');
  await assert.rejects(run(false), /mail down/);
  assert.deepEqual(await health(), [503, 'late'], 'a job that never worked is not hidden by one that does');
  await run(true);
  assert.deepEqual(await health(), [200, 'ok']);
  await assert.rejects(run(false), /mail down/);
  assert.deepEqual(await health(), [200, 'ok'], 'one failure inside the hour is not an alarm');
  await f.pool.query("UPDATE job_runs SET succeeded_at = NOW() - INTERVAL '61 minutes' WHERE name = 'outbox'");
  await assert.rejects(run(false), /mail down/);
  assert.deepEqual(await health(), [503, 'late'], 'an hour without success is');
  await run(true);
  assert.deepEqual(await health(), [200, 'ok']);
  await f.pool.query("INSERT INTO job_runs(name) VALUES('old-job')");
  await run(true);
  assert.deepEqual(await health(), [200, 'ok'], 'a job that no longer exists is forgotten');
});

test('a deploy needs a finished, passing check of exactly this commit', () => {
  const run = (databaseId: number, headSha: string, status: string, conclusion: string) => ({ databaseId, headSha, status, conclusion });
  assert.match(checksVerdict([run(1, 'other', 'completed', 'success')], 'mine'), /not checked/);
  assert.match(checksVerdict([run(1, 'mine', 'completed', 'success'), run(2, 'mine', 'in_progress', '')], 'mine'), /still checking/);
  assert.match(checksVerdict([run(3, 'mine', 'completed', 'failure'), run(2, 'mine', 'completed', 'success')], 'mine'), /did not pass/);
  assert.equal(checksVerdict([run(2, 'mine', 'completed', 'failure'), run(3, 'mine', 'completed', 'success')], 'mine'), null);
});

test('the site-down check is calm on the old website and loud when something is down', (t) => {
  const workflow = readFileSync(new URL('../../../.github/workflows/uptime.yml', import.meta.url), 'utf8');
  const script = workflow.slice(workflow.indexOf('run: |') + 6).replace(/^ {10}/gm, '');
  const dir = mkdtempSync(path.join(tmpdir(), 'uptime-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = (name: string, body: string) => { writeFileSync(path.join(dir, name), `#!/bin/bash\n${body}\n`); chmodSync(path.join(dir, name), 0o755); };
  fake('sleep', ':');
  const check = (answers: Record<string, [number, string]>) => {
    fake('curl', `case "\${@: -1}" in ${Object.entries(answers).map(([route, [code, body]]) => `*${route}) echo '${body}' > body.txt; echo -n ${code};;`).join(' ')} esac`);
    return spawnSync('bash', ['-e', '-c', script], { cwd: dir, env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' }).status;
  };
  const up: Record<string, [number, string]> = { '/signin': [200, 'Flowboard'], '/health/ready': [200, '{"data":{"status":"ready"}}'], '/health/jobs': [200, '{"data":{"status":"ok"}}'] };
  assert.equal(check(up), 0);
  assert.equal(check({ ...up, '/health/ready': [302, ''], '/health/jobs': [302, ''] }), 0, 'the website before this release has no health pages');
  assert.equal(check({ ...up, '/health/ready': [503, 'DATABASE_UNAVAILABLE'] }), 1);
  assert.equal(check({ ...up, '/health/jobs': [503, 'late'] }), 1);
  assert.equal(check({ ...up, '/signin': [500, ''] }), 1);
});
