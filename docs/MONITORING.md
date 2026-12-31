# Flowboard Production & UAT Monitoring Guide

This document describes the health endpoints, the alert thresholds we intend to use, and the checklist before production cutover, for Flowboard on Cloudflare Workers and PostgreSQL.

> **Scope & Safety Constraint**: This document contains guidance, contracts, and checklists only. No third-party or Cloudflare monitoring resources are created by automated agents. Items marked **Planned** are not implemented in the code and have no data source yet.

---

## 1. Health & Probing Endpoints

The Pages host forwards the exact `/health/live` and `/health/ready` paths to its API Worker through the private service binding. Public requests carry no cookies or bearer credentials to these endpoints.

| Environment | Public HTTPS host |
| :--- | :--- |
| Production | `https://flowboard-app.pages.dev` |
| UAT | `https://flowboard-app-uat.pages.dev` |

| Endpoint | Auth Required | Purpose | Response |
| :--- | :--- | :--- | :--- |
| `GET /health/live` | **None** (Public) | Process liveness. Verifies the Cloudflare Worker runtime is responding. | `{"data":{"status":"ok"}}` (200) |
| `GET /health/ready` | **None** (Public) | Deep dependency readiness. Executes a live `SELECT 1` through Hyperdrive to PostgreSQL. | `{"data":{"status":"ready"}}` (200) or `503 DATABASE_UNAVAILABLE` |
| `GET /api/v1/system/status` | **Admin secret** (`x-dev-secret` header) | Diagnostic state: applied migrations, schema version, outbox queue lag. | `{"data":{...}}` (200), `403 FORBIDDEN` |

### Probe settings

- **Target**: `GET /health/ready` on the Pages host above.
- **Interval**: production every **5 minutes**; UAT every **15 minutes**. Each probe runs one `SELECT 1` through Hyperdrive and holds a database connection while it runs, so a one-minute public probe would add about 1,440 queries a day for no extra signal. A one-minute interval can be used for a short incident window only.
- **Secrets**: none for the public probe. Keep `/api/v1/system/status` out of third-party uptime tools, because they store the request headers.

### Admin secret naming

`/api/v1/system/status` is protected by a secret stored in the Worker as `DEV_LOGIN_SECRET`. The name is historical: it is an admin secret for the status route in production, not a development-only value. Rules until Backend renames it:
- Set a high-entropy value on each environment. Do not reuse the development value.
- Never paste it into chat, a ticket, or a probe configuration.
- The route fails closed (403) when the secret is missing.

---

> **Right after a release:** `/health/jobs` says "late" until the first scheduled job has run, at most 15 minutes. Run the uptime check by hand after that.

### How fast is it?

- **p50, p95 and p99** (the time that 50, 95 or 99 of every 100 requests stay under): Cloudflare dashboard, Workers & Pages, the API Worker, **Metrics**, "Wall time". No code or extra logging is needed.
- **Which request was slow**: the Worker writes one `request_slow` line for any request over 1 second (10 seconds for pictures and Excel files), with the route, status, time and reference number. Search the Worker's logs for `request_slow`. Fast requests write nothing, and no line holds a name, a search text or an id.

---

## 2. Alert Thresholds

Both environments run the same schedule.

### 2a. Cron-based checks

| Environment | Cron (from `wrangler.jsonc`) | Warning | Critical |
| :--- | :--- | :--- | :--- |
| Production | `*/15 * * * *` | No successful run for 30 minutes (two missed intervals) | No successful run for 45 minutes (three missed intervals) |
| UAT | `*/15 * * * *` | No successful run for 30 minutes (two missed intervals) | No successful run for 45 minutes (three missed intervals) |

Cron health is read from Cloudflare's Cron Trigger metrics. This is a manual check today, not an alert (see 2c).

### 2b. Availability and errors (**Planned**)

| Metric | Target / SLO | Warning | Critical |
| :--- | :--- | :--- | :--- |
| Availability (HTTP 2xx/3xx) | >= 99.9% | < 99.5% over a 30-minute window | < 99.0% over a 60-minute window, and at least 3 failed probes in that window |
| 5xx server errors | < 0.1% of requests | > 1.0% over 15 minutes | > 5.0% over 15 minutes |
| API latency (P95) | < 300 ms | > 500 ms over 30 minutes | > 1,500 ms over 15 minutes |
| Database pool exhaustion | 0 timeouts | > 1 timeout in 15 minutes | Consecutive `503 DATABASE_UNAVAILABLE` on `/health/ready` |

The critical availability window is 60 minutes because a single probe is 1 of 12 samples per hour at production cadence. One failed probe must not page anyone.

### 2c. Implementation status

| Item | Status |
| :--- | :--- |
| `/health/live`, `/health/ready` responses | Implemented (`apps/api/src/http/app.ts`) |
| Cron jobs `purgeExpiredTrash`, `processOutboxLease` | Implemented (`apps/api/src/runtime/worker.ts`) |
| Availability, 5xx rate, P95 latency, pool exhaustion metrics | **Planned.** No metrics source in the code; no dashboard or alert exists. |
| Cloudflare notification rules (Worker exception, 5xx anomaly) | **Planned.** Not configured. |
| External uptime probe | **In the code** (`.github/workflows/uptime.yml`), every 30 minutes. Starts once it is on `main`. GitHub emails whoever last edited the schedule. |
| Failed requests | **Implemented.** Every 5xx writes one `request_failed` log line with the reference number people see (`apps/api/src/http/middleware/failure-log.ts`). Kept by Cloudflare Workers Logs. |

---

## 3. Scheduled Cron Tasks

Background jobs (`apps/api/wrangler.jsonc` triggers: production and UAT `*/15 * * * *`):
1. **Trash Purge** (`purgeExpiredTrash`): permanently removes soft-deleted cards and boards past the 24-hour restore window.
2. **Outbox Lease** (`processOutboxLease`): dispatches notifications and claims expired event leases.

### Failure modes
- If cron stops, soft-deleted items accumulate past 24 hours, and notifications stall.
- Inspect runs in the Cloudflare dashboard under **Workers & Pages > flowboard-api (or flowboard-api-uat) > Settings > Triggers > Cron Triggers**. Labels can change; search for "Cron".
- Local check: trigger the scheduled event on the local dev Worker:
  ```bash
  curl -k "https://127.0.0.1:8787/cdn-cgi/local/scheduled"
  ```

---

## 4. Pre-Release Operational Checklist

Before cutting over production traffic, verify the following. Items are unchecked until someone has done them.

- [ ] **External health probe configured** (**Planned**): probe `GET https://flowboard-app.pages.dev/health/ready` every 5 minutes; probe UAT at `https://flowboard-app-uat.pages.dev/health/ready` every 15 minutes.
- [ ] **Cloudflare notification rules active** (**Planned**):
  - Worker exception alert enabled in the Cloudflare dashboard.
  - HTTP 5xx rate alert configured.
- [ ] **Neon connection monitoring**:
  - Neon console compute metrics checked for the active connection ceiling.
  - Hyperdrive query latency observed during the initial load.
- [ ] **Rollback anchors verified**:
  - Pre-cutover Worker version ID and Pages deployment ID recorded in `docs/RELEASE_BETA.md`.
  - Neon backup branch point confirmed active.

---

## 5. Looking up a reference number

1. Ask the person for the reference shown with the error.
2. In Cloudflare, open **Workers & Pages > flowboard-api > Observability** and search for that reference.
3. The line says the status, the kind of page (`route`, without ids), the kind of error and the place in the code. It never holds messages, addresses, names or tokens, so ask the person what they were doing.

Logs are kept for a limited time that depends on the Cloudflare plan. Check the current limit there.

## 6. The site-down check

- It asks `/signin` (website) and `/health/ready` (API and database) three times before it fails.
- GitHub sends the email only if **Settings > Notifications > Actions** is on for that account.
- GitHub can delay scheduled runs, and it pauses them after 60 days without activity in a public repository. For faster alerts, add a free external monitor on `https://flowboard-app.pages.dev/health/ready`.
- Each run counts as one minute. That is free for a public repository. If the repository becomes private it would use about 1,440 of the monthly minutes, so change it to every few hours or use an external monitor instead.

## Live updates · CLA-35

Release the API class and binding with `LIVE_UPDATES="off"` in UAT and production first. Keep the same class declaration and binding on subsequent deploys. The [SQLite class declaration](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) creates a namespace per environment. [Cloudflare rollback limits](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) prevent going back across that first release. To revert behavior set the flag to `"off"` and redeploy with the class still exported. Open tabs disconnect after their next check, within a minute. The hub stops receiving writes as soon as the flag is off.

Once the browser client is ready, set `LIVE_UPDATES="on"` in UAT alone. Confirm the exact APP_ORIGIN and the [Pages API service binding](https://developers.cloudflare.com/pages/functions/bindings/). From two accounts, move a test card and check that a permitted teammate refreshes in about a second. Revoke their grant and verify close 4001, prompt permission refresh and loss of the board. Block the upgrade and check active polling at 15 seconds and idle polling at 60 seconds. Repeat those checks before enabling production separately. Keep the default deferred code update policy. The class is created only by `wrangler deploy`, not by `wrangler versions upload`.

Monitor API requests and Hyperdrive statements separately (100,000 per day each). Compare /changes frequency, upgrade failures, reconnects, and the fixed delivery failure warning. Keep cookies, tab IDs, request URLs and viewer details out of logs. Watch hub requests (100,000/day), duration (13,000 GB-s/day), and CPU while broadcasting. One always-awake object uses about 11,000 GB-s/day. Check on UAT whether automatic ping replies count as requests; Cloudflare does not say. Count other objects and environments sharing the allowance. [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) and [automatic ping replies](https://developers.cloudflare.com/durable-objects/api/state/) let quiet connections sleep. If usage or failures rise, switch off the affected environment. A missed hint is repaired on the next change check.
