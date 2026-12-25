# Google sign-in security release for production

Status: **prepared, not deployed.** Production needs the owner's explicit go.

## What ships

Branch `fix/google-signin-prod` merges `uat` (`2e82c6b`) into `main` (`d618eff`). Outside `docs/`, the result is identical to `uat` except for three lines in `apps/api/wrangler.jsonc`, which keep the production Supabase Hyperdrive id and both placement settings from `main`. `uat` still carried the retired Neon id in its production section. The merge also ends the split between the two branches.

| Audit finding (2026-11-15) | Production today | After this release |
|---|---|---|
| FB-QA-01 High: accounts matched by email only | Open | Closed for new and confirmed accounts. **Still open for each existing account until it is confirmed.** |
| FB-QA-02 Medium: card read during access removal | Already fixed | No change |
| FB-QA-03 Medium: API reachable over plain HTTP | Open, HTTP 200 seen 2026-12-25 | Closed. The public `workers.dev` address is switched off |
| FB-QA-04 Low: no HSTS header | Open | Closed |

## The remaining risk, and the seven-day window

Rehearsed on disposable PostgreSQL:

- An unconfirmed account still accepts any Google identity that presents its email address.
- A confirmed account refuses every other Google identity with that address.
- Only a session created **before** the release can confirm. Sessions last a fixed seven days. An existing user who signs out or expires first gets an email-only session, keeps working, and can never confirm without operator help.

So every existing user should sign out and in shortly before the release, then use **Settings → Account → Confirm Google sign-in** within seven days.

Confirming revokes API tokens and Claude connections made from email-only sessions. Those made before the release are kept.

## Before the release

1. Owner approves the release and the sign-in policy.
2. Confirm nothing calls `https://flowboard-api.web-app-cloud.workers.dev` directly. The repository has no such caller. Local Claude setups and uptime monitors must use `https://flowboard-app.pages.dev`.
3. Back up the production Supabase database and check that the backup can be read. `docs/PROD_BACKUP_AND_ROLLBACK.md` still describes Neon, and no Supabase backup has been recorded.
4. Have the migration role's connection string available to the person running step 2 below. Never paste it in chat. The Worker's `flowboard_prod_runtime` role is not the migration role.
5. Pass CI on the exact commit.

## Release order

1. **Pages first**, from a clean checkout of the exact commit: build with `NEXT_EXPORT=true`, stage with `scripts/stage-pages-functions.mjs`, deploy to `flowboard-app`. Check `/health/live` and `/health/ready` return 200 on the Pages host.
2. **Migrations** `0030` and `0031`, with `npm run -s db:migrate` in `apps/api`. Production already has `0032`; the runner applies the two missing ones and skips the rest. Read the ledger before and after. Expect exactly two new rows.
3. **Worker**: `npx wrangler deploy` in `apps/api`, no `--env`. In the dry run, check that Hyperdrive is `cdd44d9d8a2344d0b2f288371612e02e` before uploading.
4. **Check**:
   - sign-in redirects to Google with `code_challenge_method=S256`
   - signed-out `/api/v1/session` returns 401
   - `/signin` sends `Strict-Transport-Security`
   - the `workers.dev` address no longer serves Flowboard
   - one real sign-in, one confirmation, and one Claude board listing
5. Watch errors, slow requests and scheduled runs for 15 minutes.
6. Announce the confirmation step to all users.

## Rollback

Live before this release: Worker version `7c5106e3-3a48-4b24-89d1-75b8de5d49af`, Pages deployment `31c0a9b2-4925-435a-aa99-9708d0f9f0a5`, both `d618eff`.

Both migrations only add things, and the previous Worker's sign-in statement was checked against the new schema, so leave them in place. Rolling the Worker back **reopens FB-QA-01, including for confirmed accounts**, and signs out email-only sessions. Prefer a forward fix. If sign-in itself is unsafe, stop Google sign-in instead of rolling back.

## Local checks, 2026-12-25

| Check | Result |
|---|---|
| Type checks, OpenAPI and embedded-migration checks, dependency gate | Pass |
| Contracts / web / MCP tests | 140 / 362 / 22 pass |
| API tests, three parallel groups on separate PostgreSQL 17.11 databases | 1,984 of 1,985 pass |
| MCP integration in the real Worker runtime | Pass |
| Browser suite, then hosted MCP browser suite | Pass, 26 of 26 hosted cases |
| Worker production dry run | Pass, Supabase Hyperdrive id |
| Upgrade rehearsal: `0032` present, then `0030` and `0031` | Pass, second run applies nothing |

The one API failure is `acc04-workspaces.test.ts`, which writes to the database before its own setup runs. It fails whenever it is the first file on an empty database. With another file first, as in CI, it passes.

Not checked: real Google sign-in, the hosted Supabase databases, and CI on this commit. This merge has had no new independent review; the shipped code matches the reviewed `uat` source.
