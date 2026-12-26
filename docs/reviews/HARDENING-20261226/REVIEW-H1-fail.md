# Review H1: hardening (A) and guided walkthrough (B) at `c0bbbfe`

**A: FAIL, 8.410. B: FAIL, 8.490.** One small CSS rule causes the tour failure. A fails mainly because some photos are still uploaded with their hidden details.

- **Target:** `c0bbbfe51389aba12d4dd27df022e9368a5fc085`, worktree clean before and after. Scope `65cd979..c0bbbfe` plus shared code. SHA-256 of the changed-file hash list: `9eee1f20d108161baf5f212b9269a69e88061723d3aade4840816b017eb374cb` (changed files only, not a full scope manifest).
- **Reviewer:** Claude Opus 5.6, fresh context, wrote none of this code. Probes ran in a scratch copy of the commit with only the test database names changed.

## Findings

### H1-1 (blocker, B; regression made by A): the page fade makes the tour lose steps
- **Where:** `apps/web/src/styles/loading.css`, `:where(.page > *) { animation: page-in 140ms }` (added in `43bb5ac`), together with `apps/web/src/components/shell/guide.tsx` `visible()` and `prepare()`.
- **Cause:** a new board starts at opacity 0. The tour looks for its steps at that moment, and `visible()` rejects opacity 0. Only Search and Inbox, which sit outside the page, are left. It never looks again.
- **Example:** an existing Member on Projects presses Start. They should get 4 steps (Calendar, Checklists and links, Search, Inbox). They get "1 of 2 Search everywhere". Finishing saves `plan-and-link: completed`, so the full tour is not offered again.
- **Proof, static export of this commit, 7 starts per run with board calls 0 to 1,500 ms slower:**

| Variant | Starts that lost steps |
|---|---|
| As shipped | 3 of 7, 6 of 7, 4 of 7 (three runs) |
| Reduced Motion on (fade off) | 0 of 7 |
| Only the fade rule neutralised | 0 of the 5 starts I kept output for |

- **Why the tests missed it:** `scripts/e2e/tour-export.mjs` accepts any text starting "1 of". My own run of it printed "1 of 2 Search everywhere" and still said ALL OK.
- **Fix:** remove the fade, or start it above opacity 0, or have `prepare()` wait until the page animation ends. Make `tour-export.mjs` check the expected step count and first title, with several delays.

### H1-2 (blocker, A6): some photos are still uploaded with their hidden details
- **Where:** `apps/web/src/lib/image-prepare.ts`, `prepareImage`: the animated WebP return, the `if (!result) return await keep(...)` line, and the final `catch`.
- **Example:** an animated WebP with EXIF is always sent unchanged. A JPEG with EXIF is also sent unchanged when the browser cannot decode or re-encode it (for example, low memory). The note only says "could not optimise; uploading the original".
- **Proof:** 4 of 4 cases (animated WebP, encoder returns nothing, encoder throws, decode throws) returned a file that still had EXIF.
- **Fix:** when `hasHiddenDetails` is true, never call `keep`. Strip the metadata blocks from the bytes (this also works for animated WebP), or refuse with a clear message. Add these four tests.

### H1-3 (medium, A1): not every 5xx is logged with the reference shown
- **Where:** `apps/api/src/http/middleware/rate-limit.ts` (`windowRateLimitMiddleware` returns its 503 directly); `/health/ready` in `apps/api/src/http/app.ts`. By reading only: `routes/system.ts`, `routes/hosted-mcp.ts`, `routes/hosted-oauth.ts`, `middleware/hosted-oauth-body.ts`, and the missing-configuration 500 in `runtime/worker.ts`.
- **Example:** the limit counter fails while someone sends an invitation. They see a 503 with a reference. The log has `rate_limit_store_error` without that reference, so support cannot find it. `/health/ready` 503 writes nothing.
- **Fix:** log in one outer place for every response of 500 or more, or throw `HttpError` there and call `logRequestFailure` in the direct returns.

### H1-4 (medium, A1): slow time before the timer is not counted
- **Where:** `apps/api/src/http/app.ts`: `timingMiddleware` is mounted after token, origin and rate-limit checks. The hosted MCP path returns before it.
- **Example:** an invitation request took 2,606 ms and was logged as 1,304 ms. If only the sign-in or invitation limiter is slow, nothing is logged.
- **Fix:** mount the timer straight after the correlation middleware.

### H1-5 (medium, A6): picture and import-report downloads never time out
- **Where:** `apps/web/src/lib/api.ts`, `fetchImageBlob` and `getImportReport` use plain `fetch` with no signal (proved). The picture upload (`putBytes`) also has no limit; that may be intended for slow phones, but the statement does not say so.
- **Example:** a stalled picture shows "Loading…" for ever.
- **Fix:** use `timeLimited` in both. Give uploads a no-progress limit, or write down the exception.
- **Check too:** the 30 s limit now covers Excel uploads. A 5 MB file on a connection slower than about 1.4 Mbit/s will always fail.

### H1-6 (medium, A7): operator scripts do not check the server's certificate
- **Where:** `scripts/backup-database.mjs:58`, `scripts/lib/open-database.mjs:15` (`rejectUnauthorized: false`), and `PGSSLMODE=require`. `upgrade-database.mjs` already did this.
- **Example:** on a hostile network, someone posing as the database could ask for the password in plain form and receive the production admin password. By reading, not attacked.
- **Fix:** ship Supabase's public CA certificate and use `ca` plus `verify-full`.

### H1-7 (low to medium, A7): account removal can race with a new project
- **Where:** `scripts/lib/account-removal.mjs`, `removeAccount`: ownership is checked before the `FOR UPDATE` lock and not again. The comment says the person is locked first.
- **Proof:** a project created between the two steps ended up owned by "Deleted person". No data was deleted.
- **Fix:** lock the user row first, then run `accountSummary`. Confirm that project creation also takes that lock.
- **Also (low):** a pending invitation's `outbox.payload` still held the person's email and link right after removal. The test misses it because it inserts the invitation by SQL.

### H1-8 (low)
- **Inbox, A6:** the footer says "0 of 0 loaded" while loading (`apps/web/src/app/inbox/page.tsx:140`). This is an old line, but it contradicts "no false zero counts". Show a dash.
- **Sign out everywhere:** on a timeout the page says "You are still signed in", which may be untrue. It never claims success. Say "We could not confirm".
- **`scripts/deploy.mjs`:** pull-request runs also count for a commit, but they test the merged result. Add `--event push`.
- **Uptime:** the `/health/jobs` check will fail if the workflow reaches `main` before the new Worker and website are live, and for up to 5 minutes after migration 0035.

## Review 8 findings on the tour

| Finding | Result |
|---|---|
| T8-B1, faulty browser test | **Fixed.** Waits for focus only in a dialog. The full browser suite passes. |
| T8-L1, several projects and none opened | **Fixed by reading** (`guide.tsx` waits, and the message is right). I did not run it. |
| T8-L2, export test gaps | **Partly fixed.** Fresh account, package script and CI step are there, but the check is too weak (H1-1). |

## What held up

| Statement | Evidence |
|---|---|
| 2. Limits | Real PostgreSQL counter: exactly 180 reads and 120 writes allowed, then 429. Fails open. Mail retry times pass. Google 8 s by reading only. |
| 3. Clean-up | A live session and one that expired 23 hours ago stayed; older ones went. |
| 4. Jobs | Tests pass before and after 0035. The answer names no job. Migration only adds a table. |
| 5. Sign out everywhere | Foreign, `null` and cross-site origins: 403. Real access token, with or without the cookie: 403, session kept. Only that person's sessions end. |
| 6. Web | Activity filters fit and work at 320 and 390 px. Escape closes a card 5 of 5 with Reduced Motion on and off. Board access rolled back on refusal, then 4 quick changes all returned 200. No false zeros or empty messages on Projects, My tasks, Activity, People or Trash. |
| 7. Backup | A real dump and restore of 39 tables while another program kept writing: all counts matched, files private (0600), password not in the output or files, container removed. A wrong environment, a second copy of the tables and a pasted connection string were refused. It compares row counts, not contents. |
| 8. Uptime | No secrets, `permissions: {}`, prints only status codes. |

## Tests

| Check | Result |
|---|---|
| Builder: API suite on `43bb5ac` | 439 + 476 + 1,183 = 2,098 pass, 0 fail. No API, package or database change since. |
| Builder: browser suite rerun | `passed`, 35 results (33 pass, 2 observed). The first start was a set-up error, as you said. |
| Builder: tour-export rerun | ALL OK, but `apps/web/out` was built at 17:58, before this commit. I rebuilt it for my runs. |
| Mine: web tests | 472 of 472 |
| Mine: typecheck, static build, OpenAPI check | pass |
| Mine: failure-log 4, job-health 2, everyday-hardening 7, account-removal 1, guides 2, invitation email 17, Google identity 8, image worker 1 | all pass |
| Mine: cookie matrix | **Not completed.** See below. The builder's run passes it. |

**Test server note:** the PostgreSQL container on 55612 is capped at 384 MB with its data in memory. During my runs it was killed for lack of memory at least four times and recovered. That is the environment, not the product. Anything else using it between about 18:21 and 18:24 may have seen dropped connections.

## Scores

| Category (weight, minimum) | A | Why | B | Why |
|---|---:|---|---:|---|
| Security (30, 9.0) | 9.1 | Certificate not checked | 9.4 | Identity only from the session |
| Functional (25, 8.5) | **7.8** | H1-2 to H1-5 | **7.8** | Steps lost, then saved as completed |
| Data and concurrency (15, 8.5) | 8.6 | Removal race | 9.0 | A shortened tour is stored as completed |
| Tests (15, 8.5) | **8.0** | EXIF fallbacks, direct 5xx and slow limiter untested | **7.5** | Export test passes on the fault |
| Maintainability (10, 7.5) | 8.4 | Small, clear modules | 8.2 | Many interacting states |
| Operations (5, 7.0) | 8.0 | Log gaps | 8.5 | Bounded page changes |

- **A:** 2.73 + 1.95 + 1.29 + 1.20 + 0.84 + 0.40 = **8.410. FAIL** (total, two minimums, blocker H1-2; H1-3, H1-4 and H1-5 also contradict acceptance statements).
- **B:** 2.82 + 1.95 + 1.35 + 1.125 + 0.82 + 0.425 = **8.490. FAIL** (total, two minimums, blocker H1-1).

## Not checked
- `deploy.mjs` beyond its argument checks and code, `--images`, and `remove-account.mjs` from start to finish (its library was tested; the wrong environment check was read).
- A real stalled Google call, the crash screens in a browser, and inbox or role changes beyond the shipped browser flow.
- Safari, Firefox, screen readers, real phones, and photos with real EXIF in a real browser.
- Every tour step by hand. I relied on the shipped flow and Review 8.
- Dependency advisories, and anything hosted.
- The JSON review record the gate requires. I did not create it.

## Next
1. Fix H1-1 and H1-2 first, with tests that fail on today's code.
2. Fix H1-3, H1-4, H1-5 and the Inbox count, or have the owner change those statements explicitly.
3. Rebuild the export, rerun both browser scripts on the new commit, then get a fresh review.

**Clean-up:** my databases and the temporary role `flowboard_prod_runtime` on 55612 are removed, and none of my processes are running. Scratch copy and probes remain in `/private/tmp/claude-501/s/888151190513/scratchpad/review-h1`.
