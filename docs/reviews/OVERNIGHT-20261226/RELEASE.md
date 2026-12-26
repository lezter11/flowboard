# Overnight release, 26 December 2026 (UAT only)

Status: **live on UAT, not on production.** Production still runs `d618eff` (Worker `7c5106e3-3a48-4b24-89d1-75b8de5d49af`).

| | Live on UAT | Previous (rollback) |
|---|---|---|
| Worker `flowboard-api-uat` | `7b6c3b60-b0d8-4b99-b974-ca407279052b` | `0195a956-6747-467b-93b8-06f86bfdc173` |
| Pages `flowboard-app-uat` | `0841286e-3c39-4333-8df2-064974a96b71` | `45d9f809-17fb-4c2c-935a-c9c3c2b99149` |

Commit `d520df3`, [CI passed every step](https://github.com/lezter11/flowboard/actions/runs/51855275312). No database migration. Deploy the Worker before Pages (the calendar asks for `dueFrom`/`dueTo`); roll back Pages before the Worker.

## What is in it
- **Quick fixes:** priority colours, steady board, toasts clear of Save, Clear filters, Undo time line, link buttons, plain wording, invitation layout.
- **New look:** sidebar with boards under the project, New card (`N`), Search (`Cmd/Ctrl+K`), one Filter menu with chips, View menu, Board / List / Calendar switch, one frosted style on floating surfaces.
- **Bigger improvements:** quick search, calmer card drawer, loading outlines, press-and-hold drag on phones, fewer redraws on large boards.
- **New features:** links to any safe web address with GitHub/Figma recognition, Figma preview after a click, checklists in the description, calendar, assignment and due-date alerts, nine board templates, copy card key and branch name.
- **Security:** hono 4.13.28.

## Rules that changed
- Card links used to accept Google files only. They now accept any `https` address with a plain site name. Flowboard never fetches them.
- The site may now frame `https://embed.figma.com`, and nothing else.
- Due alerts: 8:00 in the workspace timezone, the day before and on the day. Moving the date or finishing the card settles them.

## Evidence
API 1,995 local tests on the merged batches, then CI on the final commit; web 443; contracts 142; browser and hosted-connection suites. [Independent review](independent-review-1.md) of `a691c13`: five findings, one high (a checklist tick could later clear the due date). All five were fixed in `a2635de`, four with regression tests. A [second independent review](independent-review-2.md) of `d520df3` passes the code at 8.76, above every category minimum, with no blockers.

## Not verified
Signed-in use on hosted UAT, real phones, Safari, Firefox, screen readers, a real Figma file.

## Not in this release
GitHub pull request sync came in the second UAT update below.

## Production order (needs the owner's explicit go)
1. Owner tests UAT: real Google sign-in, Settings > Account shows it as confirmed, tick a checklist on a card with a due date, calendar, drag, a Figma link.
2. Back up production Supabase and prove the backup can be read. Confirm the duplicate-address query returns 0.
3. Run migrations `0030` and `0031`; expect exactly those two new rows. The old Worker keeps working on the new schema.
4. Deploy the Worker, then Pages straight after.
5. Roll back in reverse: Pages, then Worker. Rolling the Worker back reopens email-only matching.

Low-severity items left from review 2: a reminder run that overlaps a due-date save can leave one outdated alert; undoing a move to Done does not bring the due alert back; migration 0030 has no `lock_timeout`.

## Second UAT update, 26 December, 10:22

Commit `9d8ad4e`, [CI passed](https://github.com/lezter11/flowboard/actions/runs/51896987266).

| | Live on UAT | Previous (rollback) |
|---|---|---|
| Worker | `43a80703-93a9-4b76-9c09-b18917981c0d` | `7b6c3b60-b0d8-4b99-b974-ca407279052b` |
| Pages | `0d8db19a-091c-4267-951a-05501a310583` | `0841286e-3c39-4333-8df2-064974a96b71` |

Adds GitHub pull requests on cards ([guide](../../GITHUB_INTEGRATION.md)), reminder fixes and the Figma branch fix. [Independent review 3](independent-review-3-github.md) of `9c3cd21` found no blocker or high issue but failed the gate on data integrity and tests. Its findings were fixed or documented in `9d8ad4e`. **That commit still needs a fresh review before production.**

GitHub stays "not ready" until the owner runs migration 0033 with `node scripts/upgrade-database.mjs uat`. The command hides the connection string, refuses the wrong environment, asks before changing anything, and sets permissions for the new tables. It was rehearsed on a local database only.

## UAT, 26 December, afternoon: walkthrough
| | Version | Worker | Pages | Notes |
|---|---|---|---|---|
| Third deployment | `24fa07b` | `d45dae95-5c87-49b0-b885-981fc6700fcc` | `34f42079` | Owner approved it knowing review 6 had failed. CI 51936992709 passed. UAT Worker now runs beside its Sydney database: board reads went from 1.6-2.9 s to about 0.6 s. |
| Page-loop fix | `614c28d` | unchanged | `95db3567` | Website only. Fixes T7-B1 from review 7, which was live in `24fa07b`. **Do not roll back to `34f42079`**; use `0d8db19a` (no walkthrough) instead. |

Migration 0034 was run on UAT by the owner; both permission checks said OK. Reviews: GitHub fixes passed review 4 (9.06). The walkthrough failed reviews 4 to 7; see `docs/reviews/TOUR-20261226/`. It is not approved for production.
| Drag fix | `b79accc` | unchanged | `50eba5d2` | Website only. CI 51948127871 passed. The walkthrough box steps aside while a card is dragged. |

## Hardening release, 26 December, evening
Fixes from the production checklist (minimum, essential, good to have). Reviews: [H1](../HARDENING-20261226/REVIEW-H1-fail.md) 8.41, [H2](../HARDENING-20261226/REVIEW-H2-fail.md) 8.40 (walkthrough passed at 9.00), [H3](../HARDENING-20261226/REVIEW-H3-fail.md) 8.645 with one blocker in the account-removal command. Every finding is fixed; **no reviewer has seen the fixes after H3.** After three failed rounds the owner decided on 26 December: UAT now, a last review before production.

| UAT | Version | Worker | Pages | Notes |
|---|---|---|---|---|
| First | `90bfb14` | `76b13e34-19d8-4bef-a08e-510bfc9c47a2` | `36adcf48-8de8-4ff4-b5e5-31df2971d6e6` | CI 51955710559 passed. First use of `deploy.mjs`. Rollback: Pages `50eba5d2`, then Worker `d45dae95`. |

[H4](../HARDENING-20261226/REVIEW-H4-fail.md) 8.670: the release order holds, no security hole, no data loss; three broken promises (job check blind to a job that never worked, a name in a re-sent invitation, a false alarm against the old website) and a token race. All four fixed after it.
