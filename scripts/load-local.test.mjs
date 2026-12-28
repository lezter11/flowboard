import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLocal, explainQueries, workload, measure } from './load-local.mjs';

test('rejects externally selected databases before startup, including local-looking URLs', () => {
  for (const target of ['postgres://db.invalid/example', 'postgres://127.0.0.1/db?host=db.invalid',
    'postgres://localhost@db.invalid/db', 'postgres://127.0.0.1/production']) {
    assert.throws(() => checkLocal([target], {}), /fresh local/);
    assert.throws(() => checkLocal([], { DATABASE_URL: target }), /fresh local/);
  }
  for (const key of ['PGHOST', 'PGSERVICE', 'PGPORT', 'ALLOW_REMOTE_DB']) {
    assert.throws(() => checkLocal([], { [key]: 'override' }), /fresh local/);
  }
  checkLocal(['--combined'], {});
});

test('500 distinct people read each surface once per cycle, plus two snapshots in combined mode', () => {
  for (const combined of [true, false]) {
    const jobs = workload(combined);
    assert.equal(jobs.length, combined ? 2500 : 1500);
    assert.equal(jobs.at(-1).time, 14990);
    for (const kind of ['inbox', 'search', 'snapshot']) {
      const reads = jobs.filter(job => job.kind === kind);
      assert.equal(new Set(reads.map(job => job.actor)).size, 500);
      assert.equal(reads.length, combined && kind === 'snapshot' ? 1500 : 500);
    }
    assert.equal(new Set(jobs.filter(job => job.board).map(job => job.board)).size, combined ? 3 : 1);
  }
});

test('a failed request fails the run after outstanding work completes', async () => {
  let completed = 0;
  await assert.rejects(measure(workload(false).slice(0, 3), async job => {
    if (job.kind === 'search') throw new Error('fixture failure');
    completed++;
  }), /1 requests failed/);
  assert.equal(completed, 2);
});

test('FLOWBOARD_LOAD_DATABASE_URL allows only localhost or 127.0.0.1 databases ending in _load_test', () => {
  for (const ok of [
    'postgres://127.0.0.1:5432/flowboard_load_test',
    'postgresql://bench:secret@localhost/ci_load_test',
    'postgres://localhost:55433/my-db_load_test',
  ]) {
    assert.equal(checkLocal([], { FLOWBOARD_LOAD_DATABASE_URL: ok }), ok);
  }
  assert.equal(checkLocal([], {}), null);
  for (const bad of [
    '',
    'postgres://db.invalid/flowboard_load_test',
    'postgres://localhost@db.invalid/flowboard_load_test',
    'postgres://[::1]:5432/flowboard_load_test',
    'postgres://127.0.0.1/flowboard_load_test?host=db.invalid',
    'postgres://127.0.0.1/flowboard_load_test?sslmode=disable',
    'postgres://127.0.0.1/flowboard_load_test#frag',
    'postgres://127.0.0.1/production',
    'postgres://127.0.0.1/flowboard_harness',
    'postgres://127.0.0.1/_load_test',
    'postgres://127.0.0.1/a%2Fb_load_test',
    'http://127.0.0.1/flowboard_load_test',
  ]) {
    assert.throws(() => checkLocal([], { FLOWBOARD_LOAD_DATABASE_URL: bad }), /FLOWBOARD_LOAD_DATABASE_URL/, bad);
  }
  for (const key of ['DATABASE_URL', 'PGHOST', 'ALLOW_REMOTE_DB']) {
    assert.throws(() => checkLocal([], { FLOWBOARD_LOAD_DATABASE_URL: 'postgres://127.0.0.1/flowboard_load_test', [key]: 'x' }), /fresh local/);
  }
});

test('--explain is allowed only with local database rules and covers all four query plans', () => {
  assert.equal(checkLocal(['--explain'], {}), null);
  assert.equal(checkLocal(['--combined', '--explain'], {}), null);
  assert.equal(checkLocal(['--explain'], { FLOWBOARD_LOAD_DATABASE_URL: 'postgres://127.0.0.1:5432/flowboard_load_test' }), 'postgres://127.0.0.1:5432/flowboard_load_test');
  assert.throws(() => checkLocal(['--explain', 'postgres://db.invalid/example'], {}), /fresh local/);
  assert.throws(() => checkLocal(['--explain'], { DATABASE_URL: 'postgres://127.0.0.1/flowboard_load_test' }), /fresh local/);

  const queries = explainQueries(false);
  assert.deepEqual(queries.map(q => q.name), [
    'My work (all 30 projects)',
    'My work (one project)',
    'Board snapshot',
    'Card search',
  ]);
  assert.ok(queries[0].sql.includes('ca.card_id = c.id AND ca.project_id = c.project_id'));
  assert.ok(queries[1].sql.includes('ca.card_id = c.id AND ca.project_id = c.project_id'));
  assert.ok(queries[1].sql.includes('c.project_id = $2') && queries[1].sql.includes('ca.project_id = $2'));
});

test('includeWork adds 500 all-project and 500 single-project My work reads across 30 projects', () => {
  const jobs = workload(false, { includeWork: true });
  assert.equal(jobs.length, 2500);
  const allWork = jobs.filter(job => job.kind === 'work');
  const oneProjectWork = jobs.filter(job => job.kind === 'work-project');
  assert.equal(new Set(allWork.map(job => job.actor)).size, 500);
  assert.equal(new Set(oneProjectWork.map(job => job.actor)).size, 500);
  assert.equal(new Set(oneProjectWork.map(job => job.project)).size, 30);
});
