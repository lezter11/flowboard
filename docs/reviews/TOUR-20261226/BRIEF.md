# Build: guided walkthrough for new people and new releases

Owner's request: "when a new user joins or a new feature release happens, a quick walk through, like telling users where to go and what to click and what it does."
Read AGENTS.md, RULES.md, DESIGN.md, ARCHITECTURE.md, BACKEND_REVIEW_GATE.md and docs/FRONTEND_BEHAVIOR_CHECKLIST.md first. Work only in this worktree and branch. Do not push, deploy, call hosted services, read secrets or .env files, or touch other folders. Commit in small steps.

## What people see
1. **Welcome tour**: once, after a new person's name step, on their first usable screen. 5 to 7 short steps: sidebar and boards, New card, open a card (status, people, due date, checklist), move a card (drag, or the Move button), Filter and Board/List/Calendar, Search, Inbox. If they have no project or board yet, begin with creating one and continue when a board exists. An invited Viewer or Member sees only steps for things their role can do.
2. **What's new tour**: once per release, for people who already used Flowboard before that release: 3 to 6 steps about that release's main features, skipping any they cannot use. A new person who took the welcome tour does not also get the current release's tour.
3. **Start again any time**: "Take the tour" in the account menu and on Settings > What's new, where each release can offer "Show me".

## How it behaves
- A quiet first card asks "Want a quick look around? About a minute." with Start and Not now. Never block work, never start over an open dialog, an unsaved draft, an invitation or consent page, or sign-in.
- Each step highlights the REAL control and shows a small card beside it: a title, one or two plain sentences (what it is, what to click, what it does), "2 of 6", Back, Next, Skip tour. Steps may move between pages with the existing guarded router. No screenshots, no video, no new npm dependency.
- If a target is missing, hidden, off screen or not allowed, scroll to it, open the phone sidebar if needed, or skip that step. Never get stuck, never show a box pointing at nothing. The tour must never create, move, edit or delete the person's data, and never click for them.
- Works at 320 px, on phones, in light and dark theme, with keyboard and screen readers (focus moves to the step card and returns, Escape skips, step changes are announced, the page behind stays readable), with reduced motion, at 200% zoom, and while the page scrolls or resizes. The single-key shortcuts N and / must not fire from inside it. AA contrast. Match DESIGN.md: solid surfaces, frosted style only on floating surfaces, plum accent.
- Plain, friendly English for people who are not technical. No jargon.

## Where "seen" is kept
On the person's account, so it follows them across devices: a small additive migration `0034` (0028 stays reserved), for example a table of (user_id, guide_id, outcome, seen_at) with bounds and a foreign key, plus `GET /api/v1/me/guides` and an idempotent `PUT /api/v1/me/guides/:guideId`. Browser sessions only: personal access tokens and MCP must not reach it. A person reads and writes only their own rows. Guide ids come from a fixed list in packages/contracts. Follow existing patterns for auth, origin checks, rate limits, validation, OpenAPI and the route-auth and cookie matrices; run `npm run migrations:embed` and `npm run openapi:generate`.
It MUST work before migration 0034 has run: the API answers calmly (no 500s), the website falls back to this browser's storage per account, and it starts using the account once the migration runs, with no new deploy. If the guide API fails, never show the same tour again and again.
How to tell a new person from an existing one: use account creation time against the release date, decided on the server. Existing people must not get the welcome tour.

## One place to write tours
A typed data file (for example apps/web/src/lib/tours.ts) with the welcome tour and one entry per release, tied to the release ids in components/settings/release-notes-panel.tsx, so the next release only needs new data. Targets are stable `data-tour="..."` attributes, not CSS classes or visible text. A unit test must fail when a step's target no longer exists in the source, when text is too long, or when a release tour has no matching What's new entry. Add a short how-to in docs/TOURS.md.

## Tests and proof
Unit tests for choosing the tour, roles, skipping and storage fallback. API tests on PostgreSQL (own rows only, token refused, concurrency, unknown id, missing-table mode, upgrade from 0033). A browser flow in scripts/e2e/tour.mjs added to diagnostic.mjs: new owner with no board, invited viewer, existing person's release tour, Skip, finishing, not shown again after reload, restart from the menu, 390 px phone, Escape and focus return, nothing in the database changed by the tour. IMPORTANT: other browser flows create fresh people, so make sure the tour never covers or breaks them: seed their guides as seen in scripts/e2e/server.mjs rather than adding a hidden switch to the product.
Database for tests: PostgreSQL on 127.0.0.1:55611, user flowboard_harness, password flowboard_local_only (synthetic). Databases flowboard_harness, flowboard_access_test, flowboard_import_test, flowboard_identity_extra_test, flowboard_ui_test. Variable names are in .github/workflows/ci.yml. Run browser suites through `/usr/bin/lockf -k /Users/shubham/.codex/worktrees/overnight/browser.lock <command>`; if your sandbox cannot start a browser, say so and leave that check to the architect.
Run: typecheck, typecheck:web, web, contracts and affected API tests, openapi:check, migrations:embed:check, the web build.

Finish with a report in TOUR_REPORT.md: what was built, decisions, exact test numbers, what was not verified. Do not claim anything you did not run.
