# Review 8: guided walkthrough at `6c2e9a3`

**Verdict: FAIL, 8.745.** The product code is in good shape and I found nothing in it that must block. The commit fails because its own required browser test cannot pass. That is a hard blocker (gate section 6, "Required … test fails") and puts Tests at 7.0, below the 8.5 minimum.

- **Target:** `git diff 6776195 6c2e9a3`. HEAD was `6c2e9a33435c4952d68f07751fd8416075b76fcf` before and after, and the worktree was clean.
- **Reviewer:** Claude Opus 5.6, fresh context. I wrote none of this code.
- **Method:** source review, plus headless Chrome against the real API and PostgreSQL. I used a scratch copy on ports 45931/45932 (control port 45933) and `review8_*` databases on 55614. All my browser probes used the **static export**, the form that ships.

**In plain English:** the endless page flipping is fixed. Pressing Start on Projects, Inbox or Settings now makes one page change and shows the tour, even on slow connections. Dragging works by mouse and finger. But a line added to make the browser test steadier is wrong. It waits for the Filter panel to take keyboard focus, which that panel never does, so the test fails every time. One small edit fixed it in my copy.

## Review 7 findings, retested on the static export

| Finding | Result | Evidence |
|---|---|---|
| **T7-B1: endless page changes** | **Fixed** | See the next table. With `f98ef3d`'s `guide.tsx` put back, `tour-export.mjs` failed 7 of 7, with 148 to 384 page changes. The current code passed 7 of 7, twice. |
| **T7-L2: Escape during a finger drag** | **Fixed** at 820, 390 and 320 px | Escape cancels the drag, the card stays put, the tour returns on the same step and nothing is saved. A later drag moves the card, and a later Escape ends the tour as normal. |
| **T7-L3: unreliable test** | **Not fixed, now worse** | See T8-B1. |
| T7-L1: phone Back after leaving the board | Unchanged, as agreed | "7 of 7" becomes "3 of 3". |

### T7-B1 in detail

| Start from | Page changes | Result |
|---|---:|---|
| `/`, `/projects` (1440 and 320 px), `/inbox`, `/my-tasks`, `/activity`, `/people`, Settings | 1 | Tour on the board in about 0.6 s |
| All API calls 400 or 1,500 ms slower; board 3 or 7 s slower; page data 1.2 s slower | 1 | Tour appears once loaded |
| Board takes 12 s or never answers | 1 | Tour ends quietly. No receipt, so it can be offered again after a reload. After the never-answers case, Inbox still opened normally. |
| Board returns 404 or 500 | 1 | No loop, no tour |
| Board list returns 500 | 0 | No loop, no tour |
| Remembered project differs from an earlier board | 1 | Opens the remembered project's board |
| Archived boards only | 1 | Viewer and Member get Search and Inbox. Owner gets "Your first board" too. |
| No project, or a project with no board | 0 to 1 | Correct "create" step |
| Several projects, none opened yet | 0 to 1 | No loop, but see T8-L1 |

"Take the tour" on a dead board link does nothing visible for at least 16 s. The page already says the board is unavailable, so I do not count it as a finding.

## Findings

### T8-B1 (high for the gate, hard blocker; test only): the shipped browser test always fails
- **Where:** `scripts/e2e/tour.mjs:213`, inside `exercise()`, called for the Filter step at line 248.
- **Cause:** the new line waits until focus is inside whatever just opened. That is right for the card drawer. The Filter panel (`components/ui/popover.tsx`, `use-popover.ts`) leaves focus on its button by design, so the wait runs out after 5 seconds.
- **Reproduced:** 5 of 5 runs of the shipped flow failed on the static export. The stack traces I kept all point to lines 213 and 248.
- **Second source:** your full browser run also failed. `/private/tmp/claude-501/s/888151190513/scratchpad/browser-merged5/results.json` (17:40, after this commit) says `runStatus: failed` with the same `toBe` error. Every earlier flow is listed as passed and the tour result is missing. I am inferring from the time that this run was on this commit.
- **Impact:** `npm run test:browser` cannot pass, and CI runs it (`.github/workflows/ci.yml:134`). In a failed run, nothing after the Filter step is checked: Settings "Show me", project and board setup, the drag, and the Import detour. No user is affected.
- **Smallest fix:**
  ```js
  if (target === 'card') await expect.poll(() => surface.evaluate(node => node.contains(document.activeElement))).toBe(true);
  ```
  **Tried in my scratch copy:** the whole flow then passed 4 of 4 on the static export. I did not run it on the development server.
- **Blocks:** **UAT yes and production yes, under the gate.** It is not a product risk.

### T8-L1 (low): people in several projects who have not opened one get a two-step tour
- **Where:** `apps/web/src/components/shell/guide.tsx:139-146` (offer), `:163-164`, `:198-208`. With several projects and none opened, `projectId` is empty and the tour treats the person as having no board.
- **Reproduced:**
  - A new person in two projects lands on Projects and presses Start. They see only "1 of 2 Search" and "2 of 2 Inbox". `completed` is saved, and opening a board later offers nothing.
  - Settings, "Show me: Calendar" shows Search instead of the calendar.
  - "Show me: Card workflow" says **"Create a board first to see this tour."** They already have boards, and a Viewer cannot create one.
- **Reach:** narrow. The "Open project" button after accepting an invitation makes the app remember that project. "Take the tour" works once a board has been opened.
- **History:** these lines are older than this commit. I found no mention of it in the earlier reviews.
- **Smallest fix:**
  - After line 140 add `if (!projectId && projects.some(item => !item.isArchived)) return;`
  - Change the message to "Open a board first to see this tour." when the person has projects.
- **Trial of the first line:** the offer waited on Projects, then appeared on the board with all 5 Viewer steps. I did not try the message change.
- **Blocks:** neither. Worth doing in the same commit.

### T8-L2 (low, tests): the static-export test has gaps
- **Where:** `scripts/e2e/tour-export.mjs`, last group of runs.
- **Problem 1:** the Viewer's `/` case makes 0 page changes. An earlier run in the same script already saved that person's last board, so `/` opens the board directly and never tests landing on Projects. My own fresh-account probe did cover it, and it passes.
- **Problem 2:** no package script or CI step runs this file. Only `docs/TOURS.md` mentions it, although the development server hid this very bug.
- **Smallest fix:** use a fresh fixture for the `/` case, and add a package script and CI step after the static build.
- **Blocks:** neither.

## Every step, followed as written (static export)

| Tour | People and widths | Result |
|---|---|---|
| Welcome | Member and Viewer, 1440 and 390 | Every step returned after its action, `completed` saved |
| Welcome, nothing set up | New person, 1440 (shipped flow with the T8-B1 fix) | Creates a project and board, continues, `completed` |
| Plan and link | Viewer, 1440 and 390, with and without dated cards | `completed` |
| Card workflow | Manager, 1440 and 390 | Filtered, used the saved-filter box, added a card, went through the duplicate dialog, `completed` |
| Board management | Manager, 1440 and 390 | Overview, board, created another board (confirmed in the database), `completed` |
| Collaboration | Manager and other roles, 1440; Manager, 390 | Import and Trash shown only to Manager and Owner, `completed` |

**Regression samples from reviews 4 to 6, all sound:**
- **Mouse drag under the tour card** at 1440 and 1280 px: the card moved and the tour returned.
- **Finger drag** at 820, 390 and 320 px: moved. The Move button also works.
- **Back** from Inbox or Search goes to the board on desktop.
- **Detours:** Search, account menu, page selector and template download on Import keep the step.
- **Sign-out:** nothing left behind, and the next person got their own offer. Collapsing the sidebar keeps the step.
- **New card form, board search typing, resizing, setup continuation:** covered by the shipped flow, with the T8-B1 fix.

**Other new code:** I found no fault caused by the two-page-change limit. If someone clicks Inbox while the board is still loading, the tour takes them back to the board once. After that it leaves them alone.

## Scores

| Category | Weight | Min | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.4 | Identity only from the session; tokens, expired sessions and foreign origins refused; both access matrices pass |
| Functional and API | 25 | 8.5 | 8.9 | The loop is gone in every case I tried and all steps work; T8-L1 remains |
| Data integrity and concurrency | 15 | 8.5 | 9.2 | One atomic statement, first outcome wins, additive migration |
| Tests and evidence | 15 | 8.5 | **7.0** | The new export test really catches the loop, but the required browser flow always fails |
| Maintainability | 10 | 7.5 | 8.3 | Clear tour data; `guide.tsx` still has many interacting states |
| Operations and recovery | 5 | 7.0 | 8.8 | Page changes and waiting are now limited; failures end calmly |

Total: 2.82 + 2.225 + 1.38 + 1.05 + 0.83 + 0.44 = **8.745**

## Tests I ran

| Check | Result |
|---|---|
| Shipped `tour.mjs`, unmodified, static export | **0 of 5 pass** |
| Same flow with the one-line fix | 4 of 4 pass |
| `tour-export.mjs` | pass, 2 of 2 runs. Fails on the old guide code, as it should. |
| `guides.test.ts` on PostgreSQL | 2 of 2 pass |
| Route-auth matrix, cookie matrix and OpenAPI parity | pass, no failures |
| `apps/web/test/tours.test.ts` | 14 of 14 pass |
| Contracts | 142 of 142 pass |
| Embedded migrations and OpenAPI checks | pass (33 migrations, 127 operations) |
| Static export build | pass |

For the API tests I changed only the database-name guards in my scratch copy.

**Pending from the architect:** the full API suite, both typechecks, and a full browser run after T8-B1 is fixed.

**Not covered**
- Screen reader, colour contrast and true 200% browser zoom.
- Safari and Firefox.
- The account-deletion race and the 0033 to 0034 upgrade script, beyond what `guides.test.ts` does.
- The JSON review record the gate requires. I did not create it.

**Manifest:** 49 changed files outside `docs/reviews`, digest `4b4624ca8fdf4b76f0f24d5cad33c11468d9f204d42f153226e7b32fbd783f51`. It covers changed files only, not a full `scopeRoots` manifest.
- List: `/private/tmp/claude-501/s/888151190513/scratchpad/review8/manifest.txt`
- Main probes: `/private/tmp/claude-501/s/888151190513/scratchpad/review8/a1.mjs`, `/private/tmp/claude-501/s/888151190513/scratchpad/review8/a2.mjs`, `/private/tmp/claude-501/s/888151190513/scratchpad/review8/m1.mjs` and `/private/tmp/claude-501/s/888151190513/scratchpad/review8/t1.mjs`

That folder is temporary, so copy anything you want to keep.

**Clean-up:** my databases are dropped and my servers stopped. Nothing in the worktree was edited, committed, pushed or deployed.

## What is needed next
1. Fix `tour.mjs:213`. I recommend adding the T8-L1 line and message in the same commit.
2. Run the full browser suite and `tour-export.mjs` on that commit and attach the results.
3. Get a fresh check of the new commit. If only these lines change, it can be short, because the product behaviour above is already evidenced.
4. **UAT:** `RELEASE.md` says UAT already runs the loop fix (`614c28d`). This commit's drag fix is not there yet, and "put the drag fix on UAT" was tied to a review. This review is not a pass, so deploying before step 3 needs the owner's explicit decision. I found no product fault that would harm testers.

TOUR: FAIL 8.745