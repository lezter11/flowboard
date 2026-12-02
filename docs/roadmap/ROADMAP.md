# Flowboard product roadmap

## Release 1 — card creation and personal saved views

Save named sets of existing filters so opening “My overdue cards” restores the same query. Keep each view scoped to a signed-in user and selected boards. Start with browser-local storage to deliver without a database migration. The device boundary should be visible in the UI. Reuse the authenticated board queries and never store card results. Test saving, applying, removing, reload, board scope, and account isolation.

The combined UAT candidate also carries top placement and assignment at card creation. For this UAT integration verify explicit placement, append without placement, eligibility filtering, rank compaction, retry replay on the disposable database, and assignment/order after browser reload. Deploy the compatible API before the web bundle.

## Release 2 — duplicate recovery

Keep the current short-term Undo and 24-hour Trash recovery. Add a reversible **Mark as duplicate** status, with a same-board original. Managers and Owners choose the original, and the action records an activity entry. A duplicate should keep its own details and work history. Define behavior for the original being moved, trashed, or itself marked as duplicate. Implement a single transaction that verifies both cards and prevents cycles. Release only after active-board, search, My Tasks, export and metrics semantics are explicitly verified.

## Release 3 — daily digest pilot

Pilot opt-in morning digests using authorized 24-hour activity and the existing scheduler and mail service. Use a deterministic template with links to Flowboard. Check consent and current access again at send time. Keep raw comment bodies out by default. Use a per-recipient/window job key to handle retries and a method to reconcile uncertain mail sends. Evaluate AI summaries with synthetic data before sending actual team activity to a model.

## Subsequent releases

1. Board insights with throughput, aging and cycle-time drill-down.
2. Soft work-in-progress warnings on column counts.
3. Templates and recurring cards.
4. Dependencies and subtasks.
5. Project health updates.
6. Scoped exports and administrative audit history.

Before a paid pilot, exercise restore, confirm support ownership and define what paid teams receive. See the companion research for competitor references and digest costs.
