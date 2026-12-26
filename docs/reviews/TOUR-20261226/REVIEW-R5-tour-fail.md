# Review 5: guided walkthrough at `e965144`

**Verdict: FAIL, 8.68.** The total is above 8.5, but two category minimums are missed and three mandatory findings are open.

- **Target:** `git diff 6776195 e965144`, clean tree. HEAD was unchanged before and after the review.
- **Reviewer:** Claude Opus 5.6, fresh context. I wrote none of this code.
- **Method:** source review, plus probes in real Chrome against the real API and PostgreSQL. Everything ran from a scratch copy on ports 45931/45932 with `review5_*` databases on 55614.

**In plain English:** most of what failed last time is fixed. The tour now pauses for real dialogs, menus, popovers and drawers. The New card form is not a dialog, though, so the tour does not see it. The tour says "Choose New card"; the person does, and the tour card covers the title box they should type in. If they press Escape, as the form suggests, the whole tour ends for good.

## Earlier findings

| Earlier finding | Result now |
|---|---|
| B-M1: following a step ends the tour | **Partly fixed.** Works for New project, New board, card, Move, Filter, phone sidebar, account menu, Search, Overview, Import and Trash. **Fails for New card (T5-M1).** |
| B-M1: first project and board lead on to the rest | **Partly fixed.** Works from the "create" steps (1440 and 390 px) and after Finish. **Fails after one press of Next (T5-M3).** |
| Highlighted link lost or repeated | Fixed on desktop. One step is still dropped on a phone (T5-L1). |
| B-L1: 500 when the login has no rights yet | **Fixed.** With a real restricted role holding no rights, SELECT only, or INSERT only, GET and PUT both answer 200 with `available:false`. With full rights, `available:true`. |
| B-L2: Escape elsewhere dismisses the offer | **Fixed for the offer.** The same fault remains for a running step (T5-M1, T5-M2). |
| B-L3: tests avoid the main path | **Improved, not closed.** The New card form, typing, and Next-then-create are untested. |

## Findings

### T5-M1 (medium, mandatory): the tour covers the New card form, takes its focus, and Escape ends the tour
- **Where:** `apps/web/src/components/shell/guide.tsx:17-19` (`blocked()`), `:126`, `:264`, `:271-275`.
- **Cause:** the form opens inside a column and is not a dialog. `blocked()` notices it only once it holds a draft.
- **Reproduced:** Member, step "Add work", clicked the highlighted **New card**.

| What the person does | What happens |
|---|---|
| Form opens, 1440 px | Tour card stays up over the title field. A real click on the title was blocked. |
| Form opens, 390 and 421 px | Tour card overlaps the top of the form, including most of the title box at 390. |
| Presses Escape (the form says "Esc to cancel") | Tour ends and `welcome / skipped` is saved on the account. **The form stays open**, because the tour swallowed the key. Without the tour, Escape closes the form. |
| Types "a", deletes it, types "hello" | Tour returns and takes focus. The field stays empty and "hello" is lost. |

- **Impact:** hits everyone who can add cards when they follow this step. No saved data is harmed.
- **Smallest fix:** add `.quick-add-form` (or a `data-` marker on the form) to the `blocked()` selector.
- **Blocks:** UAT yes, production yes.

### T5-M2 (medium, mandatory): the tour takes focus while someone types in board search
- **Where:** `guide.tsx:239-246` leads to `:264`. The typing check at `:126` is also skipped when paused.
- **Scenario:** step "Inside a card" is showing and the person types in the board search. The highlighted card is filtered out, the step is dropped, and the next step focuses itself.
- **Reproduced:** after "zzz qqq", focus had moved to the tour card. The next letters, "ABC", never reached the search box.
- **Same cause, second effect:** with any step showing, Escape in the search box ends the tour and saves `skipped`. This was reproduced too.
- **Smallest fix:** one `typing()` helper covering a focused input, textarea, select or editable area. Use it in three places:
  - `prepare()`, whether or not the tour is paused
  - before `card.focus()`
  - in the Escape handler, unless focus is inside the tour card
- **Blocks:** UAT no, production yes.

### T5-M3 (medium, mandatory): pressing Next once before creating loses the board steps
- **Where:** `guide.tsx:153-160`, `apps/web/src/lib/guide-state.ts` `continuation()`. It moves on only if the *current* step is a create step.
- **Reproduced at 1440 px:** a new person with no project pressed Start, then Next (now on "Search everywhere"), then created a project and a board. On the new board the tour showed only "2 of 3 Search" and "3 of 3 Inbox". It then saved `welcome / completed`.
- **Impact:** boards, New card and Filter are never shown, and the tour is not offered again. The brief says to "continue when a board exists".
- **On a phone:** at 390 px, the card for that Search step also sits over the **New project** button, so the person must press Back or move on first.
- **Smallest fix:** when the current step list still holds a `create-*` step and that setup is now done, continue from `create-board` or `boards`. Do this only when setup has really moved on. Otherwise, opening and closing Search would send people back to the create step.
- **Blocks:** UAT no, production yes.

### T5-L1 (low): on a phone, following Overview drops a manager's last step
- **Where:** `guide.tsx:28-36` and `:159`. Permission is read from the board header, which other pages do not have.
- **Reproduced:** Manager, 390 px, "Show me" for board management.
  - Clicking Overview in the sidebar left 2 steps: Overview and Your boards.
  - "Make another board" never appeared, although `/project` has that button and the manager may use it.
  - Without clicking, the phone tour also has only 2 steps, because the sidebar button is hidden there.
  - Desktop shows all 3 steps, both ways.
- **Smallest fix:** put `data-tour-manage` on the project page header too, or take the role from the active project.
- **Blocks:** neither.

### T5-L2 (low): narrowing the window mid-tour drops steps and records "skipped"
- **Where:** `guide.tsx:239-246`. A step whose sidebar control becomes hidden is removed, and its "Open the menu" fallback is not tried.
- **Reproduced:** Viewer, resized from 1440 to 390 px. "Your boards" vanished, then Search and Inbox were dropped. The saved outcome was `skipped`, although the person had pressed Next throughout. Hiding the desktop sidebar should act the same way from the code; I did not run that.
- **Smallest fix:** pause and look up the targets again before removing a step.
- **Blocks:** neither.

### T5-L3 (low, tests): the browser flow passes with all of the above present
- **Where:** `scripts/e2e/tour.mjs:153-168, 198-222`.
- **Verified:** I ran this flow alone on the unmodified code and it passed.
- **Add:**
  1. Click the highlighted New card. Check that the tour card is gone, the title can be clicked, Escape closes the form, and the tour returns with no receipt saved.
  2. Type and clear text in that form, and check focus stays there.
  3. Type a search that removes the highlighted card, and check every letter arrives.
  4. Press Next, then create a project and board, and check the tour reaches "Your boards".
- **Blocks:** with M1 to M3.

## Trial of the fixes (scratch copy only)
I applied small versions of the M1, M2 and M3 fixes. All the desktop failures above went away: the form closed on Escape, "hello" and "ABC" arrived, and the tour continued at "Your boards". The shipped tour flow still passed. My M3 trial was cruder than the fix described above, so use the described one. I did not rerun the phone overlap, typecheck or the full suites with the trial fixes.

## Checked and found sound
- **Pause and continue:** card drawer, Move dialog, Filter, search palette, account menu and phone sidebar all hide the tour, which then returns to the same step.
- **Offer:** it hides under the palette and returns. Escape in the New card form closes the form and keeps the offer.
- **Long detour:** at 390 px, 12 seconds on Inbox during a card step, then Back, returned to the same step.
- **Finish, then create a board:** the tour resumed. After Skip it was not offered again.
- **Sign-out and account change:** no tour or highlight was left behind. The next person got their own offer.
- **Archived boards only:** a Viewer got Search and Inbox. An Owner got "Your first board" and those two. Nothing got stuck.
- **Removed card node:** the step was dropped and the tour moved on.
- **API:** own rows only. Tokens, MCP, expired and foreign-origin calls are refused. The write is one atomic statement, and the first outcome wins.

I also looked at focus after adding a card. It falls to the page body even without the tour, so I do not count that against this change.

## Scores

| Category | Weight | Min | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.4 | Session identity only; other callers refused |
| Functional and API | 25 | 8.5 | **8.0** | API correct; M1 to M3 break named requirements |
| Data integrity and concurrency | 15 | 8.5 | 9.2 | Atomic first-write-wins; additive migration |
| Tests and evidence | 15 | 8.5 | **8.0** | Much better flow, but it misses the New card step and typing |
| Maintainability | 10 | 7.5 | 8.5 | Clear tour data; `guide.tsx` has many interacting states |
| Operations and recovery | 5 | 7.0 | 8.6 | Calm before the migration and before the grants |

Total: 2.82 + 2.00 + 1.38 + 1.20 + 0.85 + 0.43 = **8.68**

## Tests I ran

| Check | Result |
|---|---|
| `apps/api/test/guides.test.ts` on PostgreSQL | 2 of 2 pass |
| `apps/web/test/tours.test.ts` | 14 of 14 pass |
| Contracts | 142 of 142 pass |
| Embedded migrations and OpenAPI checks | pass (33 migrations, 127 operations) |
| Shipped tour browser flow, alone | pass |
| My browser and restricted-role probes | ran; results above |

**Pending from you:** full API and browser suites, both typechecks, the web build.

**Not covered**
- Screen reader, contrast and real 200% zoom.
- A real drag of the highlighted card.
- The full route-auth and cookie matrices. I read their changes but did not run them.
- The deletion race and the 0033 to 0034 upgrade script. Review 4 ran them and I did not repeat them.
- The UAT Worker placement change in `apps/api/wrangler.jsonc`. It is in this diff but is not part of the tour, and I did not assess it.
- The JSON review record the gate requires. I did not create it.

**Manifest:** 47 changed files outside `docs/reviews`, digest `a0e9275bcaac1266d3ee6e5b5d1f5e35f500e2b87d250ae4faa832b30fb3ae93`. List: `/private/tmp/claude-501/s/888151190513/scratchpad/review5/manifest.txt`. It covers changed files only, not a full `scopeRoots` manifest. Probe scripts and screenshots are in the same temporary folder; `A1.png` and `E390.png` show T5-M1.

**Clean-up:** my databases, test role and servers are removed. Nothing was edited in the worktree, committed, pushed or deployed.

## What is needed next
1. Fix T5-M1, T5-M2 and T5-M3, and add the four browser checks.
2. Get a fresh review of the new commit, with the full suite results attached. This review does not clear the tour for UAT or production.

TOUR: FAIL 8.68