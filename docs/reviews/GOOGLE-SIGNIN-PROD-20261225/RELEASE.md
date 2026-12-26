# Google sign-in security and filtered-drag release

Status: **prepared, not deployed.** Production needs the owner's explicit go.


> **Corrected 2026-12-26: use the production order in [the overnight release record](../OVERNIGHT-20261226/RELEASE.md), migrations, then Worker, then Pages.** The Pages-first order below is wrong for the combined release. Production Pages at `d618eff` already uses the private service binding, so it does not have to go first.

## What ships

Two owner-requested changes sit on top of the merge and have **not** been on UAT yet:

- **Automatic linking.** An existing account is linked to its Google identity at its next Google sign-in. Existing sessions and access are kept.
- **Dragging while filtered (CRD-09).** Cards can be dragged when a person or any other filter is selected.

Branch `fix/google-signin-prod` first merges `uat` (`2e82c6b`) into `main` (`d618eff`), commit `ae7de7c`. Outside `docs/`, that merge is identical to `uat` except for three lines in `apps/api/wrangler.jsonc`, which keep the production Supabase Hyperdrive id and both placement settings from `main`. `uat` still carried the retired Neon id in its production section. The merge also ends the split between the two branches.

| Audit finding (2026-11-15) | Production today | After this release |
|---|---|---|
| FB-QA-01 High: accounts matched by email only | Open | Closed for new accounts, and for each existing account from its next Google sign-in |
| FB-QA-02 Medium: card read during access removal | Already fixed | No change |
| FB-QA-03 Medium: API reachable over plain HTTP | Open, HTTP 200 seen 2026-12-25 | Closed. The public `workers.dev` address is switched off |
| FB-QA-04 Low: no HSTS header | Open | Closed |

## The remaining risk

An existing account is open until its owner next signs in with Google. Sessions last seven days, so active users are linked within a week. Accounts nobody uses stay open; remove access for people who have left.

If someone else already controls a user's address and signs in first, they get the account and the real user is refused. Recovery steps are in `docs/GOOGLE_ACCOUNT_RECOVERY.md`.

## Before the release

1. Test both changes on UAT, then the owner approves the production release.
2. Independent backend review of the linking change, as `BACKEND_REVIEW_GATE.md` requires. Not done yet.
3. Check production for addresses that belong to more than one account. Those users would be refused: `SELECT count(*) FROM (SELECT 1 FROM users GROUP BY LOWER(BTRIM(email)) HAVING count(*) > 1) d;` must return 0.
4. Confirm nothing calls `https://flowboard-api.web-app-cloud.workers.dev` directly. The repository has no such caller. Local Claude setups and uptime monitors must use `https://flowboard-app.pages.dev`.
5. Back up the production Supabase database and check that the backup can be read. `docs/PROD_BACKUP_AND_ROLLBACK.md` still describes Neon, and no Supabase backup has been recorded.
6. Have the migration role's connection string available to the person running step 2 below. Never paste it in chat. The Worker's `flowboard_prod_runtime` role is not the migration role.
7. Pass CI on the exact commit.

## Release order

1. **Pages first**, from a clean checkout of the exact commit: build with `NEXT_EXPORT=true`, stage with `scripts/stage-pages-functions.mjs`, deploy to `flowboard-app`. Check `/health/live` and `/health/ready` return 200 on the Pages host.
2. **Migrations** `0030` and `0031`, with `npm run -s db:migrate` in `apps/api`. Production already has `0032`; the runner applies the two missing ones and skips the rest. Read the ledger before and after. Expect exactly two new rows.
3. **Worker**: `npx wrangler deploy` in `apps/api`, no `--env`. In the dry run, check that Hyperdrive is `cdd44d9d8a2344d0b2f288371612e02e` before uploading.
4. **Check**:
   - sign-in redirects to Google with `code_challenge_method=S256`
   - signed-out `/api/v1/session` returns 401
   - `/signin` sends `Strict-Transport-Security`
   - the `workers.dev` address no longer serves Flowboard
   - one real sign-in by an existing user, whose Settings → Account then shows Google sign-in confirmed
   - one Claude board listing, and one card dragged with a person selected
5. Watch errors, slow requests and scheduled runs for 15 minutes.

## Rollback

Live before this release: Worker version `7c5106e3-3a48-4b24-89d1-75b8de5d49af`, Pages deployment `31c0a9b2-4925-435a-aa99-9708d0f9f0a5`, both `d618eff`.

Both migrations only add things, and the previous Worker's sign-in statement was checked against the new schema, so leave them in place. Rolling the Worker back **reopens FB-QA-01, including for linked accounts**. Prefer a forward fix. If sign-in itself is unsafe, stop Google sign-in instead of rolling back.

## Local checks, 2026-12-25

| Check | Result |
|---|---|
| Type checks, OpenAPI and embedded-migration checks, dependency gate | Pass |
| Contracts / web / MCP tests | 140 / 363 / 22 pass |
| API tests, three parallel groups on separate PostgreSQL 17.11 databases | 1,985 of 1,986 pass |
| MCP integration in the real Worker runtime | Pass |
| Browser suite, including dragging with a person selected on one board and on merged boards | Pass. The same drag test times out on the previous code |
| Hosted MCP browser suite | Pass, 26 of 26 cases |
| Worker production dry run | Pass, Supabase Hyperdrive id |
| Upgrade rehearsal: `0032` present, then `0030` and `0031` | Pass, second run applies nothing |

The one API failure is `acc04-workspaces.test.ts`, which writes to the database before its own setup runs. It fails whenever it is the first file on an empty database. With another file first, as in CI, it passes.

Not checked: real Google sign-in, the hosted Supabase databases, and CI on this commit. The linking and drag changes have had no independent review.

## UAT deployment, 2026-12-25

Commit `cd67e0f`, [CI passed every step](https://github.com/lezter11/flowboard/actions/runs/51816774808).

| | Live now | Previous (rollback) |
|---|---|---|
| Worker `flowboard-api-uat` | `0195a956-6747-467b-93b8-06f86bfdc173` | `0dabd4f0-8662-4e56-ba6c-0304e7d3d6a9` |
| Pages `flowboard-app-uat` | `45d9f809-17fb-4c2c-935a-c9c3c2b99149` | `a98ab466-2962-4fd2-8939-36e22e362a38` |

No migration was needed. The first Worker upload was refused with a Cloudflare authentication error while reading the R2 bucket; nothing was uploaded, and one retry succeeded. Signed-out checks passed: health, 401 and redirect behaviour, HSTS, PKCE on Google sign-in, and live files matching the build. Thirteen captured requests had no exceptions.

Not verified: real Google sign-in, a signed-in drag, and a scheduled run on this version.
