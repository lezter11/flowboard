# Flowboard limits

Every enforced quota, rate limit, size cap, timeout, lifetime, retention window, and page cap verified from the source code.

"Configurable?" indicates whether an environment variable overrides the default without editing code.

---

## 1. Quotas (authoritative PostgreSQL counters)

Owned-project and board/member/invitation quotas are enforced inside transactions (`apps/api/src/adapters/quotas.ts`, `apps/api/src/services/limits.ts`). Invalid or missing environment overrides fall back to the default (whole numbers `1`–`1000` only; never "unlimited"). Refusals return `409 QUOTA_EXCEEDED` with `scope`, `limit`, and `remedy`.

| Limit | Default | Scope | Defined in | Configurable? |
| --- | --- | --- | --- | --- |
| Active owned projects (excludes sample projects) | `3` | Per Owner | `apps/api/src/services/limits.ts` | Yes: `FB_LIMIT_OWNED_PROJECTS` (1–1000) |
| Total owned projects (including archived; excludes sample) | `20` | Per Owner | `apps/api/src/services/limits.ts` | Yes: `FB_LIMIT_OWNED_PROJECTS_TOTAL` (1–1000) |
| Sample/practice projects | `1` | Per Owner | `apps/api/src/adapters/sample-projects.ts` | No (hardcoded) |
| Active boards per project | `10` | Per project | `apps/api/src/services/limits.ts` | Yes: `FB_LIMIT_BOARDS_PER_PROJECT` (1–1000) |
| Total boards per project (including archived) | `25` | Per project | `apps/api/src/services/limits.ts` | Yes: `FB_LIMIT_BOARDS_PER_PROJECT_TOTAL` (1–1000) |
| Active members per project (Owner not counted; pending invites reserve seats) | `600` | Per project | `apps/api/src/services/limits.ts` | Yes: `FB_LIMIT_MEMBERS_PER_PROJECT` (1–1000) |
| Pending unexpired invitations per project | `600` | Per project | `apps/api/src/services/limits.ts` | Yes: `FB_LIMIT_PENDING_INVITES_PER_PROJECT` (1–1000) |
| Pinned boards (active, accessible; at capacity, pinning replaces oldest hidden pin) | `5` | Per person | `packages/contracts/src/pinned-boards.ts`, `apps/api/src/adapters/pinned-boards.ts` | No |
| Columns per board | `12` | Per board | `apps/api/src/adapters/boards.ts`, `packages/contracts/src/boards.ts` | No |
| Finalized + unexpired staged images per card | `10` | Per card | `apps/api/src/adapters/images.ts` | No |
| Active personal access tokens (PATs) | `20` | Per person | `apps/api/src/adapters/tokens.ts` | No |
| Selected hosted MCP projects | `1–20` distinct | Per connection, including edits | `packages/contracts/src/hosted-mcp.ts` | No |
| Active hosted MCP OAuth connections | `20` | Per person | `apps/api/src/adapters/hosted-oauth.ts` | No |
| Retained dynamic OAuth client registrations | `5,000` | Global (eviction checks for pending authorizations after acquiring the exclusive registry lock) | `apps/api/src/adapters/hosted-oauth.ts` | No |
| Repositories in GitHub allow-list | `20` | Per project connection | `packages/contracts/src/github.ts` | No |
| Cards linked per GitHub pull request | `10` | Per pull request | `apps/api/src/services/github-webhook.ts` | No |
| Merged boards in one view | `6` | Per project (UI) | `apps/web/src/lib/board-selection.ts` | No |
| Saved filter views | `12` | Per person + board selection (browser `localStorage`) | `apps/web/src/lib/saved-board-views.ts` | No |
| Bulk invite paste batch | `100` | Per paste submit (UI) | `apps/web/src/components/ui/invite-dialog.tsx` | No |
| Bulk board access changes saved per click | `100` | Per Save click (UI; remainder stays selected) | `apps/web/src/app/people/page.tsx` | No |
| Client pagination loop cap (`allBoardGrants`, `allPeople`) | `11 pages` | Per reload (up to 1,100 rows at 100/page) | `apps/web/src/lib/group-actions.ts` | No |

---

## 2. Rate limits

### 2.1 Soft per-location limits (Cloudflare Workers bindings, fail-open)

Defined in `apps/api/src/services/rate-limit.ts` and `apps/api/wrangler.jsonc`. Refusals return `429 RATE_LIMITED` with `retryAfterSeconds: 60`. Approximate per edge location; errors allow the request through.

| Binding | Limit | Window | Scope / key | Applies to | Configurable? |
| --- | --- | --- | --- | --- | --- |
| `FB_RL_WRITES` | `6,000` | `60 s` | Client IP (`cf-connecting-ip`) | `POST`, `PUT`, `PATCH`, `DELETE` on `/api/v1/*` (except GitHub webhook and OAuth MCP internal dispatch) | Only via `wrangler.jsonc` |
| `FB_RL_WEBHOOKS` | `300` | `60 s` | Connection ID + client IP | `POST /api/v1/webhooks/github/:connectionId` (before signature check) | Only via `wrangler.jsonc` |
| `FB_RL_LIVE` | `60` | `60 s` | Sign-in (session digest) | `GET /api/v1/live` connections, before any database work (`apps/api/src/http/routes/live.ts`) | Only via `wrangler.jsonc` |

### 2.2 Exact fixed-window limits (PostgreSQL, `rate_limit_windows`)

Defined in `apps/api/src/services/rate-limit.ts` and enforced via `apps/api/src/adapters/rate-limit-postgres.ts` and `apps/api/src/http/middleware/rate-limit.ts`. Import and image limits fail closed (503 on a counter error). Everyday per-person limits allow requests on a counter error. Both run with a configured pool or window counter, including local Node. Content PUT checks both the IP and the authenticated person before buffering. Each image phase has an independent budget, enough for two ten-file batches. Import preview and commit share five steps, enough for two complete cycles and one more preview. A 429 includes the wait to the next window in Retry-After.

| Bucket | Limit | Window | Scope / key | Applies to | Configurable? |
| --- | --- | --- | --- | --- | --- |
| `auth` | `600` | `60 s` | Client IP | `/api/v1/auth/google*` except callback (includes `/google`, `/google/start`, `/google/link`) | No |
| `auth-callback` | `600` | `60 s` | Client IP | `/api/v1/auth/google/callback` | No |
| `invite` | `600` | `60 s` | Client IP | `POST /api/v1/projects/:projectId/invitations` | No |
| `invite-inviter` | `100` | `60 s` | Inviter user ID | Invitation create & resend (replays spend no quota; rolls back on refusal) | No |
| `invite-inviter-hour` | `750` | `3,600 s` | Inviter user ID | Invitation create & resend | No |
| `invite-project` | `110` | `60 s` | Project ID | Invitation create & resend | No |
| `invite-project-hour` | `900` | `3,600 s` | Project ID | Invitation create & resend | No |
| `import` | `600` | `60 s` | Client IP | Import upload (`POST .../imports`, `.../card-imports`) and commit (`POST .../commit`) | No |
| `person-import` | `5` | `60 s` | Actor user ID | Import upload & commit (each step counts; **fail closed**) | No |
| `upload` | `1,200` | `60 s` | Client IP | Stage POST .../image-uploads | No |
| `person-upload` | `20` | `60 s` | Actor user ID | Stage POST .../image-uploads | No |
| `upload-content` | `1,200` | `60 s` | Client IP | PUT .../image-uploads/:id/content | No |
| `person-upload-content` | `20` | `60 s` | Actor user ID | PUT .../image-uploads/:id/content | No |
| `upload-finalize` | `1,200` | `60 s` | Client IP | POST .../image-uploads/:id/finalize | No |
| `person-upload-finalize` | `20` | `60 s` | Actor user ID | POST .../image-uploads/:id/finalize | No |
| `github-webhook` | `300` | `60 s` | Connection ID | Verified `pull_request` deliveries (after signature check) | No |
| `project-create` | `5` | `60 s` | Actor user ID | `POST /api/v1/projects` and `POST /api/v1/workspaces/:wid/projects` | No |
| `project-create-hour` | `30` | `3,600 s` | Actor user ID | Project creation | No |
| `board-create` | `10` | `60 s` | Actor user ID | `POST /api/v1/projects/:projectId/boards` | No |
| `board-create-hour` | `60` | `3,600 s` | Actor user ID | Board creation | No |
| `person-write` | `120` | `60 s` | Actor user ID | Everyday `POST`/`PUT`/`PATCH`/`DELETE` on `/api/v1/*` (excludes hosted MCP OAuth; fail open) | No |
| `person-read` | `180` | `60 s` | Actor user ID | Heavy `GET` reads ending in `/activity`, `/trash`, `/cards/search`, or `/api/v1/me/tasks` (fail open) | No |
| `mcp-oauth-authorize` | `600` | `60 s` | Client IP | `GET /api/v1/mcp/oauth/authorize` | No |
| `mcp-oauth-register` | `60` | `60 s` | Client IP | `POST /api/v1/mcp/oauth/register` | No |
| `mcp-oauth-register-hour` | `1,000` | `3,600 s` | Client IP | `POST /api/v1/mcp/oauth/register` | No |
| `mcp-oauth-token` | `1,200` | `60 s` | Client IP | `POST /api/v1/mcp/oauth/token` | No |
| `mcp-oauth-revoke` | `600` | `60 s` | Client IP | `POST /api/v1/mcp/oauth/revoke` | No |
| `mcp-oauth-consent` | `600` | `60 s` | Client IP | `POST /api/v1/mcp/authorization-requests/:id/decision` | No |
| `mcp-oauth-consent-user` | `10` | `60 s` | Actor user ID | `POST /api/v1/mcp/authorization-requests/:id/decision` | No |
| `mcp-protocol` | `120` | `60 s` | Connection ID | `POST /api/v1/mcp` | No |
| `mcp-protocol-user` | `240` | `60 s` | Actor user ID | `POST /api/v1/mcp` across all of a person's connections | No |
| `mcp-create` | `30` | `60 s` | Connection ID | Internal `POST` calls from `POST /api/v1/mcp` (card creates) | No |
| `mcp-create-user` | `60` | `60 s` | Actor user ID | Internal `POST` calls from `POST /api/v1/mcp` across all of a person's connections | No |

> [!NOTE]
> **Code vs docs:** `docs/RATE_LIMITING.md` matches the source defaults above (and notes these are capacity assumptions to measure before rollout). Older `docs/API.md` does not yet reflect the raised IP ceilings or newer per-person (`person-import`, `person-upload`, `mcp-protocol-user`, `mcp-create-user`, `auth-callback`) buckets in `apps/api/src/services/rate-limit.ts`.

---

## 3. Request, file, media, and content size limits

### 3.1 HTTP body & transport limits

| Limit | Value | Scope | Defined in | Configurable? |
| --- | --- | --- | --- | --- |
| Default HTTP request body | `1 MiB` (`1,048,576` bytes) | Per request (all routes, including anonymous & GitHub webhooks) | `apps/api/src/http/middleware/limits.ts` | Option in `createApp` only |
| Excel import HTTP body (with session cookie only) | `5 MiB + 64 KiB` multipart allowance | Per request | `apps/api/src/http/middleware/limits.ts` | No |
| Image upload HTTP body (with session cookie only) | `10 MiB + 64 KiB` multipart allowance | Per request | `apps/api/src/http/middleware/limits.ts` | No |
| OAuth / consent form body | `16 KiB` (`16,384` bytes) | Per request | `apps/api/src/http/middleware/hosted-oauth-body.ts` | No |
| Hosted MCP JSON-RPC request body | `128 KiB` (`131,072` bytes), max depth `32`, no batches | Per request | `apps/api/src/services/hosted-mcp-transport.ts` | No |
| CIMD client metadata fetch response | `32 KiB` (`32,768` bytes) | Per fetch (`claude.ai` only) | `apps/api/src/adapters/hosted-oauth.ts` | No |
| MCP client API response cap | `1 MiB` (`1,048,576` bytes) | Per API response | `packages/mcp/src/client.ts` | No |
| Release status JSON response | `1 KiB` (`1,024` bytes) | Per poll | `apps/web/src/lib/release-status.ts` | No |
| Authorize URL length | `8,192` chars | Per request | `apps/api/src/http/routes/hosted-oauth.ts` | No |
| Google `?next=` redirect path | `300` chars | Per sign-in | `docs/API.md` (`apps/api/src/http/safe-next.ts` not opened directly; **exact line not verified**) | No |

### 3.2 Images (`apps/api/src/services/image-validator.ts`, `image-verifier.ts`, `jpeg-entropy.ts`, `image-admission.ts`)

| Limit | Value | Scope | Configurable? |
| --- | --- | --- | --- |
| Image file size | `10 MiB` (`10,485,760` bytes) | Per image | No |
| Image width / height | `8,192 px` max per side | Per image | No |
| Decoded resolution / total animated pixels | `20,000,000 px` (20 MP) | Per image | No |
| Animated WebP frames (animated PNG rejected) | `100` frames | Per image | No |
| JPEG entropy work cap | `200,000,000` operations (`10 MiB` presence buffer) | Per image | No |
| Concurrent image writes / decodes | `1` active slot (no queue; extra requests get `503`) | Per Worker/Node isolate | No |
| Allowed formats | Still PNG, RGB/grayscale JPEG (1 or 3 components), WebP (still or bounded animated) | Per image | No |

### 3.3 Excel import (`apps/api/src/services/excel-parser.ts`, `apps/api/src/services/import-xml.ts`)

| Limit | Value | Scope | Configurable? |
| --- | --- | --- | --- |
| Compressed `.xlsx` upload | `5 MiB` (`5,242,880` bytes) | Per upload | No |
| Expanded XML payload (total across entries) | `20 MiB` (`20,971,520` bytes) | Per upload | No |
| ZIP central directory entries | `100` entries | Per upload | No |
| Data rows (`Cards` sheet) | `200` nonempty rows | Per import | No |
| Cells parsed | `10,000` cells | Per import | No |
| Parse wall-clock budget | `1,000 ms` | Per upload | No |
| XML markup delimiters | `50,000` | Per workbook | No |
| XML text length per node | `65,536` chars (`655,360` chars max segment between `<`) | Per XML part | No |
| XML nesting depth | `64` | Per XML part | No |
| Explicit status mapping entries | `200` unique labels | Per mapping update | No |
| External ID length (card import) | `1`–`64` trimmed chars (text only) | Per row | Verified in `packages/contracts/src/imports.ts` |

### 3.4 Field and text lengths (`packages/contracts/src/`)

| Field | Limit | Defined in |
| --- | --- | --- |
| First / last name | `1`–`60` chars each (no control/zero-width/bidi/separator chars) | `packages/contracts/src/auth.ts` |
| Profile display name (`PATCH /session/profile`) | `1`–`80` chars | `packages/contracts/src/auth.ts` |
| Workspace name / timezone | `1`–`100` chars | `packages/contracts/src/workspaces.ts` |
| Project / board name | `1`–`100` chars (no control/zero-width/bidi/separator chars) | `packages/contracts/src/projects.ts`, `boards.ts` |
| Project / board description | `2,000` chars | `packages/contracts/src/projects.ts`, `boards.ts` |
| Project brief | `5,000` chars | `packages/contracts/src/projects.ts` |
| Project links | `10` links max; title `1`–`100`, HTTPS URL `≤2,000` | `packages/contracts/src/projects.ts` |
| Column name / color | Name `1`–`80` chars; color `1`–`30` chars | `packages/contracts/src/boards.ts` |
| Card title | `1`–`200` chars | `packages/contracts/src/cards.ts` |
| Card description | `20,000` chars (summary excerpt `160` chars) | `packages/contracts/src/cards.ts` |
| Card assignees | `20` unique eligible users | `packages/contracts/src/cards.ts` |
| Card links (`documentLinks`) | `10` links max; title `1`–`100`, HTTPS URL `≤2,000` | `packages/contracts/src/card-document-links.ts` |
| Card branch name copy helper | `60` chars | `apps/web/src/lib/card-copy.ts` |
| Card image filename | `1`–`255` chars (no `/`, `\`, or control chars) | `packages/contracts/src/images.ts` |
| Comment body | `1`–`10,000` chars (trimmed) | `packages/contracts/src/discussion.ts` |
| Mentions per comment | `20` non-overlapping UTF-16 spans | `packages/contracts/src/discussion.ts` |
| Invitation email / bulk textarea | Single address `254` chars (local `≤64`, domain `≤255`, ASCII plain address); bulk textarea `26,000` chars (≤100 addresses) | `packages/contracts/src/invitations.ts`, `apps/web/src/components/ui/invite-dialog.tsx` |
| Invitation token | `16`–`128` chars (generated: 32 random bytes = 64 hex chars) | `packages/contracts/src/invitations.ts`, `apps/api/src/adapters/invitations.ts` |
| `Idempotency-Key` / MCP `operationId` | `16`–`128` chars `[A-Za-z0-9._:-]` | `packages/contracts/src/common.ts`, `packages/mcp/src/schemas.ts` |
| PAT name & `projectId` | Name `1`–`64` chars; `projectId` **required** (`1`–`200` chars) on creation | `packages/contracts/src/tokens.ts` |
| Search query (`cards/search`, palette, MCP) | `1`–`100` chars | `packages/contracts/src/cards.ts`, `packages/mcp/src/schemas.ts` |
| GitHub repository name / PR title / PR author | Repo `≤201` chars; PR title `≤300`; author login `≤100` | `packages/contracts/src/github.ts`, `apps/api/src/services/github-webhook.ts` |
| GitHub PR scan budget | Branch `1,000` chars, title `1,000` chars, description `20,000` chars | `apps/api/src/services/github-webhook.ts` |
| Saved board view name | `50` chars (JSON storage cap `32,000` chars) | `apps/web/src/lib/saved-board-views.ts` |

---

## 4. Timeouts and polling cadence

| Setting | Value | Scope | Defined in | Configurable? |
| --- | --- | --- | --- | --- |
| Ordinary HTTP deadline (Node) | `5,000 ms` | Per request | `apps/api/src/http/middleware/limits.ts` | Option in `createApp` |
| Ordinary HTTP deadline (Worker) | `25,000 ms` | Per request | `apps/api/src/runtime/worker.ts` | Option in `createApp` |
| Image write / finalize HTTP deadline | `10,000 ms` | Per request | `apps/api/src/http/app.ts`, `worker.ts` | Option in `createApp` |
| Image body read deadline | `5,000 ms` | Per request | `apps/api/src/http/middleware/image-admission.ts` | Option in `createApp` |
| Image verification / entropy / PNG stream budget | `8,000 ms` | Per upload/finalize | `apps/api/src/services/image-verifier.ts` | No |
| GitHub webhook HTTP deadline | `8,000 ms` max (DB `statement_timeout 3,000 ms`, `lock_timeout 1,500 ms`; retries up to 4 attempts within `3,000 ms`) | Per delivery | `apps/api/src/http/app.ts`, `apps/api/src/adapters/github.ts` | No |
| OAuth / consent body deadline | `5,000 ms` max | Per request | `apps/api/src/http/middleware/hosted-oauth-body.ts` | No |
| Google OAuth HTTP calls | `8,000 ms` | Per call | `apps/api/src/http/routes/google-auth.ts` | No |
| Brevo email send timeout | `10,000 ms` | Per send | `apps/api/src/services/mailer.ts` | No |
| CIMD metadata fetch timeout | `3,000 ms` | Per fetch | `apps/api/src/adapters/hosted-oauth.ts` | No |
| MCP stdio client timeout | `10,000 ms` default (max `30,000 ms`) | Per API call | `packages/mcp/src/client.ts` | Constructor option |
| Web API normal request timeout | `30,000 ms` | Per fetch | `apps/web/src/lib/error-codes.ts` | No |
| Web file download timeout | `120,000 ms` | Per download | `apps/web/src/lib/api.ts` | No |
| Web image upload stall timeout | `60,000 ms` (resets on progress) | Per PUT | `apps/web/src/lib/api.ts` | No |
| Foreground live polling interval | **`15,000 ms`** active (±20% jitter); slows to **`60,000 ms`** after **`60,000 ms`** without user input; backs off `×2` up to **`120,000 ms`** | Per open visible tab | `apps/web/src/lib/poller.ts` | No |
| Release banner poll | `30,000 ms` interval, `5,000 ms` timeout | Per open visible tab | `apps/web/src/lib/release-status.ts` | No |
| Scheduled job overdue threshold (`/health/jobs`) | `1 hour` without a recorded success | Per job | `apps/api/src/services/job-health.ts` | No |
| Cron schedule | Production and UAT: every `15 min` (`*/15 * * * *`). An idle run uses one database statement | Per environment | `apps/api/wrangler.jsonc` | Only via `wrangler.jsonc` |
| Scheduled cleanup transaction statement timeout | `5,000 ms` (OAuth cleanup) | Per tick | `apps/api/src/services/hosted-oauth-cleanup.ts` | No |
| Storage deletion claim lease | `2 minutes` (backoff `30 s × 2^attempts`, capped at `3,600 s`) | Per storage key | `apps/api/src/services/trash-purge.ts` | No |

---

## 5. Lifetimes, expiry and retention

| Item | Duration | Scope | Defined in | Configurable? |
| --- | --- | --- | --- | --- |
| Browser session cookie & DB row | `7 days` | Per session | `apps/api/src/adapters/session.ts` | No |
| Google OAuth state / link cookie | `10 minutes` (`600 s`) | Per sign-in attempt | `apps/api/src/http/routes/google-auth.ts` | No |
| Project invitation link | `7 days` | Per invitation | `apps/api/src/adapters/invitations.ts` | No |
| Staged image upload | `1 hour` | Per upload | `apps/api/src/adapters/images.ts` | No |
| Deleted card recovery (Trash) | **Exactly `24 hours`** (`restore_until = deleted_at + 24 h`, server clock) | Per trashed card | `apps/api/src/adapters/trash.ts`, `apps/api/src/services/trash-purge.ts` | No |
| Excel import preview | `30 minutes` from creation | Per import | `apps/api/src/adapters/imports.ts` | No |
| Committed import row cleanup delay | `30 minutes` after commit | Per import | `apps/api/src/adapters/imports.ts` | No |
| Idempotency receipt replay (session, PAT, hosted OAuth) | `7 days` | Per actor+scope+key (or credential+key) | `apps/api/src/adapters/idempotency.ts`, `apps/api/src/http/routes/cards.ts` | No |
| Expired receipts & sessions physical delete buffer | `1 day` past `expires_at` | Per row (batch ≤`5,000`) | `apps/api/src/services/record-retention.ts` | No |
| Settled outbox rows (`delivered` or `failed`) | `30 days` after `settled_at` | Per row (batch `1,000`, max `5,000`) | `apps/api/src/services/outbox-retention.ts` | No |
| Invitation email retry schedule | 7 backoff steps: `1, 5, 15, 60, 120, 240, 480 min` (~15 h total; 8 tries max) | Per outbox row | `apps/api/src/adapters/notifications.ts` | No |
| Comment mention outbox retries | `5` tries (exponential `2^n` s) | Per outbox row | `apps/api/src/adapters/notifications.ts` | No |
| Personal Access Token (PAT) lifetime | Default `30 days`, min `1`, max **`90 days`** | Per token | `packages/contracts/src/tokens.ts` | Yes, per token at creation |
| Hosted MCP browser binding cookie & pending request | `10 minutes` (`600 s`) | Per request | `apps/api/src/http/routes/hosted-oauth.ts`, `apps/api/src/adapters/embedded-migrations.ts` (`0027`) | No |
| Hosted MCP authorization code | `5 minutes` | Per code | `apps/api/src/adapters/embedded-migrations.ts` (`0027`), `docs/HOSTED_MCP_SPEC.md` | No |
| Hosted MCP access token | `15 minutes` (`900 s`) | Per token | `apps/api/src/adapters/hosted-oauth.ts`, `packages/contracts/src/hosted-mcp.ts` | No |
| Hosted MCP refresh token (idle) | `7 days` | Per token | `apps/api/src/adapters/hosted-oauth.ts`, `packages/contracts/src/hosted-mcp.ts` | No |
| Hosted MCP connection absolute lifetime | `30 days` | Per connection | `apps/api/src/adapters/embedded-migrations.ts` (`0027`), `packages/contracts/src/hosted-mcp.ts` | No |
| Hosted OAuth revoked/expired identity cleanup | `7 days` after expiry/revocation/last use | Per connection (batch `25`, max `100`) | `apps/api/src/services/hosted-oauth-cleanup.ts` | No |
| GitHub delivery receipts, disconnected connections & unlinked PRs | `30 days` | Per row (batch `1,000`, max `5,000`; `100` connections) | `apps/api/src/adapters/github.ts` | No |
| Recent due-date alerts cleared on reopen from Done | `2 days` lookback | Per card | `apps/api/src/services/card-notifications.ts` | No |
| Due-date reminder send hour | `08:00` (`DUE_REMINDER_HOUR = 8`) | Per workspace timezone (day before and day of) | `apps/api/src/services/card-notifications.ts` | No |
| CORS preflight cache (`maxAge`) | `86,400 s` (24 h) ordinary; `600 s` (10 min) hosted MCP | Per origin | `apps/api/src/http/app.ts`, `hosted-mcp.ts` | No |

---

## 6. Page caps and display caps

| Resource | Default | Maximum | Defined in |
| --- | --- | --- | --- |
| General paginated lists (projects, cards, comments, activity, notifications, trash, invitations, my tasks) | `50` | `100` | `packages/contracts/src/common.ts`, `cards.ts`, `discussion.ts`, `invitations.ts`, `apps/api/src/http/routes/trash.ts` |
| Board snapshot columns | — | `12` | `packages/contracts/src/boards.ts` |
| Board snapshot cards per column | `10` | `15` (so max `180` cards per snapshot) | `packages/contracts/src/boards.ts` |
| Board cards endpoint (`GET /boards/:id/cards`) | `50` | `100` | `packages/contracts/src/cards.ts` |
| Calendar view initial fetch | `5` pages × `100` = `500` cards/board (undated: `1` page × `50`) | Expandable by user ("load more") | `apps/web/src/components/board/calendar-view.tsx` |
| Import preview rows (`GET /imports/:id`) | `50` | `100` (API contract; internal adapter allows `200` on initial POST response) | `packages/contracts/src/imports.ts`, `apps/api/src/adapters/imports.ts` |
| Board access grants list (`GET /boards/:id/access`) | `100` | `100` | `apps/api/src/http/routes/board-grants.ts` |
| Project overview assignees / recent activity | — | `50` assignees, `10` activity items | `packages/contracts/src/projects.ts` |
| Card pull requests list (`GET /cards/:id/pull-requests`) | — | `50` | `packages/contracts/src/github.ts` |
| PAT list (`GET /tokens`) | — | `100` | `apps/api/src/adapters/tokens.ts` |
| Hosted MCP connections list (`GET /mcp/connections`) | — | `100` | `apps/api/src/adapters/hosted-oauth.ts` |
| Hosted MCP consent project list | — | `100` per page | `apps/api/src/adapters/hosted-oauth.ts` |
| MCP client board/column discovery | — | `100` | `packages/mcp/src/client.ts` |
| Due-date reminders created per scheduled run | `200` | `500` | `apps/api/src/services/card-notifications.ts` |
| Outbox rows leased per scheduled run | `10` | `50` | `apps/api/src/adapters/notifications.ts` |
| Trash purge / pending storage deletions / import cleanup per run | `50` / `50` / `25` | `100` | `apps/api/src/services/trash-purge.ts`, `import-retention.ts` |
| Search palette (`Cmd+K`) scope | `5` projects/step, `6` cards shown/project | Key scan budget `8` board pages | `apps/web/src/lib/search-palette.ts` |
| Sidebar direct project links | — | `6` open projects (+ archived current project) | `apps/web/src/lib/project-switcher.ts` |
| Sidebar board list (before expanding) | `12` (`BOARD_LIST_CAP`) | All shown when expanded (rail currently passes `expanded=true`) | `apps/web/src/lib/sidebar-items.ts`, `apps/web/src/components/shell/rail.tsx` |
| Cursor string length | — | `4,096` chars (`16,384` in MCP client schema) | `packages/contracts/src/cards.ts`, `packages/mcp/src/schemas.ts` |
| Project members directory (`GET /projects/:id/members`) | Unbounded array (`?limit=100` from UI is ignored) | Up to `600` active members + `1` Owner (`601` rows at default quota) | `apps/api/src/adapters/projects.ts`, `apps/api/src/services/limits.ts` |

## 7. Stage 2 limits

| Limit | Value |
|---|---|
| Request form submissions | 5 per person per hour, 60 per form per hour |
| Request details | 4,000 characters |
| Requests a sender can see | their 50 most recent active ones |
| Daily summary attempts | production 250, UAT 10 per UTC day (`DAILY_SUMMARY_CAP`; the mail plan allows 300 a day in total) |
| Summaries per scheduled run | 15 |
| Approver list | first 500 names; search narrows it |
