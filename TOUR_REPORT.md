# Guided walkthrough handoff

Local implementation on overnight/feat-tour. Backend review remains open. Browser acceptance is blocked. No hosted checks, push or deployment.

## What changed

Welcome, the current release and three earlier releases share one typed step catalogue. The signed-in shell offers the guide after profile setup. It checks for unsaved work and dialogs, follows the guarded router, resolves visible controls, filters editing and management steps and repositions a keyboard-accessible floating card. On a phone the navigation control can stand in for a closed sidebar. Account and Settings allow replay. Finishing setup before a board exists defers the rest to the first board opened in that shell. A reload during that gap can offer welcome again.

The server compares account creation with **2026-12-26 00:00 UTC**. This is an assumed publication boundary because the latest release entry supplied no publication timestamp. Confirm it before shipping. New accounts qualify for welcome and older accounts for plan-and-link. GET and PUT under /api/v1/me/guides use session identity. Migration 0034 stores the first outcome per account and guide. A database uniqueness constraint handles competing writes without duplicate rows. Probing for the table costs an extra query but lets the same process recover after upgrade. Browser storage saves choices per account and retries missing receipts at the next successful load. If both local storage and the API fail, only tab memory survives. See [maintenance instructions](docs/TOURS.md).

## Local checks

- Root and web typechecks passed. The production web build passed. An early build caught an optional focus target and a concurrent typecheck saw missing generated Next files during rebuild. The corrected build and separate typecheck passed.
- Web 455/455 including 5 guide tests. Contracts 142/142. OpenAPI check passed with 127 operations and 270 schemas. Embedded migration check matched 33 files. Git whitespace check passed.
- Affected API tests initially passed 625/652. PostgreSQL entered recovery during that run. Both security matrices passed. The five other files passed 38/38 on focused rerun, including the guide upgrade and concurrency test. No clean single 652-test run. A separate eight-request probe returned a 500 once and passed 1/1 on retry. The cause is unresolved.
- Three browser script syntax checks passed. Local fixture checks confirmed five seeded guide IDs, fresh and existing eligibility, separate account saves and unchanged contents of eight work tables.
- Two locked diagnostic attempts. The first hit file watcher limits and a sign-in 404. Polling reached sign-in successfully, then Chrome aborted at launch with SIGABRT and EPERM. **Zero browser cases executed.** Phone, keyboard, zoom, visual contrast, live focus and real interaction remain unverified. See artifacts/browser-tour-20261226-run1 and run2 locally.
- Independent [round 1](docs/reviews/TOUR/) scored 8.4/10, incomplete. The preimplementation criteria were prose and the test logs lacked a binding to the exact reviewed source. The closure validator rejected acceptance. No passing backend handoff.

## Delivery

The worktree's Git index lives outside sandbox write access. Staging failed with index.lock permission denied. The branch remains at 6776195b4ca8a50adfb661405486c46840651b01. The four ordered mail patches in tour-patches/ preserve the API, web, browser and documentation changes for application to a clean checkout at that base. The same edits are already in this working directory. The supplied TOUR_BRIEF.md is excluded.

The Architect needs to run the locked browser suite on a browser-capable host, investigate the intermittent concurrent response, and arrange a fresh review with frozen criteria and source-bound logs before backend closure.
