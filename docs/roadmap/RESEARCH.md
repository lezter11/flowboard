# Flowboard product improvements

## Duplicate cards

Quick add already offers **Undo** to Owners and Project Managers. A deleted card can be restored from Trash for 24 hours. That covers mistakes caught right away under today’s permissions.

Add a **Mark as duplicate** action in the card menu for mistakes discovered later. An Owner or Project Manager selects the original on the same board and confirms. Flowboard records who marked it, hides the duplicate from active lanes, and shows a banner linking to the original when someone opens it directly. Keep the duplicate’s own history, comments and attachments. Exclude it from completed-work metrics. Allow an authorized user to undo the mark.

A later improvement could let a Member undo their own recent creation, provided nobody else has interacted with it. Make that a separate permission change and check the interaction and state in the same database transaction. Example: if someone already commented on the mistaken card, the creator sees that the card has activity and can ask a Project Manager to mark it as a duplicate. After release, measure how often users undo creation or mark duplicates before investing in automatic suggestions. [Linear Triage](https://linear.app/docs/triage) · [Jira work item links](https://support.atlassian.com/jira-software-cloud/docs/link-issues/)

## Competitor ideas and implementation status

| Order | Feature | Flowboard status | Customer outcome and source |
|---|---|---|---|
| Delivered | Personal saved views | Verified in UAT at `f23e335`. Views are stored in the current browser. | Reapply a named filter like “My cards due this week.” [Jira filters](https://support.atlassian.com/jira-software-cloud/docs/save-your-search-as-a-filter/) |
| 1 | Duplicate recovery | Locally verified. Hosted UAT pending. | Remove accidental clutter and keep the original easy to find. [Linear Triage](https://linear.app/docs/triage) · [Jira work item links](https://support.atlassian.com/jira-software-cloud/docs/link-issues/) |
| 2 | Board insights | Proposed. | See weekly completions, aging work and typical versus slower cycle times, with links to underlying cards. [Azure flow metrics](https://learn.microsoft.com/en-us/azure/devops/report/dashboards/cumulative-flow-cycle-lead-time-guidance?view=azure-devops) |
| 3 | Work-in-progress warnings | Proposed. | Flag busy columns while keeping card moves possible. [Jira column constraints](https://support.atlassian.com/jira-software-cloud/docs/configure-columns/) |
| 4 | Templates and recurring cards | Proposed. | Set up weekly reviews and other repeatable tasks. [Linear templates](https://linear.app/docs/issue-templates) · [Linear recurring issues](https://linear.app/docs/creating-issues) |
| 5 | Dependencies and subtasks | Proposed. | See a Blocked chip on the board and inspect relationships in the card drawer. [Azure Boards work item links](https://learn.microsoft.com/en-us/azure/devops/boards/backlogs/add-link?view=azure-devops) |
| 6 | Project health updates | Proposed. | Share risks, decisions and milestones from Project Overview. [Linear project updates](https://linear.app/docs/initiative-and-project-updates) |
| 7 | Scoped exports and admin audit history | Proposed. | Give authorized customers a way to export their project data and inspect administrative changes. [Linear export](https://linear.app/docs/exporting-data) · [Linear audit log](https://linear.app/docs/audit-log) |
| 8 | Daily email digest | Deferred to the final slice. | Catch up by email with read-access checks and links back to cards. [Jira filter subscriptions](https://support.atlassian.com/jira-software-cloud/docs/manage-filters/) |

For a paid pilot, check that customers can recover their data, access support, understand what the plan includes, and audit sensitive changes. Track how often people use saved views and digests, and how quickly managers can find blocked or aging work.

## Daily board digest proposal — deferred

Start with one optional email per person in the morning, covering all selected boards that they can still read. Example: “Fleet Operations · 3 cards moved, 2 completed, 7 comments. Priya commented on Vehicle inspection. Arun moved Driver renewal to Testing.” Each item links to Flowboard. Group the email into moves and completions, new cards, and comments. Show authors and counts by default, with comment excerpts a separate opt-in policy decision.

1. Use existing Cloudflare scheduling, PostgreSQL board activity and Brevo mail infrastructure. A digest job stores one recipient and scheduled window, from 24 hours before the scheduled send up to that send time. Example: 8:30 a.m. IST every day, including weekends. A retry uses the same window.
2. Read only events the recipient can see. Recheck preferences and access just before sending, including the destination of moved cards. Suppress details and links for inaccessible boards or cards. Skip emails when no selected board changed.
3. Render names, links and counts from the database. Give the model only the facts needed to write a short narrative. Keep private comments and card descriptions out of model input by default. Enforce an input/output budget and fall back to the plain template if the model times out or returns unusable text.
4. Keep job state and provider receipt references without retaining the complete email body. Reconcile uncertain sends beyond Brevo’s documented batch idempotency window before sending again. [Brevo retry documentation](https://developers.brevo.com/docs/heterogenous-versions-batch-emails)

| Recipients per day | Emails per 30 days | Estimated GPT-6 Luna Standard per month | Brevo volume |
|---:|---:|---:|---|
| 30 | 900 | $0.68 | Free if all account sends fit within 300 per day |
| 300 | 9,000 | $6.75 | Budget at least the 10,000-send tier and check headroom |
| 1,000 | 30,000 | $22.50 | Budget above 30,000 for other mail and longer months |

The AI example assumes one unique summary per recipient per day, 5,000 uncached input tokens and 500 billed output tokens, before retries. At Standard rates one summary costs $0.00075. Batch pricing can roughly halve inference cost if its delivery window fits the morning schedule. Brevo Starter starts at $9/month for 5,000 sends. Existing database and scheduled compute can have zero incremental cost at pilot scale if there is capacity. A Cloudflare Workers AI model could also fit within its free daily allocation at 30 recipients. Check both hosted resource use and summary quality before choosing a model. [GPT-6 Luna pricing](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Brevo pricing](https://help.brevo.com/hc/en-us/articles/208589409-About-Brevo-s-pricing-plans) · [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

Test with synthetic UAT data before enabling delivery. Cover duplicate scheduler runs, revoked grants, moved cards, deleted comments, consent changes, no changes, the exact 24-hour cutoff, unavailable AI and interrupted provider sends. Measure how many opted-in users read the digest, how often they open a linked card, and whether AI summaries introduce unsupported facts.
