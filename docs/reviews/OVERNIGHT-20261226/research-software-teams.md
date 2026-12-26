> Written by Gemini from web research, 26 Dec 2026. Ideas, not decisions. Temporary search links were removed.

# Flowboard Product Research Report: Features for Software Teams & Team Collaboration

**Prepared for:** Flowboard Product & Engineering  
**Scope:** Market & competitor research across 12 work-management tools (Linear, Jira, Trello, Asana, Monday.com, ClickUp, Notion, GitHub Projects, Azure Boards, Height, Shortcut, and Basecamp), GitHub PR integration architecture comparison, 15 ranked feature recommendations, top-5 build sequence, features to skip, and epistemic separation of verified facts vs. product judgement.  
**Stack & Constraints Considered:** Static React/Next.js frontend, Cloudflare Worker API, PostgreSQL, Cloudflare R2, free/cheap hosting tier, very small engineering team, private-by-default data (every read verifies both project AND board access), and owner-managed external secrets/accounts. Tonight's in-flight UI work (new sidebar, frosted menus, unified Filter menu, touch drag, `Cmd/Ctrl+K` quick search palette, tidier card drawer) is treated as baseline.

---

## 1. GitHub Integration for Pull Requests: Architecture Comparison `(a)` vs. `(b)` vs. `(c)`

Software teams consistently cite disjointed code-to-card status as the breaking point for generic Kanban boards (for example, teams outgrowing Trello's Power-Up-based GitHub attachment workflow: [Trello/Jira/Linear/Notion comparisons](https://news.ycombinator.com/item?id=36371236) and [Linear GitHub docs](https://linear.app/docs/github)). Below is a technical and product comparison of the three requested tiers against current GitHub documentation and Cloudflare Workers constraints ([Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)).

### Side-by-Side Summary

| Dimension | (a) Pasted PR / Issue / Commit Smart Chips | (b) Signed Webhook per Project (PR State Sync) | (c) Full GitHub App (Checks, Reviews & Column Moves) |
| :--- | :--- | :--- | :--- |
| **Core Mechanism** | Parse pasted GitHub URLs and fetch metadata via REST API | GitHub pushes `pull_request` events to a per-project Worker webhook; match card keys in branch/title | Multi-tenant GitHub App with JWT + installation tokens, subscribing to PRs, reviews, and CI checks |
| **GitHub Auth Needed** | None for public repos (60 req/hr IP cap); PAT or OAuth for private repos | None (push-only webhook; shared HMAC secret only) | App ID/Client ID + RSA Private Key + Webhook Secret + per-org App installation |
| **Owner Setup Burden** | Low (none for public; PAT/OAuth setup for private) | Medium (create webhook per repo/org + paste secret) | High (operator registers App + stores private key; each org owner installs App + maps custom columns) |
| **Database Needs** | Minimal (link/chip cache table or JSONB) | Medium (Card Keys + webhook config + `card_pull_requests` + delivery log) | Heavy (installations + token cache + repo links + custom column rules + PR/check state) |
| **Workers Free-Plan Fit** | Good (watch unauthenticated 60 req/hr IP limit) | Excellent (Web Crypto `HMAC-SHA256` takes `<1 ms` within 10 ms CPU cap) | Tight (RS256 JWT signing + noisy `check_run` bursts risk 10 ms CPU cap without Paid plan/queues) |
| **Engineering Effort** | **S** (public) / **M** (private OAuth/PAT) | **M** (including Card Keys prerequisite) | **L** |

---

### Option (a): Pasted PR / Issue / Commit Links Shown as Smart Chips

* **Exact GitHub Features Needed:**
  * Client/server URL matching for `https://github.com/{owner}/{repo}/pull/{pull_number}`, `/issues/{issue_number}`, and `/commit/{sha}`.
  * GitHub REST API endpoints:
    * [`GET /repos/{owner}/{repo}/pulls/{pull_number}`](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request) (returns title, `state`, `merged`, `draft`, `html_url`, author)
    * [`GET /repos/{owner}/{repo}/issues/{issue_number}`](https://docs.github.com/en/rest/issues/issues#get-an-issue)
    * [`GET /repos/{owner}/{repo}/commits/{ref}`](https://docs.github.com/en/rest/commits/commits#get-a-commit)
  * **Critical Rate-Limit Constraint:** Unauthenticated REST API requests are capped at **60 requests per hour per originating IP address** ([Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)). Because Cloudflare Workers share egress IPs across users/deployments, unauthenticated server-side fetches will quickly hit `403` / `429` errors. Authenticated requests raise the primary limit to **5,000 requests per hour** ([Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)).
* **Permissions:**
  * *Public repos only:* None if unauthenticated (unreliable on shared Worker IPs); or a read-only token.
  * *Private repos:* Either a user OAuth token or a Fine-grained PAT / GitHub App user token with **Read-only** access to **Pull requests**, **Issues**, **Contents** (for commit messages/SHAs), and **Metadata** ([Permissions required for GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/setting-up-a-github-app/permissions-required-for-github-apps)).
* **Setup Steps the Owner Must Do:**
  * *Public-only / URL-only fallback:* Zero setup (can render clean parsed chips like `owner/repo#123` immediately, fetching live status best-effort).
  * *Private repos / reliable 5,000 req/hr quota:* Owner must either create a GitHub OAuth App / GitHub App and store `CLIENT_ID` + `CLIENT_SECRET` in Cloudflare Worker secrets, or configure a workspace Fine-grained PAT scoped to selected repositories.
* **Security Risks:**
  * **SSRF:** Never fetch arbitrary pasted URLs from the Worker; parse `owner`, `repo`, and numeric ID/hex SHA strictly and construct requests solely to `https://api.github.com/repos/...`.
  * **Cross-Tenant Metadata Leakage:** If User A pastes a private PR URL and Flowboard caches its title/state on the card, any Flowboard board viewer (even without GitHub access) sees that cached PR title. Conversely, Flowboard's Worker must verify project **and** board access before returning cached chip data.
  * **Token Over-Privilege:** Classic OAuth `repo` scopes grant broad read/write access to all private repos; prefer read-only fine-grained tokens or graceful client fallback.
* **Database Needs:**
  * Small: `card_github_links` table (`id, card_id, url, kind, owner, repo, ref_or_number, cached_title, cached_state, is_merged, is_draft, fetched_at`) — or reuse/extend the existing Google Drive link attachment pattern — plus an optional encrypted token column if private-repo polling is added.
* **Effort:** **S** (parsed chips + cached public metadata/refresh-on-open); **M** if adding user OAuth flow for private repos.

---

### Option (b): Signed GitHub Webhook per Project (Card-Key Matching & PR State on Card)

* **Exact GitHub Features Needed:**
  * Repository or Organization Webhooks ([Creating webhooks](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks)).
  * Webhook payload events ([Webhook events and payloads](https://docs.github.com/en/webhooks-and-events/webhooks/webhook-events-and-payloads)):
    * `pull_request` (`opened`, `edited`, `closed`, `reopened`, `ready_for_review`, `converted_to_draft`, `synchronize`) — inspects `pull_request.head.ref`, `pull_request.title`, `pull_request.state`, `pull_request.draft`, `pull_request.merged`, `pull_request.html_url` ([Pull request webhook payloads](https://docs.github.com/en/webhooks-and-events/webhook-events-and-payloads/webhook-events-and-payloads-for-pull-requests)).
    * Optionally `pull_request_review` (`submitted`, `dismissed`) for `approved` / `changes_requested` badges without needing an App token ([Webhook events and payloads](https://docs.github.com/en/webhooks-and-events/webhooks/webhook-events-and-payloads)).
  * Security & delivery headers:
    * `X-Hub-Signature-256` (`sha256=<hex_digest>`) validated against the **raw unparsed request body** using constant-time comparison ([Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)).
    * `X-GitHub-Delivery` UUID for idempotent deduplication ([Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)).
    * `X-GitHub-Event` to filter event types, returning `2xx` within GitHub's **10-second** timeout ([Best practices for using webhooks](https://docs.github.com/webhooks/using-webhooks/best-practices-for-using-webhooks)).
  * **Flowboard Prerequisite:** Human-readable **Card Keys** (e.g., `FLOW-42`) so Flowboard can extract keys from branch names (`feat/FLOW-42-auth`) or PR titles (`[FLOW-42] Fix login`), matching Linear/Shortcut conventions ([Linear GitHub docs](https://linear.app/docs/github), [Shortcut GitHub branch docs](https://help.shortcut.com/hc/en-us/articles/207540323-Using-the-Shortcut-GitHub-Integration-with-Branches-and-Pull-Requests)).
* **Permissions:**
  * **Zero GitHub API tokens or OAuth permissions.** Flowboard never calls GitHub back; GitHub pushes JSON payloads to Flowboard. Only GitHub repo/org admin rights are needed by the person adding the webhook in GitHub settings.
* **Setup Steps the Owner Must Do:**
  1. In Flowboard Project Settings (Owner / Project Manager), click **Enable GitHub Webhook** to generate a project-scoped URL (`https://api.../webhooks/github/:webhookId`) and a one-time high-entropy secret.
  2. In GitHub (`Repo or Org Settings → Webhooks → Add webhook`): paste Payload URL, set Content type to `application/json`, paste the Secret, choose *Let me select individual events* → check **Pull requests** (and optionally **Pull request reviews**), and save.
* **Security Risks:**
  * **Signature Bypass / Timing Attacks:** Must compute HMAC-SHA256 over raw body bytes (`await request.arrayBuffer()`) before JSON parsing and compare via constant-time equality (`crypto.subtle.verify` in Cloudflare Workers takes `<1 ms`, well within the 10 ms Free plan CPU limit: [Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)).
  * **Cross-Project Mutation:** Each webhook URL/secret must be strictly scoped to one `project_id` (and optional repo allowlist); never allow a webhook from Project A to match or update card keys in Project B.
  * **Untrusted Payload Strings & DoS:** Sanitize PR titles/branch names on render, bound regex matching against PR titles/branch names, and enforce `X-GitHub-Delivery` idempotency so retried deliveries do not duplicate activity entries.
* **Database Needs:**
  * Medium:
    * Card Keys on `projects` (`key_prefix`, `next_seq`) and `cards` (`card_key`).
    * `project_github_webhooks` (`id, project_id, secret_ciphertext_or_hmac_key, repo_filter, active, created_by`).
    * `card_pull_requests` (`id, card_id, repo_full_name, pr_number, url, title, state, is_draft, is_merged, review_state, branch_name, updated_at` with unique index on `(card_id, repo_full_name, pr_number)`).
    * `github_webhook_deliveries` (`delivery_id` PK, `received_at` for replay/retry deduplication).
* **Effort:** **M** (straightforward Worker HMAC handler + Postgres upsert + PR status badge on cards/drawer, plus Card Keys if not already built).

---

### Option (c): Full GitHub App with Checks / Reviews & Automatic Column Moves

* **Exact GitHub Features Needed:**
  * Registered GitHub App ([Registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app), [About creating GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/setting-up-a-github-app/about-creating-github-apps)).
  * Two-step App authentication ([Authenticating as a GitHub App installation](https://docs.github.com/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)):
    1. Generate an **RS256 JWT** signed with the App's private key (`iat` ~60s in the past, `exp` max 10 min, `iss` Client ID or App ID: [Generating a JWT](https://docs.github.com/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)).
    2. Exchange the JWT via `POST /app/installations/{installation_id}/access_tokens` for a 1-hour `ghs_` installation access token.
  * Webhook subscriptions: `pull_request`, `pull_request_review` (`submitted` → `approved` / `changes_requested` / `commented`), `check_suite` (`completed` → `conclusion`: `success` / `failure` / `timed_out` / etc.), `check_run`, and optionally `status` ([Webhook events and payloads](https://docs.github.com/en/webhooks-and-events/webhooks/webhook-events-and-payloads)).
  * Optional REST API writeback to post Flowboard card linkbacks onto GitHub PRs (`POST /repos/{owner}/{repo}/issues/{issue_number}/comments`).
* **Permissions:**
  * Configured at App registration ([Choosing permissions for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app), [Permissions required for GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/setting-up-a-github-app/permissions-required-for-github-apps)):
    * **Metadata:** `Read-only` (mandatory default)
    * **Pull requests:** `Read-only` (or `Read & write` if posting PR linkback comments)
    * **Checks:** `Read-only`
    * **Commit statuses:** `Read-only`
    * *(Note: Adding new permissions later forces every existing installing org to manually review and accept the updated permissions before tokens reflect them.)*
* **Setup Steps the Owner Must Do:**
  1. **Flowboard Operator:** Register the GitHub App on GitHub, configure Webhook URL + OAuth/Setup Callback URL, generate and download an RSA `.pem` private key, and add `GITHUB_APP_ID`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_PRIVATE_KEY`, and `GITHUB_WEBHOOK_SECRET` to Cloudflare Worker secrets.
  2. **Workspace/Project Owner:** Install the GitHub App onto their GitHub Org/repositories ([Installing your own GitHub App](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/installing-your-own-github-app)), authenticate via OAuth callback to bind the `installation_id` to Flowboard, and map GitHub events (`PR opened`, `Checks passed`, `Review approved`, `PR merged`) to each board's custom columns.
* **Security Risks:**
  * **High-Value Key Compromise:** A leaked App private key grants access to every customer organization's authorized repositories.
  * **Installation Hijacking (CSRF/IDOR):** During installation redirect, an attacker could supply another org's `installation_id`. Flowboard must verify signed `state` + authenticate the installing user via GitHub OAuth (`GET /user/installations`) before linking `installation_id` to a Flowboard project.
  * **Workers CPU & Burst Exhaustion:** RS256 signing is substantially heavier than HMAC-SHA256; on the Workers **10 ms Free-plan CPU limit**, repeated RS256 token minting or high-frequency `check_run` webhook storms from CI matrices can fail requests unless tokens are cached (~50 min) and events are queued/debounced ([Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)).
  * **Unintended Board Mutations:** Because Flowboard uses *custom columns* per board (not fixed states like Linear), two PRs linked to one card or a hotfix PR closing can bounce cards across columns unexpectedly and conflict with board-level access rules.
* **Database Needs:**
  * Heavy: `github_app_installations` (`installation_id, account_login, cached_token_encrypted, token_expires_at`), `github_installation_projects` (`installation_id, project_id, repo_full_name`), `board_github_column_rules` (`board_id, trigger_event, target_column_id`), `card_pull_requests` (with `review_decision`, `checks_status`), and `github_webhook_deliveries`.
* **Effort:** **L**.

> **Recommendation on GitHub PR Integration:** Build **Option (b) Signed Webhook per Project** (unlocked by **Card Keys**) first, paired with **client/cached URL parsing from Option (a)** for manual pasting. Defer **Option (c) Full GitHub App** until paying customers justify Workers Paid CPU limits, App key management, and custom-column automation rules.

---

## 2. Ranked List of 15 Recommended Features

Ranked by impact across software teams and general team collaboration divided by engineering/maintenance cost under Flowboard's small-team and private-by-default constraints.

### 1. Assignment & Comment-Thread Inbox Notifications
* **Who benefits:** All teams (software, product, design, ops).
* **User problem & evidence:** Flowboard already has multi-assignee cards, `@mentions`, and an in-app inbox, yet assigning a card triggers zero notification—forcing teammates to send redundant `@mention` comments or miss newly assigned work. Conversely, competitors like Linear draw complaints when alerts feel fragmented or easy to miss if inbox/digest defaults aren't clear ([Linear Notifications Docs](https://linear.app/docs/notifications)).
* **Smallest useful version:** Emit an in-app inbox item whenever a user is newly assigned to a card (excluding self-assignment), when someone comments on a card they are assigned to, or when a card they watch/own moves to overdue—plus an unread count badge and "Mark all read".
* **What to leave out:** Per-event granular notification matrices, desktop push/service workers, and Slack/SMS routing (handled separately later).
* **Needs a database change:** **Yes** (extend existing inbox/notifications table with `event_type` such as `assigned` / `comment_on_assigned` and lightweight user mute/preferences).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low** (self-actions or bulk Excel imports could spam users—suppress notifications on self-edits and bulk imports).

### 2. Project-Scoped Labels / Tags (Color-Coded & Filterable)
* **Who benefits:** All teams; essential for engineering triage (`bug`, `regression`, `frontend`, `api`, `security`) and cross-functional workflows (`blocked`, `client-review`, `launch`).
* **User problem & evidence:** Without labels, boards force teams either to stuff categories into card titles or invent brittle column sprawl. Linear treats color-coded labels as a core scanning/filtering primitive ([Linear Issue Properties](https://linear.app/docs/issue-properties)), while developers complain when forced into heavy Jira "components" instead of lightweight tags ([HN Jira thread](https://news.ycombinator.com/item?id=36371236)).
* **Smallest useful version:** Project-scoped labels (name + preset palette color), multi-label pills on cards (up to 3 visible on card face + overflow count), quick picker in the card drawer, and integration into tonight's unified Filter menu and `Cmd/Ctrl+K` palette.
* **What to leave out:** Nested label groups, workspace-wide mandatory label taxonomies, and label-triggered workflow rules.
* **Needs a database change:** **Yes** (`labels` table scoped to `project_id` + `card_labels` join table; enforce project + board access on reads).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low** (cap max labels displayed per card face to preserve visual calm on small screens).

### 3. Markdown Descriptions & Comments (with Syntax-Highlighted Code Blocks)
* **Who benefits:** Primarily software teams (stack traces, SQL, JSON payloads, PR notes); helps all teams format checklists, bold headers, and links cleanly.
* **User problem & evidence:** Plain-text descriptions turn bug reproductions, API contracts, and meeting notes into unreadable walls of text. Developer tools like Linear prioritize a clean Markdown editor with fenced code blocks and one-click code copy ([Linear Editor Docs](https://linear.app/docs/editor)).
* **Smallest useful version:** Render standard CommonMark (headings, lists, links, bold/italic, blockquotes, inline code, fenced code blocks with copy button) in card descriptions and comments, with a simple raw-text editor + preview toggle (or subtle formatting hint bar).
* **What to leave out:** Real-time multiplayer CRDT co-editing, slash-command Notion block databases, embedded tables/Mermaid diagrams, or inline WYSIWYG overhaul.
* **Needs a database change:** **No** (existing plain-text `description` and comment text columns remain valid Markdown strings).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low–Medium** (XSS risk if raw HTML in Markdown is rendered; disallow raw HTML or strictly sanitize output and restrict `javascript:` URLs).

### 4. Short Card Keys (e.g., `FLOW-42`) + "Copy Git Branch Name" Action
* **Who benefits:** Software teams (commits, branches, PRs, standups); helps general teams reference cards concisely in chat and meetings (`MKT-14` instead of pasting URLs).
* **User problem & evidence:** Engineers routinely put ticket keys directly into commits and branch names so code and tickets stay tied together without manual bookkeeping ([HN Jira/dev thread](https://news.ycombinator.com/item?id=36371236)). Both Linear (`ENG-123` + copy branch name shortcut) and Shortcut (`sc-123`) center their developer UX on short keys ([Linear GitHub Docs](https://linear.app/docs/github), [Shortcut Branch Docs](https://help.shortcut.com/hc/en-us/articles/207540323-Using-the-Shortcut-GitHub-Integration-with-Branches-and-Pull-Requests)).
* **Smallest useful version:** Auto-assign an immutable sequential key per project (`<PREFIX>-<number>`, e.g., editable 2–6 char prefix on project creation, `next_seq` incremented atomically on card insert), show it on the card face/drawer, search by key in `Cmd/Ctrl+K`, and add a one-click **Copy branch name** button (`<prefix>-<num>-<slugified-title>`).
* **What to leave out:** Custom per-user branch format templates, automatic git CLI hooks, or renumbering keys when cards move between boards/projects (keep original key or issue an alias).
* **Needs a database change:** **Yes** (`projects.key_prefix`, `projects.next_card_number`, `cards.card_key` unique index; backfill existing cards in migration).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low** (handle race conditions via `UPDATE projects SET next_card_number = next_card_number + 1 RETURNING` and preserve keys on Excel import).

### 5. Signed Per-Project GitHub Webhook (Tier `(b)` PR State on Cards)
* **Who benefits:** Software teams (engineers, tech leads, PMs).
* **User problem & evidence:** Engineers hate manually dragging cards or duplicating status updates when PRs already prove what is in review or merged, while Trello's Power-Up approach is criticized for shallow state visibility ([HN dev workflow](https://news.ycombinator.com/item?id=36371236), [Linear GitHub Docs](https://linear.app/docs/github)).
* **Smallest useful version:** Per-project signed GitHub webhook (`X-Hub-Signature-256` verified via Web Crypto HMAC-SHA256) matching `#4` Card Keys in PR branch names or titles, displaying live PR chips (`Open`, `Draft`, `Merged`, `Closed`, plus review status if `pull_request_review` is enabled) in the card drawer and a subtle PR icon/count on the card face ([Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)).
* **What to leave out:** Full GitHub App OAuth/RSA JWT infrastructure, CI `check_run` matrix aggregation, PR comment writebacks, and automatic column moves (all deferred to Tier `(c)`).
* **Needs a database change:** **Yes** (`project_github_webhooks`, `card_pull_requests`, `github_webhook_deliveries`).
* **Needs an outside account or secret:** **Yes** (per-project webhook secret generated by Flowboard and configured by the repo/org owner in GitHub Settings; no GitHub App or operator secret required).
* **Effort:** **M**.
* **Risk:** **Medium** (strictly scope matching to the webhook's `project_id` so one project's webhook can never touch another project's cards; verify raw body HMAC before parsing).

### 6. Card Checklists / Lightweight Subtasks (with Card-Face Progress)
* **Who benefits:** All teams (software QA/release/PR steps, onboarding, content/ops launches).
* **User problem & evidence:** Without subtasks inside a card, Trello boards suffer from "card explosion" where every minor step becomes a separate board card ([r/trello subtask clutter](https://www.reddit.com/r/trello/) via Atlassian/community checklist patterns). Meanwhile, Asana and Monday.com users suffered years of pain because subtasks either failed to inherit parent projects ([Asana subtask project inheritance](https://forum.asana.com/t/make-subtasks-inherit-project-s-from-parent-tasks-and-adjust-subtask-visibility/723144)) or failed to show up properly on Kanban views ([Monday Subitem Kanban gap](https://community.monday.com/t/subitem-kanban-is-now-in-the-marketplace/79603)).
* **Smallest useful version:** One flat checklist per card (ordered items with title, `done` boolean, optional single assignee) rendered inside the card drawer with a `3/5` progress pill on the card face and one-click "Convert item to card" if a step grows too big.
* **What to leave out:** Infinite subtask nesting, independent subtask columns/workflows, separate due dates/comments per checklist row, or GitHub sub-issue hierarchy ([GitHub Sub-issues GA](https://github.blog/changelog/2025-04-09-evolving-github-issues-and-projects/)).
* **Needs a database change:** **Yes** (`card_checklist_items` table with `card_id, position, title, is_done, assignee_id`).
* **Needs an outside account or secret:** **No**.
* **Effort:** **M**.
* **Risk:** **Low** (keep subtasks strictly inside the parent card's access boundary so permission checks stay simple).

### 7. Due-Date Reminders & Configurable Daily Email Digests
* **Who benefits:** All teams—especially small cross-functional teams who don't live inside Flowboard all day.
* **User problem & evidence:** Users on Asana repeatedly request flexible reminders before due dates rather than rigid defaults ([Asana Due Date Reminder thread](https://community.asana.com/t/reminder-alert-before-due-date/31599)), while Linear users complain that relying purely on an in-app inbox causes missed updates unless batched digests/emails are tuned cleanly ([Linear Notifications Docs](https://linear.app/docs/notifications)).
* **Smallest useful version:** A Cloudflare Cron Trigger running once daily (plus optional hourly/morning UTC batch) that sends: (1) an in-app inbox reminder 24 hours before `due_date` (or configurable `1d / 3d`), and (2) an opt-in/default daily email digest summarizing unread inbox items, cards due today, and overdue assigned cards.
* **What to leave out:** Real-time per-comment email blasts (causes alert fatigue), custom timezone-per-minute push schedulers, or SMS/mobile push.
* **Needs a database change:** **Yes** (`user_notification_prefs` for digest cadence/mute + `last_digest_sent_at` / `due_reminder_sent_at` to avoid duplicate sends).
* **Needs an outside account or secret:** **No** if reusing Flowboard's existing email-invitation sender; **Yes** if invitations currently lack a bulk-capable transactional email API key (e.g., Resend/Postmark).
* **Effort:** **M**.
* **Risk:** **Low–Medium** (spam/fatigue if digests send empty emails or ignore muted boards—only email when there is >=1 actionable item).

### 8. Card Templates (Bug Report, Feature Spec, Release Checklist)
* **Who benefits:** Software teams (consistent bug repros, RFCs, deploy checklists) and general teams (hiring, client onboarding).
* **User problem & evidence:** Teams waste time retyping reproduction steps or forgetting acceptance criteria. GitHub issue templates ([GitHub Issue Templates Docs](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository)), Linear Issue Templates ([Linear Issue Templates](https://linear.app/docs/issue-templates)), and Trello Card Templates ([Trello Template Cards](https://support.atlassian.com/trello/docs/create-template-card/)) all solve blank-page variance cleanly.
* **Smallest useful version:** Project/board-scoped templates storing preset title prefix, Markdown description skeleton, default labels, default priority, and starter checklist items—selectable from a "+ New from template" dropdown in the card composer.
* **What to leave out:** Template inheritance trees, conditional form branching, or auto-scheduling/recurring rules inside templates.
* **Needs a database change:** **Yes** (`card_templates` table scoped to `project_id` / `board_id`).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low**.

### 9. Lightweight Card Dependencies ("Blocked by / Blocking" Badge)
* **Who benefits:** Software teams (API before frontend, migration before deploy) and project leads spotting stalled work.
* **User problem & evidence:** Developers explicitly ask for simple blocking semantics ("unless X is done, mark Y blocked") rather than heavy Gantt charts ([HN Jira/dev workflow](https://news.ycombinator.com/item?id=36371236)). GitHub shipped native blocking/blocked-by dependencies in 2025 ([GitHub Dependencies Changelog](https://github.blog/changelog/2025-08-21-dependencies-on-issues/)), whereas Trello forces brittle manual checklist workarounds ([Trello Task Dependencies workaround](https://support.atlassian.com/trello/docs/create-and-manage-task-dependencies/)).
* **Smallest useful version:** Directional `blocked_by` / `blocks` links between cards in the same project (reusing Flowboard's existing duplicate-linking UX pattern), showing a red/amber **Blocked** badge on the card face while any blocker isn't in a completed/last column (or manually marked resolved), plus a `Blocked` filter toggle.
* **What to leave out:** Auto-shifting due dates, critical-path timelines, cross-workspace dependency graphs, or hard-locking drag-and-drop.
* **Needs a database change:** **Yes** (`card_dependencies` join table with `blocking_card_id`, `blocked_card_id`, cycle check on insert).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S–M**.
* **Risk:** **Low** (must enforce board access checks on both sides of the relation so a user with access to Board A cannot read titles of blocked/blocking cards on private Board B—show "Private card" placeholder if unauthorized).

### 10. Pasted GitHub Link Smart Chips (Tier `(a)` Fallback / Complementary URL Unfurling)
* **Who benefits:** Software teams pasting ad-hoc PRs, GitHub issues, or commit links across projects where webhooks aren't configured.
* **User problem & evidence:** Even with webhooks, engineers paste external OSS issue links, upstream library PRs, or cross-repo commits into descriptions/comments and want title + open/closed status at a glance without opening tabs. However, unauthenticated GitHub REST API calls hit 60 req/hr per IP ([Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)).
* **Smallest useful version:** Detect pasted `github.com/{owner}/{repo}/pull|issues|commit/...` URLs in descriptions/links, render structured chips (`owner/repo#123` with icon), and optionally hydrate public-repo status via cached Worker fetch (or owner-supplied read-only PAT) with graceful fallback to a clean parsed chip when rate-limited or private.
* **What to leave out:** Full OAuth per-user GitHub sign-in solely for chip unfurling, or polling stale links via background cron.
* **Needs a database change:** **Yes** (small `card_external_links` metadata cache table, or JSONB field on cards).
* **Needs an outside account or secret:** **No** for parsed chips / public best-effort; **Yes** (read-only PAT or OAuth app) for reliable 5,000 req/hr or private-repo unfurling.
* **Effort:** **S** (parsed + public cache) / **M** (with private PAT/OAuth).
* **Risk:** **Medium** (SSRF validation required on server fetches; rate-limit `403`/`429` failures on shared Cloudflare egress IPs if unauthenticated).

### 11. Per-Column WIP Limits (Soft Visual Warning)
* **Who benefits:** Software teams and Kanban-disciplined ops/product teams.
* **User problem & evidence:** Reviewers and engineers pile up 12 half-finished items in "In Review" while starting new work. Azure Boards ships native column WIP limits ([Azure Boards WIP Limits](https://learn.microsoft.com/en-us/azure/devops/boards/kanban/wip-limits)), while Trello users must install third-party Power-Ups or submit feature requests for native Kanban limits ([Trello Feature Requests](https://support.atlassian.com/trello/docs/submit-a-feature-request-for-trello/)).
* **Smallest useful version:** Optional integer `wip_limit` per column in column settings; display `4 / 3` badge and subtle red/amber column header highlight when exceeded.
* **What to leave out:** Hard-blocking card drops, role-based WIP overrides, or per-swimlane WIP matrices.
* **Needs a database change:** **Yes** (nullable `wip_limit integer` column on `columns`).
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low** (keep limits strictly *soft* warnings so urgent hotfixes are never blocked).

### 12. One-Click CSV & JSON Project / Board Export
* **Who benefits:** Engineering leads, PMs, owners, and security/compliance-conscious small teams.
* **User problem & evidence:** When Height abruptly announced its shutdown in 2025, teams scrambled to evaluate data portability and export completeness ([r/SaaS Height shutdown thread](https://www.reddit.com/r/SaaS/comments/1jj2q8f/heightapp_project_management_tool_shuts_down/)). Trello (JSON free, CSV paid: [Trello Export Docs](https://support.atlassian.com/trello/docs/export-data-from-trello/)), Linear (CSV: [Linear Exporting Data](https://linear.app/linear-docs/exporting-data)), Jira ([Jira Cloud Export](https://support.atlassian.com/jira-software-cloud/docs/export-data-from-jira-cloud/)), and Notion ([Notion Backup Docs](https://www.notion.help/back-up-your-notion-data)) all treat clean exports as a core trust requirement—and Flowboard already has Excel *import*.
* **Smallest useful version:** Export current board/view (CSV for spreadsheet analysis) and full project backup (JSON including columns, cards, labels, checklists, comments, PR links—respecting project + board permissions so users only export boards they can read).
* **What to leave out:** Automated scheduled S3/R2 archive jobs, bundled R2 image ZIP packaging on Workers (memory/timeout risk on free tier), or Jira/Trello importer re-formatters.
* **Needs a database change:** **No**.
* **Needs an outside account or secret:** **No**.
* **Effort:** **S**.
* **Risk:** **Low** (stream or paginate large projects so Worker memory/CPU limits aren't exceeded; enforce strict per-board access filtering in export queries).

### 13. Triage Queue & Lightweight Intake Form (for Bugs & Requests)
* **Who benefits:** Software teams receiving bug reports from support/QA/non-devs without cluttering active sprint columns.
* **User problem & evidence:** Frictionless card creation leads to unmanaged "walls of backlogs" when anyone drops unvetted bugs directly onto active boards. Linear solved this with a dedicated **Triage** inbox before issues enter team workflows ([Linear Triage Docs](https://linear.app/docs/triage)), paired with structured templates ([GitHub Issue Templates](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository)).
* **Smallest useful version:** An optional per-board "Triage" toggle/inbox (or dedicated intake URL for authenticated workspace members / Viewer role) using `#8` Card Templates to submit cards into a staging queue where PMs/Members can **Accept to column**, **Mark duplicate**, or **Trash** (reusing Flowboard's existing duplicate marking & 24h trash!).
* **What to leave out:** Anonymous public internet forms (high spam/abuse risk without CAPTCHA), automated AI routing, or multi-step conditional intake surveys.
* **Needs a database change:** **Yes** (`board_intake_enabled`, card `triage_status` or dedicated triage flag before column placement).
* **Needs an outside account or secret:** **No**.
* **Effort:** **M**.
* **Risk:** **Low–Medium** (avoid unauthenticated public forms in V1 to prevent spam and abuse).

### 14. Slack Notifications & Link Unfurling (Outgoing Webhook / Slack App)
* **Who benefits:** Software and hybrid teams whose daily communication happens in Slack.
* **User problem & evidence:** Teams hate jumping tabs to see if a card moved or a blocker cleared, yet badly filtered Slack integrations flood channels with noise and trigger alert fatigue ([Asana/Slack integration complaints](https://forum.asana.com/t/asana-slack-integration/35166), [Linear Slack Docs](https://linear.app/docs/slack)).
* **Smallest useful version:** Phase 1 (zero OAuth app): per-project **Slack Incoming Webhook URL** pasting in Project Settings that posts **opt-in, low-noise** events only (e.g., high-priority/urgent card created, card moved to final/review column, or PR merged) to one chosen channel. Phase 2 (if owner sets up Slack App): `/flowboard` slash command + private link unfurling.
* **What to leave out:** Bidirectional Slack-thread-to-card-comment sync in V1 (complex token/rate-limit/privacy surface) and per-edit firehose alerts.
* **Needs a database change:** **Yes** (`project_slack_webhooks` with encrypted webhook URL + selected event types).
* **Needs an outside account or secret:** **Yes** (Phase 1: team owner creates a Slack Incoming Webhook in their Slack workspace and pastes the URL; Phase 2: Flowboard operator registers a Slack App + signing secret).
* **Effort:** **S** (Incoming Webhook) / **L** (Full bidirectional Slack App).
* **Risk:** **Medium** (must prevent card details from private boards leaking into a shared project Slack channel—either restrict notifications to project-wide boards or bind Slack webhooks per board!).

### 15. Scoped Read-Only Share Links (External Client / Stakeholder Review)
* **Who benefits:** Agencies, small product teams, and consultants collaborating with clients or executives.
* **User problem & evidence:** Linear forces teams to pay full member seats for occasional external guests/viewers, pushing teams into taking screenshots ([HN Linear guest pricing complaints](https://news.ycombinator.com/item?id=33194098)), while Trello's open "Public" boards expose everything to search engines ([Asana Read-Only Links](https://help.asana.com/s/article/read-only-links)).
* **Smallest useful version:** An Owner-controlled, revocable, unindexed (`noindex`, high-entropy token) read-only link scoped to **a single board** (never an entire project), displaying card titles, columns, labels, due dates, and PR status—explicitly **hiding** comments, `@mentions`, internal activity history, and private R2 images by default.
* **What to leave out:** Unauthenticated guest commenting, client approvals/sign-off workflows, or custom branded portals.
* **Needs a database change:** **Yes** (`board_share_links` table with `board_id, token_hash, revoked_at, created_by, expires_at`).
* **Needs an outside account or secret:** **No**.
* **Effort:** **M**.
* **Risk:** **High (Privacy)** — Flowboard is private by default; any bug or overly broad default (like exposing comments or private R2 attachments) risks leaking confidential internal discussion. Gate behind Owner role only, off by default, with stripped read-only DTOs.

---

## 3. Top 5 Features to Build First (and Why)

1. **Assignment & Comment-Thread Inbox Notifications (#1)** — Fixes the biggest broken expectation in Flowboard today: you can already assign multiple people and you already have an inbox, yet assignments are silent. Effort **S**, zero external secrets, immediate daily collaboration win for every team.
2. **Project-Scoped Labels / Tags (#2)** — Tonight's UI batch is already shipping a unified Filter menu and `Cmd/Ctrl+K` palette; labels plug directly into both, unlocking bug/priority/area triage without forcing custom fields or column explosion. Effort **S**, zero external secrets.
3. **Markdown Descriptions & Comments with Code Blocks (#3)** — Software teams cannot comfortably paste stack traces, curl commands, or acceptance criteria into plain text. Ships with **zero database migration** and Effort **S**, immediately upgrading every card drawer.
4. **Short Card Keys (`FLOW-42`) + "Copy Branch Name" (#4)** — Gives teams a shared shorthand for commits, standups, and PRs, takes Effort **S**, requires no external accounts, and is the mandatory foundation for matching GitHub PRs automatically.
5. **Signed Per-Project GitHub Webhook — Tier `(b)` (#5)** — Right after Card Keys land, a signed per-project webhook delivers Flowboard's strongest software-team differentiator (live PR state on cards) without requiring the Flowboard operator to maintain a GitHub App private key or worry about Workers Free-plan RS256 CPU limits, and without hitting unauthenticated 60 req/hr API caps. *(Immediate fast-follow #6: **Card Checklists / Subtasks**, fitting cleanly into tonight's tidier card drawer with zero external secrets.)*

---

## 4. Popular Features We Would NOT Build (and Why)

1. **Time Tracking & Hourly Timesheets**
   * *Why skip:* Developers widely resent ticket-level hour logging as micromanagement that produces fake numbers and attrition ([r/cscareerquestions Jira hours](https://www.reddit.com/r/cscareerquestions/comments/181sz9g/management_is_asking_all_devs_to_log_7_hours_daily/), [r/ExperiencedDevs time tracking](https://www.reddit.com/r/ExperiencedDevs/comments/1mt6m2e/cautionary_tale_do_not_ignore_an_introduction_of/), [HN dev view](https://news.ycombinator.com/item?id=36371236)), while general PM tools struggle with buggy time-tracking syncs ([r/clickup time tracking bugs](https://www.reddit.com/r/clickup/comments/17m5387/time_tracking_30_bugs/)). Dedicated tools (Harvest, Toggl) handle billing better without polluting Flowboard.
2. **Arbitrary Custom Fields & Jira-Style Workflow Scheme Editors**
   * *Why skip:* Unlimited custom fields and mandatory workflow screens are the exact root cause of Jira's "configuration hell" and ClickUp's slow, buggy bloat ([r/jira](https://www.reddit.com/r/jira/comments/u7q643/why_everybody_hates_jira_but_still_the_only_choice/), [r/agile](https://www.reddit.com/r/agile/comments/1gp2rur/what_are_jiras_absolute_best_features_and_what/), [HN Jira bloat](https://news.ycombinator.com/item?id=31813957), [HN performance degradation](https://news.ycombinator.com/item?id=37142721), [r/clickup slow/buggy](https://www.reddit.com/r/clickup/comments/1c6d3w2/unusable/)). Custom columns + Labels + Markdown cover 90% of small-team needs cleanly.
3. **Full Gantt Charts, Resource Capacity Planning & Velocity Policing**
   * *Why skip:* High UI and query complexity meant for enterprise PMOs, whereas Flowboard targets small teams wanting fast Kanban boards on cheap plans. Light `Blocked by` dependencies + existing due dates + `Project Overview` cover delivery risks without Gantt sprawl.
4. **Notion-Style Block Wiki / Collaborative Document Database**
   * *Why skip:* Trying to be a full doc suite + database + sprint tracker makes apps sluggish at scale ([r/Notion slowness](https://www.reddit.com/r/Notion/comments/twx3m4/ok_but_seriously_notion_incredibly_slow_for/), [r/Notion scaling lag](https://www.reddit.com/r/Notion/comments/zepg70/is_notion_worth_it_since_it_slows_down_with_too/)). Flowboard already supports Google Drive/Docs/Sheets links—adding Markdown card descriptions is enough.
5. **Built-In Synchronous Team Chat**
   * *Why skip:* Teams already standardize on Slack/Discord/Teams; embedding real-time chat duplicates infrastructure, increases Worker/DB costs, and didn't save Height before its 2025 shutdown ([r/SaaS Height shutdown](https://www.reddit.com/r/SaaS/comments/1jj2q8f/heightapp_project_management_tool_shuts_down/)). Card comments + Inbox are the right boundary.
6. **Generic Visual "If-This-Then-That" Automation Builder (e.g., Trello Butler / ClickUp Automations)**
   * *Why skip:* Building and debugging a rule-engine UI, loop detection, and asynchronous execution queue exceeds what a tiny team should maintain on free/cheap Cloudflare Workers plans—a couple of opinionated features (due-date reminders, GitHub PR webhooks) deliver high value safely.

---

## 5. Verified Web Facts vs. Own Product & Engineering Judgement

### Directly Verified from Web Sources & Documentation
* **GitHub REST API & Rate Limits:** Endpoint schemas for pulls, issues, and commits, plus primary rate limits of **60 req/hr unauthenticated per IP** vs. **5,000 req/hr authenticated** ([Get a pull request](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request), [Get an issue](https://docs.github.com/en/rest/issues/issues#get-an-issue), [Get a commit](https://docs.github.com/en/rest/commits/commits#get-a-commit), [Rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)).
* **GitHub Webhooks:** `X-Hub-Signature-256` HMAC-SHA256 verification over raw body bytes, `X-GitHub-Delivery` UUIDs, 10-second `2xx` timeout, and `pull_request` / `pull_request_review` / `check_suite` / `check_run` payload fields ([Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [Best practices](https://docs.github.com/webhooks/using-webhooks/best-practices-for-using-webhooks), [Webhook events and payloads](https://docs.github.com/en/webhooks-and-events/webhooks/webhook-events-and-payloads), [PR payloads](https://docs.github.com/en/webhooks-and-events/webhook-events-and-payloads/webhook-events-and-payloads-for-pull-requests)).
* **GitHub Apps:** Registration, permission scopes (`Metadata` mandatory read-only, `Pull requests`, `Checks`, `Commit statuses`), permission re-approval behavior for existing installers, RS256 JWT claims (`iat` -60s, `exp` max 10 min, `iss`), and `POST /app/installations/{installation_id}/access_tokens` 1-hour installation tokens ([Registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app), [Permissions](https://docs.github.com/en/apps/creating-github-apps/setting-up-a-github-app/permissions-required-for-github-apps), [Generating a JWT](https://docs.github.com/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app), [Authenticating as installation](https://docs.github.com/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation)).
* **Cloudflare Workers Limits:** **10 ms CPU time per request** on the Workers Free plan (5 minutes on Paid) ([Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/)).
* **Competitor Capabilities & Changelogs:** Linear GitHub branch/PR matching, Markdown editor, issue properties/labels, triage, notifications, templates, recurring issues, Slack, and CSV export ([Linear Docs](https://linear.app/docs/github)); Shortcut branch formatting & event handlers ([Shortcut Docs](https://help.shortcut.com/hc/en-us/articles/207540323-Using-the-Shortcut-GitHub-Integration-with-Branches-and-Pull-Requests)); GitHub Issues/Projects 2025 GA of sub-issues and dependencies ([Sub-issues](https://github.blog/changelog/2025-04-09-evolving-github-issues-and-projects/), [Dependencies](https://github.blog/changelog/2025-08-21-dependencies-on-issues/)); Azure Boards WIP limits ([Azure Boards Docs](https://learn.microsoft.com/en-us/azure/devops/boards/kanban/wip-limits)); Trello dependency workarounds, card templates, Card Repeater, and JSON/CSV export tiers ([Trello Docs](https://support.atlassian.com/trello/docs/export-data-from-trello/)); Asana subtasks inheritance update, recurring tasks, and unindexed read-only links ([Asana Read-Only Links](https://help.asana.com/s/article/read-only-links)); Height's 2025 shutdown ([r/SaaS](https://www.reddit.com/r/SaaS/comments/1jj2q8f/heightapp_project_management_tool_shuts_down/)).
* **User Complaints:** Forum evidence on Jira custom-field/workflow bloat ([r/jira](https://www.reddit.com/r/jira/comments/u7q643/why_everybody_hates_jira_but_still_the_only_choice/), [HN 31813957](https://news.ycombinator.com/item?id=31813957)), ClickUp slowness/bugs ([r/clickup](https://www.reddit.com/r/clickup/comments/1c6d3w2/unusable/)), time-tracking resentment ([r/cscareerquestions](https://www.reddit.com/r/cscareerquestions/comments/181sz9g/management_is_asking_all_devs_to_log_7_hours_daily/), [r/ExperiencedDevs](https://www.reddit.com/r/ExperiencedDevs/comments/1mt6m2e/cautionary_tale_do_not_ignore_an_introduction_of/)), Notion scaling lag ([r/Notion](https://www.reddit.com/r/Notion/comments/twx3m4/ok_but_seriously_notion_incredibly_slow_for/)), Monday subitem Kanban gaps ([Monday Community](https://community.monday.com/t/subitem-kanban-is-now-in-the-marketplace/79603)), Asana due-date reminder & Slack noise complaints ([Asana Forum](https://forum.asana.com/t/asana-slack-integration/35166)), and Linear guest-pricing friction ([HN 33194098](https://news.ycombinator.com/item?id=33194098)).

### Own Product & Engineering Judgement
* **Feature Ranking & Top-5 Sequence:** Prioritizing `#1` Notifications, `#2` Labels, `#3` Markdown, `#4` Card Keys, and `#5` Signed GitHub Webhook is a product recommendation synthesized from Flowboard's brief, tonight's in-flight UI work, and competitor gaps.
* **Effort (`S`/`M`/`L`), Risk Ratings & Exact Schema Proposals:** Table names, column suggestions, security threat models (such as cross-board dependency title leaks, webhook project isolation, and read-only link DTO stripping), and S/M/L sizing are engineering estimates inferred from the Flowboard stack description (`React/Next.js`, `Cloudflare Worker`, `PostgreSQL`, `R2`)—not derived from inspecting Flowboard's actual source code or database schema.
* **"Do Not Build" Boundary:** Excluding time tracking, arbitrary custom fields, Gantt charts, built-in chat, and generic automation engines is a strategic positioning call to keep Flowboard fast and maintainable for a very small team.
