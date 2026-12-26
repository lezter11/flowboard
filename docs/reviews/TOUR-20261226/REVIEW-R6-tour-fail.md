# Review 6: guided walkthrough at `24fa07b`

**Verdict: FAIL, 8.775.** The total is above 8.5, but one mandatory finding is open and two category minimums are missed (Functional 8.2, Tests 8.4; both need 8.5).

- **Target:** `git diff 6776195 24fa07b`. HEAD was the same before and after, and the tree was clean.
- **Reviewer:** Claude Opus 5.6, fresh context. I wrote none of this code.
- **Method:** source review, plus probes in real Chrome (headless) against the real API and PostgreSQL. I used a scratch copy on ports 45931/45932 (control port 45933) and `review6_*` databases on 55614. The web app ran as a Next development build.

**In plain English:** every failure from reviews 4 and 5 that I retested is fixed. One step still gets in its own way. "Move a card" says "Drag a card to another column", but the tour card sits on top of the next column. If you drag straight across and let go, nothing happens and no message appears.

## Earlier findings, retested

| Finding | Result now | Evidence |
|---|---|---|
| T5-M1: New card form covered; Escape ends the tour | **Fixed** at 1440, 421 and 390 px | Tour hides and the title can be clicked. Type "a", delete it, type "hello": all letters kept. Escape closes the form only, the tour returns to "Add work", and no receipt is saved. Really adding a card also returns to the step. |
| T5-M2: board search loses letters | **Fixed** | "zzz qqq", a pause, then "ABC" gave `zzz qqqABC` with focus kept. Escape saved nothing. Leaving the box brought the same step back. |
| T5-M3: Next, then create | **Fixed** at 1440, 390 and 320 px | Continues to "Your first board", then "Your boards" and the rest, then `completed`. |
| T5-L1: phone Overview for managers | **Fixed** | Stays "1 of 3" and reaches "Make another board". |
| T5-L2: resizing | **Fixed** | Shipped flow covers 1440, 390 and 320 px. I also resized during "Move a card" through six widths, 1920 to 390 px. |
| T5-L3: missing browser checks | **Fixed for those four cases** | All four are in `tour.mjs`. |
| B-M1, B-L2: following a step ends the tour; stray Escape dismisses the offer | **Fixed** | See the step table below. |
| B-L1: 500 before database rights are granted | **Fixed** by source and the repository's API test | I did not repeat the restricted-role probe. |

## Findings

### T6-M1 (medium, mandatory): the tour card blocks the drag that its own step asks for
- **Where:** `apps/web/src/components/shell/guide.tsx:247-300`. `position()` pauses for dialogs, drafts and typing, but not for a drag. The placement comes from `guide-state.ts:34-46`. The step text is `tours.ts:64-69`.
- **Scenario:** a Member at 1440x900 on "Move a card" drags the highlighted card straight across to "In progress" and lets go.
- **Reproduced, with controls:**

| Case | Result |
|---|---|
| Same drag, no tour | Card moves to In progress |
| Tour showing, drop near the top of the next column | Card moves |
| Tour showing, drop straight across | **Card stays in Not started. No message.** |

- **Reach:** the straight-across drop point was covered at every width from 768 to 1920 px. The card covers 80 to 100% of the next column's width there. It also hides that column's "Add a card" box.
- **Impact:** affects anyone who can edit cards and follows this step by dragging on a tablet or desktop width. It teaches them that dragging does not work. No data is lost, and the Move button works.
- **Smallest fix:** while a drag is active, hide the tour card and let the pointer pass through it. Use `dragstart`/`dragend`, and the existing `[data-touch-dragging]` marker for fingers. Restore it afterwards, and also in the effect's clean-up.
- **Trial (scratch copy, mouse only):** with `pointer-events: none` and `opacity: 0` during the drag, the same drop moved the card and the tour stayed on its step.
- **Test to add:** on the Move step, drag the highlighted card straight across at its own height. Check that the column changed and the step is still showing.
- **Blocks:** UAT no, production yes.

### T6-L1 (low): the Import and Trash steps vanish when a manager uses those pages
- **Where:** `guide.tsx:34-42`, with `manageOnly` at `tours.ts:147` and `:153`. Each time the tour resumes it looks for `data-tour-manage`. Only the board header and the project page's New board button have it.
- **Scenario:** a Manager opens the sidebar's Manage group and picks "Show me" for collaboration. On "Bring work in from Excel" they choose Import, download the template, then use the board selector on that page.
- **Reproduced:**
  - The tour disappeared and stayed away on Import, Trash and Inbox. It came back only on a board. No receipt was saved.
  - Opening and closing Search on Import, or the account menu on Trash, does the same.
- **Counterevidence:** without any pause on those pages, both steps work and `completed` is saved.
- **Related:** the Manage group is closed by default, so most managers see only "1 of 2" and never get these two steps.
- **Smallest fix:** remove `manageOnly` from `import` and `trash`. The sidebar already shows those links only to people with access. In my trial the Import step then came back after using the selector.
- **Blocks:** neither. Worth fixing together with T6-M1.

### T6-L2 (low): pressing Back after following a link makes the tour disappear
- **Where:** `guide.tsx:165` and `waitingForBoard()` at `guide-state.ts:89-93`.
- **Reproduced (Viewer):**
  - Collaboration tour: choose Activity, then press Back. No tour for 8 seconds, and focus fell to the page body.
  - Welcome tour: choose Inbox, then press Back twice. No tour, no receipt.
- **Impact:** the tour waits silently for the person to open a board, with nothing telling them so. From the code, it returns once they do.
- **Smallest fix:** when Back or Next lands on a board step away from `/board`, go there with the guarded router, as Start already does. Or disable Back in that case.
- **Blocks:** neither.

### T6-L3 (low, tests): the browser flow never does the Move step
- **Where:** `scripts/e2e/tour.mjs`. On "Move a card" it checks scrolling only. It never drags a card or presses Move, and never follows Activity, Import or Trash. It passes with all three findings above present.
- **Fix:** add the drag test from T6-M1 and one Import-page detour.
- **Blocks:** with T6-M1.

## Every step, followed as written

| Tour | People and widths | Result |
|---|---|---|
| Welcome, existing board | Member and Viewer at 1440 and 390; Owner at 1440 | Every highlighted control clicked. Same step returned each time and `completed` was saved. On Move I clicked the **Move button**; dragging fails (T6-M1). |
| Welcome, no project | New person at 1440, 390, 320 | Continues through setup, `completed` |
| Plan and link | Viewer at 1440 and 390, with and without dated cards | Choosing Calendar works. With no dated cards, the card step is skipped cleanly. `completed`. |
| Card workflow | Manager at 1440 | Filtering to no cards drops only the last step, and Finish is still offered. I did not follow the saved-view or duplicate steps through. |
| Board management | Manager at 390 | All three steps, `completed` |
| Collaboration | Manager and Viewer at 1440; Viewer at 390 | Activity works; see T6-L1 and T6-L2 |

On a phone, the counter changes from "7 of 7" to "3 of 3" after opening Inbox. That is cosmetic.

## Also checked and found sound
- **Small screens:** all five tours, as Manager, at 320x568, 568x320, 667x375, 844x390, 720x422 and 640x400. The tour card stayed fully on screen, never overlapped its target and did not flicker.
- **Sign-out and account change:** nothing left behind, and the next person got their own offer.
- **Archived boards only:** a Viewer got Search and Inbox. An Owner got "Your first board" as well, and no receipt was saved while waiting for a board, as designed.
- **Board archived mid-tour:** moved on to Search and Inbox, then finished.
- **Replay after a pause:** restarted at step 1. Escape then saved `skipped` and returned focus.
- **Keyboard only:** Start to Finish with Tab and Enter. Focus stayed with the tour and ended on the main area.
- **Collapsed sidebar:** kept its step.
- **API, by source and test:** identity comes only from the session, input is strict, the write is one atomic statement, and the first outcome wins.
- **UAT placement line:** `"placement": { "region": "aws:ap-southeast-2" }` matches the installed wrangler schema, which allows a `region` without `mode`. I did not deploy it or check that Cloudflare accepts that region name.

**Outside this change:** opening a card for a second time, or after the New card form, left focus on the page body, so Escape did not close the card. It happens without the tour too. I saw it in the development build only and did not check a production build.

## Scores

| Category | Weight | Min | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.4 | Session identity only; foreign origin and token refusals are in the repository's test |
| Functional and API | 25 | 8.5 | **8.2** | Earlier failures fixed; T6-M1 breaks a main step, plus two low ones |
| Data integrity and concurrency | 15 | 8.5 | 9.2 | Atomic first-write-wins; additive migration |
| Tests and evidence | 15 | 8.5 | **8.4** | Much stronger flow, but the Move step is never performed |
| Maintainability | 10 | 7.5 | 8.3 | Clear tour data; `guide.tsx` keeps gaining interacting states |
| Operations and recovery | 5 | 7.0 | 8.7 | Calm before the migration and before the grants |

Total: 2.82 + 2.05 + 1.38 + 1.26 + 0.83 + 0.435 = **8.775**

## Tests I ran

| Check | Result |
|---|---|
| `guides.test.ts`, receipts test on PostgreSQL | 1 of 1 pass. I widened the database-name guard in my scratch copy. The file's other test was not run. |
| `apps/web/test/tours.test.ts` | 14 of 14 pass |
| Contracts | 142 of 142 pass |
| Embedded migrations and OpenAPI checks | pass (33 migrations, 127 operations) |
| Shipped tour browser flow, alone | pass. An earlier run failed only because my own probe was writing to the same database, so I discarded it. |

**Pending from you:** full API and browser suites, both typechecks, the web build.

**Not covered**
- **Touch drag on a phone:** my simulated finger drag did not move a card even without the tour, so it proves nothing either way. The code finds the column with `elementFromPoint`, so the tour card can block it too. Test it with the fix.
- Screen reader, contrast and true 200% browser zoom. I used half-size windows instead.
- The full route-auth and cookie matrices, the account-deletion race and the 0033 to 0034 upgrade script. I read the matrix changes but ran none of these.
- The JSON review record the gate requires. I did not create it.

**Manifest:** 48 changed files outside `docs/reviews`, digest `f3f0e0cef2003df5f3becbd2d9eba756f4fd7d436c0e44b16a0b7d05d2a4ff07` (method in `docs/reviews/README.md`). It covers changed files only, not a full `scopeRoots` manifest.
- List: `/private/tmp/claude-501/s/888151190513/scratchpad/review6/manifest.txt`
- T6-M1 screenshot: `/private/tmp/claude-501/s/888151190513/scratchpad/review6/H1440.png`

That folder is temporary, so copy anything you want to keep.

**Clean-up:** my databases are dropped and my servers stopped. Nothing in the worktree was edited, committed, pushed or deployed.

## What is needed next
1. Fix T6-M1 and add the drag test. T6-L1 is a two-line change worth making at the same time.
2. Get a fresh review of the new commit, with the full suite results attached.
3. This is another failed round. Section 8 of the gate stops automatic retries after three, so check whether the architect or owner must decide before the next one. T6-M1 alone would not harm a UAT test deployment, but this review is not a pass for UAT or production.

TOUR: FAIL 8.775