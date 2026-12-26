# Production plan

Status: **a plan, not a go.** The owner wants production tonight, 26 December, straight after their own UAT test. Each step still needs their go at that moment.

Production runs `d618eff` (API `7c5106e3-3a48-4b24-89d1-75b8de5d49af`, website `31c0a9b2-4925-435a-aa99-9708d0f9f0a5`). The release brings everything tested on UAT since then in one go: new look, calendar, checklists, alerts, links, GitHub pull requests, walkthrough and the hardening fixes.

## Gates before the day
| # | What | Who | Done |
|---|---|---|---|
| 1 | UAT tested end to end on the exact version | Claude | |
| 2 | UAT tried by hand: sign in, drag on a real phone, calendar, walkthrough, one Excel import | Owner | |
| 3 | A last fresh review passes (the fixes after H3 are unreviewed) | Reviewer | |
| 4 | Any fix from 1 to 3 is on UAT and GitHub's checks passed on that commit | Claude | |
| 5 | Backup command tried once on UAT, so its first use is not on production | Owner | |
| 6 | Supabase plan known, and automatic daily backups decided | Owner | |
| 7 | A quiet hour picked; the team told | Owner | |

Nice to have, not a gate: a real private GitHub repository connected on UAT.

## On the day (about 30 to 45 minutes; no planned downtime)
`PROJECT` is production's Supabase address, which is not a secret. Passwords are pasted only into the hidden prompt.

0. **Turn the notice on**, on the owner's go: "Update in progress. We're updating Flowboard. You can keep this page open." Open pages show it within 30 seconds. It is today's site (`d618eff`) with only the notice changed. The new website in step 4 turns it off by itself. If the release is called off: `prod-banner.sh off`.
1. **Back up, and prove it.** Must end with `OK: restored`.
   `node scripts/backup-database.mjs production db.PROJECT.supabase.co --images`
2. **Look for shared addresses** in the Supabase SQL editor. Must be 0; if not, stop.
   `SELECT count(*) FROM (SELECT lower(btrim(email)) FROM users GROUP BY 1 HAVING count(*) > 1) d;`
3. **Upgrade the database.** Expect exactly `0030`, `0031`, `0033`, `0034`, `0035`, then both OK lines. All five only add, so the current version keeps working.
   `node scripts/upgrade-database.mjs production db.PROJECT.supabase.co`
4. **Deploy.** It refuses unless GitHub checked this commit, asks for `DEPLOY PRODUCTION`, then puts the API live and the website straight after.
   `node scripts/deploy.mjs production`
5. **Check, about 10 minutes:** health pages; sign in with Google; open a board; add, move and undo a card in a test project; calendar; the walkthrough offer; an Excel template download.
6. **Watch the API's logs for 15 minutes** for `request_failed` and `request_slow`. After about 5 minutes `/health/jobs` must stop saying "late".
7. **Turn on the site-down check:** merge to `main`, then run "Is Flowboard up?" once by hand.

## Stop, or go back
- **Stop before step 4** if a backup, count or upgrade line is not as written. Nothing people use has changed yet.
- **Go back after step 4** if people cannot sign in, boards do not open, or work is not saved. Website first (Cloudflare > `flowboard-app` > Deployments > `31c0a9b2` > Rollback), then the API (`npx wrangler rollback 7c5106e3-3a48-4b24-89d1-75b8de5d49af` in `apps/api`). About two minutes; nobody loses work.
- Leave the database as it is. Never restore a backup to undo a release: that would erase what people did since.
- Going back reopens the older email-only account matching, so for a small fault prefer a quick fix.

## What people will notice
- Everyone keeps their session.
- People who joined before 26 December are offered the short "new features" tour; people who join later get the welcome tour.
- Card links now accept any `https` address. Reminders go out at 8:00 in the workspace's own time zone, so check production's workspace time zone first.

## Known limits
Not tested: Safari, Firefox, screen readers, an outage of Google itself. Picture previews still load the full picture inside a card. Backups are by hand until gate 6 is settled.
