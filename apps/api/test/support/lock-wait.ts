import type pg from 'pg';
import assert from 'node:assert/strict';

// Observe PostgreSQL's actual wait graph. The blocking connection can inspect
// its own waiters without needing another free pool slot.
export async function waitForBlockedQuery(blocker: pg.PoolClient, pattern: string) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await blocker.query("SELECT pg_stat_clear_snapshot()");
    const result = await blocker.query<{pid: number}>(`
      SELECT pid FROM pg_stat_activity
      WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)) AND query ILIKE $1`, [pattern]);
    if (result.rows.length) return result.rows[0]!.pid;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('No blocked query matching ' + pattern);
}
