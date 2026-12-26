# Independent review, round 2 (Claude)

Target: `d520df3`, for production. Production today is `d618eff`. The checkout HEAD was `27c9398`, which adds only four files under `docs/reviews/`, so the code I tested is `d520df3`.
Reviewer: fresh Claude Opus 5.6 agent. Wrote none of the code, edited nothing in the target. Date: 2026-12-26.

## Verdict

- **Code: PASS.** 8.76, every category above its minimum, no code blocker found.
- **Production release as written: NO-GO** until the deploy order (N1) is corrected and the items under "Outside the code" are done.
- The pass relies on the recorded CI result for the full API suite. I did not run that suite or check CI.

## Findings

### N1. MEDIUM, release steps: the two release notes give opposite deploy orders, and both are wrong for this release
`docs/reviews/GOOGLE-SIGNIN-PROD-20261225/RELEASE.md` ("Release order") and `docs/reviews/OVERNIGHT-20261226/RELEASE.md` (line under the version table).

The first says Pages, migrations, Worker. It was written for `cd67e0f`. The second says Worker before Pages, with no migration, because UAT already had them.

- **Pages first:** the old API rejects unknown card filters (`.strict()` on `cardsQuerySchema` in `d618eff`), so the calendar gets a 400. The old create-board schema is not strict, so it drops `template`: someone who picks a template gets the standard five columns, and the board stays that way. New non-Google links are refused.
- **Worker before migrations:** sign-in and `GET /session` read `google_subject`, which does not exist yet. Nobody could sign in or load the app.

How verified: read both contract versions, `google-identity.ts` and `session.ts` (`readNameState`). Not rehearsed.

Fix: one runbook for `d520df3`: **migrations 0030 and 0031, then Worker, then Pages straight after.** The old Worker works on the new schema: the columns are nullable or have defaults, and its sign-in still uses `ON CONFLICT (email)`. The cost is that the public `/health` address on Pages appears only after the last step, and `workers.dev` is already closed by then. Check health right after Pages.
Rollback is Pages first, then Worker. By reading, the old API also refuses a save that includes a non-Google link, so prefer a forward fix.

### N2. LOW, backend: a reminder run that overlaps a date change leaves a wrong unread alert
`apps/api/src/services/card-notifications.ts`, `createDueReminders` (first statement).

1. A manager's save has locked the card and is moving the date from 28 December to 1 February. It settles the old alerts.
2. The five-minute job starts before that save commits. It reads the old date, then waits for the card lock.
3. The save commits. The job then adds "This card is due tomorrow", unread, on a card due in February. Later runs do not fix it.

How verified: reproduced on PostgreSQL with two connections. The alert was still unread after another run. The window is one short save, so this will be rare.

Fix: lock the chosen cards in card ID order (`FOR SHARE OF c SKIP LOCKED`) when selecting reminders. A skipped card is picked up by the next run.

### N3. LOW, backend: Undo out of a done column does not bring the due alert back
`apps/api/src/adapters/cards.ts` (`moveCard`, `settleDueAlerts`); the fixed reminder ID in `card-notifications.ts`.

A card has an unread due alert. Someone drags it to Done by mistake and presses Undo. The alert stays read, and the same reminder is never added again because its ID already exists. A "due today" alert is therefore lost from "Needs you"; it is still in the inbox as read. Changing a date and changing it back should behave the same way, by reading.

How verified: real move routes on PostgreSQL. Unread before, read in Done, still read after moving back, and the next run created 0.

Fix: when a card leaves a done column, or its date is restored, delete that card's settled `due` alerts for the current date so the next run adds them again. Or accept and document it.

### N4. LOW, migration: no lock timeout
`database/migrations/0030_google_account_subject.sql`; `apps/api/src/adapters/migrations.ts`.

`ALTER TABLE users` needs an exclusive lock. If a long transaction holds `users`, the migration waits, and every request that reads `users` queues behind it. I found no `lock_timeout` in the runner or migrations. Not reproduced.
Fix: set a short `lock_timeout` for the migration connection, run at a quiet time and retry if it stops.

## Part 1: earlier findings

| Finding | Result |
|---|---|
| F1 due date erased by a tick | Fixed. An omitted date keeps the saved one; clearing a date still works. Regression test passes |
| F2 stale due alerts | Fixed for date changes, moves into Done, and "today" replacing "tomorrow". N2 and N3 are leftovers |
| F3 slow checklist count | Fixed. Line-by-line count; the full-page test passes. Excerpts now read only the first 4,000 characters |
| F4 edit lands on another item | Fixed. The edit follows the item's words or shows a message. Read, plus the unit test; not run in a browser |
| F5 wrong link message | Fixed. Comment and message now match the rule |

- **Locks:** card edits and moves take the board row `FOR UPDATE`, then the card, then alerts. The inbox actions take access rows, then alerts, and never the board or card row. I found no deadlock cycle between them. The job's clean-up statement can lock several alerts for one card, so a deadlock with a card save is possible in theory. PostgreSQL would cancel one side; an API request then returns 503 "Retry shortly".
- **Checklist rule:** 20,000 random texts gave the same counts in SQL and in the browser code, 3,120 of them with items. They included CRLF, lone CR, open and closed fences, tabs, no-break and ideographic spaces, U+2028, U+0085 and BOM.

## Part 2: Google sign-in linking

No new defect found in the code.

- **Races:** the Google ID and the address are each locked, always in that order. The link is rechecked in the final `UPDATE`, and a unique constraint backs it.
- **Takeover:** a linked account refuses any other Google ID. Several accounts with one address are refused, not guessed.
- **Manual linking:** needs a same-origin POST, a live session, a one-time state, PKCE and a matching verified address.
- **Tokens:** the trigger revokes only credentials made from email-only sessions. Production never issued those, so existing API tokens and Claude connections keep working.

Accepted risks to repeat to the owner:
- Until a person's first sign-in on the new version, whoever controls their address can link the account and lock them out. This is a recorded owner decision and is narrower than production today, where it is always possible.
- Linking does not end existing sessions or tokens, so an earlier intruder would keep access until those expire or are revoked.
- Rolling the Worker back reopens email-only matching, including for linked accounts.

## Part 3: security sweep

No defect found.

- **Links:** `https` only; sign-in details, ports, IP addresses, private names and dot segments refused. Rendered as normal links with `noopener noreferrer`.
- **Figma:** address rebuilt from a checked type and key, loaded only after a click, sandboxed without top navigation.
- **CSP:** the only change is `frame-src https://embed.figma.com`. `script-src 'unsafe-inline'` was already there.
- **Search:** requests go per project to the server, are cancelled on change, and results stay in the component.
- **Remembered project:** tab-only, tagged with the person, erased on sign-out, checked against the live project list.
- **Sidebar roles:** come from the selected project's live role; no project means no actions.

## Checks run

| Check | Result |
|---|---|
| API: Google identity, card notifications, calendar and checklist (PostgreSQL, port 55613) | 18 of 18 pass |
| Web unit tests | 443 of 443 pass |
| Root `tsc --noEmit` | exit 0 |
| Throwaway: overlap race, undo from Done, 20,000-text comparison | Ran; results above |

Not run: full API suite, contracts tests, builds, browsers, Worker runtime, an upgrade rehearsal, dependency advisories.
Throwaway test and logs: `/private/tmp/claude-501/s/888151190513/scratchpad/review2/`. I created and dropped one empty database, `flowboard_review2_test`.

## Backend score

| Category | Weight | Minimum | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.1 | Linking is locked and rechecked; first-link risk is recorded. Real Google sign-in unproved |
| Functional and API correctness | 25 | 8.5 | 8.7 | F1 to F5 fixed; N3 remains |
| Data integrity and concurrency | 15 | 8.5 | 8.6 | Sound lock order; N2 is a reproduced narrow race |
| Tests and evidence | 15 | 8.5 | 8.6 | Real PostgreSQL tests; N2 and N3 untested; full suite taken from CI |
| Maintainability | 10 | 7.5 | 9.0 | Small modules, shared rules cross-checked |
| Operations and performance | 5 | 7.0 | 7.5 | F3 fixed; N1 and N4 |

Total: 2.730 + 2.175 + 1.290 + 1.290 + 0.900 + 0.375 = **8.76**. **PASS for the code.**

## Outside the code, before production

1. Correct the runbook (N1).
2. On UAT, one existing user signs in with real Google. Settings must show the account linked. This also proves the trigger runs under the hosted database role. No real sign-in is recorded yet.
3. Signed-in manual check on UAT: checklist tick on a dated card, calendar, drag, a Figma link.
4. Back up the production Supabase database and prove the backup can be read. None is recorded.
5. Production must return 0 for the duplicate-address query in the Google release note, or those users are locked out.
6. Read the migration ledger before and after. Expect 0030 and 0031 as the only new rows.
7. Confirm Pages production uses the service binding and that nothing calls `workers.dev`, which this release closes.
8. Confirm CI passed on the exact commit, and store the JSON review record that `scripts/check_backend_review.py` checks. I did not create one.
9. The owner's explicit go.
