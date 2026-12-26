# Guided walkthrough — round 9

Local changes for findings-8.md and tests-8.md. All four findings were valid. Independent review and browser acceptance remain open. Earlier scores and browser results apply to older source.

## Actions and decisions

- B-M1. A dialog, menu, popover, navigation drawer or unsaved draft hides the guide and removes its highlight. The shell keeps the instruction and checks for closure every 300 ms. Blocked checks consume none of the target search budget. After closure it resolves controls again by catalogue position and permission. This costs another DOM lookup but avoids pointing at a card that React replaced. Closing without creating resumes the same instruction. Creating a project advances to board creation, and opening the first new board continues welcome without an intermediate Finish. The guide never submits the forms. Unanswered offers return after closure.
- B-L1. PostgreSQL checks SELECT and INSERT separately before reading or recording receipts. Either missing grant uses the same unavailable response as a missing table. The next request probes again. The test substitutes pg_monitor for one privilege check at a time in the actual query while the harness owns the table. This exercises both endpoint responses without changing shared grants. A real interrupted production upgrade was not run.
- B-L2. Escape outside the unanswered offer reaches the page. Focus inside the offer still allows dismissal and Escape during an active step skips. Browser assertions cover the board search input and an offer outside focus.
- B-L3. The diagnostic clicks the card, Filter, Inbox and a phone drawer followed by a board link. It checks return and receipts. A fresh fixture after the work snapshot covers cancelling and reopening New project, submitting both creation forms, continuing on the board, completing and reloading. Unit tests cover cancelled setup, successive creation and unchanged instructions.

## Evidence and limits

Root and web typechecks passed. Web 461/461, contracts 142/142, guides, OpenAPI parity and route authorization 627/627 combined, separate cookie mutation matrix 61/61. The standalone guide run (2/2) overlaps the 627. OpenAPI check passed for 127 operations and 270 schemas. Embedded migration check matched 33. Production web build and node --check scripts/e2e/tour.mjs passed.

Browser verification is pending. The initial diagnostic refused to overwrite old evidence. A fresh locked full run hit EMFILE and repeated sign-in 404s until startup timed out. With polling and separate output, the locked diagnostic reached sign-in but bundled Chromium and installed Chrome both exited with SIGABRT before any scenario ran. The browser script received additional assertions afterward and passed syntax checking only. The architect needs to run the locked browser suite against this source and obtain an independent backend review before closure. No hosted validation, commit, push or deployment.

## Historical reports

# Guided walkthrough handoff

Local implementation on overnight/feat-tour. Backend review remains open. Browser acceptance is blocked. No hosted checks, push or deployment.

## What changed

Welcome, the current release and three earlier releases share one typed step catalogue. The signed-in shell offers the guide after profile setup. It checks for unsaved work and dialogs, follows the guarded router, resolves visible controls, filters editing and management steps and repositions a keyboard-accessible floating card. On a phone the navigation control can stand in for a closed sidebar. Account and Settings allow replay. Finishing setup before a board exists defers the rest to the first board opened in that shell. A reload during that gap can offer welcome again.

The server compares account creation with **2026-12-26 00:00 UTC**. The architect confirmed this eligibility cutoff because people joining from that instant had never seen a tour. New accounts qualify for welcome and older accounts for plan-and-link. GET and PUT under /api/v1/me/guides use session identity. Migration 0034 stores the first outcome per account and guide. A database uniqueness constraint handles competing writes without duplicate rows. Probing for the table costs an extra query but lets the same process recover after upgrade. Browser storage saves choices per account and retries missing receipts at the next successful load. If both local storage and the API fail, only tab memory survives. See [maintenance instructions](docs/TOURS.md).

## Round 6 — findings-5 and tests-5

Current implementation and evidence supersede the historical notes below. The review gate remains open. The architect owns the locked browser run and the independent review record.

- 1–2. The Move button loses its fade only during highlighting, so the first opacity measurement is meaningful. When a target disappears or does not fit, remove the instruction at its position. Search and Inbox can share the same phone button. Removing every instruction with that button used to lose both. Retiring the last instruction now completes the run, which prevents an empty list from restarting it.
- 3–4. Calendar points to the desktop layout switch or the phone View button. Filter describes the separate controls. Modal, nonmodal and alert dialogs, menus, open popovers and draft changes stop the guide. Capturing toggle events covers a popover opening without any HTML attribute change.
- 5–6 and 12. Empty accounts exclude board instructions even with a phone menu. Automatic setup waits in the shell until board targets resolve, including while a draft blocks the page. Manual replay does not schedule a later restart. Reload before a board exists may offer welcome again by design. Unengaged dismissal leaves focus alone. Hidden, disabled or inert return controls fall back to main. A draft blocks replay with a save-or-discard message.
- 7. The confirmed date stays in the server query and is explained in docs/TOURS.md. It answers who has previously had the opportunity to see a tour.
- 8, 10 and 11. Tests compare the release catalogue with contract IDs, inspect the actual management links, deny storage, retire a shared phone control, and check distinct receipts, session and bearer boundaries. Broken JSON reaches the existing 400 handler, invalid values retain 422, and a missing account after authentication returns 401. A simulated empty account query covers that timing gap.
- 9. Removed the shared database restart error mapping and injected recovery test. One race of eight simultaneous writes exercises the first-receipt rule without 100 delete-and-repeat cycles. Removed the local TOUR review files. No approval is claimed.

### Local verification

Web 458/458 and contracts 142/142 passed. Both typechecks, OpenAPI verification, embedded migration verification, the web production build and browser script syntax passed. The first affected API run passed 630/631. My direct test expected 401 for a valid personal token. The route matrix specifies 403 for that credential, while anonymous, expired and hosted bearer requests receive 401. After correction the four files passed 631/631. I then added the missing-account simulation, reduced the stress loop and reran checks. The final four-file run passed 631 of 631 with zero skips. The initial setup test also exposed a board-creation step without a project. The final web run includes its correction.

### Browser and review limits

The architect reported a prior full API pass in tests-5.md and a Next startup timeout before the browser flow ran. I did not start Chrome or run the full API inventory. The updated diagnostic covers desktop normal motion, phone reduced motion, light and dark preferences, shared controls, draft feedback, Settings replay and the work snapshot. The half-size viewport models 200% reflow. Actual browser zoom, accessibility and the other browser assertions still need runtime evidence. No deployment or independent approval.

## First version, historical checks

- Root and web typechecks passed. The production web build passed. An early build caught an optional focus target and a concurrent typecheck saw missing generated Next files during rebuild. The corrected build and separate typecheck passed.
- Web 455/455 including 5 guide tests. Contracts 142/142. OpenAPI check passed with 127 operations and 270 schemas. Embedded migration check matched 33 files. Git whitespace check passed.
- Affected API tests initially passed 625/652. PostgreSQL entered recovery during that run. Both security matrices passed. The five other files passed 38/38 on focused rerun, including the guide upgrade and concurrency test. No clean single 652-test run. A separate eight-request probe returned a 500 once and passed 1/1 on retry. The cause is unresolved.
- Three browser script syntax checks passed. Local fixture checks confirmed five seeded guide IDs, fresh and existing eligibility, separate account saves and unchanged contents of eight work tables.
- Two locked diagnostic attempts. The first hit file watcher limits and a sign-in 404. Polling reached sign-in successfully, then Chrome aborted at launch with SIGABRT and EPERM. **Zero browser cases executed.** Phone, keyboard, zoom, visual contrast, live focus and real interaction remain unverified. See artifacts/browser-tour-20261226-run1 and run2 locally.

## Round 2 repair

- The offer had index −1 and zero resolved steps. Comparing the index with length minus one made Start submit completion immediately. The button now uses one tested action for both its label and its click. The existing outsider check still requires focus, a real highlighted target, the first project step and a skipped receipt. The supplied snapshot lacked the assertion line, so this is a source diagnosis.
- The panel subscribes to draft changes and observes dialog and menu changes so it retires before waiting for a timer. Shared dialog footers wrap, long labels can break, and the grid column can shrink. The browser flow holds back eligibility while a project dialog is open, checks all three buttons at 421 and 390 pixels, retains a draft across close and replay, then discards it before the original welcome checks. Viewer and outsider creation dates are explicit to keep the synthetic cases stable.
- PostgreSQL refused new connections during these reruns. The cookie matrix recorded an unexpected disconnect followed by startup refusal (57P03). The earlier report also records recovery. The shared error handler previously mapped this code to HTTP 500. It now returns a safe 503 and a one-second retry hint for PostgreSQL shutdown, crash and startup refusals, including during session lookup. This lets a client distinguish a temporary outage from a programming error. It cannot restart PostgreSQL or acknowledge a write during an outage. The test injects 57P03, checks the redacted response and verifies no receipt appeared. The original isolated 500 has no recorded database code, so its exact cause is still unconfirmed.
- The concurrency test clears the actor's receipt between 100 rounds, sends eight simultaneous PUTs each time and checks the single result on every round. Twenty consecutive focused runs passed before adding outage injection (16,000 racing PUTs). The updated focused test also passed 1/1 with injection and 800 racing PUTs. No concurrent HTTP 500 reproduced. The unique key and conflict clause already protect the first receipt.

## Round 2 evidence and limits

Root and web typechecks, web build (20 static pages), web 456/456, contracts 142/142, migrations 17/17, embedded migration comparison (33 files), OpenAPI check (127 operations, 270 schemas) and tour script syntax passed. A four-file API run passed 630/630 before the outage mapping. Later interrupted runs passed 42/64 and 14/64 during database recovery. The first four-file run with the shared error change passed 601/630 with a database disconnect and startup refusal. The final serial run passed 632/632 across cookie-mutation-matrix, error-catalog-scan, google-identity-binding, guides and route-auth-matrix with the shared error change. Earlier failures remain part of the evidence.

The locked diagnostic aborted at Chrome launch with SIGABRT. Zero browser cases ran. The architect needs to verify phone layout, draft protection, focus, replay and outcomes on a browser-capable host. The round-one review has an empty findings array, incomplete evidence and a score of 8.4. The original acceptance criteria cannot be retroactively frozen. Fresh independent review of an immutable target and source-bound logs remain required. No backend closure or hosted verification.

## Follow-up to findings-1.md and tests-1.md (862b449)

The supplied finding reports failed checks. The browser log shows PostgreSQL refusing the first connection at CREATE SCHEMA (57P03, recovery in progress), before the tour ran. The supplied API summary omits individual errors. I reproduced the same pattern locally on 127.0.0.1:55611 even after pg_isready reported accepting connections. A serial seven-file run lost its connection during POST comments, followed by 57P03 (625 passed, 34 failed). A second lost it during Viewer role isolation (62 passed, 31 failed). Both operations passed on another attempt. Startup waiting alone cannot prevent a running server dropping connections. The reason PostgreSQL restarted is unknown. I left application code and assertions intact. Retrying a whole mutation after losing its response could repeat work.

Separate file runs passed guides 1/1 including the 0033 upgrade and concurrent writes, migrations 17/17, GitHub connection 8/8, Google identity 8/8, OpenAPI parity 4/4 and route auth 560/560. Cookie matrix alone passed 8 and failed 53 after a disconnect during project reopen. Root and web typechecks passed, web 456/456, contracts 142/142, OpenAPI 127 operations and 270 schemas, embedded migrations 33 matched.

Locked browser diagnostic preserved existing results. A fresh output directory exposed Watchpack EMFILE errors and repeated /signin 404s. With WATCHPACK_POLLING=1000 and isolated Next output, /signin returned 200 and Chrome aborted with SIGABRT before any cases ran. Browser acceptance and independent backend approval remain open.

The complete cookie matrix rerun passed 61/61, including project reopen and the previously interrupted comments and role cases. All seven files therefore passed individually (659/659 combined across separate runs). Neither combined attempt was green. The web production build passed. The architect should check PostgreSQL service logs for the restarts and rerun the locked browser diagnostic on a Chrome-capable host.

## Round 3 — findings-2.md and tests-2.md

The supplied browser failure is real. Replay saved a DOM node when the menu opened the tour. A connected node can become hidden or inert (unable to receive focus), and the rail can be replaced. Guide now looks up the visible account control when replay ends, with the navigation button as fallback for a closed drawer. This handles layout changes at the cost of a fresh lookup on exit. Automatic offers still use the original focus destination. scripts/e2e/tour.mjs now asserts replay focus before shortcuts and removal after Escape before checking account focus. The precise cause of the original focus loss and the fix remain browser-unverified.

Local checks passed both typechecks, web 456/456, contracts 142/142, OpenAPI 127 operations and 270 schemas, 33 embedded migrations, and the production web build.

PostgreSQL results for this round

- Guide test passed standalone 1/1 and in both grouped runs, including the upgrade from 0033.
- Seven affected files together passed 619/652. The first failure lost a connection during card restore. PostgreSQL then refused connections during recovery (57P03). Migration integrity, OpenAPI parity and route authentication passed.
- Cookie matrix alone passed 33/61. Four files together passed 52/78, including Google identity and guides. GitHub connection alone passed 8/8. Final cookie retry passed 7/61. The disconnect moved between operations. The supplied summary lacks the underlying errors, so the original database failure cause remains unknown. Local results show interrupted connections and recovery. No backend changes or review approval this round.
- Locked diagnostic first lost PostgreSQL, then reached Chrome launch and aborted with SIGABRT. Zero browser cases verified. The architect needs to check PostgreSQL restart logs, rerun the affected tests on a stable instance and verify replay and focus in the locked diagnostic on a browser-capable host.

## Round 4 — findings-3.md and tests-3.md

The supplied summary reports 611 API passes and 40 failures. It omits the first exception and shows only the tail of a database client for the browser failure. The first five individual runs passed according to that summary. The failures remain open. No product or test changes this round.

Fresh local checks passed root typecheck, web typecheck, web 456/456 (including six tour tests), contracts 142/142, OpenAPI 127 operations and 270 schemas, 33 embedded migrations and the production web build. I initially ran web typecheck during the build and it lost generated .next/types files. It passed separately after the build.

The prescribed PostgreSQL endpoint refused connections before testing and still had no response afterward. Local initdb could not start a disposable replacement because the installed client tools lack the postgres server executable. Guides, cookie matrix, GitHub connection, Google auth system and migrations together reported 0/95 with ECONNREFUSED. Google identity binding separately reported 0/1 with the same error. The locked browser run protected an existing report, then with a fresh output directory failed at server.mjs:29 creating the test schema, before Chrome or any tour step. Zero browser cases verified.

A schema gives the browser fixtures their own tables, but they still need a running database. Retrying individual guide writes cannot fix a failure before those tables exist. The earlier failures partway through the cookie suite need the original first exception and server logs to establish their cause. Architect follow-up remains to restore the harness on 127.0.0.1:55611, rerun the affected files serially and the locked diagnostic, and capture the first error if interrupted. Backend approval remains pending.

## Round 7 — findings-6.md and tests-6.md

All four findings addressed in UI source. Losing the last available target now ends with skipped. Only an explicit Finish can defer the setup receipt. The unit test covers retirement with an earlier setup step still present, and the browser scenario checks the saved outcome before replay so a later Skip cannot mask a missing write. Setup waits for an unarchived board. Both document shortcut handlers check the key target so people can still use shortcuts outside the tour. Preparation timeout restores focus only from inside the panel.

Local passes — root and web typechecks, web 458/458, contracts 142/142, PostgreSQL guides 2/2, OpenAPI 127 operations and 270 schemas, 33 embedded migrations. First build overlapped the dev server in .next and failed collecting /activity. Isolated production build passed 20/20 static pages.

Locked diagnostic timed out starting Next (watcher EMFILE, /signin 404 then 500). Isolated retry with polling compiled /signin but Chrome aborted at launch with SIGABRT. Zero browser cases verified. Architect still needs the locked browser run for receipt timing, replay, viewer and owner layouts, keyboard, focus and work snapshot. Archived-only resume and timeout focus have no dedicated runtime coverage. No backend changes or independent approval this round.

## Round 8 — findings-7.md and tests-7.md

Guide PUT now locks the user row for the duration of the insert. If deletion wins, the statement finds no account and returns 401. If the receipt wins, deletion waits for the statement to finish. A separate existence check would leave a gap between checking and writing. Before migration the route checks identity before returning unavailable. The PostgreSQL regression substitutes a missing parent ID at the actual write after authentication and checks 401. Concurrent retries still preserve the first outcome.

Search had a plausible first-frame race. DialogLayer installed Escape and autofocus in a passive effect after rendering. A layout effect now installs them before paint, at the cost of running that setup synchronously for all shared dialogs. The sidebar diagnostic also checks combobox focus before Escape and retains closure and focus-return assertions. The previous trace alone cannot establish the original event timing.

Local results this round

- Root and web typechecks passed. Web 460/460, contracts 142/142, affected PostgreSQL guides 2/2. New unit cases cover loaded archived-only boards and whether timeout cleanup restores focus inside versus outside the guide. They exercise the decisions directly without mounting React or waiting ten seconds.
- OpenAPI generation and check passed (127 operations, 270 schemas). Migration embedding and check passed (33). Isolated npm run build:web exited 0, compiled successfully and generated 20/20 static pages.
- Locked npm run test:browser with polling exited 1 at Chromium launch (SIGABRT, kill EPERM during cleanup). Zero flows ran. The architect still needs to run the locked diagnostic on a browser-capable host to verify sidebar Escape and focus, tour roles, drafts, phone layouts, replay, persistence, shortcuts and work snapshot. Full API suite was not rerun. Independent backend review and approval remain pending.

## Round 10 — findings-9.md and tests-9.md

All six findings accepted. The previous browser run stopped before submitting the project. Both creation forms now select their submit buttons by exact accessible name. The close buttons have longer names.

Only initial discovery counts unsuccessful attempts. A paused guide can wait through setup and delayed board rendering. After a detour to Settings or Overview, board instructions wait for the person to return so the guide can check the actual controls and permissions. This avoids forcing navigation but requires returning to the board. Welcome alone advances setup and filters creation steps. Board management can retain New board for managers with a visible control. Entry and add-card routes suppress both preparation and display.

Three new web tests cover release scope, 100 simulated preparation cycles including a delayed board, and route guards. These checks exercise the decisions used by the component. Browser evidence is recorded in TOUR_REPORT.md.


---

# Later round

# Guided walkthrough — round 9

Local changes for findings-8.md and tests-8.md. All four findings were valid. Independent review and browser acceptance remain open. Earlier scores and browser results apply to older source.

## Actions and decisions

- B-M1. A dialog, menu, popover, navigation drawer or unsaved draft hides the guide and removes its highlight. The shell keeps the instruction and checks for closure every 300 ms. Blocked checks consume none of the target search budget. After closure it resolves controls again by catalogue position and permission. This costs another DOM lookup but avoids pointing at a card that React replaced. Closing without creating resumes the same instruction. Creating a project advances to board creation, and opening the first new board continues welcome without an intermediate Finish. The guide never submits the forms. Unanswered offers return after closure.
- B-L1. PostgreSQL checks SELECT and INSERT separately before reading or recording receipts. Either missing grant uses the same unavailable response as a missing table. The next request probes again. The test substitutes pg_monitor for one privilege check at a time in the actual query while the harness owns the table. This exercises both endpoint responses without changing shared grants. A real interrupted production upgrade was not run.
- B-L2. Escape outside the unanswered offer reaches the page. Focus inside the offer still allows dismissal and Escape during an active step skips. Browser assertions cover the board search input and an offer outside focus.
- B-L3. The diagnostic clicks the card, Filter, Inbox and a phone drawer followed by a board link. It checks return and receipts. A fresh fixture after the work snapshot covers cancelling and reopening New project, submitting both creation forms, continuing on the board, completing and reloading. Unit tests cover cancelled setup, successive creation and unchanged instructions.

## Evidence and limits

Root and web typechecks passed. Web 461/461, contracts 142/142, guides, OpenAPI parity and route authorization 627/627 combined, separate cookie mutation matrix 61/61. The standalone guide run (2/2) overlaps the 627. OpenAPI check passed for 127 operations and 270 schemas. Embedded migration check matched 33. Production web build and node --check scripts/e2e/tour.mjs passed.

Browser verification is pending. The initial diagnostic refused to overwrite old evidence. A fresh locked full run hit EMFILE and repeated sign-in 404s until startup timed out. With polling and separate output, the locked diagnostic reached sign-in but bundled Chromium and installed Chrome both exited with SIGABRT before any scenario ran. The browser script received additional assertions afterward and passed syntax checking only. The architect needs to run the locked browser suite against this source and obtain an independent backend review before closure. No hosted validation, commit, push or deployment.

## Round 10 — latest local verification, 2026-12-26

Fixed both ambiguous creation locators, indefinite pause handling, board detours and loading, release setup filtering and hidden routes. See docs/reviews/TOUR-20261226/CODEX_REPORT.md for the six findings.

Root and web typechecks passed. Web 464/464, contracts 142/142. Standalone guides initially passed 1/2 with a session fixture returning 503. With NODE_ENV=test and local harness and identity test database URLs, guides passed 2/2. No backend changes or full API rerun. OpenAPI matched 127 operations and 270 schemas, embedded SQL matched 33 migrations. Production web build and browser script syntax passed.

Both locked browser attempts failed before the walkthrough. Watchpack hit EMFILE and /signin returned 404 until startup timed out. Polling compiled sign-in but Chrome exited with SIGABRT on launch. The architect still needs to verify project creation through Finish and reload in a browser and obtain independent backend approval. No hosted checks or deployment.

## Round 12 — findings-11.md and tests-11.md (worktree root)

- T5-M1. QuickAddForm now marks the entire open form with data-tour-block. The guide pauses even with an empty title. Deleting the last letter no longer makes an open form look closed.
- T5-M2. One typing() check protects preparation, step positioning, focus, focus restoration and Escape. It covers inputs, textareas, selects and editable content outside the guide. When search hides a card the guide waits until focus leaves the field before looking again. This delays instructions while a cursor stays in a field, but keeps typing intact. The quiet offer can stay visible without claiming Escape.
- T5-M3. The welcome list identifies the outstanding creation step. A change from no project to project or no board to board advances setup even from Search or Inbox. Closing Search alone keeps the same instruction. Later setup hints prefer the bottom of the screen when the highlight fits above them. Unit assertions cover both detours and unchanged setup.
- T5-L1. The project New board control exposes its existing canCreate decision. Board management can continue in Overview and use the navigation fallback on a narrow board. Other board-specific tours still wait for the board.
- T5-L2. Before dropping an unavailable target the guide checks for a different visible control for that instruction. It pauses to recalculate the instructions when one exists. A missing trigger with no replacement still retires.
- T5-L3. scripts/e2e/tour.mjs adds real title clicks, erase and retype, cancel and absent welcome receipt at 1440 and 390, filtering away a card while typing and pressing Escape, Next before project creation after the original cancellation, sidebar resizing and phone Overview through New board. The existing work comparison precedes intentional setup writes.

### Target audit by source inspection

| Target | Following the instruction and how work gets priority |
|---|---|
| create-project, create-board | Naming and template dialogs pause via modal detection. Saving changes setup eligibility. |
| boards, overview, inbox, activity, import, trash | Links navigate to the board, project summary, assignments, recent changes, spreadsheet import or recovery page. Navigation can replace the highlighted link. The guide recalculates disconnected targets. Forms, confirmation dialogs and unsaved edits pause it. Downloads alone open no editor. |
| navigation | The phone rail becomes a navigation dialog, so the guide hides while a person picks a destination. |
| new-card | Both board entry points open the inline title and assignee form. The new marker covers its full lifetime including empty text. |
| card | Details opens a dialog for status, people, checklists, comments, history, previews and duplicate actions. The dialog blocks the guide throughout. |
| move | Move opens a dialog. Dragging directly uses the board's drag behavior. No drag is triggered by the guide. Direct drag has no dedicated tour blocker and was not exercised. |
| filter, view | The filter and saved view popovers pause the guide. Typing in a field also protects focus. |
| layout | Calendar changes the board layout inline. The guide rechecks the highlighted node. The phone View fallback opens a blocking popover. |
| search | Global Search opens a dialog. The separate board title search uses the typing guard. |

### Local verification

Root and web typechecks passed. Web 464/464, contracts 142/142 and PostgreSQL guides 2/2 passed. OpenAPI matched 127 operations and 270 schemas. All 33 embedded migrations matched. Previous round results in tests-11.md are historical.

Production web build passed. Browser script syntax passed. The first locked run protected prior evidence and stopped. With fresh output the watcher reported EMFILE and /signin returned 404 until the startup deadline. With polling the browser process aborted at launch (SIGABRT). No browser scenario ran here. The phone Overview assertion was added after starting the diagnostic. The architect needs to run the final locked suite, including both title widths, setup, resize, search and Overview. No full API rerun, independent approval, hosted checks, commit, push or deployment.

## Round 13 — findings-12.md and tests-12.md

Round 12 recorded a browser failure with Inside a card at 1 of 4. That is consistent with losing Your boards. The log alone cannot establish the order of resize events.

- The guide now hides during a failed measurement and retries after 350 ms. A valid measurement cancels the retry. This gives the phone menu time to replace the rail before the guide drops a genuinely missing step. The cost is a short delay when a control really disappears. Replacement lookup excludes the old node, including for New card. Effect cleanup cancels pending retries.
- Board management on Overview waits for project content and a settled boards query before checking permissions. Otherwise a Manager can lose Make another board while the page loads.
- Focus restoration clears replay state before protecting a typing user's focus. I found no dedicated browser regression for this early return. Add work now asks for a title and priority in the selected column.
- Browser assertions now check Your boards at 320 px, the owner's absent welcome receipt after search Escape, Inside a card after blur, and New project clickability during Search at 390 and 1440 px. Existing checks cover the resize fallback, hidden trigger retirement and phone Overview.

Fresh local checks passed. Root and web typechecks, web 464/464, contracts 142/142, local PostgreSQL guides 2/2, OpenAPI 127 operations and 270 schemas, 33 embedded migrations, production web build and browser script syntax.

The locked diagnostic first protected existing evidence, then required explicit test mode. With fresh output, test mode and the synthetic UI database, Chrome aborted at launch with SIGABRT. Zero browser scenarios ran. Architect rerun required for resize, setup, search, Overview, focus and unchanged-work assertions. No full API suite or independent approval claimed.

## Round 14 — findings-13.md and tests-13.md

The supplied failure log shows the desktop rail button outside the viewport at the phone click. The guide now clears its marker during the 350 ms retry, ignores Escape and avoids initial focus while pending, and restores the marker after recovery. Move needs its highlight before checking opacity because the board normally reveals it on hover. A usable control outside the viewport parks the guide in the corner and loses the outline until it returns. This preserves progress without scrolling the user back. Missing or inert controls still go through replacement or retirement.

The owner browser case waits for the exact desktop or phone button. It moves the desktop button beyond the viewport for longer than the retry, checks the guide stays on screen and recovers the same button, then simulates temporary invisibility and presses Escape. This simulates clipping with CSS translation. It does not exercise native wheel scrolling. The root report contains historical duplicate headings. Following the architect's reporting decision, this round records evidence here only.

Root and web typechecks passed, web 464/464, contracts 142/142, synthetic PostgreSQL guides 2/2, OpenAPI 127 operations and 270 schemas, 33 embedded migrations, production web build and tour script syntax passed. A concurrent web typecheck failed during build output regeneration and passed independently after the build. The full API suite was not rerun.

Locked diagnostic attempts with separate and standard Next output returned /signin 404 with watcher EMFILE errors. WATCHPACK_POLLING=1500 allowed startup, then Chromium aborted with SIGABRT. Zero browser scenarios verified locally. Architect rerun needed for resize, scroll recovery, pending Escape, phone Overview, focus, completion and unchanged-work checks. Independent approval remains open.

# Finished by the architect after round 14

Codex could not start a browser, so the last items were closed by hand in real Chrome:
- The Move step no longer drops out when its card is scrolled away: its button is transparent by design, so opacity is not checked for it.
- Creating the first project after pressing Next now always leads on. The project list could refresh after the form closed, when the tour was already back on Search.
- The browser flow forgets the first replay's receipt before proving what the second one saves, checks scrolling on the Move step, and matches the Overview link exactly.
