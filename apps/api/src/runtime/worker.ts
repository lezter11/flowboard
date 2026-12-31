import { dueJobs } from '../services/job-due.ts';
import { collectChanges, type LiveBindings } from '../services/live.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { invalidateSchemaOnError, withSchemaCache } from '../adapters/schema-ready.ts';
import { repeatCards } from '../services/repeating-cards.ts';
import { ImagesBindingVerifier, type ImageVerifierBinding } from '../services/image-verifier-worker.ts';
import type { ExecutionContext } from 'hono';
import { createPool, getPool, queryDatabase } from '../adapters/postgres.ts';
import { createApp } from '../http/app.ts';
import { processPendingStorageDeletions, purgeExpiredTrash } from '../services/trash-purge.ts';
import { cleanupOrphanUploads } from '../adapters/images.ts';
import { cleanupExpiredImports } from '../services/import-retention.ts';
import { processOutboxLease } from '../adapters/notifications.ts';
import { mailerFromEnv, type MailEnv } from '../services/mailer.ts';
import { createDueReminders } from '../services/card-notifications.ts';
import { purgeEndedWindows } from '../adapters/rate-limit-postgres.ts';
import { purgeExpiredRecords } from '../services/record-retention.ts';
import { recordJobRuns } from '../services/job-health.ts';
import { purgeSettledOutbox } from '../services/outbox-retention.ts';
import { cleanupExpiredHostedOAuth } from '../services/hosted-oauth-cleanup.ts';
import { cleanupGithubRecords } from '../adapters/github.ts';
import { limitsFromEnv } from '../services/limits.ts';
import { R2StorageDriver, runWithStorageDriver, type R2BucketBinding } from '../adapters/storage.ts';

import { sendSummaries, summaryCap } from '../adapters/daily-summary.ts';

export { LiveHub } from './live-hub.ts';

export type WorkerBindings = MailEnv & LiveBindings & {
  CHANGE_CHECK?: string;
  DAILY_SUMMARY_CAP?: string;
  HYPERDRIVE: { connectionString: string };
  DATABASE_URL?: string;
  CURSOR_SECRET?: string;
  // Private R2 bucket for image bytes (no public access). Absent means image routes return 503 CONFIG_ERROR.
  IMAGES?: R2BucketBinding;
  IMAGE_VERIFIER?: ImageVerifierBinding;
};

export interface ScheduledJob {
  name: string;
  run: () => Promise<unknown>;
}

/**
 * Runs each scheduled job in turn. A job that throws does not stop the others. The first error is
 * rethrown at the end, so the run is still reported as failed. Only job names are logged.
 */
export async function runIsolated(jobs: ScheduledJob[], record?: (results: Array<{ name: string; ok: boolean }>) => Promise<void>): Promise<void> {
  const failures: Array<{ name: string; error: unknown }> = [];
  for (const job of jobs) {
    try {
      await job.run();
    } catch (error) {
      if (error instanceof Error) invalidateSchemaOnError(error);
      failures.push({ name: job.name, error });
    }
  }
  await record?.(jobs.map((job) => ({ name: job.name, ok: !failures.some((failure) => failure.name === job.name) })));
  if (failures.length > 0) {
    console.error(JSON.stringify({ event: 'scheduled_job_failed', jobs: failures.map((f) => f.name) }));
    throw failures[0]!.error;
  }
}

function imageStorage(env: WorkerBindings): R2StorageDriver | null {
  return env.IMAGES ? new R2StorageDriver(env.IMAGES) : null;
}

/** An HTTP deadline may finish before the handler releases its database work. */
export async function closePoolAfterWork(
  pool: { end: () => Promise<void> },
  work: readonly Promise<void>[],
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<void> {
  if (work.length === 0) {
    await pool.end();
    return;
  }
  // Rejected operations still settle and must not leak their request pool.
  const close = Promise.allSettled(work).then(() => pool.end());
  if (ctx) ctx.waitUntil(close);
  else await close;
}

const workerRequest = new AsyncLocalStorage<{
  pool: ReturnType<typeof createPool>;
  storage: ReturnType<typeof imageStorage>;
  imageVerifier: ImagesBindingVerifier | null;
  limits: ReturnType<typeof limitsFromEnv>;
  pending: Promise<void>[];
}>();

function retain(work: Promise<void>) {
  workerRequest.getStore()!.pending.push(work);
}

const app = createApp(() => queryDatabase(getPool()), {
  requestBindings: () => workerRequest.getStore()!,
  deadlineMs: 25_000,
  imageDeadlineMs: 10_000,
  rateLimitBindingsRequired: true,
  onImageWorkLifetime: retain,
  onMcpWorkLifetime: retain,
});

export default {
  // The ExecutionContext is passed to Hono so routes can call waitUntil (the immediate invitation send).
  async fetch(request: Request, env: WorkerBindings, ctx?: ExecutionContext): Promise<Response> {
    // Pages passes the public URL unchanged through its service binding.
    // Require HTTPS before touching bindings or passing credentials to the app.
    if (new URL(request.url).protocol !== 'https:') {
      return Response.json(
        { error: { code: 'HTTPS_REQUIRED', message: 'Use HTTPS to access Flowboard.' } },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // A request-scoped pool owns at most one pg connection; never shared across
    // Worker requests. Real Hyperdrive pooling is a later hosted verification.
    const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
    if (!connectionString) {
      const requestId = crypto.randomUUID();
      console.error(JSON.stringify({ level: 'error', event: 'request_failed', requestId, status: 500, code: 'CONFIG_ERROR' }));
      return new Response(
        JSON.stringify({
          error: {
            code: 'CONFIG_ERROR',
            message: 'Missing HYPERDRIVE or DATABASE_URL binding in Worker environment.',
            requestId,
          },
        }),
        { status: 500, headers: { 'Content-Type': 'application/json', 'x-request-id': requestId } },
      );
    }

    const pool = createPool(connectionString, 1);
    const pending: Promise<void>[] = [];
    const state = {
      pool,
      storage: imageStorage(env),
      imageVerifier: env.IMAGE_VERIFIER ? new ImagesBindingVerifier(env.IMAGE_VERIFIER) : null,
      limits: limitsFromEnv(env as unknown as Record<string, unknown>),
      pending,
    };
    try {
      return await withSchemaCache(env, () => workerRequest.run(state, () =>
        collectChanges(env, request, async () => app.fetch(request, env, ctx), ctx, pending)));
    } finally {
      await closePoolAfterWork(pool, pending, ctx);
    }
  },

  async scheduled(_event: unknown, env: WorkerBindings, ctx?: ExecutionContext): Promise<void> {
    const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
    if (!connectionString) return;
    const pool = createPool(connectionString, 1);
    const storage = imageStorage(env);
    try {
      const due = await dueJobs(pool, mailerFromEnv(env) !== null);
      await withSchemaCache(env, () => runIsolated([
        { name: 'trash-purge', run: () => runWithStorageDriver(storage, () => purgeExpiredTrash(pool)) },
        { name: 'import-retention', run: () => cleanupExpiredImports(pool) },
        { name: 'orphan-uploads', run: () => runWithStorageDriver(storage, () => cleanupOrphanUploads(pool)) },
        { name: 'pending-storage', run: () => runWithStorageDriver(storage, () => processPendingStorageDeletions(pool)) },
        // Invitation mail is sent only when the mail configuration is complete (see mailerFromEnv).
        { name: 'outbox', run: () => processOutboxLease(pool, { mailer: mailerFromEnv(env) }) },
        // One reminder the day before and one on the day, in the workspace's morning.
        { name: 'repeating-cards', run: () => repeatCards(pool) },
        { name: 'due-reminders', run: () => createDueReminders(pool) },
        { name: 'daily-summary', run: () => sendSummaries(pool, mailerFromEnv(env), summaryCap(env.DAILY_SUMMARY_CAP)) },
        // Settled outbox rows past the 30-day retention window (B-14, FB-AUD-11).
        { name: 'outbox-retention', run: () => purgeSettledOutbox(pool) },
        { name: 'hosted-oauth-retention', run: () => cleanupExpiredHostedOAuth(pool) },
        // Replay receipts and records nobody can see any more. Does nothing before migration 0033.
        { name: 'github-retention', run: () => cleanupGithubRecords(pool) },
        { name: 'rate-windows', run: () => purgeEndedWindows(pool) },
        { name: 'expired-records', run: () => purgeExpiredRecords(pool) },
      ].filter(job => !due || due.has(job.name)).map(job => ({ ...job, run: () => collectChanges<unknown>(env, undefined, job.run, ctx) })), (results) => recordJobRuns(pool, results, due !== null)));
    } finally {
      await pool.end();
    }
  },
};
