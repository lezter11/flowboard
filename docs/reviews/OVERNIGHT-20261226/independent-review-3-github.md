# Independent review R3: GitHub pull request integration (GIT-01)

- Target: `/Users/shubham/.codex/worktrees/overnight/github`, commit `9c3cd21ce8abffee59899f0d48a5811621e461aa`, diff from `27c9398`. Tree clean before testing; not edited.
- Reviewer: Claude Opus 5.6, fresh context, did not write the code. Date: 26 December 2026.
- Tests ran in a copy: `/private/tmp/claude-501/s/888151190513/scratchpad/review3/tree`. My probes: `zz-review.test.ts` (in `review3/`) and `tree/apps/api/test/zz/more.test.ts`, `d4.test.ts`.

## Verdict

- **Gate: fail.** Total 8.585, but Data integrity (8.0) and Tests (8.0) are under their 8.5 minimum. No blocker or high finding. No security defect that lets someone read, write or forge across projects was found.
- **UAT test site: safe to deploy**, with M1 and M2 known.
- **Production: not yet.** Fix M1, M2 and L1, get one complete green API suite on a healthy database, then a fresh review of the new commit.

## Findings

### M1 (medium) Deliveries deadlock with card restore and image finalize; the lost update is never retried
- Where: `apps/api/src/adapters/github.ts:283-323` (project, then boards, then cards), against `adapters/trash.ts` `restoreCard` (unqualified `FOR UPDATE` over cards, boards and projects) and `adapters/images.ts:493` then `:601` (card, then board). Error handling: `http/routes/github.ts:114-119`.
- Scenario: a manager restores a card while a delivery for that card is being applied. PostgreSQL kills one side. Either the manager sees 503, or GitHub gets 503. GitHub does not resend, so a merge can stay "Open" on the card until someone redelivers by hand.
- Verified:
  - Forced interleaving, real routes on both sides: delivery 200, restore 503 (deadlock message).
  - One restore against one delivery, 30 rounds with 0-9 ms offsets: 2 of 30 deliveries got 503 in the run whose counts I captured.
  - Stress (3 senders, one user deleting and restoring in a loop): 35 of 120 deliveries and 44 of 46 user requests got 503. This is an extreme load, not a forecast.
  - Image finalize: its two statements replayed in the same order against a paused real delivery gave `40P01`. The finalize route itself was not driven.
  - Everything rolls back cleanly. No partial write was seen.
- The card-first order in restore and finalize is older than this change. The webhook adds a new, unattended party to it.
- Smallest fix: retry `applyPullRequest` two or three times on `40P01` and `55P03` inside the 8 second budget. Also make restore lock project and board first (`acquireWritableProjectContextLock`) and use `FOR UPDATE OF c`.

### M2 (medium) Anyone with a GitHub repository can use up the shared limit for real deliveries
- Where: `services/rate-limit.ts` `softBindingsFor` and `clientKey`; `middleware/rate-limit.ts`; `wrangler.jsonc` `FB_RL_WRITES` (60 per 60 s).
- Scenario: the limit is counted per sending address before the signature check. All GitHub webhooks come from GitHub's own small address ranges. An attacker points webhooks from their own repository at any Flowboard webhook path. Those requests count against the same addresses as real customers. A busy organisation can also do it by accident: every label or push on a pull request is a delivery. GitHub does not resend a 429.
- Verified: a limiter counting 60 per address, 60 unsigned `push` posts to a made-up path, then a correctly signed delivery from the same address: 429. Limits: Cloudflare's binding is per location and approximate, and docs/RATE_LIMITING.md says it was seen not to enforce on UAT, so the real effect is uncertain.
- Smallest fix: give webhook paths their own binding with a much higher limit, keyed by address plus connection id. Keep the existing 300 a minute per connection after the signature.

### L1 (low) An older message in the same second can reopen a closed pull request
- Where: `adapters/github.ts:311` (`<` on `updated_at`, which GitHub gives in whole seconds).
- Scenario: a script edits and closes a pull request in one second, and "closed" arrives before "edited". The card goes back to Open and history says "GitHub reopened". This breaks rule 5 in docs/GITHUB_INTEGRATION.md. Merged is protected.
- Verified: sent closed then edited with the same time. State `open`, history opened, closed, reopened.
- Fix: when times are equal and the stored state is closed, only a `reopened` action may open it.

### L2 (low) Redelivery cannot repair a message that was ignored
- Where: `adapters/github.ts:291-304`: the receipt is saved before the archived, repository, fork and no-card checks.
- Scenario: a pull request arrives while the project is archived. The owner reopens the project and presses Redeliver. GitHub shows 200, the card stays empty, and Settings still says the project was archived.
- Verified: first `ignored`, then `duplicate`, no link. Editing the pull request in GitHub works around it.
- Fix: keep the receipt only when something was applied, or let a delivery whose earlier result was ignored run again.

### L3 (low) The one-time secret can vanish from the screen
- Where: `apps/web/src/components/settings/github-panel.tsx`, `accept`.
- Scenario: a 15 second poll starts while "Make a new secret" is in flight and answers after it. The old version overwrites the cache, the effect sees a different version, and the secret is cleared before it is copied. The person must make another.
- Verified: replayed the cache steps with the installed query library; the stale value wins. Clearing follows from reading the effect. Not run in a browser.
- Fix: call `cancelQueries` again after `load()` and before `setQueryData`.

### L4 (low) A card key cut at 20,000 characters links the wrong card
- Where: `services/github-webhook.ts`, `keySources` slices.
- Verified: `WEB-1234` across the cut is read as `WEB-123`. Needs a very long description and a real card with the short number.
- Fix: drop a trailing partial key after cutting, or cut at the last space.

### L5 (low) Activity filtered by person shows GitHub's events under the person who connected
- Where: `adapters/github.ts:360` (`actorId: createdBy`), and the person filter in `app/activity/page.tsx`.
- Verified: filtering project activity by the manager's id returned `pull_request_*` rows with the manager as actor. The text on screen correctly says "GitHub"; the filter and the API do not.
- Fix: leave `source.type = 'github'` rows out of the person filter.

### L6 (low) Two ordering and visibility gaps
- "Key removed" arriving before the older "opened" leaves a link that should not exist (verified), because nothing is stored for a pull request without a card.
- A linked fork pull request in a private repository that later becomes public never updates again: its merge is ignored and the card stays Open (verified).
- Fix: accept both as documented limits, or for the second, still update a pull request that is already linked.

## Checked and found sound

- **Signature**: exact bytes, before parsing, `timingSafeEqual`. Empty, uppercase, doubled, sha1 and short headers all 401. Wrong address and wrong secret run the same queries and give the same answer; the only difference is one extra HMAC (microseconds).
- **Before authentication**: 1 MiB cap, then at most two reads. No writes. Other event types never touch the database. The per-connection limit counts only signed messages, so outsiders cannot spend it.
- **Slow bodies**: a chunked body is buffered before the deadline starts, as on every other route. No database connection is held meanwhile. By reading only.
- **Secret**: labelled subkey of `CURSOR_SECRET` plus 256-bit salt. Not found in logs, activity, receipts, errors, OpenAPI or browser storage. A `CURSOR_SECRET` change stops all secrets and Settings says so.
- **Rotation and disconnect** are checked again under a row lock before writing.
- **Isolation**: matching is limited to the project, and foreign keys enforce it. Card reads need project and board access. Titles are only in the card's own list; activity and inbox carry number and repository. Access tokens and MCP are refused by the allow-list.
- **Hostile text**: the link is built by the server and always goes to github.com. Control and direction characters are removed. The key pattern is linear.
- **Before migration 0033**: checked on every request, not cached. Query caching is recorded as off for production Hyperdrive; confirm it for UAT.
- **Migration**: embedded copy matches (32 files). Additive. It briefly blocks writes to cards, projects and users, so run it at a quiet time. The documented rollback SQL and running the migration again both worked.
- **Exemptions**: only the deadline differs for webhook paths. Origin, session and body rules are unchanged for every route.
- **Proxy**: passes bytes and headers unchanged (existing test plus reading).
- **Settings and drawer**: role checks, labels, focus and alerts read correctly.

## Tests run

| Check | Result |
|---|---|
| Root and web typecheck | pass |
| Embedded migration check | pass |
| Contracts | 142 pass |
| Web | 447 pass |
| GitHub API tests | 23 of 23 pass |
| Route roles, migrations, OpenAPI parity, worker, rate limits, lock order, routing and others, run one file at a time | pass; google-identity-binding and token-boundaries failed once and passed on rerun |
| Full API suite | **not completed** |
| cookie-mutation-matrix | **did not pass**; its GitHub-only filter passes |
| trash-restore-placement | **did not pass** (timed out, then database in recovery) |

The shared database container (384 MB limit, data kept in memory) was repeatedly killed for lack of memory during my runs, starting at 04:12 UTC. The errors I inspected were "database in recovery" or "not accepting connections", not wrong results. My own stress test may have added to the pressure. I stopped the full suite when it stalled at identity-repair, so files after it ran only where listed. I ran one `CHECKPOINT` there; a few leftover test schemas remain, some possibly mine.

Not done: Worker build, browser flow, real GitHub, hosted services.

## Scores

| Category | Weight | Minimum | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.2 | No bypass or leak found; M2 is availability only |
| Functional and API | 25 | 8.5 | 8.6 | Works end to end; L2, L4, L6 |
| Data integrity and concurrency | 15 | 8.5 | **8.0** | M1 and L1; always rolls back cleanly |
| Tests and evidence | 15 | 8.5 | **8.0** | Strong feature tests; no lock test against restore or finalize; full suite not green here |
| Maintainability | 10 | 7.5 | 9.0 | Small, clear, well separated |
| Operations and recovery | 5 | 7.0 | 7.5 | Good limits and cleanup; no retry of failed deliveries |

Total: 2.76 + 2.15 + 1.20 + 1.20 + 0.90 + 0.375 = **8.585**.

## Needed for production

1. Fix M1 (retry, plus lock order in restore) with a regression test for restore and for image finalize.
2. Fix M2 with a separate webhook limit.
3. Fix L1, because it breaks a written rule. L2 and L3 are small and worth doing together.
4. A complete green `npm run check` on a database with more memory.
5. A fresh review of the new commit, then one real GitHub webhook on UAT: ping, open, merge, redeliver, new secret.
