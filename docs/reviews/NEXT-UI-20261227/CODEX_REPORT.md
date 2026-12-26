# Navigation review · 27 December 2026

## Actions

The checkout already contained the direct project and board links, six-project selection logic, role-aware menu and design updates. Retained those changes and the existing navigation guards. No walkthrough, database or API changes.

- Findings 1–2. Card Actions now has spacing, a single line and a minimum 44 by 44 touch target. The only ActionMenu caller is the card drawer. Its accessible name includes Actions. Board options uses the general overflow icon, chevron and tooltip with its desktop label and mobile touch target.
- Findings 3 and 6–9. The empty hint wraps and hides in icon mode. The scrolling area has four pixels for a three-pixel focus ring. Project links use one truncation-aware tooltip. Named sections contain lists. The selected project uses the same dark surface as other selected rows.
- Findings 4–5. Added a --nav path to scripts/e2e/diagnostic.mjs to run sidebarFlow and four sidebarRole cases independently of drag. Extended sidebar.mjs with synthetic long project and board lists, ownership, scrolling, account and management reachability, mini mode, phone drawer, menu permissions and target measurements. The screenshot loop covers both themes and five widths. These cases are written but unverified.

## Why and options

Using the existing menu keeps the same role decisions for a board owner and a viewer. A second mobile menu would need separate permission checks. The compact phone icon saves title space but needs a tooltip. The long-list test adds rows to local responses only, so it checks layout without creating projects. Separate role sessions exercise the real synthetic API.

## Evidence and limits

477 web tests passed, zero failures. Web typecheck passed. Both edited browser scripts passed Node syntax checks. The initial local server returned 404 with watcher exhaustion. Polling resolved startup. Under the required lock Chrome aborted with SIGABRT and Chromium headless shell with SIGTRAP before a page opened. Local failure records are artifacts/nav2/results.json and artifacts/nav3/results.json. No screenshots were produced or inspected. Visual, keyboard, phone, role and draft acceptance remain open.

Root tests.md records an earlier full browser failure in filtered drag before navigation. The focused entry isolates it. The drag behavior remains unresolved. The earlier 142 checks and API shards (439, 477, 1184) are prior evidence only. No hosted acceptance.

## Next

Run the locked diagnostic with --nav in a browser-capable session and inspect the resulting screenshots before visual approval. Recheck the full browser suite separately.
