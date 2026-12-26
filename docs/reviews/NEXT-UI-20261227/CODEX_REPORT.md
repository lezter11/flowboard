# Navigation only · 27 December 2026

## Actions

The sidebar uses direct project links grouped by ownership, with up to six rows, All projects and a creation shortcut. The current open project and both groups get priority. The board list shows every available board and scrolls with projects above Manage. The selected project has a check and an outlined avatar. Board options and card Actions use the existing menu controls. Existing links, tour targets and role checks remain in use. Updated DESIGN.md, PROGRESS.md and the engineering checklist.

## Why and options

A project link goes to its overview in one click. The old popup saved vertical space but added a step. Reserving a row for a shared project keeps it reachable even when six owned projects sort first. Long lists need scrolling. Reusing the board menu keeps permission decisions in one place.

## Evidence and limits

477 web tests passed, including 13 focused tests. Independent review scored 8/10 provisionally before the collapsed selection adjustment. The normal web typecheck reported six TS2882 CSS import errors. With side-effect import checks disabled the remaining typecheck passed. Added browser assertions to scripts/e2e/sidebar.mjs and updated the board trigger in diagnostic.mjs.

The first local Next attempt returned 404 on /signin with EMFILE watcher errors. WATCHPACK_POLLING=1000 resolved startup. The synthetic server used disposable loopback PostgreSQL. Chrome and Chromium headless shell aborted before opening a page. macOS denied bootstrap_check_in for Chromium's MachPortRendezvousServer (1100). No screenshots were produced or reviewed. No browser, screen reader, keyboard, mobile layout, draft guard or role acceptance claim. No hosted checks. A read-only git status command was issued before reading the no-git instruction.

## Next

Run the synthetic browser suite under the required lock in a browser-capable session. Inspect both themes at 1440, 1024 and 390, check 320 and 421, mini rail, long lists, reduced motion, roles and draft navigation. Keep visual acceptance open.
