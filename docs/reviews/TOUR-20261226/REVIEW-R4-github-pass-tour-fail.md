# Independent review R4: GitHub webhook fixes (A) and guided walkthrough (B)

- **Target:** `/Users/shubham/.codex/worktrees/overnight/main`, HEAD `3f1d1098a487ac4857174c976fdc3c50cae60bd3`. The tree was clean before and after, and I did not edit it.
- **A:** `9c3cd21..9d8ad4e`. **B:** `6776195..3f1d109`.
- **Reviewer:** Claude Opus 5.6, fresh context, wrote none of this code. Date: 26 December 2026.
- **How I tested:** a scratch copy (`git archive` of the target) with new `review4_*` databases on 127.0.0.1:55614. The browser probe used ports 45931/45932.
- **Changes in the copy:** database names in the test guards, and browser ports. For one comparison I temporarily used the old restore code and turned the retry off.
- **Clean-up:** I dropped all my databases and temporary roles.

## Verdict

- **A passes, 9.06.** The deadlock and the shared rate limit are really fixed. Nothing found blocks release. The full suite result is still pending.
- **B fails.** The average is 8.63, but Functional (7.8) and Tests (8.0) are under their 8.5 minimums. The backend is sound. The tour itself breaks when a person does what it says: click "New project" when told to, and the tour disappears and does not continue. That contradicts a written requirement in the brief.

---

# Part A: GitHub webhook

## Earlier findings, checked again

| Earlier finding | Status | Evidence |
|---|---|---|
| M1 deadlock with restore | **Fixed** | See the comparison below. |
| M1 deadlock with image finalize | **Fixed** | The regression test drives the real finalize route in three forced orders and passes. A forced real `40P01` is retried and then succeeds. |
| M2 shared rate limit | **Fixed** | `FB_RL_WEBHOOKS` has its own namespace in production and UAT, 300 per 60 s, keyed by connection id plus sender. Eight other methods and spellings of the path still use `FB_RL_WRITES`. |
| L1 same-second reopen | **Fixed** | `isOldNews`. The remaining close/reopen tie within one second is documented. |
| L2 redelivery after "ignored" | **Fixed** | A receipt is saved only when a card was reached. Tested for an archived project, an archived board and an unlisted repository. |
| L3 one-time secret vanishing | **Fixed** (by reading and unit tests) | A second `cancelQueries` runs after the load, and a refresh can only mark the secret as replaced. |
| L4 cut card key | **Fixed** | `startOf` drops a word cut in half. |
| L5 person filter | **Fixed** | Project and workspace activity both leave out `pull_request_*` rows. |
| L6 fork and ordering gaps | **Fixed / documented** | A linked fork pull request keeps updating but cannot reach new cards. The ordering gap is a stated limit. |

**M1 comparison.** I ran the same probe against real PostgreSQL with old and new code:
- **Old restore code:** the 40-round probe failed, with and without the delivery retry. A restore did not take effect, so the next delete got 409.
- **New code:** 40 of 40 deliveries and 40 of 40 restores returned 200.
- **Mixed load on new code:** three senders ran against a delete/restore loop plus comments and some moves. 120 of 120 deliveries returned 200, the slowest took 80 ms, and there were no 5xx answers. Most move calls hit a trashed card (404), so moves were only lightly exercised.

The new restore order also reads correctly. Access and role are checked first, then project (shared) and board, then only the card row. Archived contexts are still refused with `READ_ONLY_CONTEXT`.

## New findings

### A-L1 (low) The retry can run past the 8 second limit
- **Where:** `apps/api/src/adapters/github.ts:291-305` and the comment above the loop; `http/app.ts:214`.
- **Scenario:** an attempt may start just before 3 s. It can then wait up to 1.5 s on each of four locks in turn (project, connection, boards, cards), which reaches about 9 s. The 8 s limit answers GitHub with a failure while the transaction may still commit.
- **Impact:** no wrong data. GitHub shows a failed delivery that was applied, and Redeliver answers `duplicate`. It needs four separate long waits, so it is unlikely. Found by reading, not reproduced.
- **Smallest fix:** lower `RETRY_WINDOW_MS` to about 1.5 s, or correct the comment.

## Scores, A

| Category | Weight | Min | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.3 | Signature, isolation and token refusal unchanged and sound; the limit now separates connections |
| Functional and API | 25 | 8.5 | 9.0 | All earlier functional gaps closed or documented |
| Data integrity and concurrency | 15 | 8.5 | 9.1 | Deadlock removed at its cause, plus a bounded retry; everything commits together |
| Tests and evidence | 15 | 8.5 | 8.8 | Forced interleavings on real PostgreSQL through mounted routes; my old-code comparison confirms the restore defect and its fix |
| Maintainability | 10 | 7.5 | 9.0 | Small, clear changes with accurate docs |
| Operations and recovery | 5 | 7.0 | 8.7 | Retry, Redeliver and separate limit; A-L1 |

Total: 2.79 + 2.25 + 1.365 + 1.32 + 0.90 + 0.435 = **9.06**

---

# Part B: guided walkthrough

## Findings

### B-M1 (medium, mandatory) Doing what a step says ends the tour, and new owners lose the rest of the welcome tour
- **Where:** `apps/web/src/components/shell/guide.tsx:198-207`. When any dialog, menu, popover or drawer opens, `position()` clears the tour. It does not pause it, save an outcome or set `resume`. `resume` is set only by pressing Finish (`:169-171`).
- **Requirement broken:** the brief says "begin with creating one and continue when a board exists", that the welcome tour runs "once", and that it tells people what to click.
- **Reproduced in Chrome with the real API:**

| Person | What they did | Result |
|---|---|---|
| New owner, no project | Start, clicked the highlighted **New project**, made a project and a board, opened the board | Tour gone after the click. It never continued on the board. No receipt. |
| Same case, control | Pressed Next to the end and Finish first, then created the project and board | Tour continued on the board, as intended |
| Member, desktop | Step 3 "Open a card", clicked the card | Tour gone; still gone after closing the card. No receipt. After reload the offer appears again. |
| Viewer, 390 px phone | Step 1 "Open navigation to see your sidebar", clicked it | Tour gone at the first step. No receipt. Offered again after reload. |
| Manager | "Choose Filter", clicked Filter | Tour gone, no receipt |

- **Impact:** the natural path fails. A person who follows the instructions never finishes and is asked again on each full page load until they choose Not now, Skip or Finish. No data is lost or changed.
- **Not the settled decision:** this is not the accepted "offer again after reload while no board exists". It also happens with a board, and within one page session.
- **Smallest fix:** for a running step (`current` is set), pause instead of clearing. Hide the card while `blocked()` is true, keep `active` and `index`, then find the targets again and continue when the surface closes. If the current steps include `create-*`, set `resume` so the tour continues on the first board. Clearing an unanswered offer can stay as it is.
- **Tests to add in `scripts/e2e/tour.mjs`:** click the highlighted control for New project, for a card, for Filter, and for phone navigation, and check that the tour continues.

### B-L1 (low) The guide API returns 500 between the migration and the permission step
- **Where:** `apps/api/src/http/routes/guides.ts:12-14`. The check asks only whether the table exists. `scripts/upgrade-database.mjs` commits the migration first and grants the app login its rights afterwards.
- **Scenario:** in that gap, or for longer if the script is interrupted there, GET and PUT both answer 500.
- **Verified:** with a role that has no rights on `user_guides`, both returned 500 `INTERNAL_ERROR`.
- **Impact:** the website ignores the error and simply shows no offer. The gap is normally very short.
- **Smallest fix:** treat the table as available only when the app login may use it: `COALESCE(has_table_privilege(to_regclass('user_guides'),'SELECT') AND has_table_privilege(to_regclass('user_guides'),'INSERT'), false)`. Do not put both rights in one string, because PostgreSQL reads that as "either".

### B-L2 (low) Escape meant for something else dismisses the offer for good
- **Where:** `guide.tsx:242-248`. A window-level capture handler takes Escape even when focus is outside the tour card.
- **Scenario:** the offer is showing, the person clicks the board search box and presses Escape.
- **Verified:** the offer closed and `welcome / dismissed` was saved on the account. The handler also stops the key from reaching the page.
- **Smallest fix:** while only the offer is showing, act on Escape only when focus is inside the card.

### B-L3 (low) The tests avoid the main path
- **Where:** `scripts/e2e/tour.mjs`, `apps/web/test/tours.test.ts`.
- The browser flow never clicks a highlighted control, and never goes from "no project" to "tour continues on the new board". The unit tests check only the helper decisions. That is why B-M1 was not caught.
- **Fix:** covered by the tests listed under B-M1.

## Checked and found sound

- **Own rows only:** the account comes from the session. An extra `userId` in the body gives 422. One person's receipt never shows for another.
- **Tokens and MCP:** a personal access token gets 403. A hosted MCP token, an expired session and no session get 401. A foreign origin gets 403.
- **Bad input:** unknown id, `__proto__`, `null` and a wrong outcome give 422. An empty or broken body gives 400. No 500s.
- **Before migration 0034:** calm answers with `available: false`. In the browser, "Not now" with the table hidden was not asked again after reload. Once the table was back, the choice was copied to the account without a restart.
- **Concurrency:** 12 simultaneous writes with three different outcomes left one row, and all returned 200.
- **Deletion race, on real connections:** with an uncommitted account deletion open, the PUT waited and then answered 401. No 500 and no orphan row. The repository's own test only simulates this.
- **Upgrade 0033 to 0034:** ran the real `scripts/upgrade-database.mjs` against a database at 0033 with a separate app login.
  - It applied only 0034 and granted that login exactly select, insert, update and delete.
  - It removed the rights that `anon` and `authenticated` would have received by default.
  - The app login could then read the table and run the write statement. A second run changed nothing.
- **Rate limits:** the PUT falls under the ordinary write limit. The table is bounded at five rows per person.
- **Changing data:** the tour code never clicks or submits. Its only write is the receipt.
- **Unsaved work:** a draft blocks the offer and replay, and making one during a tour closes the card.
- **Getting stuck:** target search stops after 10 seconds, except while waiting to resume on a board. Removed targets are skipped until the list ends.
- **Start from another page, then Skip:** Start on Activity moved to the board correctly. After Skip and a reload the tour did not return.
- **`dialog-layer.tsx`:** moving setup to a layout effect is correct. Focus and Escape are ready before the first paint, and clean-up still checks that the dialog has left the page.
- **Generated files:** 33 embedded migrations match. OpenAPI check passes with 127 operations.

## Scores, B

| Category | Weight | Min | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.4 | Own rows only; every non-browser caller refused |
| Functional and API | 25 | 8.5 | **7.8** | API correct; the tour breaks on its main path (B-M1), plus B-L2 |
| Data integrity and concurrency | 15 | 8.5 | 9.2 | One atomic statement; races and upgrade verified |
| Tests and evidence | 15 | 8.5 | **8.0** | Good API tests; the browser flow misses following a step and continuing after setup |
| Maintainability | 10 | 7.5 | 8.8 | One typed tour file and a clear how-to; `guide.tsx` holds a lot of interacting state |
| Operations and recovery | 5 | 7.0 | 8.0 | Recovers after the upgrade; B-L1 |

Total: 2.82 + 1.95 + 1.38 + 1.20 + 0.88 + 0.40 = **8.63**. Fails on two category minimums and one open mandatory finding.

---

# Tests I ran

| Check | Result |
|---|---|
| guides, github-review-r3, github-webhook, github-connection, rate-limit | 52 of 52 pass |
| My API probes (restore race, mixed load, deletion race, missing rights, odd requests) | ran; results above |
| Trash, parity, card-notification and migration-named files | 38 of 39. The one failure is the migration suite refusing my renamed database, so it did **not** run |
| Web: tours and github tests | 16 of 16 pass |
| Contracts | 142 of 142 pass |
| Embedded migrations and OpenAPI checks | pass |
| Upgrade script, 0033 to 0034, run twice | pass |
| Browser probes, Chrome on ports 45931/45932 | ran; results above |

**Pending or not covered**
- **From you:** full API suite, full browser suite, both typechecks and the web build.
- **Not run by me:** the full route-auth and cookie matrices.
- **Browser and accessibility:** screen reader, contrast and real 200% zoom were not checked.
- **Outside this machine:** no real GitHub delivery and no hosted service. The new UAT placement setting was only checked against the wrangler schema.
- **Record format:** this is the readable report. The gate also requires the JSON record with frozen criteria and test logs, and I did not create it.

# Manifests (SHA-256)

Digest method is the one in `docs/reviews/README.md`. These cover the changed source, test and config files plus the main dependencies I read. They are not a full `scopeRoots` manifest.

- **A:** 27 files at `9d8ad4e`, digest `4f95d56792968249e7554565b793f1f70faaa4ee21dd7521405cf7e3a5d7ded5`. List: `/private/tmp/claude-501/s/888151190513/scratchpad/review4/manifest-A.txt`
- **B:** 47 files at `3f1d109`, digest `f3f5069031222e22967915bac6f3f91844571df8bd604a35c8c3dc4a8c54419c`. List: `/private/tmp/claude-501/s/888151190513/scratchpad/review4/manifest-B.txt`

The scratch folder is temporary, so copy the two lists if you want to keep them.

# What is needed next

1. **A:** attach a green full suite on this commit. A-L1 is optional.
2. **B:** fix B-M1 and add browser tests that click the highlighted controls. B-L1 and B-L2 are small and worth doing at the same time. Then a fresh review of the new commit.

A: PASS 9.06
B: FAIL 8.63