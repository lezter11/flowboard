# Flowboard design & system overview

A concise map of how Flowboard works today and the interface rules the app uses. For design rationale, alternatives, and historical decisions, read the root [ARCHITECTURE.md](../../ARCHITECTURE.md) and [DESIGN.md](../../DESIGN.md) instead of expecting a copy here.

---

## 1. System parts

Flowboard is a **modular monolith**: one Hono API running on Cloudflare Workers in hosted environments (and runnable on Node locally), backed by PostgreSQL (through Hyperdrive in Workers) and private R2 object storage for images. The frontend is a statically exported Next.js 15 app served by Cloudflare Pages with same-origin `/api/*` and `/.well-known/*` proxy routes (`apps/api/src/http/app.ts`, `apps/api/src/runtime/worker.ts`, `apps/api/src/runtime/node.ts`, `apps/web/next.config.ts`, `apps/api/wrangler.jsonc`).

```mermaid
flowchart LR
  Browser["Browser (Next.js 15 static export)"] --> Pages["Cloudflare Pages + proxy"]
  ClaudeHosted["Claude (Hosted connector)"] --> Pages
  GitHub["GitHub webhooks"] --> Pages
  ClaudeLocal["Local MCP (stdio)"] --> Pages
  Pages --> API["Hono API (Worker / Node)"]
  API --> PG[("PostgreSQL (Hyperdrive / pg)")]
  API --> R2[("Private R2 (IMAGES)")]
  API --> Img["Cloudflare Images verifier / Sharp"]
  API --> Brevo["Brevo email API"]
  Cron["Cron trigger (5m prod / 15m UAT)"] --> API
```

| Workspace | Responsibility | Entry point |
| --- | --- | --- |
| `apps/web` | React 19 / Next.js 15 UI, TanStack Query state, foreground polling, in-memory drafts | `apps/web/src/app/layout.tsx` |
| `apps/api` | Hono HTTP routes, auth, RBAC, PostgreSQL adapters, background jobs | `apps/api/src/http/app.ts` |
| `packages/contracts` | Shared Zod schemas, error catalogue, templates, OpenAPI metadata | `packages/contracts/src/index.ts` |
| `packages/mcp` | Shared 5-tool MCP server factory, operations client, and local stdio CLI | `packages/mcp/src/server.ts`, `packages/mcp/src/index.ts` |

---

## 2. Data model

Every board-scoped resource carries tenant ancestry (`workspace_id`, `project_id`, and where applicable `board_id`). Tables referenced in `apps/api/src/adapters/` and `apps/api/src/services/` are summarized below (migrations `0001`–`0039`, excluding reserved `0028`, are defined in `apps/api/src/adapters/embedded-migrations.ts`; `0038` and `0039` were also read directly under `database/migrations/`).

> [!IMPORTANT]
> **Pending migrations (`0038` and `0039`):** Neither migration is yet applied to UAT or production.
> - **`0038_account_suspension.sql`** adds nullable `users.suspended_at TIMESTAMPTZ` so suspended accounts stay reserved without anonymizing their profile or Google identity. API code checks `(to_jsonb(users)->>'suspended_at') IS NULL` so it tolerates the column being absent until `0038` is applied.
> - **`0039_card_search.sql`** ensures `pg_trgm` is installed (in `extensions` schema if present, otherwise `public`) and adds partial GIN trigram indexes `idx_cards_active_title_trgm` on `cards(title)` and `idx_cards_active_description_trgm` on `cards(description)` `WHERE state = 'active' AND duplicate_of_card_id IS NULL` with `SET LOCAL lock_timeout = '5s'`. Because `runMigrations` wraps each migration in a transaction, these ordinary index builds block writes to `cards` until commit (schedule during low traffic).

```mermaid
erDiagram
  users ||--o{ workspaces : owns
  users ||--o{ sessions : has
  users ||--o{ pinned_boards : pins
  users ||--o{ user_guides : records
  workspaces ||--o{ projects : contains
  projects ||--o{ project_memberships : grants
  projects ||--o{ project_invitations : invites
  projects ||--o{ project_links : links
  projects ||--o{ boards : contains
  boards ||--o{ board_grants : grants
  boards ||--o{ columns : has
  columns ||--o{ cards : holds
  cards ||--o{ card_assignees : assigns
  cards ||--o{ comments : has
  cards ||--o{ card_images : attaches
  cards ||--o{ card_image_uploads : stages
  boards ||--o{ card_imports : imports
  projects ||--o{ project_github_connections : connects
  cards ||--o{ card_pull_requests : links
```

Additional operational tables referenced by API adapters/jobs: `activity_log`, `notifications`, `outbox`, `idempotency_receipts`, `rate_limit_windows`, `pending_storage_deletions`, `card_import_rows`, `card_import_duplicates`, `github_pull_requests`, `github_webhook_deliveries`, `personal_access_tokens`, `mcp_oauth_clients`, `mcp_oauth_authorization_requests`, `mcp_oauth_connections`, `mcp_oauth_authorization_codes`, `mcp_oauth_access_tokens`, `mcp_oauth_refresh_tokens`, `job_runs`, and `schema_migrations`.

---

## 3. Permissions model

Every request derives the caller's identity on the server from either a session cookie, a Personal Access Token (`flw_pat_...`), a hosted OAuth MCP token (`flw_mcp_access_...`), a GitHub HMAC signature (webhooks only), or the operator secret (`system/*`). Authorization checks always run inside transactions with row locks (`apps/api/src/adapters/rbac.ts`, `apps/api/src/adapters/board-grants-foundation.ts`):

- **Lock order for writes:** quota advisory lock (when applicable) → workspace `FOR SHARE` → project membership `FOR SHARE` → board grant `FOR SHARE` → project `FOR SHARE` → board `FOR UPDATE` → card/child rows (`apps/api/src/adapters/quotas.ts`, `apps/api/src/adapters/rbac.ts`).
- **Outsiders and grantless members:** receive `404 NOT_FOUND` on boards/cards/images/comments so hidden resource names and existence are never disclosed (`apps/api/src/adapters/board-grants-foundation.ts`).
- **Non-Owner board access:** requires active `project_memberships` **and** a matching `board_grants` row. Only the Owner administers board grants; Managers automatically receive a grant only for boards they create (`apps/api/src/adapters/board-grants-foundation.ts`).
- **Account suspension & sign-up:** anyone with a verified Google account can sign up (no allowlist). Once `users.suspended_at` is set (`scripts/remove-account.mjs --suspend`), session lookup/creation, Google sign-in/linking, profile/name updates, PAT creation/verification, and hosted OAuth access-token verification all reject the account (`apps/api/src/adapters/session.ts`, `google-identity.ts`, `tokens.ts`, `hosted-oauth.ts`).
- **Machine credentials:** PATs require a `projectId` at creation (1–90 day max lifetime; legacy `project_id = NULL` rows remain honored) and are restricted by `PERSONAL_ACCESS_TOKEN_ROUTES` (`apps/api/src/http/middleware/token-policy.ts`). Hosted OAuth tokens are restricted to `POST /api/v1/mcp` and use an internal `WeakMap`-bound dispatch context (`apps/api/src/http/routes/hosted-mcp.ts`); `cards:create` is stripped on consent unless explicitly approved (`allowCreate: true`) and permitted by role. Both intersect token scopes, project restriction, and live human grants on every call.

---

## 4. Main flows

### 4.1 Card edit or move (optimistic UI + idempotent write)

```mermaid
sequenceDiagram
  actor User
  participant Web as Web UI
  participant API as Hono API
  participant DB as PostgreSQL
  User->>Web: Save / Move card
  Web->>API: Request + Idempotency-Key + expectedVersion
  API->>DB: Lock grant, project, board & card
  API->>DB: Check replay receipt
  API->>DB: Update row, bump versions, write activity & receipt
  DB-->>API: Commit
  API-->>Web: Canonical result (or 409 stale / 200 replay)
  Web-->>User: Update UI & refetch canonical state
```

### 4.2 Hosted Claude OAuth connection

```mermaid
sequenceDiagram
  actor User
  participant Claude as Claude
  participant API as Hono API (/api/v1/mcp*)
  participant Web as /connect page
  participant DB as PostgreSQL
  Claude->>API: GET /mcp/oauth/authorize (PKCE S256)
  API->>DB: Store 10-min pending request
  API-->>User: Redirect to /connect?request=...
  User->>Web: Sign in with Google, pick 1 project, optionally allow card creation, Allow
  Web->>API: POST /authorization-requests/:id/decision (CSRF, allowCreate)
  API->>DB: Create connection & one-use code
  API-->>Claude: Redirect with code
  Claude->>API: POST /mcp/oauth/token (verifier)
  API-->>Claude: 15-min access + optional 7d/30d refresh token
  Claude->>API: POST /mcp (tool call)
  API->>DB: Verify token & live grants, run 5-tool handler
```

### 4.3 GitHub webhook

`POST /api/v1/webhooks/github/:connectionId` applies a 1 MiB body limit and `FB_RL_WEBHOOKS` soft limit before touching PostgreSQL, verifies `X-Hub-Signature-256` over raw bytes in constant time, applies the `github-webhook` rate limit per connection, locks project → connection → boards → cards, writes card links, `activity_log` rows, `system` alerts (on `merged`/`closed`), and the replay receipt in one transaction (`apps/api/src/http/routes/github.ts`, `apps/api/src/adapters/github.ts`).

### 4.4 Private image upload

`POST /cards/:id/image-uploads` (stage metadata + SHA-256, 1 h expiry) → `PUT /image-uploads/:id/content` (single-isolate admission slot, container/entropy/pixel verification outside DB lock, write to private R2) → `POST /image-uploads/:id/finalize` (re-verify, insert `card_images` row, bump board version, record activity). Every `GET /images/:id/content` and `/thumbnail` re-checks board access (`apps/api/src/http/routes/images.ts`, `apps/api/src/adapters/images.ts`).

### 4.5 Account suspension & removal (`scripts/remove-account.mjs`)

Preview (`accountSummary`) reads counts, owned projects (including archived), and active GitHub connections created or last set up by the account. On `--apply`, the transaction acquires `fb:quota:user:<id>` advisory locks and `users FOR UPDATE` row locks in sorted user ID order (when transferring ownership to a successor), then locks workspaces, owned projects, and affected active GitHub connections `FOR UPDATE`, re-checks the preview snapshot and successor eligibility (active, manages every listed project, fits `3` active / `20` total non-sample projects across both accounts), transfers workspaces, disconnects those GitHub connections, deletes sessions/PATs/hosted OAuth records, sets memberships to `removed` (clearing board grants via trigger), removes card assignments, and either suspends (`suspended_at`, fails queued invitation emails, revokes pending invitations) or permanently anonymizes the user and scrubs notifications, imports, guides, and receipts (`scripts/lib/account-removal.mjs`). Retries up to 2 times on PostgreSQL deadlock `40P01`.

---

## 5. Background jobs

The Cloudflare Worker `scheduled` handler (`apps/api/src/runtime/worker.ts`) runs **11 isolated jobs** on every tick (`*/5 * * * *` in production, `*/15 * * * *` in UAT per `apps/api/wrangler.jsonc`). One failing job does not block the others; results are recorded in `job_runs` and exposed only as `ok`/`late`/`unknown` at `GET /health/jobs` (`apps/api/src/services/job-health.ts`).

| Job name | What it does | Source |
| --- | --- | --- |
| `trash-purge` | Claims cards where `restore_until <= now`, scrubs titles/descriptions/comments/notifications/activity/import copies, queues image keys for deletion, records `card_purged`. | `apps/api/src/services/trash-purge.ts` |
| `import-retention` | Expires overdue previews and redacts row content from terminal/cleaned imports. | `apps/api/src/services/import-retention.ts` |
| `orphan-uploads` | Cleans expired/cancelled/failed staged uploads and queues their storage keys for deletion. | `apps/api/src/adapters/images.ts` |
| `pending-storage` | Leases keys from `pending_storage_deletions` (2 min lease) and deletes objects from R2 with exponential backoff. | `apps/api/src/services/trash-purge.ts` |
| `outbox` | Sends `invitation.created` emails via Brevo (if configured) and creates `mention` notifications from `comment.created` rows with per-job savepoints and retry backoff. | `apps/api/src/adapters/notifications.ts` |
| `due-reminders` | Creates in-app `due` alerts at 08:00 (workspace timezone) for open cards due today or tomorrow, and marks yesterday's "due tomorrow" alert read. | `apps/api/src/services/card-notifications.ts` |
| `outbox-retention` | Deletes settled (`delivered`/`failed`) outbox rows older than 30 days. | `apps/api/src/services/outbox-retention.ts` |
| `hosted-oauth-retention` | Deletes expired/revoked OAuth connections (after 7 days), orphan requests, and expired clients, and redacts decided/expired request metadata. | `apps/api/src/services/hosted-oauth-cleanup.ts` |
| `github-retention` | Deletes delivery receipts, disconnected connections, and unlinked PRs older than 30 days (no-op before migration `0033`). | `apps/api/src/adapters/github.ts` |
| `rate-windows` | Deletes ended windows from `rate_limit_windows`. | `apps/api/src/adapters/rate-limit-postgres.ts` |
| `expired-records` | Deletes `idempotency_receipts` and `sessions` more than 1 day past expiry. | `apps/api/src/services/record-retention.ts` |

In addition, invitation emails attempt an immediate fail-soft send via Worker `waitUntil` right after commit (`apps/api/src/adapters/invitation-delivery.ts`), with the `outbox` cron job as the durable retry path.

---

## 6. Interface design rules

This summarizes what is actively loaded in `apps/web/src/styles/` and `apps/web/src/app/layout.tsx`. For design rationale, palette exploration, and review notes, see the root [DESIGN.md](../../DESIGN.md).

### 6.1 Colours & themes

Defined in `apps/web/src/styles/proto/styles.css`. Both themes are supported via `data-theme="light" | "dark"`; the app defaults to **light** and `/signin` defaults to **dark**, while a saved user preference in `localStorage` always wins (`apps/web/src/lib/theme.ts`).

| Role | Light | Dark |
| --- | --- | --- |
| Brand pastels | Thistle `#cdb4db`, Petal `#ffc8dd`, Baby Pink `#ffafcc`, Icy Blue `#bde0fe`, Sky Blue `#a2d2ff`, Pastel Green `#b8f2c8` | Same palette tokens |
| Canvas / Rail / Surface | `#f8f5fa` / `#f1ebf5` / `#ffffff` | `#201c24` / `#28222e` / `#302a36` |
| Ink / Muted | `#2d2532` / `#594a63` | `#f6f0f8` / `#c7b8d0` |
| Accent / Focus | `#684b7c` (white ink) | `#e4c9f0` (`#302638` ink) |
| Line / Strong line | `#e3d9e9` / `#cdbbd7` | `#4b4052` / `#62536d` |
| Danger / Warn | `#a33a2b` / `#9a5b12` | `#e69a8b` / `#e0b274` |
| Column tints (default set) | Backlog `#eee5f3`, Progress `#dceefa`, Testing `#edf0f3`, Completed `#eaf6ed`, Blocked `#f8e4e1` | Backlog `#352b3b`, Progress `#253845`, Testing `#30353d`, Completed `#223b2c`, Blocked `#452b2a` |

### 6.2 Typography

- Primary typeface: **IBM Plex Sans** (weights 400, 500, 600, 700), bundled locally via `@fontsource/ibm-plex-sans` (`apps/web/src/app/layout.tsx`) and applied via `--font-sans` in `apps/web/src/styles/overrides.css`.
- Base size: `14px` / `1.5` line height (`apps/web/src/styles/proto/styles.css`). Monospace stack: `--font-mono`.
- **Code vs older docs:** `apps/web/src/styles/proto/styles.css` still lists Inter first from the original prototype; `overrides.css` overrides `--font-sans` to IBM Plex Sans across the whole app.

### 6.3 Layout & frosted glass

- App shell: sticky desktop rail (`--rail-width: 248px`, collapsible to icon-only) + flexible workspace (`apps/web/src/styles/proto/styles.css`, `apps/web/src/components/shell/rail.tsx`).
- Breakpoint: `NARROW = (max-width: 767px)` switches the calendar to a day-by-day list and moves the Board/List/Calendar switch into the View menu (`apps/web/src/lib/use-media.ts`).
- Radii: `--radius-sm: 8px`, `--radius-md: 12px`, `--radius-lg: 16px`, `--radius-xl: 22px`.
- **Frosted glass (`.glass`):** `86%` fill + `blur(14px) saturate(1.4)` used **only** on floating surfaces (top bar, menus, popovers, toasts, and phone sidebar). Never on cards, columns, the card drawer, forms, or desktop sidebar; menus inside dialogs/drawers stay solid (`apps/web/src/styles/floating.css`).

### 6.4 Motion

- CSS transitions/animations run only under `@media (prefers-reduced-motion: no-preference)`: quick button/hover feedback (`120–160ms`), dialog fade/rise (`160–200ms`), popover fade/slide (`130ms`), and menu highlight glide (`150ms`) (`apps/web/src/styles/motion.css`, `apps/web/src/styles/floating.css`).
- Sidebar active-row pill uses `motion/react` spring transition (`stiffness: 520, damping: 42, mass: 0.7`) (`apps/web/src/components/shell/rail.tsx`).

### 6.5 Accessibility

- Skip-to-content link, `aria-live="polite"` status regions for mode changes/polling/release banner, visible `:focus-visible` outlines, and keyboard-accessible arrow/Home/End/Escape handling across menus, dialogs, sidebar, and search palette (`apps/web/src/styles/proto/styles.css`, `apps/web/src/components/shell/app-shell.tsx`, `rail.tsx`, `search-palette.tsx`).
- Move menu provides click/tap and keyboard alternatives to dragging (`apps/web/src/components/board/card-detail-drawer.tsx`).
- One-letter shortcuts (`N`, `/`) never fire while typing or inside dialogs/menus and can be disabled in **Settings → Appearance** (WCAG 2.1.4) (`apps/web/src/lib/shortcut-rules.ts`, `apps/web/src/components/settings/shortcut-preference.tsx`).
- Coarse-pointer touch targets expand to `44px` (`apps/web/src/styles/floating.css`).
- `.glass` falls back to solid fill under `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, or `forced-colors: active` (`apps/web/src/styles/floating.css`).
