# Production backup and rollback

Updated 26 December 2026 for Supabase. The earlier version described Neon, which Flowboard no longer uses. Scope: production. UAT may skip it.

## The promise and the one real risk

Rolling back the **software** never touches the **data**. The code (Cloudflare Worker and Pages) and the data (Supabase PostgreSQL and R2) live apart.

The one real risk is the **database structure**. If an upgrade breaks the old code, rolling the code back is not enough. So:

1. **Only add.** A release may add tables, optional columns and indexes. Removing, renaming or reshaping waits until two releases after the code stopped using it, and ships alone with its own backup and review.
2. **Roll the code back first.** It takes about a minute and loses nothing.
3. **Never restore the database to undo a bad release.** That throws away everything people did since the backup. Restore only after real data loss.
4. **Repair beats restore.** If the structure is fine and some rows are wrong, fix those rows with a reviewed script.

## Taking a backup

```bash
node scripts/backup-database.mjs production db.PROJECT.supabase.co --images
```

It asks for the database password (hidden), only reads, and saves one file in `~/Flowboard-backups`. It then restores the file into a throwaway database in Docker and compares every table. `--images` also copies the pictures with your existing Cloudflare login; pictures already copied are skipped.

- **OK: restored into a test database** means the backup is proven. Anything else means it is not.
- The file holds real customer data and is **not encrypted**. It is readable only by your account on this Mac. Keep FileVault on, and do not put it in chat, email or the repository.
- It covers Flowboard's own tables, which include everyone's accounts and roles. It does not cover Supabase settings, database logins and their rights, or Cloudflare settings and secrets.

**Automatic daily backups are not set up by this command.** They need a decision: see "Still open".

## Restoring after real data loss

1. Stop and write down what is wrong and since when. Take a fresh backup of the damaged database first.
2. Restore the good file into a **new, separate** database, never over production. From upgrade 0039 on, first run `CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION pg_trgm SCHEMA extensions;` there (the backup's `.json` file names the schema under `searchExtensionSchema`), because the file does not contain extensions.
3. Copy back only the missing rows with a reviewed script, or, if everything is lost, point Hyperdrive at the new database.
4. Set the app login's rights again: run `node scripts/upgrade-database.mjs production ...` and check both OK lines.
5. Pictures: a restored card can name a picture that was already deleted from R2. Put it back from `images-production`.

## Every production release

1. All checks passed on the exact commit; the independent review passed; nothing in the upgrades removes or renames.
2. Write down the current Worker version and Pages deployment (they are listed in the latest `docs/reviews/*/RELEASE.md`).
3. Take a backup and see **OK: restored**.
4. Run the database upgrades and check both OK lines.
5. Run `node scripts/deploy.mjs production`. It refuses unless GitHub's checks passed on exactly this commit, deploys the API and then the website, and prints how to go back. `--check` only looks.
6. Check sign-in, health and one board. Watch the logs for `request_failed` for 15 minutes.

## Undoing a release

1. **Pages first:** Cloudflare > Workers & Pages > `flowboard-app` > Deployments > the previous one > Rollback.
2. If anyone approved Claude changes since upgrade 0040, first run the four `UPDATE` statements in the header of `database/migrations/0040_mcp_card_changes.sql`. The version before it cannot read that permission. Those people reconnect Claude later.
3. **Then the Worker:** `npx wrangler rollback VERSION_ID` in `apps/api`.
4. Leave the database as it is. The added tables do no harm.
5. Write down what happened in the release record.

Exception: rolling back past the Google account binding release (upgrades 0030 and 0031) reopens an account-matching weakness. Prefer a fix forward there.

## Still open

- **Automatic daily backups.** Either Supabase's own daily backups (depends on the plan; check the current price) or a scheduled job with a read-only login and an encrypted copy in a private bucket.
- **The first restore test on real production data.** Record its date here: ____

## Removing a person's account

Apply migration 0038 and deploy the updated API **before** using `--suspend` (the old API ignores `suspended_at` and would let a suspended user sign back in via Google). Run the existing script first in preview mode.

```sh
node scripts/remove-account.mjs production db.PROJECT.supabase.co --suspend --dry-run
```

Suspension keeps the person's name, email, Google identity and work history. It blocks sign-in, ends sessions, tokens and connected apps, removes memberships, board grants and assignments, and revokes outstanding invitations to this address (leaving already-delivered outbox receipts untouched). The preview lists active GitHub connections whose current secret this person set (`secret_set_by`); applying disconnects only those. Any active connection they created whose secret another manager later replaced is listed as a warning and left active. Have a manager create a new connection and replace the webhook in GitHub for disconnected ones (and consider reconnecting warned ones so webhook activity no longer names the removed creator).

Ownership covers a whole workspace. Check every listed project including archived ones. Sample projects do not block removal or suspension. Enter one different active account that manages all those projects. That person will see all their boards and own future projects in those workspaces. The script reads project allowances from `FB_LIMIT_OWNED_PROJECTS` and `FB_LIMIT_OWNED_PROJECTS_TOTAL` (default 3 active and 20 total across both accounts, excluding sample projects). If no eligible successor exists, arrange management access before proceeding.

Repeat with `--apply` instead of `--dry-run` and confirm the address. The script repeats the preview and checks it again inside the transaction. For permanent removal omit `--suspend` from both commands. This anonymizes the account and releases the email and Google identity for fresh registration. Check names in other people's comments and older backups separately.

Afterwards check an open browser, a fresh Google sign-in for a suspended user, personal tokens, Claude access and refresh, a restricted board and the old webhook. Confirm the replacement owner can manage the projects.
