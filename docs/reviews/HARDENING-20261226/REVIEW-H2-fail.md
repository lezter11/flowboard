# Review H2: hardening (A) and guided walkthrough (B)

**A: FAIL, 8.400. B: PASS, 9.000.** Six of the eight H1 findings are closed for their original cases, and two partly (H1-7, H1-8). A fails because three defects break mandatory statements 6 and 7: two in account removal and one in "Sign out everywhere". Each needs only a small fix.

- **Target:** `3b62c22fe351945336881d6d62c2a520ad8e8dfa` plus the test-only commit `8a593975048fc08d7f4c35709307696230ca5c34` (parent `3b62c22`, two API test files). Both worktrees were clean. Scope is `65cd979..8a59397` and the shared code it reaches.
- **Changed-file hash:** SHA-256 of the changed files' hash list at `8a59397` is `6523b8f31266ff9f1f792b82579c96903ccdbfed2088cf87aad738153ea473b2`. It covers changed files only, not a full scope manifest.
- **Reviewer:** Claude Opus 5.6, fresh context, wrote none of this code. Probes ran in a scratch copy, with only the test database names changed.

## New findings

### H2-1 (blocker, A7): removing an account can leave the person's email in the database
- **Where:** `scripts/lib/account-removal.mjs`, `removeAccount`: it never touches `card_import_rows.assignee_emails`.
- **Example:** an Owner uploads an Excel file that assigns a card to Mei. Mei's account is then removed. Mei's address is still in the import rows.
- **Proof:** a real removal on PostgreSQL left `card_import_rows.assignee_emails = {retention-member@flowboard.example}`.
- **How long:** normally 30 minutes after the preview expires or the import is confirmed, then until the next clean-up job. It lasts longer if that job is stopped. The operator is told only about names in comments and old backups.
- **Why the test missed it:** `apps/api/test/account-removal.test.ts` searches "every text and JSON column" but skips array columns.
- **Fix:** redact the address in those rows in the same transaction. A preview changed this way must be re-checked or expired. Add `ARRAY` to the test's column types and add an import row.

### H2-2 (blocker, A7): a new project can still end up owned by "Deleted person"
- **Where:** `removeAccount`, together with `POST /api/v1/projects` and `POST /api/v1/workspaces/:id/projects` in `apps/api/src/http/routes/projects.ts`.
- **Cause:** H1-7 closed one order only. If the removal gets the lock first, a request that has already passed sign-in waits for the lock and then creates the project. It does not check again that the session or account still exists.
- **Proof:** I held the removal just before COMMIT and sent a create request. The answer was 201, and "Orphan" belonged to "Deleted person". Nobody can open that project. No existing work was lost.
- **Fix:** after `lockUserQuota`, confirm in the same transaction that the session or account is still live, and answer 401 if not. Test both orders.

### H2-3 (blocker, A6): "Sign out everywhere" still says "You are still signed in" when it does not know
- **Where:** `apps/web/src/app/settings/page.tsx:42`. Any answer with a status counts as proof that the person is still signed in.
- **Proof, built site in Chrome, sessions really deleted before the answer:**

| Answer | What the page said |
|---|---|
| 504 | "You are still signed in. We don't know if it saved." |
| 401 | "You are still signed in. Sign in again to keep working." |
| 500 | "You are still signed in. Nothing was changed." |

- **Example:** the database is slow, the Worker answers 504 at 25 seconds, and the delete then finishes.
- **Fix:** say "still signed in" only for refusals that happen before the delete (403, 429). For 401, go to sign-in. For 5xx, use the existing "We could not confirm this" text. `scripts/e2e/everyday.mjs` currently expects the wrong sentence after a 500.

### H2-4 (low, A6): hidden details later in a JPEG are not seen
- **Where:** `apps/web/src/lib/image-prepare.ts`, `hasHiddenDetails` stops at the first scan marker.
- **Proof:** hand-made small JPEGs with a comment between scans, or with a second embedded picture that has EXIF, were passed for upload unchanged. Normal camera files put these details first and are caught.
- **Fix:** also re-encode when there is a comment or APP block after the first scan, or any data after the end marker. "Ever" in the statement is not strictly true until then.

### H2-5 (low, A8): a false alarm is possible just after release
- **Where:** `/health/jobs` with an empty `job_runs` table. It answers "late" until the first job run, up to 5 minutes. The uptime check tries for about a minute.
- **Note:** this is after the release is live, so it does not break statement 8. Run the check by hand after the first job, or answer "unknown" while the table is empty and new.

### H2-6 (low, A1, by reading): one slow or failed app-connector call can write two lines
- The connector's inner request goes through the whole app again with its own reference. Pass the outer reference inside, or accept and document it.

## Earlier findings

| Finding | Status | Evidence |
|---|---|---|
| H1-1 page fade loses tour steps | **Closed** | 19 full walks on the built site, each API call delayed 0.5 and 1.6 s: always 4 or 5 steps, correct receipt |
| H1-2 photos sent with details | **Closed for all four cases** | JPEG, PNG, WebP and animated WebP with real EXIF in Chrome: none left in the bytes sent, animation kept both frames. See H2-4 |
| H1-3 5xx not logged | **Closed** | Logged once with the same reference, including a missing binding |
| H1-4 slow time not counted | **Closed** | Timer now starts before the limit checks; test passes |
| H1-5 downloads never end | **Closed** | 2 minutes for downloads and Excel uploads, 60 s without progress for pictures; tests pass |
| H1-6 certificate not checked | **Closed** | Fake server with a false certificate, and one without encryption: neither the Node client nor `pg_dump` sent the password. The old setting did send it |
| H1-7 removal race | **Half closed** | See H2-2. The waiting invitation email is now cleaned |
| H1-8 low items | **Mostly closed** | Inbox dash and push-only checks are done. Sign-out wording is fixed for timeouts only (H2-3). Uptime ignores 302 and 404 before release; see H2-5 |

The Excel import change is sound: names replace ids, a person who left is "Former project member", and both template copies match the recorded hash. If the people list cannot load, the preview shows "…", never an id.

## Tests

| Check | Result |
|---|---|
| Builder: API suite on `3b62c22` | **2,097 pass, 2 fail** (439, 477 and 1,181 of 1,183) |
| Builder: browser suite | passed, 35 results (33 pass, 2 observed) |
| Builder: tour on the built site | ALL OK, 22 of 22 |
| Mine: failure log, job health, everyday hardening, account removal | 15 of 15 |
| Mine: rate-limit tests from `8a59397` | 17 of 17 |
| Mine: web tests | 475 of 475 |
| Mine: both typechecks | pass |
| Mine: tour with several projects, 1440 and 390 px | No offer until a board is open; replay says "Open a board first"; then 4 steps |

**The two failures:** the tests were out of date and the new behaviour is right. Statement 1 requires the extra log line and the reference. `8a59397` makes both checks stricter. I ran the first one. The second needs a database name I was not allowed to use, so I called the Worker directly without a binding: 500, with the same reference in the header and body. The full suite has not been rerun on `8a59397`.

## Scores

| Category (weight, minimum) | A | Why | B | Why |
|---|---:|---|---:|---|
| Security (30, 9.0) | 9.1 | Email kept after removal | 9.4 | Identity only from the session |
| Functional (25, 8.5) | **8.0** | H2-1 to H2-4 | 9.0 | All steps held under delays; steps are still looked up once |
| Data and concurrency (15, 8.5) | **8.0** | H2-2 | 9.0 | First receipt kept, work unchanged |
| Tests (15, 8.5) | **8.0** | Array columns skipped, one race order, wrong sentence expected | 8.8 | Built-site test now checks count and first title |
| Maintainability (10, 7.5) | 8.4 | Small, clear modules | 8.2 | Many interacting states |
| Operations (5, 7.0) | 8.6 | Good logs, H2-5 and H2-6 | 8.8 | Bounded page changes and search |

- **A:** 2.73 + 2.00 + 1.20 + 1.20 + 0.84 + 0.43 = **8.400. FAIL** (total, three minimums, and blockers H2-1, H2-2 and H2-3).
- **B:** 2.82 + 2.25 + 1.35 + 1.32 + 0.82 + 0.44 = **9.000. PASS** for the tour only. The two failing API tests do not touch it. This does not approve releasing the commit, because A ships with it.

## Not checked
- A full backup and restore on this commit. Only the certificate settings changed since H1, which tested one.
- Whether real Supabase servers chain to the two bundled certificates, or whether those are Supabase's genuine ones. Try `backup-database.mjs` on UAT first.
- `deploy.mjs` and `remove-account.mjs` from start to finish, and `--images`.
- Statements 2 to 5 beyond the focused tests and reading. I did not repeat H1's origin and access-token probes; that code has not changed since.
- A real stalled Google call and the crash screens in a browser.
- Safari, Firefox, screen readers and real phones.
- Dependency advisories, anything hosted, and the JSON review record the gate requires.

## Next
1. Fix H2-1, H2-2 and H2-3, each with a test that fails on today's code.
2. Rerun the full API and browser suites on that commit, then get a fresh review of A.
3. This was the second failed round for A. The gate stops automatic retries after three.

**Clean-up:** database `review_h2` is dropped and none of my processes are running. The scratch copy remains in `/private/tmp/claude-501/s/888151190513/scratchpad/review-h2`.
