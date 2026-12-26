# Brief: easier navigation and a hands-on walkthrough (owner's request, 27 December)

Read AGENTS.md, RULES.md, DESIGN.md and BACKEND_REVIEW_GATE.md first. Plain, short, friendly English in the app. Light and dark, phone (320, 390, 421 px) and desktop, keyboard and screen reader, Reduced Motion. Never change the sign-in screen design, logo or palette. No new npm dependencies.

## The owner's design rule (applies to both phases)
"The navigation should be user friendly but with our current UI UX and should be feature full and intuitive and helpful."
- Keep Flowboard's current look: the existing colour tokens, pastel palette, type, spacing, radii, frosted floating surfaces, icons and components. Extend them; do not restyle the app or introduce a second visual language.
- Nothing that works today may get harder to reach. Every destination and action has a visible, labelled way in (no hover-only or unlabelled controls).
- Intuitive: the current project and board are obvious at a glance; long lists stay usable (search or "All projects", scroll inside the sidebar, never push Manage and the account menu off screen).
- Helpful: short empty-state hints with the next action, tooltips on icon-only buttons, counts where they help, and keyboard shortcuts shown where they exist.
- Before finishing, screenshot your own work (1440, 1024, 390 px, light and dark) through scripts/e2e/server.mjs, LOOK at the images, and fix anything cramped, clipped or inconsistent. List the screenshot paths in your report.

## Phase "nav": navigation
The owner said: clicking the project opens a popup to choose, "which is not user friendly", and the three dots on a board "hide a lot of features" and are barely visible.
1. The sidebar shows, near the top: a **Projects** section listing the projects directly (no popup needed; group "Yours" and "Shared with you"; show up to 6, then "All projects"), with a + for New project; then a **Boards** section listing every board of the selected project (with Overview and a + for New board where the role allows). One click switches project or board. Keep My tasks, Inbox, Activity, Search, New card, Manage. The collapsed icon rail and the phone drawer must work too.
2. Replace the board's bare "..." with a clearly visible, labelled button ("Board options" or similar, with icon and chevron) on desktop and an obvious 44 px button on phones. Keep every item and its role rules. Do the same for other bare "..." buttons only where they hide important actions.
3. Keep all existing behaviour: unsaved-draft protection, guarded routing, roles, archived states, tour targets (data-tour). Update DESIGN.md and docs where the navigation is described.

## Phase "tour": a walkthrough that teaches by doing
The owner said the current tour is "very basic and not at all useful". Make it a guided practice run on a **sample project** the person creates, with real clicks. Steps, in order:
1. Create a sample project. 2. Create a board. 3. Edit its columns. 4. Add a card, set assignee/priority/due date, move it. 5. Invite a teammate and give a role: show where and explain each role in one line; **never require sending a real invitation** (clear "Skip" and say an email is really sent if they do). 6. Connect an AI app (Settings > Connections): show the address and what it can do; connecting is optional. 7. Import from Excel: offer a ready-filled sample .xlsx to download and upload into the sample project; skippable. 8. Inbox, My tasks, Activity, search, calendar: what each is for. 9. Finish: **delete the sample project**, with a clear confirmation; or "Keep it".
Each step waits for the real action (detect success from the app's state, not a Next click), always offers "Skip this step" and "End walkthrough", resumes after reload or another page, never covers the control it asks for, never traps focus, and works for people who cannot create a project (project limit reached, or a member/viewer only): give them a shorter read-only version. Offer it to new people; anyone can start it from the account menu.

### Deleting the sample project (backend, sensitive: the review gate applies)
Flowboard cannot delete projects today. Add ONLY deletion of sample projects:
- Additive migration 0036 (only adds): mark a project as a sample at creation (strict contract field, default false), plus anything the walkthrough needs to remember its step (new guide ids need the CHECK constraint widened; code must still work before the migration).
- DELETE endpoint that works only for a sample project, only for its Owner, requires the typed or confirmed project name, is idempotent, and removes everything belonging to it: boards, cards, comments, images in storage, invitations and waiting emails, notifications, imports, tokens and connections scoped to it, GitHub connections. No trace left in other people's inboxes. A normal project can never be deleted through any path; a sample project cannot be turned into a normal one and back.
- A sample project must not count against the person's project limits in a way that blocks them.
- Negative tests: another person, manager/member/viewer, normal project, access token, MCP, concurrent edits, replay; a test that looks through every table for leftovers.

## Rules
Do not use git (the architect's script commits for you). Do not push, deploy, call hosted services or read secrets. Add focused tests and extend scripts/e2e; never weaken a test. Anything that starts a browser, next dev or next build goes through `/usr/bin/lockf -k /Users/shubham/.codex/worktrees/overnight/browser.lock`. Write docs/reviews/NEXT-UI-20261227/CODEX_REPORT.md honestly (what changed, decisions and alternatives, real test numbers, what is unfinished).

## Note added 27 December, 05:00
Phase "nav" is finished (commit ed75187): boards are nested under the current project in the sidebar. Do not redo it; build walkthrough steps against that layout. In the sample project keep the steps short and the scope as small as the brief allows. Screenshot and browser tests need the test database variables already exported in your environment.
