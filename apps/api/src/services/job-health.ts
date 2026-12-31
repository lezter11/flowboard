import type pg from 'pg';

/** Both environments have four scheduled chances to succeed in an hour. */
export const JOB_OVERDUE = '1 hour';

const TABLE_READY = `SELECT COALESCE(has_table_privilege(to_regclass('job_runs'), 'SELECT') AND has_table_privilege(to_regclass('job_runs'), 'INSERT')
  AND has_table_privilege(to_regclass('job_runs'), 'UPDATE'), false) AS ready`;
const ready = async (pool: pg.Pool | pg.ClientBase): Promise<boolean> => (await pool.query<{ ready: boolean }>(TABLE_READY)).rows[0]!.ready;

/** Notes how each job ended. Does nothing before migration 0035. Never lets bookkeeping fail the run. */
export async function recordJobRuns(pool: pg.Pool | pg.ClientBase, results: ReadonlyArray<{ name: string; ok: boolean }>, probed = false): Promise<void> {
  try {
    if (!results.length || (!probed && !await ready(pool))) return;
    await pool.query(
      `INSERT INTO job_runs(name, succeeded_at, failed_at)
       SELECT name, CASE WHEN ok THEN NOW() END, CASE WHEN ok THEN NULL ELSE NOW() END FROM unnest($1::text[], $2::boolean[]) AS run(name, ok)
       ON CONFLICT (name) DO UPDATE SET succeeded_at = COALESCE(EXCLUDED.succeeded_at, job_runs.succeeded_at), failed_at = COALESCE(EXCLUDED.failed_at, job_runs.failed_at)`,
      [results.map((item) => item.name), results.map((item) => item.ok)]);
    // A job that was renamed or removed must not look overdue for ever.
    if (!probed) await pool.query('DELETE FROM job_runs WHERE name <> ALL($1::text[])', [results.map((item) => item.name)]);
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', event: 'job_record_failed', errorClass: error instanceof Error ? error.name : typeof error }));
  }
}

/** "late" when any job has gone an hour without success, has never had one, or none was ever recorded. "unknown" before migration 0035. */
export async function jobHealth(pool: pg.Pool | pg.ClientBase): Promise<'ok' | 'late' | 'unknown'> {
  if (!await ready(pool)) return 'unknown';
  const { rows } = await pool.query<{ ok: boolean }>(
    `SELECT COUNT(*) > 0 AND bool_and(COALESCE(succeeded_at > NOW() - INTERVAL '${JOB_OVERDUE}', false)) AS ok FROM job_runs`);
  return rows[0]!.ok ? 'ok' : 'late';
}
