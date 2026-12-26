import assert from 'node:assert/strict';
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
  assert.deepEqual((await runMigrations(f.pool)).applied.map((item) => item.version), ['0035']);
  assert.deepEqual(await health(), [503, 'late'], 'nothing has run yet');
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
