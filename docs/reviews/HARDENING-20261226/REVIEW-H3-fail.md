# Review H3: hardening (A), and confirmation of the guided walkthrough (B)

**A: FAIL, 8.645.** The total is above 8.5, but one blocker and two category minimums fail it. After an account is removed, colleagues' inboxes still show the person's name. **B: still PASS (9.0 on `3b62c22`).** Nothing since then changes it.

All six H2 findings are closed for the cases they described. This is the third failed round for A, so the gate (section 8) stops automatic retries: the owner or Architect must decide how to continue.

- **Target:** `ab7c2403fb455055257fb36269b17096e0730418`, worktree clean before and after. Scope is `65cd979..ab7c240` and the shared code it reaches.
- **Changed-file hash:** SHA-256 of the changed files' hash list is `77327b989a8658ef136d9afb4dcbf3f15633328bdc00cde9de1589cc25261951`. It covers changed files only, not a full scope manifest.
- **Reviewer:** Claude Opus 5.6, fresh context, wrote none of this code. Probes ran in a scratch copy of the commit.

## New findings

### H3-1 (blocker, A7): a removed person's name stays in colleagues' inboxes
- **Where:** `scripts/lib/account-removal.mjs:34` deletes only the removed person's own notifications. `apps/api/src/adapters/comments.ts:371` writes `<name> mentioned you on a card` into the title of other people's notifications.
- **Example:** Quillon mentions the manager in a comment. Quillon's account is removed. The manager's Inbox still says "Quillon Farrow mentioned you on a card".
- **Proof:** I posted the comment through the API, ran the real `removeAccount` on PostgreSQL, then called `GET /api/v1/notifications` as the manager. The full name came back.
- **Why it matters:** the app wrote this title, so it is not free text a colleague typed. I found no job that deletes mention notifications by age, so it stays. The operator is told to check only comments and old backups.
- **Why the test missed it:** `account-removal.test.ts` searches every column, but its removed person never mentions anyone.
- **Fix:** in the same transaction, rewrite the title of mention notifications whose `comment_id` belongs to a comment by this person, for example "Deleted person mentioned you on a card". Leave titles that already say "Comment edited" or "Comment deleted". Also handle rows without a `comment_id`. Add a mention to the test.

### H3-2 (medium, A7): a name saved at the same moment comes back after the removal
- **Where:** `saveUserName` in `apps/api/src/adapters/session.ts`, used by `PATCH /api/v1/session/name`. By reading, `updateUserProfile` (`PATCH /session/profile`) has the same gap.
- **Cause:** the save waits for the removal's lock, then updates the row without checking that the session still exists.
- **Proof:** I held the removal just before COMMIT and sent the name change. It answered 200, and the removed account was named "Quillon Farrow" again.
- **Effect:** needs an overlap of milliseconds. The address is already gone, so running the command again says "no account uses this address".
- **Fix:** update only while the session is still live, as project creation now does. Test this order.

### H3-3 (low, A7): removal can collide with a running import
- **Proof:** an import that assigns the person was being confirmed while the removal ran. PostgreSQL ended the removal with a deadlock (`40P01`). Nothing was half done and the import was correct.
- **Effect:** the operator sees "something went wrong (40P01). Nothing was changed." PostgreSQL could equally stop the colleague's import instead.
- **Fix:** say "someone was using Flowboard at that moment, run it again", or retry once.

### H3-4 (low, A6): a slightly damaged JPEG can still be sent with its details
- **Where:** `apps/web/src/lib/image-prepare.ts:129`. The search stops at any unexpected byte between blocks.
- **Proof:** with one stray byte before the EXIF block, a common decoder still opened the picture, but `hasHiddenDetails` said false. A small file like this would be sent unchanged.
- **Limits:** the server refuses this file ("JPEG marker expected"), so it is not stored. Normal camera files are not affected.
- **Fix:** treat an unexpected byte as "may hold details" and re-encode.

## Earlier findings

| Finding | Status | Evidence |
|---|---|---|
| H2-1 email left in import rows | **Closed** | Real Excel uploads, before and after confirming: address gone, open preview refused with 409, created card kept |
| H2-2 project owned by "Deleted person" | **Closed** | Both create routes answer 401 when the removal wins, and no project is made. Google sign-in (linked, older account, and linking) is refused too |
| H2-3 "You are still signed in" | **Closed** | Built site in Chrome: 401 goes to sign-in; 500, 503, 504 and a dropped connection say "We could not confirm this"; only 403 and 429 say still signed in |
| H2-4 details later in a picture | **Closed** | Comments between scans, second pictures and trailing data are found; clean files pass. A single stray last byte in a JPEG is ignored, which is harmless. See H3-4 |
| H2-5 "late" just after release | **Accepted, documented** | `docs/MONITORING.md` says to run the check after the first job |
| H2-6 two references for one connector call | **Closed** | A failing, slow connector call wrote three lines, all with the reference in the answer. No error text or email in them |
| H1-1 to H1-6 | **Closed** | No relevant change since H2 except stricter picture checks. Focused tests and the tour pass |
| H1-7 removal race | **Closed** for projects and sign-in | See H3-2 for names |
| H1-8 low items | **Closed** | As in H2, plus H2-3 |

## Tests

| Check | Result |
|---|---|
| Builder: API suite on this commit | **2,099 pass, 0 fail** (439, 477, 1,183) |
| Builder: browser suite | passed, 35 results (33 pass, 2 observed) |
| Builder: tour on the built site | ALL OK, 22 of 22 |
| Mine: 11 focused API test files | 85 of 85 |
| Mine: web tests | 476 of 476 |
| Mine: both typechecks, OpenAPI and embedded-migration checks | pass |
| Mine: backup, start to finish | 39 tables restored and matched by row count; files private (0600); password not in the output or files; test container removed |
| Mine: `remove-account.mjs`, start to finish | Wrong environment, mismatched address and a project owner refused; a normal removal worked |
| Mine: `deploy.mjs` | Bad arguments refused; the check rule refuses missing, failed, running and other-commit runs |

For the `remove-account.mjs` run I changed only the login and database name in my scratch copy.

## Scores for A

| Category (weight, minimum) | Score | Why |
|---|---:|---|
| Security (30, 9.0) | 9.1 | Authority checks hold; a name is kept after removal |
| Functional (25, 8.5) | **8.3** | H3-1 breaks statement 7 in ordinary use |
| Data and concurrency (15, 8.5) | 8.6 | H3-2 and H3-3; projects, sign-in and imports hold |
| Tests (15, 8.5) | **8.4** | All green, but the "no trace" test missed a stored copy for the second round |
| Maintainability (10, 7.5) | 8.5 | Small, clear modules |
| Operations (5, 7.0) | 8.8 | Good logs, verified restore, clear refusals |

2.730 + 2.075 + 1.290 + 1.260 + 0.850 + 0.440 = **8.645. FAIL**: blocker H3-1, and the Functional and Tests minimums.

## B: walkthrough
**Confirmed, still PASS.** `3b62c22..ab7c240` changes no tour code, tour style, guide route or tour test. The built-site tour passes 22 of 22 on this commit. I did not score it again. This does not approve releasing the commit, because A ships with it.

## Not checked
- Real Supabase certificates. Try `backup-database.mjs` on UAT first. I did not repeat the false-certificate test; that code has not changed since H2.
- A real deployment, `upgrade-database.mjs` and `--images`.
- A real stalled Google call, and the crash screens in a browser.
- Statements 2 to 5 and 8 beyond reading and the focused tests.
- Loading outlines, phone filters and undo beyond the builder's browser run and H1.
- Safari, Firefox, screen readers and real phones.
- Dependency advisories, anything hosted, and the JSON review record the gate requires.

## Next
1. Fix H3-1 and H3-2, each with a test that fails on today's code. Both are small.
2. The owner or Architect decides on a fourth round, because the gate stops automatic retries after three.
3. Rerun the full suites on the new commit and get a fresh review of A.

**Clean-up:** my databases and the temporary role are removed, and none of my processes are running. The scratch copy and synthetic backup remain in `/private/tmp/claude-501/s/888151190513/scratchpad/review-h3`.
