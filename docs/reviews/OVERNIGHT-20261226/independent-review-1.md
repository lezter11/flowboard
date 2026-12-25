# Independent review, round 1 (Claude)

Target: branch feat/overnight-20261226, commit a691c1358cec4b3da044118357b6976063506273, compared with cd67e0f. The tree was clean before and after.
Reviewer: fresh Claude Opus 5.6 agent, read-only, wrote none of the code. Date: 2026-12-26.

## Verdict

- UAT now: **NO as it stands. YES once F1 is fixed** (one expression) with a regression test.
- Before production: F1, F2, F3 and F4, then the full suites and a fresh backend review.
- Backend gate: **FAIL**. The total is 8.66, above 8.5, but two category minimums are missed.

## Findings

### F1. HIGH, frontend: ticking a checklist box can erase the card's due date
`apps/web/src/lib/card-drafts.ts:45` (`fieldsSaved`). Verified by running the real modules.

A tick sends only `{description, expectedVersion}`. `fieldsSaved` then sets `dueDate: input.dueDate ?? ''`. Every other field falls back to `value.base`, but the due date falls back to empty.

1. Open a card due 2026-12-31 and tick a box. The save succeeds, but the drawer now thinks the due date is an unsaved edit.
2. The refetch does not repair it: `observe` ignores a card whose version is not newer.
3. Press Discard, the natural response. The due date disappears from the drawer.
4. Edit the title and press Save changes. The request contains `"dueDate":null` with the current version, so the server erases the date.

Even without Discard, every tick on a dated card leaves a false "not saved" state and leave-page warning.
The existing tick tests miss it because their card has `dueDate: null`.

Fix: `dueDate: input.dueDate === undefined ? value.base.dueDate : input.dueDate ?? ''`. I ran the same scenario on a patched copy: no false edit, and Save sends 2026-12-31. Add a tick test with a dated card.

### F2. MEDIUM, backend: due alerts stay unread and wrong after the date changes
`apps/api/src/services/card-notifications.ts:48-84`; `apps/api/src/adapters/cards.ts` (`updateCard`, due date branch). Verified on PostgreSQL through the real PATCH route.

- A "This card is due tomorrow." alert exists. A manager moves the date to 2027-02-01. The alert stays unread under "Needs you" and still says tomorrow.
- With the date unchanged, on the day itself the person has two unread alerts: "due tomorrow" and "due today".
- By reading: moving the card to a done column does not settle the alert either.

Fix: when `changes.dueDate` is set, mark that card's unread `due` alerts read in the same transaction. Do the same on a move into a done column, and settle the "tomorrow" alert when the "today" one is created.

### F3. MEDIUM, backend: checklist counting is slow on large checklists
`apps/api/src/services/checklist-sql.ts:10-15`, used by both board reads in `adapters/boards.ts`. Verified on PostgreSQL 17.11.

| Description, 250 cards | Count time |
|---|---:|
| 1 KB, 10 items | 126 ms |
| 5 KB, 50 items | 1,112 ms |
| 20 KB prose, no `[` | 17 ms |
| 20 KB, 2,500 items | 24,860 ms |

- Through the HTTP route, `GET /boards/:id/cards?limit=100` over 20 KB, 2,500-item cards returned 504 DEADLINE_EXCEEDED. The test pool's limit is 5 s; the deployed pool's limit is 15 s (`adapters/postgres.ts:20`).
- A snapshot reads up to 16 cards in each of 12 columns, 192 cards. At the measured 50 ms a card that is about 10 s of database time per read, and boards are polled.
- Any member who can edit cards can cause this for everyone on the board. Ordinary cards are fine.
- The machine was busy (load about 28), so absolute times are pessimistic. The ratio below is the useful figure.

Fix: split into lines and test each line with `~`. A per-line version returned the same total for 100 such cards in 617 ms against 5,024 ms. Or store the two counts when the description is saved. Add a full-page test; the current speed test did not catch this.

Older, not from this change: the excerpt regex takes about 0.65 s for one description of 19,999 `<` followed by `#`. The old expression costs the same (679 ms old, 643 ms new). Taking `LEFT(description, 2000)` before the regex would bound both, with a small change to excerpts that start with long markup.

### F4. MEDIUM, frontend: an open item edit can overwrite a different item
`apps/web/src/components/board/card-checklist.tsx:46,84-86`. The text function was run; the component path was read, not run in a browser.

The edit box remembers only the item's position. Someone edits "B" (second item) while a colleague adds an item at the top. The open card is polled, and an untouched description follows the server. Position 1 is now "A". Leaving the box replaces "A" with "B edited", and "B" is still there. It is an unsaved edit, but Save would make it permanent with no conflict shown.

Fix: remember the item's original text when editing starts. On keep, apply only if that position still has that text; otherwise find the one matching item or show a message.

### F5. LOW, contracts: a non-Latin host gets the wrong message
`packages/contracts/src/card-document-links.ts:6,18`. Verified by running it. `https://münchen.de/` is refused with "Use a full web address that starts with https://", which it does. The comment also says look-alike hosts are rejected, but `https://xn--pple-43d.com/` is accepted. It is shown in its raw form and never opened automatically, so this is not a security hole. Fix: correct the comment and give refused hosts their own message.

## Checked, no defect found

Backend
- Links: refused sign-in details, ports, IP addresses, `foo.localhost`, trailing-dot hosts and encoded dot segments. The Google document and Drive forms tried still pass. The server stores links and does not fetch them.
- Assignment alerts are written in the assignment's transaction. Two parallel requests with one key made one alert. Nobody is alerted about their own action, and inbox reads recheck project and board access.
- Due reminders use fixed IDs, so overlapping runs add each once. They recheck membership and grants and use the workspace's time zone.
- The date range is parameterised and inclusive, and the cursor's filter hash includes it. People without the board learn nothing from the range or the counts.
- SQL and browser counting rules agreed on 11 awkward texts and 12 large ones (CRLF, unclosed fences, odd spaces).
- Templates: owners and managers only, one board per repeated request, unknown IDs refused by the schema.
- hono 4.13.28 is installed and matches the lock file. No online advisory lookup was made.
- CSP adds only `frame-src https://embed.figma.com`.

Frontend, by reading
- Ticks: quick ticks join one chain, other unsaved fields are not sent, a lost answer keeps its original request and key.
- Remembered project: tab-only, tagged with the person, erased on sign-out, and the role always comes from the live session list.
- Calendar: dates are compared as text with no time-zone conversion; loading is bounded at five pages per board and says when cards are missing.
- Drag: handlers use the latest state; permission is rechecked at drop; the server checks version and role.
- Search: results live in the component, old requests are cancelled, scope comes from the session.
- Figma: the frame address is built from a checked type and key, is sandboxed, sends only the origin, and loads on click.
- Drawer: board data shown before the full card loads is read-only text, so it cannot save an old version.
- N and / ignore fields; N also ignores open dialogs; both can be turned off.

## Commands run

| Check | Result |
|---|---|
| API: board-templates, card-calendar-checklist, card-notifications (real PostgreSQL) | 10 of 10 pass |
| Contracts, all tests | 142 of 142 pass |
| Web, all unit tests | 440 of 440 pass |
| Root `tsc --noEmit` | exit 0 |
| `apps/web` `tsc --noEmit` | exit 1; only TS2882 errors about CSS imports. I did not establish the cause. Run the real web build. |

Not run: the full API suite, builds, the Worker runtime, browsers, real touch devices, screen readers, migrations on hosted data. No accessibility regression was seen in the code read, but it was not tested. Styles and the smaller page edits were not reviewed line by line.
Throwaway tests: /private/tmp/claude-501/s/888151190513/scratchpad/review1/ (tick.mjs, tick-fixed.mjs, sql.mjs, perf.mjs, http.test.ts).

## Backend score

| Category | Weight | Minimum | Score | Reason |
|---|---:|---:|---:|---|
| Security and authority | 30 | 9.0 | 9.2 | Access rechecked on every new read and alert; links bounded. Advisories not looked up. |
| Functional and API correctness | 25 | 8.5 | **8.2** | F2: alerts state a wrong date. |
| Data integrity and concurrency | 15 | 8.5 | 9.0 | Alerts atomic with the assignment; reminders idempotent. |
| Tests and evidence | 15 | 8.5 | 8.5 | Good PostgreSQL tests; F2 and full-page F3 are missing. |
| Maintainability | 10 | 7.5 | 9.0 | Small modules; counting rule shared and cross-checked. |
| Operations and performance | 5 | 7.0 | **6.5** | F3: measured timeout on a full page. |

Total: 2.76 + 2.05 + 1.35 + 1.275 + 0.90 + 0.325 = **8.66**.
Result: **fail**, because functional correctness and operations are below their minimums. The full API suite and build were also not run in this review, so a pass could not have been recorded from it alone.
