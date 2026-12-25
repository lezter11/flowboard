# Flowboard product roadmap

## Verified in UAT

Revision `f23e335` delivered **personal saved views**, top placement for new cards, and assignee selection in quick add. The saved-view idea came from competitor research. Flowboard’s first version stores named filters in the current browser for the signed-in account and selected boards. The UAT run verified that a saved view can be created, reapplied after reload, and removed. It also verified card position and assignment after reload.

## Build next — Mark as duplicate

**Locally verified. Hosted UAT pending.** An Owner or Project Manager marks a card as a duplicate of an active original on the same board. The duplicate keeps its own URL, comments, attachments and history, and moves out of active board columns and completion counts. The duplicate remains discoverable in a board-level list. The drawer links to the original while it is available and lets authorized users reopen the duplicate. Existing short-term Undo and 24-hour Trash recovery still serve accidental creation and deletion.

The backend will verify both cards and board access in a single transaction. It must prevent chains and cycles, preserve history when the original becomes unavailable, and keep duplicate cards out of active boards, search, My Tasks and project metrics. See the [frozen duplicate acceptance criteria](../reviews/CRD-13/criteria.json).

## Proposed build order after duplicate recovery

1. **Board insights** for throughput, aging and cycle-time drill-down.
2. **Soft work-in-progress warnings** on column counts.
3. **Card templates and recurring cards** for repeatable team work.
4. **Dependencies and subtasks** with an at-a-glance blocked indicator.
5. **Project health updates** for risks, decisions and milestones.
6. **Scoped exports and administrative audit history** for authorized users.
7. **Daily email digest**, last. An opt-in email summarizes authorized 24-hour activity and links back to Flowboard. Use a standard template first. Evaluate AI summaries with synthetic data before enabling them for real teams.

Before a paid pilot, exercise restore, confirm support ownership and define what paid teams receive. The [competitor research](RESEARCH.md) records the source, rationale and status for each idea.
