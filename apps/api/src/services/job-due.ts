import type pg from 'pg';
import { unusedOAuthClientPredicate } from '../adapters/hosted-oauth.ts';
import { LONGEST_WINDOW_SECONDS } from './rate-limit.ts';
import { DUE_REMINDER_HOUR } from './card-notifications.ts';
import { HOSTED_OAUTH_IDENTITY_RETENTION_DAYS } from './hosted-oauth-cleanup.ts';
import { OUTBOX_RETENTION_DAYS } from './outbox-retention.ts';
import { GITHUB_RETENTION_DAYS } from '../adapters/github.ts';
import { summaryDue } from '../adapters/daily-summary.ts';

// Only fixed SQL fragments. Jobs still claim and recheck their own candidates.
// Include work earlier jobs can create in the same tick.
const githubCutoff = "now() - $3::int * interval '1 day'";
const checks = {
  'trash-purge': "SELECT FROM cards WHERE state='trashed' AND restore_until <= now()",
  'import-retention': `SELECT FROM card_imports WHERE content_cleaned_at IS NULL AND (
    (state IN ('uploaded','validating','ready','invalid') AND expires_at <= now())
    OR (state IN ('committed','failed','cancelled','expired') AND cleanup_after <= now()))`,
  'orphan-uploads': `SELECT FROM card_image_uploads WHERE NOT staging_cleaned
    AND (state IN ('expired','cancelled','failed') OR expires_at < now())`,
  'pending-storage': 'SELECT FROM pending_storage_deletions WHERE next_retry_at <= now() AND (lease_until IS NULL OR lease_until <= now())',
  outbox: "SELECT FROM outbox WHERE status IN ('pending','processing') AND next_retry_at <= now() AND (event_type <> 'invitation.created' OR $6::boolean)",
  'repeating-cards': `SELECT FROM cards WHERE repeat_rule IS NOT NULL AND state='active' AND duplicate_of_card_id IS NULL
    AND due_date <= (now() AT TIME ZONE (repeat_rule->>'zone'))::date`,
  'due-reminders': `SELECT FROM cards c JOIN workspaces w ON w.id=c.workspace_id
    JOIN columns col ON col.id=c.column_id AND col.category <> 'done'
    JOIN card_assignees ca ON ca.card_id=c.id
    WHERE c.state='active' AND c.duplicate_of_card_id IS NULL
      AND c.due_date BETWEEN (now() AT TIME ZONE w.timezone)::date AND (now() AT TIME ZONE w.timezone)::date+1
      AND extract(hour FROM now() AT TIME ZONE w.timezone) >= $1
      AND NOT EXISTS (SELECT FROM notifications WHERE id='ntf_due_' || md5(c.id || ':' || ca.user_id || ':' || c.due_date::text || ':'
        || (c.due_date - (now() AT TIME ZONE w.timezone)::date)::text))
    UNION ALL SELECT FROM notifications n WHERE n.type='due' AND NOT n.read AND EXISTS (
      SELECT FROM notifications newer WHERE newer.type='due' AND newer.card_id=n.card_id
        AND newer.user_id=n.user_id AND newer.created_at>n.created_at)`,
  'daily-summary': `SELECT FROM daily_summary WHERE $6::boolean AND ${summaryDue}
    UNION ALL SELECT FROM summary_budget WHERE $6::boolean AND day < (now() AT TIME ZONE 'UTC')::date-30`,
  'outbox-retention': `SELECT FROM outbox WHERE status IN ('delivered','failed')
    AND coalesce(settled_at,created_at) < now() - $2::int * interval '1 day'`,
  'hosted-oauth-retention': `SELECT FROM mcp_oauth_connections WHERE (revoked_at IS NOT NULL OR expires_at <= now())
    AND greatest(least(expires_at,coalesce(revoked_at,expires_at)),coalesce(last_used_at,created_at)) <= now()-$4::int*interval '1 day'
    UNION ALL SELECT FROM mcp_oauth_authorization_requests r WHERE expires_at <= now() OR (decided_at IS NOT NULL AND
      (state IS NOT NULL OR session_hash IS NOT NULL OR csrf_hash IS NOT NULL OR browser_binding_hash <> repeat('0',64)))
    UNION ALL SELECT FROM mcp_oauth_clients c WHERE c.expires_at <= now() AND ${unusedOAuthClientPredicate('c')}`,
  'github-retention': `SELECT FROM github_webhook_deliveries WHERE received_at < ${githubCutoff}
    UNION ALL SELECT FROM project_github_connections WHERE status='disconnected' AND disconnected_at < ${githubCutoff}
    UNION ALL SELECT FROM github_pull_requests pr WHERE pr.updated_at < ${githubCutoff}
      AND NOT EXISTS (SELECT FROM card_pull_requests cp WHERE cp.pull_request_id=pr.id)`,
  'rate-windows': 'SELECT FROM rate_limit_windows WHERE window_start + $5::bigint <= floor(extract(epoch FROM now()))::bigint',
  'expired-records': `SELECT FROM idempotency_receipts WHERE expires_at < now()-interval '1 day'
    UNION ALL SELECT FROM sessions WHERE expires_at < now()-interval '1 day'`,
};

const probe = `WITH candidates(name,due) AS (VALUES
  ${Object.values(checks).map((sql,i) => `(($7::text[])[${i+1}], EXISTS (${sql}))`).join(',\n')}
), planned AS (
  -- Decided before anything is recorded, so a job that runs because of another job is never noted as idle.
  SELECT name, due OR EXISTS (SELECT FROM candidates cause WHERE cause.due AND (
    (c.name='pending-storage' AND cause.name IN ('trash-purge','orphan-uploads'))
    OR (c.name='due-reminders' AND cause.name='repeating-cards'))) AS due FROM candidates c
), idle AS (
  INSERT INTO job_runs(name,succeeded_at)
  SELECT name,now() FROM planned WHERE NOT due
  ON CONFLICT(name) DO UPDATE SET succeeded_at=excluded.succeeded_at
), retired AS (DELETE FROM job_runs WHERE name <> ALL($7::text[]))
SELECT name FROM planned WHERE due`;

export async function dueJobs(pool: pg.Pool, mail: boolean) {
  const names = Object.keys(checks);
  try {
    const result = await pool.query<{ name: string }>(probe, [DUE_REMINDER_HOUR, OUTBOX_RETENTION_DAYS,
      GITHUB_RETENTION_DAYS, HOSTED_OAUTH_IDENTITY_RETENTION_DAYS, LONGEST_WINDOW_SECONDS, mail, names]);
    return new Set(result.rows.map(row => row.name));
  } catch (error) {
    // Missing migration or unavailable probe: preserve independent execution and failure reporting.
    // An older schema is expected during an upgrade. Anything else costs statements every run, so say so.
    const code = (error as { code?: string }).code;
    if (code !== '42P01' && code !== '42703') {
      console.error(JSON.stringify({ level: 'error', event: 'job_check_failed', errorClass: error instanceof Error ? error.name : typeof error, code }));
    }
    return null;
  }
}
