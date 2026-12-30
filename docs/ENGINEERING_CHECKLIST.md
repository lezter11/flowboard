# Engineering checklist: 50 concerns

CLA-35 · Live hints use the same PostgreSQL permissions as change checks (01), a single private hub (21), connection caps (47) and an off switch (49). Local code and tests are tracked separately from UAT, production and browser acceptance. See [delivery decision](decisions/CLA-35.md) and [operations](MONITORING.md).

CLA-19 · Project selection changes cover transaction ordering, restricted runtime grants, credential cleanup and hidden board IDs. PostgreSQL races, upgrade and browser scenarios await execution and independent review. [Rollout and rollback](HOSTED_MCP_PLAN.md).

Claude and GitHub card linking reuses the project search join and stores the card identifier in create receipts. Tests cover old receipts, replay and branch naming.

27 December 2026 · Navigation. Direct project links keep the selected open project among six. All projects includes archived entries. Board options retains role checks. The current project is listed first with its boards under it. The local browser suite passes; hosted acceptance is pending.

Personal pins use the signed-in actor, active grants, composite board ancestry and per-user serialization. Migration 0037 revokes public web grants at creation. Authorization, concurrent quota enforcement, sample deletion and browser navigation have test coverage in source. Service-backed validation and acceptance remain pending.

November 15 security repair covers coherent card reads (01, 03, 05, 07) and private Worker ingress through the Pages service binding (34). Release evidence tracks local verification and hosted rollout separately. See [security repair status](reviews/QUICK-SECURITY-AUDIT-20261115/FIXES.md).

Card drawer, November 14. Local PostgreSQL and Chrome checks covered stale card versions (06), client refresh after photo finalization (21), and retrying an unconfirmed comment with its original request key (25, 26). Hosted verification is pending. [Drawer results](reviews/CARD-DRAWER-SAVE-20261114/SUMMARY.md).
Card document links, November 14. Verify existing grant and card locking (01, 06, 07), additive migration and old Worker compatibility (15, 16), retry receipts (25), and input limits and safe logging (30, 47). Google owns access to documents. Flowboard persists labels and links through the normal card save and excludes them from activity and retry receipts. [Acceptance criteria](reviews/CARD-DRIVE-LINKS-20261114/CRITERIA.md).

Rollout notice scope2026-11-06: concerns21(cache invalidation),47(bounded work) and49(operational visibility) apply to the static no-store status asset and bounded visible-tab client polling. It introduces no Redis, API/database route or maintenance lock. Failure retention, explicitlegacy404/410 retirement and no-cookie/no-referrer requests require scoped frontend/runtime evidence; none of the50 delivery boxes closes merely because this notice exists. [Plan](reviews/PROD-MCP-20261106/PLAN.md).

Linux XLSX repair, 2026-11-04: concerns 03 (atomic import) and 47 (backpressure, time and resource bounds) remain unchanged; equivalent scans and pinned ESM backports address measured parser CPU/GC work. [Frozen repair acceptance](reviews/HOSTED-MCP-20261104/linux-xlsx-repair/CRITERIA.md) separates diagnostic pressure evidence from actual product/Linux/review/hosted proof. No engineering delivery box is closed by a benchmark or dependency patch alone.

Hosted MCP backend checkpoint2026-11-04: items01/03/07/08/13/14/15/21/25/30/37/47/48 apply to credential-family races, same-pool private dispatch, additive migration27, no-store metadata/consent, connection-scoped receipts, rate limits and real-work cleanup. [Independent backend API pass](reviews/HOSTED-MCP-20261104/independent-backend-review/BACKEND-API-PASS.md) records fullAPI1904/1904 plus native Node/workerd and separate-connection probes on an unchanged source manifest, independently validated9.1. This is bounded local evidence, not closure of all50controls, capacity benchmarking or hosted Google/Claude acceptance. UI/Pages/sign-in integration and final changed-source review remain open; earlier checkpoints below are historical.

MCP repair checkpoint2026-11-03: items01/03/06/13/14/25/26/35/39/44/47 are relevant to credential/grant locks, atomic card/receipt/activity writes, seven-day semantic retries and bounded client failures. [Frozen acceptance and actual evidence](reviews/MCP-REPAIR-20261103/summary.md) track this bounded repair; no blanket closure of these50 concerns follows. No new queue, cache, microservice or distributed transaction is introduced. Dependency debt, deployed rate-limit behavior, hosted runtime permissions and signed-in acceptance remain separate evidence.

Audit checkpoint 2026-10-26: backend `a715345` fails independent acceptance. See TASKS.md R1–R7 and docs/audits/README.md. Actual grant-lock adoption, receipt races, runtime connection wiring and tenant ancestry remain unverified/broken despite helper tests. Keep delivery boxes open; passing 178 existing tests does not prove the 50 controls. BACKEND_REVIEW_GATE.md governs future closure.

Updated 2026-10-26. Owner: Flowboard Architect; Backend implements runtime/data controls, UI implements client behavior. This is a living delivery checklist, not a claim that every distributed-systems technique belongs in the first release.

## Status rules

Each row is a delivery checkbox: leave it unchecked until its applicable acceptance evidence exists. A written plan is **design coverage**, not delivery. `Planned` means first-release implementation is required. `Deferred` means an explicit trigger must be met first. `Prototype` is local evidence for the superseded D1 option only. Do not turn deferred items into “done” merely because we chose not to install them. A later “not applicable” closure needs a dated rationale and review trigger.

Detailed explanations, options and primary sources: [data items 01–25](research/reliability-data.md), [runtime items 26–50](research/reliability-runtime.md). Platform choice and benchmarks: [stack research](research/stack-comparison.md), [architecture](../ARCHITECTURE.md). Validation scope: [verification](VERIFICATION.md). Design review status is recorded in PROGRESS.md after research synthesis.

## Design coverage completed this iteration

- [x] Items 01–25: data/concurrency research reviewed and incorporated into the root architecture.
- [x] Items 26–50: runtime/reliability research reviewed and incorporated into the root architecture.
- [x] Performance, free-tier caveats and cross-cloud exit steps compared with a separate stack researcher.
- [ ] Implement and validate applicable controls against the selected PostgreSQL application/runtime. The 50 delivery boxes below track this work individually.

| ID | Concern | Delivery | Design plan / adoption trigger | Evidence needed to check done |
|---|---|---|---|---|
| 01 | Race Conditions | [ ] Planned; D1 prototype | Revisions, authorized transaction, stable neighbor validation | Concurrent move/edit/revoke and retry tests against actual selected DB |
| 02 | Deadlocks | [ ] Planned | Short transactions, common lock order; bounded whole-transaction retry | Induced PostgreSQL deadlock; no partial side effects; metrics |
| 03 | Database Transactions | [ ] Planned; D1 prototype | State + receipts + audit + outbox in one DB transaction | Failure injection at each write; full rollback |
| 04 | ACID Properties | [ ] Planned; partial prototype | Map atomicity/consistency/isolation/durability to concrete invariants | DB/runtime tests plus recovery/backup evidence; no global ACID claim |
| 05 | Isolation Levels | [ ] Planned | Read Committed plus explicit locks/CAS; stronger snapshot only where needed | Write-skew/phantom scenarios and consistent board snapshot tests |
| 06 | Optimistic Locking | [ ] Planned; D1 prototype | Card/comment versions and board structure/snapshot revisions | Two writers, one winner; stale 409 with draft retained |
| 07 | Pessimistic Locking | [ ] Planned | PostgreSQL row lock for short board-order mutation; fixed lock order | Contention, timeouts, membership-removal race and no network IO under lock |
| 08 | Connection Pooling | [ ] Planned | Runtime driver/pool adapter with caps; account for all instances | Burst test: pool wait, connection budget and no session-state leakage |
| 09 | N+1 Queries | [ ] Planned | Bounded joins/batched relations; avoid per-card calls | Query count stays bounded as board page size grows; Stage 2 route suites passed locally 16/14/36 on 2026-10-27, no scale benchmark |
| 10 | Database Indexes | [ ] Planned; D1 prototype | Tenant/order, comments, inbox, due-date and outbox indexes | Selected DB plans + read/write/index-size measurement |
| 11 | Query Optimization | [ ] Planned | Keyset pagination, projections, bounded snapshots | Cursor/filter/order revision and trash bounds covered by local PostgreSQL tests on 2026-10-27; representative p95/p99 and realistic cardinality/skew plans remain open |
| 12 | EXPLAIN ANALYZE | [ ] Planned | PostgreSQL execution plans on safe synthetic data; SQLite uses different tools | Stored before/after plans; avoid executing live mutations via ANALYZE |
| 13 | Foreign Key Constraints | [ ] Planned; D1 prototype | Composite tenant/board ancestry constraints | Actual PostgreSQL wrong-tenant/board negatives and valid write tests |
| 14 | Unique Constraints | [ ] Planned; D1 prototype | Receipts, provider identities, assignment and notification dedupe | Duplicate/race tests; ownership-transfer invariant separately proved |
| 15 | Database Migrations | [ ] Planned | Versioned SQL, single deploy runner, forward/backward compatibility | Migration 0006 clean-install path passed the local full check on 2026-10-27; upgrade/rollback rehearsal remains open |
| 16 | Zero-Downtime Migrations | [ ] Planned | Expand/backfill/contract; concurrent indexes where suitable | Old/new versions run together; lock duration + rollback rehearsal |
| 17 | Read Replicas | [ ] Deferred | Add after measured primary read pressure; keep critical reads primary | Replica routing, failover and consistency contract tests |
| 18 | Replication Lag | [ ] Deferred | Staleness budget, primary fallback, no stale auth/read-after-write | Inject lag; verify revocation and version freshness |
| 19 | Database Sharding | [ ] Deferred | Tenant routing only after single-DB limits persist after tuning | Tenant migration/rebalance, routing correctness, recovery runbook |
| 20 | Partitioning | [ ] Deferred | Consider large append-only history by time/tenant; distinguish from shards | Pruning/index plans; uniqueness, retention and migration validation |
| 21 | Cache Invalidation | [ ] Planned | Static assets cache; private data no-store initially; versioned opt-in caches | Update/revoke/cross-tenant cache-leak tests before private caching |
| 22 | Redis Eviction | [ ] Deferred; no Redis | Disposable cache only, explicit policy and memory budget | Force eviction; system stays correct and recovers |
| 23 | Cache Stampedes | [ ] Deferred | Coalesce rebuilds, bounded stale safe reads, TTL jitter | Simultaneous miss test; bounded DB pressure |
| 24 | Distributed Caching | [ ] Deferred | No process-local authority; scoped keys/TTL/version | Multi-instance invalidation and cold-cache performance |
| 25 | Idempotency | [ ] Planned; D1 prototype | Actor/workspace keys, payload hash, transaction receipt, side-effect dedupe | Lost response, concurrent duplicate, changed hash, expiry/revoked-access tests |
| 26 | Retry Mechanisms | [ ] Planned | Classify failures; durable storage-delete queue retains keys after transient failure | Cleanup retry regression passed locally on 2026-10-27; real object-store outage/recovery remains unverified |
| 27 | Exponential Backoff | [ ] Planned | Capped exponential delay with expiring worker leases | Retry-key regression passed locally on 2026-10-27; fake-clock schedule and long-running recovery remain unverified |
| 28 | Jitter | [ ] Planned | Randomize bounded retries to spread bursts | Seeded distribution/limits tests and burst recovery |
| 29 | Circuit Breakers | [ ] Deferred | Per-dependency breaker after observed sustained failures | Open/half-open recovery, fleet/runtime-scope behavior, no silent loss |
| 30 | Rate Limiting | [ ] Planned | Actor/tenant and edge abuse controls; exact quotas need strong authority | Multi-location bypass/load, 429 and recovery; no approximate hard quotas |
| 31 | Load Balancing | [ ] Planned | Initial provider ingress; later stateless container routing | Health routing/load test without in-memory session affinity |
| 32 | Horizontal Scaling | [ ] Planned | Stateless API, shared DB sessions, bounded pool/queue budgets | Multi-instance correctness and database saturation behavior |
| 33 | Vertical Scaling | [ ] Deferred | Grow DB/compute after profiling, not as query-design substitute | Before/after latency, cost and saturation evidence |
| 34 | Reverse Proxies | [ ] Planned | Same-origin /api route, explicit trusted headers, bounded body/timeouts | No SPA fallback for API; forwarded IP/auth/cache spoof tests |
| 35 | Message Queues | [ ] Deferred provider; outbox planned | Durable job interface; add managed queue when backlog/throughput merits | At-least-once duplicate/out-of-order/visibility-timeout tests |
| 36 | Dead Letter Queues | [ ] Planned job failure state | Exhausted attempts → inspectable failed work; provider DLQ when queue added | Poison job quarantined; authorized audited replay |
| 37 | Background Workers | [ ] Planned | Transactional outbox + leased dispatcher; request lifetime is not durability | Crash/lease expiry/reclaim and duplicate dispatch tests |
| 38 | Job Scheduling | [ ] Planned | Provider scheduler adapter; idempotent overlapping runs | Missed/overlapping ticks, catch-up and DST policy |
| 39 | Event-Driven Architecture | [ ] Planned limited | Domain events/outbox inside monolith; no broker by default | Commit-before-publish, event schema evolution, consumer dedupe |
| 40 | Webhook Verification | [ ] Deferred integration gate | Signature on raw body, freshness/provider policy and scoped secrets | Tamper/replay/wrong secret/raw-body tests before enabling endpoint |
| 41 | Webhook Retries | [ ] Deferred integration gate | Durable receipt before ACK; own bounded outbound retries | Duplicate delivery, lost ACK, exhausted attempt/manual redelivery |
| 42 | Eventual Consistency | [ ] Planned | Saved card authoritative immediately; inbox/presence asynchronous | User-visible pending state and convergence under delayed jobs |
| 43 | Distributed Transactions | [ ] Planned avoidance | Keep canonical write in one DB; outbox/compensation across services | Failure matrix for each external side effect; no false exactly-once claim |
| 44 | Outbox Pattern | [ ] Planned; D1 schema prototype | Same-transaction event; lease/retry/dedupe consumer | Crash before/after publish; no committed work disappears |
| 45 | CQRS | [ ] Deferred infrastructure | Separate read/write functions only; same DB first | Projection lag/rebuild tests if a read store is later adopted |
| 46 | Event Sourcing | [ ] Deferred; not selected | Relational state plus audit history; history is not event sourcing | Separate design review, schema/version replay and rebuild if adopted |
| 47 | Backpressure | [ ] Planned | Bounded payload/page/job batches, deadlines and concurrency | Overload test returns controlled 429/503; backlog stays bounded |
| 48 | Graceful Shutdown | [ ] Planned runtime-specific | Worker deadline-safe jobs; container drain/SIGTERM + leases | Terminate requests/jobs mid-flight; reclaim safely, no lost commit |
| 49 | Health Checks | [ ] Planned | Liveness separate from readiness; bounded private DB dependency check | Dependency outage, timeout and recovery; no secrets in response |
| 50 | Distributed Tracing | [ ] Planned | Request/trace IDs across HTTP/DB/outbox; portable telemetry boundary | Trace one operation end-to-end; sampling/redaction and overhead measured |

## Updating an item

2026-11-03 local revalidation evidence is being collected in [FULL-REVALIDATION-20261103](reviews/FULL-REVALIDATION-20261103/PLAN.md): actual separate-connection member/invitation/column races, scoped cursor paging, import reservation/retention, comment-source uniqueness/privacy, and notification savepoint retry/restart tests. Generated edge SQL is now compared byte-for-byte with canonical migrations by `npm run migrations:embed:check`. These are implementation/local-validation advances, not automatic checkmarks or final independent approval. Deferred infrastructure such as Redis/sharding remains deferred; reproducing a database race does not justify adding another service.

Check a delivery box only with a dated link to code plus relevant test/run evidence. Add environment/commit and limitations. For a provider move, reopen affected items until their acceptance tests pass on the new adapter. Review deferred triggers at each release. Root TASKS.md holds the next small task; this document holds the complete risk map.

## Product scope revision v0.3

The controls above now apply to explicit project grants, Owner/Project Manager administration, private image fetch/upload, exact 24-hour restore/purge and XLSX preview/commit. Revocation races cover project grants; cache/replica policies must not leak sibling projects; outbox/retry/deadline controls also cover invitation email, import jobs and cleanup. See FEATURE_SPEC.md/API.md and the separate 98-item product checklist. Old SQLite checks remain historical and do not mark these selected-stack delivery controls complete.

2026-10-26 repair evidence: receipt implementation now takes a per-key transaction lock and Stage 2 replay checks the current project grant first; PostgreSQL route tests cover concurrent same-key card creation, role demotion and receipt body redaction. Migration 0004 removes older copied bodies. Item 25 remains unchecked until fresh independent full-scope review and expiry, revocation, conflict and recovery coverage pass.

### Guided tours — local candidate, 2026-12-26

Account isolation, retry safety, additive upgrade and browser fallback are covered in [TOURS.md](TOURS.md). See [the tour report](../TOUR_REPORT.md) for local tests and open browser and review evidence. No delivery boxes promoted.

Repeating cards (0044) use the existing Worker, locked grants and card creation transaction. A version check under the card lock prevents a second run from handing off the same schedule. Calendar and checklist unit checks passed. PostgreSQL race, access and migration tests and browser acceptance remain unverified.

### Stage 2 verification for migrations 0042–0046

Run the cards DDL during a quiet window. Check embedded SQL against disk and exercise each route with the runtime role after grants. The disposable test harness needs CREATEROLE to provision a non-owner. Check schema usage, four table DML grants and nextval access to the existing card key sequence.

- **0042** Race signed delivery against grant revocation. Verify the receipt and link survive a skipped move, and test Undo after another edit.
- **0043** Preview and consume a hashed unsubscribe key. Check concurrent budget claims, late time zones and failed delivery. Monitor the 250 production and 10 UAT daily caps against the shared 300-message allowance. Invalid caps log and stop sends.
- **0044** Race overlapping runs, suspend the scheduler and an assignee, and check that the outgoing card keeps its approval.
- **0045** Revoke links after archival. Verify request history isolation, no-referrer headers, hourly limits and title removal at purge.
- **0046** Race approval against account suspension. Confirm that moves retain approval, content edits clear it and purges remove pending and decided approvals.

CLA-19 implementation evidence pending review. The hosted MCP grant table, session-only replacement and per-tool credential locks cover tenant access and concurrent changes. PostgreSQL migration, role, race and browser checks still require execution. See [rollout and rollback](HOSTED_MCP_PLAN.md).
