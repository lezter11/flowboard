# Rollout runbook: plans, backups and restore

Written 28 December 2026 for the first company rollout. Plan figures were read from the providers' pages that day and can change. Which plans this account is on has not been checked.

## Plans to check before inviting people

| Service | Free plan limit | What it means for Flowboard | Do this |
|---|---|---|---|
| Cloudflare Workers | 100,000 requests a day | Each open board tab makes a few requests every 15 seconds. About 100,000 requests is roughly 13 people with a tab open for 8 hours | Move to Workers Paid before the pilot |
| Supabase | No automatic backups, 500 MB database, pauses after a week without use | One bad day could lose work | Move to Pro (from 25 US dollars a month, daily backups kept 7 days) |
| Brevo (invitation email) | 300 emails a day | Inviting 500 people takes at least two days, or a paid plan | Invite team by team, or upgrade for the rollout week |

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Supabase pricing](https://supabase.com/pricing), [Brevo pricing](https://www.brevo.com/pricing/).

The request estimate is arithmetic (4 requests every 15 seconds for each visible tab), not a measurement. Run the load test in `scripts/load-local.mjs` for real numbers (if local PostgreSQL server binaries are unavailable, set `FLOWBOARD_LOAD_DATABASE_URL` to a `127.0.0.1` or `localhost` database ending in `_load_test`; the script runs inside a fresh schema and drops it afterwards).

## Migrations 0038 and 0039 and deploy order

1. Apply migrations `0038_account_suspension.sql` and `0039_card_search.sql` at a quiet time.
   - Both migrations run inside a transaction and set `lock_timeout = '5s'`, so they fail fast instead of queuing behind a long query.
   - **Card edits pause while `0039` runs:** building the two GIN trigram search indexes on `cards` inside a transaction blocks writes to `cards` until commit.
   - Before running `0039` on Supabase, confirm `pg_trgm` is already installed if the migration role cannot run `CREATE EXTENSION`.
2. **Deploy the new API before using `remove-account.mjs --suspend`.** The old API ignores `users.suspended_at`, so running `--suspend` before the new API is live would still let a suspended person sign back in via Google.

## Backups

See [PROD_BACKUP_AND_ROLLBACK.md](PROD_BACKUP_AND_ROLLBACK.md) for the commands.

Before the pilot:

1. Turn on daily backups (Supabase Pro).
2. Take one manual backup with pictures and see **OK: restored**.
3. Write the date of that first proven restore here: ____

Supabase's daily backup does not include pictures stored in Cloudflare R2. Keep running the backup command with `--images`, weekly at least.

## When someone leaves the company

Use the removal script described in [PROD_BACKUP_AND_ROLLBACK.md](PROD_BACKUP_AND_ROLLBACK.md). Do it the same day. Because anyone with a Google account can currently sign up, a removed person can register again, but the new account can open nothing until someone gives it access.

## Watch during the pilot

- Refused requests (429) in the Worker logs, by route.
- Slow or failed database requests.
- Daily request count against the plan.
