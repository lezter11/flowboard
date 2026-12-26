# Review 7: guided walkthrough at `f98ef3d`

**Verdict: FAIL, 7.70.** There is one hard blocker, and three category minimums are missed: Functional, Tests and Operations.

- **Target:** `git diff 6776195 f98ef3d`. HEAD was `f98ef3de1f8cd3f5c1683b17f1c65f70ca08eec3` before and after, and the worktree was clean.
- **Reviewer:** Claude Opus 5.6, fresh context. I wrote none of this code.
- **Method:** source review, plus probes in real Chrome (headless) against the real API and PostgreSQL. I used a scratch copy on ports 45931/45932 (control port 45933) and `review7_*` databases on 55614.
- **Builds tested:** the Next development server, a production build, and the static export (the form the website ships in). The three earlier browser reviews are filed as development-server or unspecified runs. The blocker below only shows its full effect in a production build.

**In plain English:** all the review 6 faults I was asked to check are fixed, including dragging by finger. But on the built website, a person who opens Flowboard on Projects, Inbox or Settings and presses **Start** gets a page that flips between Projects and their board about 200 times a second. The tour never appears. Projects is where Google sign-in normally sends people. A one-line change stopped it in my scratch copy.

## Review 6 findings, retested

| Finding | Result | Evidence |
|---|---|---|
| T6-M1: tour card blocks the drag (mouse) | **Fixed** | At 768, 1024, 1280, 1440 and 1920 px I dropped at three heights under the tour card. All 15 drops moved the card, on both the development and production builds. The tour hid during the drag, then returned on "Move a card". |
| T6-M1 by touch | **Fixed** | A press-and-hold drag moved the card at 820, 390 and 320 px, and the tour returned. My control drag without the tour (820 and 390 px) also worked, so this is real evidence. |
| Cancelled drag | **Fixed** | Tried Escape, dropping outside, dropping back in place, and `touchCancel`. The tour returned on the same step, Next worked and no receipt was saved. Four drags in a row also worked. |
| T6-L1: Import and Trash steps vanish | **Fixed** | Both survived Search, the account menu and the page's own selector; Import also survived downloading the template. Viewers and Members still never see these steps. |
| T6-L2: Back or Next from another page | **Fixed on desktop** | Inbox, Back, Back leads to the board. The shipped flow covers Activity, then Back. On a phone, see T7-L1. |
| T6-L3: Move step never tested | **Fixed** | The flow now drags by mouse at 1440 px and makes an Import detour. |

## Findings

### T7-B1 (high, hard blocker): Start sends the browser into an endless loop
- **Where:** `apps/web/src/components/shell/guide.tsx:158-189`, together with `apps/web/src/lib/active-project.ts:36-46`.
- **Cause, step by step:**
  1. On Projects, the tour knows the person's board and opens `/board`.
  2. While that board loads, `useActiveProject` does not yet know its project, so `projectId` is empty.
  3. The check at line 158 (`projectId && !boardsLoaded`) then does not wait.
  4. Line 160 decides the person has no project and opens `/projects`.
  5. There the project is known again, so it opens `/board`. The board never gets time to load.
- **Reproduced on the static export and the production build:**

| Journey | Result about 6 seconds after Start |
|---|---|
| New Viewer opens `/`, lands on Projects, presses Start | **1,205 page changes, no tour** |
| Existing Member, new tab on Inbox, Projects or Settings | 1,034 to 1,184 page changes, no tour |
| Manager, Settings, "Show me: Calendar" in a new tab | 1,044 page changes, no tour |
| Phone Viewer at 390 px on Projects | 1,200 page changes. Escape did not stop it. |
| Control: same tab opened a board first, then Inbox, Start | 1 page change, tour works |

- **It did not end by itself:** it was still running after 9 seconds in every production run, with 0, 150 and 400 ms of added network delay. In the 0 to 150 ms runs that was 1,500 to 2,200 page changes and about 1,950 to 2,600 board read requests from one tab.
- **Who is affected:** anyone whose current tab has not yet opened a board or project page, when the app can still work out their project (their only project, or their last one). The remembered project lives in `sessionStorage`, so **every new tab starts in this state**. Google sign-in lands on `/projects` by default (`google-auth.ts:265`).
- **On the development server** the page changes are slower, so it eventually settles. I saw 5 to 59 changes from Projects. From Inbox it usually settled on Projects, showing "1 of 5 Your boards".
- **Not caused by the latest commit:** these lines did not change in `24fa07b..f98ef3d`. The fault was already there and earlier rounds missed it.
- **Why the tests pass:** existing-board visits in `tour.mjs` open `/board?id=` first, and the Settings checks reuse that same tab. The new-account visits have no board yet.
- **Smallest fix:** after line 158 add
  ```ts
  if (path === '/board' && boardId && !boardsLoaded) return;
  ```
  **Tried on a scratch static export:** every journey above then made exactly 1 page change and showed the tour, with 0 and 400 ms of delay. The existing 10-second limit should still end the wait for a board that never loads. I read that in the code but did not test it.
- **Tests to add:**
  - In a new browser context with an existing board, open `/projects`, press Start, and check that the tour shows on the board after one page change. Repeat from `/inbox`, and for "Show me" on Settings.
  - Run this against a **production build**, or assert the page-change count, because the development server hides the loop.
- **Blocks:** **UAT yes, production yes.**

### T7-L1 (low): on a phone, Back cannot reach the card steps after opening another page
- **Where:** `guide.tsx:175-181`. Resuming on another page rebuilds the list from what is visible there.
- **Reproduced at 390 px:** after opening Inbox, "7 of 7" becomes "3 of 3", and Back ends at "Your boards". In the collaboration tour, opening Activity gives "1 of 1" with Back disabled.
- **Also on desktop:** the same happens after opening and closing Search on Import or Inbox.
- **Impact:** the tour still finishes properly and nothing breaks.
- **Smallest fix:** when resuming away from the board, keep the earlier board steps in the list, so Back can use the new route to the board.
- **Blocks:** neither.

### T7-L2 (low): Escape during a finger drag ends the tour instead of cancelling the drag
- **Where:** `guide.tsx:329-335`. The tour's listener runs before the drag's own one and stops the key.
- **Reproduced at 820 px with touch and a keyboard:** the drag carried on, the tour closed and `skipped` was saved.
- **Impact:** needs a tablet with a keyboard, so it is rare. Mouse drags are not affected.
- **Smallest fix:** ignore Escape while `[data-touch-dragging]` is present.
- **Blocks:** neither.

### T7-L3 (low, tests): the shipped flow is unreliable on a production build
- **Where:** `scripts/e2e/tour.mjs`, `exercise()`. It presses Escape as soon as the card drawer is visible, but the drawer takes focus one frame later.
- **Result:** 2 of 4 runs failed on the production build, at "Card details" still open. All 6 development runs passed.
- **Smallest fix:** wait for focus to be inside the panel before pressing Escape. This matters if T7-B1's test runs on a production build.
- **Blocks:** neither.

## Outside this change, worth its own ticket
**With Reduced Motion on, Escape does not close a card.** The drawer is still `visibility: hidden` when `card-detail-drawer.tsx:98` tries to focus it, so focus falls to the page body.
- Production builds: closed 0 of 12 times with Reduced Motion, 12 of 12 without.
- The result is the same on the pre-tour commit `6776195`, so the tour did not cause it. It explains the unexplained note at the end of review 6.
- It does affect people with Reduced Motion on the "Inside a card" step. The Close button works.

## Every step, followed as written
All rows below started from a board and used normal motion on the production build, unless noted.

| Tour | People and widths | Result |
|---|---|---|
| Welcome | Member and Viewer at 1440 and 390 | Every step returned, `completed` saved. Dragging and the Move button both work. |
| Welcome, no project yet | New person at 1440 (shipped flow) | Creates a project and board, continues, `completed` |
| Plan and link (development server) | Viewer at 1440 and 390, with and without dated cards | `completed` |
| Card workflow | Manager at 1440 and 390 | Filtered, saved a view, added an assigned card, went through the duplicate dialog. `completed`. |
| Board management | Manager at 1440 and 390 | Overview, board, created another board. `completed`. |
| Collaboration (development server) | Manager at 1440 | Import and Trash included, `completed` |
| Collaboration | Manager at 390 | `completed`, see T7-L1 |

**In List layout** cards cannot be dragged, so only the second half of the Move text ("Or choose Move") applies there.

**Earlier R4 and R5 findings:**
- The shipped flow passed on form typing, board search, resizing, and setup continuing after creation.
- My own probes passed on sign-out with a second person, and on collapsing the sidebar.
- The API test passed on missing database rights.

## Scores

| Category | Weight | Min | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.4 | Identity only from the session; tokens, expired sessions and foreign origins refused in tests I ran |
| Functional and API | 25 | 8.5 | **5.5** | The API is sound and steps work from a board, but Start fails from the usual landing page |
| Data integrity and concurrency | 15 | 8.5 | 9.2 | One atomic statement, first outcome wins, additive migration |
| Tests and evidence | 15 | 8.5 | **7.5** | Good drag and detour tests, but the main entry route is untested and only the development server is used |
| Maintainability | 10 | 7.5 | 8.0 | Tour data is clear; `guide.tsx` has many interacting states, which is how this loop stayed hidden |
| Operations and recovery | 5 | 7.0 | **4.0** | Unlimited page changes and API reads from one click |

Total: 2.82 + 1.375 + 1.38 + 1.125 + 0.80 + 0.20 = **7.70**

## Tests I ran

| Check | Result |
|---|---|
| `guides.test.ts` on PostgreSQL | 2 of 2 pass. I changed the database-name guards in my scratch copy only. |
| `apps/web/test/tours.test.ts` | 14 of 14 pass |
| Contracts | 142 of 142 pass |
| Embedded migrations and OpenAPI checks | pass (33 migrations, 127 operations) |
| Production build and static export | pass |
| Shipped tour flow | 6 of 6 on the development server, 2 of 4 on the production build (T7-L3) |

**Pending from the architect:** full API and browser suites, and both typechecks. My own web typecheck in the scratch copy printed missing-declaration errors for CSS imports. I did not look into them, and Next's build passed, so use your own result.

**Not covered**
- Screen reader, colour contrast and true 200% browser zoom.
- Safari and Firefox. I do not know how they behave in the loop.
- Archived-boards-only accounts: my probe query failed, so I have no new evidence. Review 6 covered it.
- The full route-auth and cookie matrices. I read the changes but did not run them.
- The JSON review record the gate requires.

**Manifest:** 48 changed files outside `docs/reviews`, digest `e64721de026c66113cfd081c058dc1522c741723d014f5a776d0dae20a4dea20` (method in `docs/reviews/README.md`). It covers changed files only, not a full `scopeRoots` manifest.
- List: `/private/tmp/claude-501/s/888151190513/scratchpad/review7/manifest.txt`
- Loop probes: `/private/tmp/claude-501/s/888151190513/scratchpad/review7/p10.mjs` and `/private/tmp/claude-501/s/888151190513/scratchpad/review7/p11.mjs`
- Static server they used: `/private/tmp/claude-501/s/888151190513/scratchpad/review7/srvx.mjs`

That folder is temporary, so copy anything you want to keep.

**Clean-up:** my databases are dropped and my servers stopped. Nothing in the worktree was edited, committed, pushed or deployed.

## What is needed next
1. Fix T7-B1 and add its test. T7-L2 is a similarly small change.
2. **Do not deploy this commit to UAT.** The user's go-ahead was tied to a passing review, and testers who start from Projects would hit the loop straight away.
3. Get a fresh review of the new commit, with browser checks on a production build. This is another failed round, so section 8 of the gate again needs the architect or owner to decide on continuing.

TOUR: FAIL 7.70