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
