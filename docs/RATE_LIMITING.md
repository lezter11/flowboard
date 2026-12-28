# Flowboard rate limits

These are source defaults. Check both Worker bindings before rollout. Limits below are per minute unless marked hourly.

- General API writes have a soft ceiling of 6,000 per IP per location. A signed-in person has 120 writes and 180 heavy reads across sessions and personal tokens. A counter failure logs an error and allows everyday requests.
- Google starts and callbacks have separate IP ceilings of 600 each. Linking shares the start budget.
- Imports allow 5 steps per person and 600 per IP per minute. Preview and commit each spend one step. Two complete imports leave one preview. After a refusal, use the Retry-After header to resume in the next window.
- Image staging, content PUT and finalization each have an independent 60-second allowance of 20 requests per person and 1,200 per IP. Two ten-file batches spend 20 in each bucket and 60 everyday writes. Repeated PUTs count even for the same upload. The IP check and authenticated user check precede body buffering and image verification.
- Personal limits apply whenever a pool or window counter is configured, including local Node. Imports and all three image steps refuse requests if their counters are unavailable.
- Invitation creates and resends share 600 per IP. Inside the transaction, each inviter gets 100 and 750 hourly. Each project gets 110 and 900 hourly. Replaying a completed invitation with its original key spends no additional invitation quota. The ordinary write limit still applies.
- Claude OAuth IP ceilings are 60 registrations (1,000 hourly), 600 each for authorization, consent and revocation, and 1,200 token requests. The shared client registry holds up to 5,000 clients after expired entries are cleared; when full, it evicts the oldest unused registrations older than 1 hour (never deleting a client with a connection, code, or pending request). A dynamic authorization holds a shared registry lock and a client row lock through pending request creation. Registration and cleanup take the exclusive registry lock before checking eligibility for deletion. Each person gets 10 consent decisions. Protocol and create limits are 120 and 30 per connection, 240 and 60 across a person's connections. Claude can share a server address across customers.
- GitHub retains 300 per connection and sender at the edge and 300 per verified connection. Project and board creation retain their per-person quotas.

PostgreSQL counts fixed windows. Sensitive checks fail closed. A 429 gives a retry time. The edge binding is approximate. A higher shared ceiling admits more anonymous traffic and the database still serializes updates to a busy IP counter.

Before rollout, measure 500 starts and callbacks on one IP alongside saves, uploads and Claude setup. Check response times and refusals by route, then exhaust one person's allowance and verify a colleague can continue. These limits are capacity assumptions.
