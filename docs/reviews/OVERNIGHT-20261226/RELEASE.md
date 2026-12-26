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
API 1,995 local tests on the merged batches, then CI on the final commit; web 443; contracts 142; browser and hosted-connection suites. [Independent review](independent-review-1.md) of `a691c13`: five findings, one high (a checklist tick could later clear the due date). All five were fixed in `a2635de`, four with regression tests. **The fixes have not had a second independent review, so the backend gate is not yet passed for production.**

## Not verified
Signed-in use on hosted UAT, real phones, Safari, Firefox, screen readers, a real Figma file.

## Not in this release
GitHub pull request sync is on `feat-github` work, unfinished, and needs migration 0033.
