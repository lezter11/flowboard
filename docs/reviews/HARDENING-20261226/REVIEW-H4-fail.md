# Review H4: hardening release

**FAIL, 8.670.** The total is above 8.5, but three acceptance statements (4, 7 and 8) are each broken in one specific case, and two category minimums are missed. I found no security hole, no data loss and no problem with the release order. All three fixes are small. H3-1 to H3-4 are closed for the cases H3 described.

- **Target:** `90bfb14e3f154e0ec733d5532c288fc1b7095aad`. HEAD matched and the worktree was clean before and after.
- **Scope:** `65cd979..90bfb14` and the shared code it reaches, with extra attention to `ab7c240..90bfb14`.
- **Changed-file hash:** `30c7a8b20f9a2daab4fa8ed7b466e2c5ba2a5d231291fa87262a132f0f33159a` (SHA-256 of the changed files' hash list, not a full scope manifest).
- **Reviewer:** Claude Opus 5.6, fresh context, wrote none of this code. Probes ran in scratch copies with synthetic data.

## New findings

### H4-1 (medium; gate blocker, statement 4): a job that has never worked is reported as healthy
- **Where:** `apps/api/src/services/job-health.ts:30`. `bool_and(succeeded_at > ...)` skips rows where `succeeded_at` is empty.
- **Example:** after the release, `outbox` or `github-retention` fails on every run, for instance because of a missing table right. The other jobs work. `/health/jobs` says `ok` for ever, so the uptime check never alarms.
- **Proof:** I used the real `runIsolated` and `recordJobRuns` with one job always failing, and simulated three hours passing. The answer was `200 {"status":"ok"}`. With one old success on the same job, it correctly answered 503.
- **Why it matters:** the time just after a release is when a job is most likely to be broken from its first run.
- **Why the test missed it:** `job-health.test.ts` always lets the job succeed once first.
- **Fix:** `bool_and(COALESCE(succeeded_at > NOW() - INTERVAL '1 hour', false))`. No migration is needed. Add a test for a job that never succeeds.

### H4-2 (low; gate blocker, statement 7): a removed person's name can stay in a waiting invitation email, which is then sent
- **Where:** `scripts/lib/account-removal.mjs:62-63` (added since H3) finds emails by `invited_by`. "Send again" puts the name of the person who resent it in the email (`apps/api/src/adapters/invitations.ts`, `resendInvitation`) but leaves `invited_by` as the original inviter.
- **Example:** the Owner invites a guest. Quillon, a Manager, presses "Send again" while email is down. Quillon's account is removed. The guest later gets "Quillon Farrow invited you to Retention on Flowboard".
- **Proof:** done through the API, the real `removeAccount` and the real outbox job. The name was in `outbox.payload`, and the email carried it.
- **Limits:** only while that email is waiting, normally seconds and at most about 15.5 hours. The name is dropped once the email is sent or gives up. If mail is not configured, it stays.
- **Fix:** also blank `inviterName` where it equals the person's current name in projects they belonged to, or store `inviterId` in the payload and match on that. Add a resend to the "no trace" test.

### H4-3 (low; gate blocker, statement 8): the uptime check raises a false alarm against today's production website
- **Where:** `.github/workflows/uptime.yml:32`. It expects 200 from `/health/ready`, but `d618eff`'s website has no health route and sends it to sign-in (302). Only `/health/jobs` is excused for that.
- **Proof:** I ran the workflow's own script against both websites' real `_middleware.ts`, locally. Old website: "not answering at /health/ready", exit 1. New website: passes.
- **Effect:** if this file reaches `main` before the new website is live, GitHub emails a failure every 30 minutes. The same happens after rolling the website back to `d618eff`.
- **Fix:** treat 302 on `/health/ready` as "not live yet" too. Without a code change, deploy first and update `main` afterwards; that avoids the alarm but should be written into the release steps.

### H4-4 (low, not blocking): an access token created at the moment of removal survives
- **Where:** `createPersonalAccessToken` in `apps/api/src/adapters/tokens.ts` checks for a live session only for email-only Google sessions.
- **Proof:** 3 of 40 removals run beside other requests left one token. That account had no sessions, projects, cards or memberships, so I see nothing the token can open.
- **Fix:** use `assertStillSignedIn` there, as project creation does.

### Notes, not blocking
- Mention alerts from before migration 0023 with no comment id are matched by the person's **current** name. If they renamed themselves since, the old name stays (by reading).
- `/health/jobs` says "late" for up to 5 minutes after release. This is documented and was accepted in H3.

## H3 findings

| Finding | Status | Evidence |
|---|---|---|
| H3-1 name in colleagues' inboxes | **Closed** | Alert titles are rewritten, including after a rename; other people's alerts are untouched. Normal alerts still show the author's name |
| H3-2 name coming back | **Closed** | 40 removals beside name, profile, comment, invite, resend and assign requests: every one finished, and no text column held the name or address |
| H3-3 collision | **Closed** | I forced a real PostgreSQL deadlock with the removal as the victim. It retried and finished |
| H3-4 damaged JPEG | **Closed** | An unexpected byte now means "may hold details". Web tests pass |

## Tests

| Check | Result |
|---|---|
| Builder: API suite on `2a62990` | 2,099 pass, 0 fail (439, 477, 1,183). `90bfb14` adds only docs, confirmed |
| Builder: browser suite | passed, 35 results (33 pass, 2 observed) |
| Builder: tour on the built site | ALL OK, 22 of 22 |
| Mine: 22 focused API test files | 292 of 292 |
| Mine: web tests | 476 of 476 |
| Mine: root and web typechecks, OpenAPI and embedded-migration checks | pass |
| Mine: `d618eff` API code on the migrated database, 24 test files | 319 of 319 |
| Mine: "sign out everywhere" | foreign origin 403; access token 403, also with a cookie; sessions kept in both cases |
| Mine: removal leaves others alone | cards, comments, history and other accounts identical before and after |
| Mine: `deploy.mjs` rule and script arguments | missing, failed, running and other-commit checks refused; bad targets refused |

## Scores

| Category (weight, minimum) | Score | Why |
|---|---:|---|
| Security (30, 9.0) | 9.1 | Authority, origin and token rules hold. Small deductions for H4-2 and H4-4 |
| Functional (25, 8.5) | **8.3** | H4-1, H4-2 and H4-3 each break a stated promise in one case |
| Data and concurrency (15, 8.5) | 8.8 | Removal held up under real races and a real deadlock |
| Tests (15, 8.5) | **8.4** | All green, but they miss a never-successful job, a resent invitation, and the uptime check against the old website |
| Maintainability (10, 7.5) | 8.7 | Small, clear modules |
| Operations (5, 7.0) | 8.3 | Good logs and refusals; the job check has a blind spot |

2.730 + 2.075 + 1.320 + 1.260 + 0.870 + 0.415 = **8.670. FAIL**: three broken acceptance statements, and the Functional and Tests minimums.

**Walkthrough:** `3b62c22..90bfb14` changes no tour or guide file. The 9.0 pass still stands; I did not score it again.

## Statement 9: release order
**Holds. I found no reason to change the order.**

| Step | Answer | Evidence |
|---|---|---|
| `d618eff` API on the migrated database | Works | The five migrations only add. 319 of its own tests pass on that schema |
| `d618eff` website on the migrated database | Works | It reaches data only through the API |
| `d618eff` website with the new API | Works, by reading | No route was removed. In the API description the only changes to existing values are additions. Unknown alert types show as "system". It uses the private service binding over HTTPS, as the new API requires |
| Roll back the website, then the API | Safe for data | The old API read, edited, trashed and purged a card holding new-release data (pull request, web link, due alert, linked Google account). The new trigger also cleaned up the pull request |

What people would notice:
- **During the gap:** the new "Google recovery" refusal returns the person to sign-in with no explanation.
- **After an API rollback:** people signed in through an unconfirmed Google account must sign in again. The email-only matching weakness returns, as the rollback guide says.
- **After a rollback:** the old website hides links that are not Google files, and refuses link edits on those cards. The links stay stored.
- **After a website rollback:** the uptime check fails (H4-3).

## Not checked
- GitHub's checks on `90bfb14`, and anything on UAT, production or Supabase.
- The old website with the new API in a real browser.
- A browser or tour run of my own.
- `backup-database.mjs`, `upgrade-database.mjs`, a real deployment and `--images`. The backup code is unchanged since H3 ran it. Real Supabase certificates are untested, so try the backup on UAT first.
- A real stalled Google call and the 15-hour mail schedule in real time (read only).
- A real import racing a removal. I tested the same kind of collision with other requests.
- Safari, Firefox, screen readers, real phones, dependency advisories, and the JSON review record the gate requires.

## Next
1. Fix H4-1, H4-2 and H4-3, each with a test that fails today. Only H4-1 changes the deployed API; H4-2 is an operator script and H4-3 a workflow file.
2. Rerun the suites and GitHub's checks on the new commit, then get a review of that change.
3. If the owner releases without the fixes, the gate requires that to be recorded as an accepted risk, not a pass. In that case, check the job logs for `scheduled_job_failed` after release, do not rely on `/health/jobs`, and update `main` only after the website is live.

**Clean-up:** no test databases, schemas or processes of mine remain. Scratch copies are in `/private/tmp/claude-501/s/888151190513/scratchpad/review-h4`.
