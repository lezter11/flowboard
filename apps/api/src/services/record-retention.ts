import type pg from 'pg';

/**
 * Removes records that can no longer be used: replay receipts and sessions past their own expiry date.
 * Bounded and safe to repeat; rows another run is removing are skipped.
 */
export async function purgeExpiredRecords(pool: pg.Pool | pg.ClientBase, batchSize = 5000): Promise<{ receipts: number; sessions: number }> {
  const size = Math.min(Math.max(Math.trunc(batchSize), 1), 5000);
  const purge = async (table: 'idempotency_receipts' | 'sessions') => (await pool.query(
    `DELETE FROM ${table} WHERE id IN (
       SELECT id FROM ${table} WHERE expires_at < NOW() - INTERVAL '1 day' ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)`, [size])).rowCount ?? 0;
  return { receipts: await purge('idempotency_receipts'), sessions: await purge('sessions') };
}
