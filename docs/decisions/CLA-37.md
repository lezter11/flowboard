# CLA-37 · Far fewer database statements

High risk. The free Cloudflare plan allows 100,000 Hyperdrive statements a day for UAT and production together. Measured on UAT: every statement counts, including BEGIN and COMMIT, and one statement counts once however much it reads.

**Page reads.** The sign-in check, the access check and the data come from one statement, so they share one snapshot. No transaction or row lock is needed. A removal no longer waits for a read in progress. A read whose snapshot starts after the removal commits is refused, even if its request arrived first. A read whose snapshot started before the commit can still be delivered moments later, as if it had arrived first. Card detail, comments and activity use up to three statements, and each one checks access again. The full People directory and machine credentials keep the locked path.

**Saves.** One statement takes the permission locks in the established order (workspace, memberships, grants, project, board, card, then the retry key). The rest of the transaction receives that grant explicitly and checks that it matches the client, project, board, person and role. Access granted while a save waits may be refused once; the retry works. Removal, demotion and archiving that commit first always win. Business rules stay in TypeScript. There is no migration.

**Background jobs.** Each run first asks one question covering all 13 jobs and records the idle ones as healthy. A job that another job's work will start (stored files after a purge, reminders after a repeat) counts as due, so its own result is what the health check sees. Jobs still select and claim their own work. If the question fails, every job runs as before and `job_check_failed` is logged, unless the schema is simply older.

**First check.** Page reads return `X-Flowboard-Snapshot`, the change token of exactly that snapshot, built from the same SQL as /changes. The first check compares with it instead of reading everything again. Without the header, the page reads again as before. Project totals use it only when the page covers exactly the boards the tab knows.

Alternatives: database functions would duplicate the rules and need a migration. Joining several statements into one text cannot bind values separately, which risks SQL injection. Connecting past Hyperdrive has no statement limit but adds connection time.
