# Flowboard product documentation

Plain-English reference for what exists in this repository today, grounded in `apps/web/src`, `apps/api/src`, `packages/contracts`, `packages/mcp`, and current root/docs specifications.

Where code and an older planning doc disagree, these pages follow the **code** and call out the difference. Where a detail could not be read directly (for example, individual files under `database/migrations/` other than `0038` and `0039` when no directory listing was run), it is marked **not verified**.

> [!NOTE]
> This documentation describes **behaviour in the source code**. Migrations **`0038_account_suspension.sql`** and **`0039_card_search.sql`** are present in the repository but are **not yet applied to UAT or production**. Deployment status, independent review approval, and live UAT/production checks are tracked separately in [PROGRESS.md](../../PROGRESS.md) and [docs/FEATURE_CHECKLIST.md](../FEATURE_CHECKLIST.md).

## Contents

| Document | What it covers |
| --- | --- |
| [FEATURES.md](FEATURES.md) | Every user-facing feature, who can use it (role), where to find it, and how it behaves—including GitHub pull request links, both Claude/MCP connections, and their exact tools. |
| [LIMITS.md](LIMITS.md) | Every quota, rate limit, size cap, timeout, lifetime, retention window, and page cap, with its value, scope, source file, and whether a setting can change it. |
| [DESIGN.md](DESIGN.md) | How the system works (components, data model, permissions, main flows, background jobs) with small Mermaid diagrams, plus the interface design rules (colours, type, layout, motion, accessibility). |

## Related canonical documents

| Document | Role |
| --- | --- |
| [Root README.md](../../README.md) | Repo overview and current release pointers |
| [ARCHITECTURE.md](../../ARCHITECTURE.md) | Architecture decisions, rationale, and portability notes |
| [DESIGN.md](../../DESIGN.md) | Design direction, palette history, and review notes |
| [docs/FEATURE_SPEC.md](../FEATURE_SPEC.md) | Product specification and historical/confirmed requirements |
| [docs/API.md](../API.md) | HTTP API contract and error catalogue notes |
| [docs/IMPORT_SPEC.md](../IMPORT_SPEC.md) | Excel import workbook contract |
| [docs/GITHUB_INTEGRATION.md](../GITHUB_INTEGRATION.md) | GitHub webhook setup and operator notes |
| [docs/RATE_LIMITING.md](../RATE_LIMITING.md) | Rate-limit defaults and pre-rollout checks |
| [docs/PROD_BACKUP_AND_ROLLBACK.md](../PROD_BACKUP_AND_ROLLBACK.md) | Production backup, rollback, and account suspension/removal runbook |
| [docs/HOSTED_MCP_SPEC.md](../HOSTED_MCP_SPEC.md) | Hosted Claude connector OAuth contract |
| [docs/HOSTED_MCP_QUICKSTART.md](../HOSTED_MCP_QUICKSTART.md) | UAT setup guide for connecting Claude |
| [docs/HOSTED_MCP_PRODUCTION.md](../HOSTED_MCP_PRODUCTION.md) | Production setup guide for connecting Claude |
| [packages/mcp/README.md](../../packages/mcp/README.md) | Local stdio MCP setup guide |
| [docs/openapi.json](../openapi.json) | Generated OpenAPI 3.1 contract from `packages/contracts/src/openapi/index.ts` |

## Snapshot notes (2026-12-28)

- Source files inspected directly: `apps/api/src/**` (including `adapters/embedded-migrations.ts`, `adapters/google-identity.ts`, `adapters/hosted-oauth.ts`, `adapters/rbac.ts`, `adapters/session.ts`, `adapters/tokens.ts`, `http/middleware/rate-limit.ts`, `http/routes/hosted-mcp.ts`, `http/routes/hosted-oauth.ts`, `services/limits.ts`, `services/rate-limit.ts`), `apps/web/src/**` (including `app/connect/page.tsx`, `app/people/page.tsx`, `components/ui/invite-dialog.tsx`, `lib/api.ts`, `lib/group-actions.ts`, `lib/invitation-state.ts`, `lib/poller.ts`, `components/polling.tsx`), `apps/web/public/_headers`, `apps/web/next.config.ts`, `apps/api/wrangler.jsonc`, `packages/contracts/src/**` (including `hosted-mcp.ts`, `tokens.ts`), `packages/mcp/src/**`, `scripts/remove-account.mjs`, `scripts/lib/account-removal.mjs`, `database/migrations/0038_account_suspension.sql`, `database/migrations/0039_card_search.sql`, `docs/RATE_LIMITING.md`, and `docs/PROD_BACKUP_AND_ROLLBACK.md`.
- `database/migrations/` was **not** directory-listed (no shell commands run). Migrations `0001`–`0039` (with `0028` reserved/omitted) were read via `apps/api/src/adapters/embedded-migrations.ts`, and `0038` and `0039` were also read directly as SQL files.
- **Migrations `0038` and `0039` are not yet applied to UAT or production.**
- Anyone with a Google account (with a verified email) can still sign up; there is no domain or invite-only allowlist.
- Some UI flows that were only partially read (for example internal drag-drop math inside `apps/web/src/components/board/board-view.tsx`) are explicitly marked **not verified**.
