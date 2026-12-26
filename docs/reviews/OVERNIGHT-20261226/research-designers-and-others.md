> Written by Gemini from web research, 26 Dec 2026. Ideas, not decisions. Temporary search links were removed.

# Flowboard Product Research Report: Serving Non-Software Teams

> **Scope & Constraints:** Research grounded in current web documentation and user discussions across **Milanote, Figma/FigJam, Frame.io, Filestage, Ziflow, Air, Notion, Asana, Trello, Monday, Airtable, Basecamp, CoSchedule**, and **Reddit / Figma Community** threads. Tailored to Flowboard's current stack (**React/Next.js static site, Cloudflare Worker API, PostgreSQL, Cloudflare R2 private images**), existing features, tonight's in-flight UI work (new sidebar, frosted menus, single Filter menu, touch drag, `Cmd/Ctrl+K` palette, tidier card drawer), strict privacy-by-default model (every read checks project AND board access), and very small team capacity.
>
> **Labeling convention:** Verified facts cite web sources inline (and are separated from product judgement in the final **Verified vs. Judgement** section). Note that source links below use the exact URLs returned by web search (including redirect links where search returned those instead of final page URLs), alongside canonical developer documentation URLs confirmed verbatim in search results.

---

## 1. Executive Summary

Non-software teams do not struggle because Flowboard lacks sprint velocity charts or GitHub PR links. Across creative studios, marketing teams, event planners, agencies, HR/ops, freelancers, and educators, tools fail for four recurring reasons:

1. **Work is invisible at a glance:** Designers, marketers, and event planners scan *pictures, categories, and dates*—not walls of text titles. Plain cards without cover images or color-coded labels quickly blur together.
2. **Feedback and sign-off scatter across channels:** Teams fall back to email, Slack, WhatsApp, and "final_final_v3" files because ordinary Kanban cards lack structured **approval states**, **image version stacks**, **spot-pinned comments**, and **frictionless client review links**.
3. **Handoffs fail silently:** Because Flowboard currently lacks **assignment notifications**, **due-date reminders**, and **checklists**, non-technical teams miss deadlines or lose track of sub-steps unless a manager manually polices the board.
4. **Blank boards kill adoption:** Non-software teams hate configuring workspaces from scratch and abandon tools that feel over-engineered or require a "master user" to maintain.

**Strategic opportunity:** Flowboard already has unusually strong foundations—private R2 image uploads, Google Drive/Docs/Sheets links, per-board access control, comments with `@mentions`, an in-app inbox, project overview, roles, and a hosted MCP connector. A small set of **low-risk, zero-external-secret** additions (cover images, labels, assignment notifications, checklists, approval states, and starter templates) will transform Flowboard into a sharp, calm workspace for creative and operational teams without turning it into ClickUp/Ziflow bloat.

---

## 2. Deep Dive: Designer & Creative Studio Workflows

### 2.1 Figma Links & Embeds (Current Rules & URLs)

Figma's current standard is **Embed Kit 2.0**, which replaced the legacy `www.figma.com/embed` domain for interactive embedding and updated authentication and security rules for modern browsers.

**Verified Official Rules & URLs**

| Topic | Current Rule | Source |
| :--- | :--- | :--- |
| **Active developer docs** | `https://developers.figma.com/docs/embeds/` (replaces legacy `https://www.figma.com/developers/embed`) | [Figma Embeds Docs] |
| **Embed Kit 2.0 URL structure** | `https://embed.figma.com/{type}/{file_key}/[:file_name]?{parameters}` where `{type}` is one of: `design`, `board` (FigJam), `proto` (prototype), `slides`, or `deck` (Slides presentation view) | [Figma Embed Kit 2.0 Guide], [Embed Kit 2.0 Announcement/Docs] |
| **Required iframe parameter** | `embed-host=<unique-app-name>` (e.g., `embed-host=flowboard`) | [Figma Embed Parameters] |
| **Common optional parameters** | `node-id` (focus specific frame/node, e.g., `5-3`), `starting-point-node-id` (prototypes), `page-id`, `page-selector` (`true`/`false`), `mode=dev` (Dev Mode), `theme` (`light` / `dark` / `system`), `hide-ui` (`true`/`1`), `footer` (`true`/`false`), `scaling` (e.g., `scale-down`/`contain`) | [Figma Embed Kit Params], [Page-selector/Footer Docs] |
| **Legacy `www.figma.com/embed`** | Still functions for *standard viewing*, **but Embed API support on 1.0 has ended**—interactive prototype controls require Embed Kit 2.0 (`embed.figma.com`) | [Figma Embed Kit 2.0 Docs] |
| **Embed API (`postMessage`) & OAuth rule** | Only needed if programmatically controlling prototypes or listening to events. Requires creating a **Figma OAuth app**, registering allowed origins under **Embed API → Add an embed origin**, and passing `client-id=<YOUR_OAUTH_CLIENT_ID>`. Messages to/from unregistered origins are rejected. | [Figma Embed API OAuth Docs] |
| **oEmbed REST API endpoint** | `GET https://api.figma.com/v1/oembed?url=...&maxwidth=...&maxheight=...` (also referenced historically as `https://www.figma.com/api/oembed`). Follows [oEmbed 1.0](https://oembed.com/). It is a **Tier 3 REST API endpoint requiring the `file_metadata:read` scope**—so calling it server-side requires Figma API credentials/OAuth. | [Figma REST API oEmbed Docs] |
| **Public vs. Private permissions** | Embeds strictly mirror the file's Figma sharing settings. **Public** ("Anyone with the link" + "Can view") loads for anyone with no Figma account. **Private** requires viewers to have explicit `Can view`/`Can edit` access and be logged into Figma. Browser-based apps only (not native desktop apps). | [Figma Help: Embed files and prototypes] |
| **Password-protected files** | Inline embeds **hide previews and block/fail** for password-protected files because embeds do not prompt for file passwords inline. Viewers must open the link directly in Figma. | [Figma Help / Forum: Password-protected embeds] |
| **Cookies, Storage Access API & known bugs** | Embed Kit 2.0 uses the **Storage Access API** (requires `https://`) because Safari/Chrome/Firefox block third-party cookies. Users may see a cookie permission prompt or a login prompt; `localhost` testing often hits CSP blocks. Figma also has a reported **logged-in embed crash bug** (HTTP 500/401 via `refreshOnReadyForEmbed` when viewing certain embeds while logged into Figma). | [Figma Embed Kit 2.0 Security], [Figma Forum Bug Thread] |

**What this means for Flowboard (Judgement):**
- You do **NOT** need a Figma OAuth app, secret, or REST API call to support Figma embeds. Parse pasted `figma.com/(design|file|board|proto|slides|deck)/{file_key}` URLs client-side into `https://embed.figma.com/{type}/{file_key}?embed-host=flowboard&...` iframes, **always loaded on demand** ("Preview" click, not auto-loaded on board scroll) with an **"Open in Figma"** fallback link directly beside it for private, password-protected, or cookie-blocked files.
- Skip the Embed API (`postMessage` + `client-id`) and skip calling `GET https://api.figma.com/v1/oembed`—both force the owner to register and maintain a Figma OAuth app/secret for minimal gain on a Kanban card.

---

### 2.2 Visual Proofing (Comments Pinned to a Spot on an Image)
- **What leading tools do:** [Filestage], [Ziflow], [Frame.io], and [Air] all anchor feedback directly to exact coordinates on images (or timestamps on video).
- **Why designers care:** Eliminates vague messages like *"move the thing on the left"* and stops feedback from getting stranded across Slack screenshots and email chains ([Reddit discussion]).
- **Right fit for Flowboard:** Store normalized `(x_pct, y_pct)` percentages on regular card comments linked to an image (and optional version). Numbered pins render over Flowboard's existing R2 image lightbox. Skip freehand drawing tools, shape annotations, PDF multi-page markup, and video frame-accurate players in v1.

### 2.3 Versions of an Image (Version Stacking)
- **What leading tools do:** [Air], [Frame.io v4], [Filestage], and [Ziflow] all stack revisions (`v1`, `v2`, `v3`) under one primary thumbnail instead of scattering `final_final_v3.png` files.
- **Why designers care:** Teams need to verify requested edits were made without deleting prior context ([Creative review guide]).
- **Right fit for Flowboard:** An "Upload new version" action on any card image creates a new R2 object linked to the same asset group (`v1 → v2 → v3`) with a simple version switcher dropdown. Defer pixel-diff overlays, synchronized zoom comparisons, and automated multi-format transcoding until demand justifies it.

### 2.4 Approval States (`Needs review` / `Changes requested` / `Approved`)
- **What leading tools do:**
  - [Asana Approval Tasks] use three visual states (**Approved**, **Request changes**, **Rejected**) with colored status indicators across views.
  - [Filestage] and [Air] attach explicit sign-off badges (*In Review / Needs Changes / Approved*) with an audit trail of **who approved and when**.
  - [CoSchedule] embeds designated approvers directly inside content workflows.
- **Why designers & agencies care:** Replaces ambiguous "looks good!" emails with a clear, timestamped decision that stops scope creep and accidental publishing.
- **Right fit for Flowboard:** Card-level approval state (`None` / `Needs review` / `Changes requested` / `Approved`) visible as a crisp pill on the card face and filterable in tonight's new Filter menu, logging actor + timestamp into Flowboard's existing activity history.

### 2.5 Gallery-Style Cards with a Cover Image
- **What leading tools do:**
  - [Trello Card Covers] let teams pin a banner above the title or full-height card image.
  - [Notion Gallery View] and [Airtable Gallery View] showcase attachments as large visual cards; [Air] and [Milanote] center the whole workspace around visual scanning.
- **User watch-out from Reddit:** On `r/Notion`, users complain that setting a page cover forces a huge banner inside the document body, and fixed 16:9 cropping cuts off logos/text ([Reddit: Notion gallery cover complaints], [Reddit: aspect ratios]).
- **Right fit for Flowboard:** Make cover images appear **on the card face** (with `object-contain` or centered `16:10` preview option) without cluttering the card drawer header, and let boards toggle between **Kanban columns** and a **Gallery grid**.

### 2.6 Client Review (Frictionless, Account-Free, Safe)
- **What leading tools do:**
  - [Frame.io v4 Share Links], [Filestage], and [Ziflow] all let external clients open a secure link, enter **name + email on their first comment**, and click **Approve / Request Changes** with **zero account signup**.
  - [Basecamp / 37signals] keeps **everything internal/hidden from clients by default**, requiring explicit sharing per item—even inside project templates.
  - **Cautionary UX note from Reddit:** Unfamiliar canvas/portal UIs confuse non-technical clients ([Reddit r/webdesign story]). A client review link must look like a dead-simple single-page viewer—image, version selector, comment box, Approve / Request Changes buttons—not a full project management board.

---

## 3. Ranked Feature Recommendations (15 Max)

Ranked by **cross-profession impact × fit with Flowboard's architecture ÷ effort & risk**. None duplicate tonight's UI work (new sidebar, frosted menus, single Filter menu, touch drag, `Cmd/Ctrl+K`, tidier card drawer).

| Rank | Feature | Professions | Effort | DB Change | Outside Account/Secret | Risk |
| :---: | :--- | :--- | :---: | :---: | :---: | :--- |
| 1 | Card Cover Images & Gallery Toggle | Designers, Marketing, Events, Agencies, Freelancers, Education | S | Yes | No | Low |
| 2 | Labels / Color-Coded Tags | All 7 teams | S | Yes | No | Low |
| 3 | Assignment & Approval Inbox Notifications | All 7 teams | S | No* | No | Low |
| 4 | Flat Card Checklists (Subtasks) | All 7 teams (esp. Events, HR, Marketing) | S | Yes | No | Low |
| 5 | Card Approval States | Designers, Agencies, Marketing, HR, Education | S | Yes | No | Low–Med |
| 6 | Built-In Profession Board Templates | All 7 teams | S | No | No | Low |
| 7 | Calendar View (by Due Date) | Marketing, Events, Education, Agencies, Freelancers | M | No | No | Low–Med |
| 8 | Figma / FigJam / Slides Link & On-Demand Embed | Designers, Agencies, Marketing, Education, Freelancers | S | No* | No | Low |
| 9 | Image Version Stacking | Designers, Agencies, Marketing, Freelancers | M | Yes | No | Med |
| 10 | Visual Proofing (Pinned Spot Comments) | Designers, Agencies, Marketing, Freelancers | M | Yes | No | Med |
| 11 | In-App Due-Date Reminders (Worker Cron) | All 7 teams | S | Yes | No | Low–Med |
| 12 | Scoped Client Review Links (Guest Approval) | Agencies, Designers, Freelancers, Marketing, Events | L | Yes | No | **High** |
| 13 | Internal-Only ("Hide from Clients") Comments | Agencies, Designers, Freelancers, HR/Ops | M | Yes | No | **High** |
| 14 | Simple Intake Form (Request → New Card) | HR/Ops, Agencies, Marketing, Events, Education | M | Yes | No | Med–High |
| 15 | Recurring Cards | HR/Ops, Marketing, Education, Freelancers | M | Yes | No | Med |

*\*See row notes below for the exact DB-enum / existing-table condition.*

---

### 1. Card Cover Images & Gallery Toggle
- **Which professions benefit:** Designers & creative studios (primary), marketing/content, agencies, event planners, freelancers, education.
- **User problem & evidence:** Creative directors and agencies rely on card thumbnails to visually review assets and deliverables on a board without opening every card ([Trello Card Covers]; [Reddit: studio covers vs. Notion gallery]; [Notion Gallery View]).
- **Smallest useful version:** Add a nullable `cover_image_id` on cards (defaulting to the latest uploaded R2 image when toggled on per board), render a clean thumbnail on the card face (`object-cover` or `object-contain` toggle so logos aren't cropped), and add a **Board / Gallery** view toggle that lays cards out in a responsive visual grid.
- **What to leave out:** Unsplash/Pexels stock search, custom color-block covers, full-card background overlays with contrast auto-tuning, banners inside the card drawer header.
- **Needs a database change:** **Yes** (`cover_image_id` + optional per-board default view). *(Zero-DB MVP option: auto-show the card's first R2 image without manual pinning.)*
- **Needs an outside account or secret:** **No** (uses existing private R2 images with existing project+board auth checks).
- **Effort:** **S**
- **Risk:** Low. Main pitfall is image bandwidth/layout shift—use fixed aspect-ratio slots with `loading="lazy"` and thumbnail sizing if needed.

### 2. Labels / Color-Coded Tags
- **Which professions benefit:** **All 7 teams** (marketing channels, event vendor types, design disciplines, client names for agencies, departments for HR/ops, course modules for education, deliverable types for freelancers).
- **User problem & evidence:** Without tags, non-software teams cram categories into card titles or spawn excessive columns—breaking readability on content calendars and event boards ([Trello Labels]; [Reddit: non-tech Kanban labels]).
- **Smallest useful version:** Project-scoped labels (`name` + curated palette color), multi-select on cards, compact pill display on card face, filterable inside tonight's new single Filter menu.
- **What to leave out:** Global workspace taxonomies, tag hierarchies, label-based automations, custom hex color pickers.
- **Needs a database change:** **Yes** (`labels` and `card_labels` tables).
- **Needs an outside account or secret:** **No**
- **Effort:** **S**
- **Risk:** Low. Enforce project-access checks on label reads/writes and cap visible pills on card face (`+N`) so boards stay clean.

### 3. Assignment & Approval Inbox Notifications
- **Which professions benefit:** **All 7 teams**.
- **User problem & evidence:** Teams miss deadlines when updates rely on passive board checking rather than targeted inbox pushes—yet over-notifying causes alert fatigue ([Reddit: missed deadlines & opt-in reminders]; [Asana Inbox Notifications]). Flowboard explicitly lacks assignment notifications today despite already having an in-app inbox.
- **Smallest useful version:** Emit an inbox entry when someone else assigns you to a card, unassigns you, or changes approval state on a card you are assigned to (skipping self-actions).
- **What to leave out:** Granular per-field notification matrices, Slack/Teams push, email blasts, mobile push.
- **Needs a database change:** **No** *(if the existing inbox table accepts a free-text/extensible `type`; **Yes** only if `type` is a strict Postgres ENUM).*
- **Needs an outside account or secret:** **No**
- **Effort:** **S**
- **Risk:** Low. Verify no duplicate pings when a user is both assigned and `@mentioned` in the same save.

### 4. Flat Card Checklists (Subtasks)
- **Which professions benefit:** Event planners, HR/operations (onboarding steps), marketing (publish checklists), agencies, freelancers, education, designers.
- **User problem & evidence:** Multi-step non-software work (venue setup, HR onboarding, blog QA) turns into bloated columns or buried plain-text notes without checkable items and a progress bar ([Trello Checklists]; [Reddit: event & marketing checklists]).
- **Smallest useful version:** One ordered checklist per card (`title`, `is_done`, `position`), quick Enter-to-add, drag-or-arrow reorder, and a `3/5` progress chip on the card face.
- **What to leave out:** Nested subtasks, per-item assignees/due dates (Trello "Advanced Checklists"), dependencies, multiple named checklists per card.
- **Needs a database change:** **Yes** (`card_checklist_items` table).
- **Needs an outside account or secret:** **No**
- **Effort:** **S**
- **Risk:** Low. Keep card-level access checks inherited directly via `card_id`.

### 5. Card Approval States (`Needs review` / `Changes requested` / `Approved`)
- **Which professions benefit:** Designers & creative studios, agencies with clients, marketing/content, HR/ops (policy/offer sign-off), education (syllabus/rubric review).
- **User problem & evidence:** Standard Kanban treats approvals like ordinary tasks or buried comments, leaving stakeholders unsure what is cleared for launch ([Asana Approvals]; [Air Approvals]; [Reddit: marketing approval bottleneck]).
- **Smallest useful version:** Optional `approval_state` enum on cards (`none`, `needs_review`, `changes_requested`, `approved`), `approval_updated_by`, `approval_updated_at`. Show a status pill on the card face, filter by approval state, log every change in activity history, and trigger an inbox notification (from #3).
- **What to leave out:** Multi-stage conditional routing (Ziflow-style Legal → Brand → VP gates), required approver locks, e-signatures.
- **Needs a database change:** **Yes** (3 nullable/defaulted columns on `cards`).
- **Needs an outside account or secret:** **No**
- **Effort:** **S**
- **Risk:** Low–Medium. Only let `Owner` / `Project Manager` / `Member` (not `Viewer`) change state—unless later extended to explicit guest review links (#12).

### 6. Built-In Profession Board Templates
- **Which professions benefit:** **All 7 teams**.
- **User problem & evidence:** Non-technical users experience "blank page syndrome" and abandon flexible tools unless starter workflows exist out of the box ([Trello Templates]; [Milanote 100+ Templates]; [Reddit: Notion blank page friction]).
- **Smallest useful version:** Static JSON gallery inside the "New Board" modal offering the 7 profession templates from Section 4 below, calling existing create-column / create-card endpoints (including starter labels & checklists once #2/#4 ship).
- **What to leave out:** User-saved custom templates, relative start/end date math, public community template marketplace.
- **Needs a database change:** **No** (pure client-side seed definitions using existing API routes).
- **Needs an outside account or secret:** **No**
- **Effort:** **S**
- **Risk:** Low. Keep starter cards minimal (4–6 cards per template) so users aren't forced to bulk-delete sample noise.

### 7. Calendar View (by Due Date)
- **Which professions benefit:** Marketing & content teams, event planners, education, agencies, freelancers.
- **User problem & evidence:** Kanban columns hide schedule collisions. Content teams and event planners specifically complain that Trello forces constant clicking back and forth to verify publishing cadence and hard deadlines ([Reddit: Trello content calendar pain]; [Trello Calendar View]; [CoSchedule Calendar]).
- **Smallest useful version:** Month-grid tab on boards (and Flowboard's existing merged multi-board view!) plotting cards on their existing `due_date`, showing an "Unscheduled" drawer strip, and letting users drag a card onto another day to update `due_date`.
- **What to leave out:** Timeline/Gantt bars, start-to-end multi-day spanning, two-way Google/Outlook calendar sync, iCal feeds, social auto-publishing.
- **Needs a database change:** **No** (reuses existing `due_date`).
- **Needs an outside account or secret:** **No**
- **Effort:** **M**
- **Risk:** Low–Medium. Watch timezone conversion bugs (`YYYY-MM-DD` local date vs. UTC timestamp).

### 8. Figma / FigJam / Slides Links & On-Demand Embeds
- **Which professions benefit:** Designers & creative studios (primary), agencies with clients, marketing/content, education, freelancers.
- **User problem & evidence:** Designers live in Figma and need live frame/prototype context directly on the task card without downloading exports—while avoiding broken iframe login loops ([Figma Embed Kit 2.0]; [Figma Help: Embed permissions]).
- **Smallest useful version:** Extend Flowboard's existing external link component (which already handles Google Drive/Docs/Sheets) to detect `figma.com/(design|file|board|proto|slides|deck)/{key}` URLs, display a Figma badge + **"Open in Figma"** button, and provide a click-to-load **"Show preview"** toggle rendering `https://embed.figma.com/{type}/{file_key}?embed-host=flowboard&...` (preserving `node-id` if present), plus a plain note warning that private/password-protected files require logging in or opening in Figma.
- **What to leave out:** Figma OAuth app, `client-id` Embed API (`postMessage`), server-side `GET /v1/oembed` thumbnail fetching, Figma comment syncing, auto-loading iframes on board cards.
- **Needs a database change:** **No** *(assuming reuse of the existing Drive/Docs/Sheets link storage; **Yes** only if links are restricted by a provider enum).*
- **Needs an outside account or secret:** **No**
- **Effort:** **S**
- **Risk:** Low. Main UX risk is Figma's own third-party cookie prompts, password-protected file blocks, and logged-in HTTP 500/401 embed bug—mitigated cleanly by on-demand loading + prominent "Open in Figma" fallback.

### 9. Image Version Stacking
- **Which professions benefit:** Designers & creative studios, agencies with clients, marketing/content, freelancers.
- **User problem & evidence:** Without version stacking, card attachments fill up with confusing duplicate filenames (`banner_v2_final_FINAL.png`), making it hard to confirm edits or compare previous rounds ([Air Version Stacking]; [Frame.io v4 Version Stacks]).
- **Smallest useful version:** Add `asset_group_id`, `version_number`, and `is_latest` on card images. Provide an **"Upload new version"** action, keep `vN` as the visible thumbnail (and cover image), and let users toggle back to `v1…vN-1` inside the image viewer.
- **What to leave out:** Automated side-by-side slider/diff overlays, pixel-comparison shaders, non-image file versioning, restoring/deleting individual old versions out of order.
- **Needs a database change:** **Yes** (`asset_group_id`, `version_number` columns on the images table).
- **Needs an outside account or secret:** **No** (stores new versions as standard private R2 objects).
- **Effort:** **M**
- **Risk:** Medium. Needs clear storage accounting on free/cheap R2 plans and careful handling so pinned comments (#10) stay tied to the exact version they were placed on.

### 10. Visual Proofing (Comments Pinned to a Spot on an Image)
- **Which professions benefit:** Designers & creative studios, agencies with clients, marketing/content, freelancers.
- **User problem & evidence:** Unanchored comments force designers to guess *which element* a reviewer meant, pushing teams back to screenshot markups and paid tools like Filestage/Ziflow ([Filestage]; [Ziflow]; [Reddit proofing discussion]).
- **Smallest useful version:** In the existing R2 image lightbox, clicking the image opens a comment composer storing `image_id`, `pin_x` (0–100%), and `pin_y` (0–100%) on regular card comments. Numbered pins overlay the image and highlight the matching comment thread; add a "Resolved" toggle on pinned comments.
- **What to leave out:** Freehand drawing/arrows/boxes, multi-page PDF annotation, video frame-accurate comments, live webpage overlay annotation.
- **Needs a database change:** **Yes** (`image_id`, `pin_x`, `pin_y`, `resolved_at` nullable columns on `comments`).
- **Needs an outside account or secret:** **No**
- **Effort:** **M**
- **Risk:** Medium. Coordinates must be computed relative to the rendered image box (`object-contain` rect), not the outer lightbox container, so pins stay accurate across mobile and desktop viewports.

### 11. In-App Due-Date Reminders (Cloudflare Worker Cron)
- **Which professions benefit:** **All 7 teams** (especially event planners, HR/ops, marketing, freelancers, education).
- **User problem & evidence:** Passive due dates on cards aren't enough—teams miss deadlines unless upcoming/overdue cards actively surface in their inbox ([Reddit: Notion/Trello missed deadlines]).
- **Smallest useful version:** Run a daily Cloudflare Worker Cron Trigger that finds cards due within 24 hours or newly overdue (not in a "Done" column) and inserts **one** deduped in-app inbox notification per assignee.
- **What to leave out:** Custom per-card reminder intervals ("remind 3 days, 4 hours before"), email digests (requires external mail provider configuration), SMS/Slack alerts.
- **Needs a database change:** **Yes** (`reminder_log` or `last_due_reminder_sent_for_date` to guarantee idempotency).
- **Needs an outside account or secret:** **No** (native Cloudflare Worker Cron Triggers; **Yes** only if adding email delivery).
- **Effort:** **S**
- **Risk:** Low–Medium. Avoid noisy spam on boards with abandoned old overdue cards (e.g., only notify once on transition to due-tomorrow and once on overdue, never daily repeats).

### 12. Scoped Client Review Links (No-Account Guest Feedback & Approval)
- **Which professions benefit:** Agencies with clients, designers & creative studios, freelancers, marketing/content, event planners.
- **User problem & evidence:** Clients hate creating logins and navigating internal Kanban boards just to approve a single graphic or draft ([Frame.io Share Links]; [Filestage guest review]; [Ziflow unlimited guests]; [Reddit: client bounces from complex portal]).
- **Smallest useful version:** Owner/PM generates an unguessable, expiring, revocable **single-card review link** (hashed token stored in DB, optional passcode, optional `can_comment` / `can_approve`). Renders a stripped-down standalone review page showing only that card's latest image version (or selected version), title, optional brief, guest comment form (asks name + optional email), and **Approve / Request changes** buttons.
- **What to leave out:** Whole-project client portals, custom white-label domains, full board sharing, guest editing/deleting comments after session close, automated email invites via external SMTP.
- **Needs a database change:** **Yes** (`share_links` table + guest author fields on comments/approval events).
- **Needs an outside account or secret:** **No** (link copied manually; email sending would require an external secret).
- **Effort:** **L**
- **Risk:** **High.** Breaks Flowboard's core "every read requires authenticated project+board access" assumption—requires a dedicated minimal Worker route, strict field allowlist, hashed tokens, signed short-lived R2 URLs, rate limiting, and audit logging. **Build #5, #9, #10, and consider #13 first.**

### 13. Internal-Only ("Hide from Clients") Comments & Visibility
- **Which professions benefit:** Agencies with clients, designers & creative studios, freelancers, HR/ops.
- **User problem & evidence:** Agencies need to discuss pricing, rough critiques, and staffing behind the scenes without accidentally exposing raw internal threads to clients ([Basecamp client access & "Work with clients"]).
- **Smallest useful version:** Add `is_internal BOOLEAN DEFAULT TRUE` on comments (and keep activity history internal-only on client review links). Only comments explicitly flagged "Visible to client" appear on a #12 review link.
- **What to leave out:** Per-column, per-attachment, or per-checklist client visibility matrices in v1.
- **Needs a database change:** **Yes** (`is_internal` on `comments`, defaulting safely to `true`).
- **Needs an outside account or secret:** **No**
- **Effort:** **M**
- **Risk:** **High** (data-leakage risk if any guest endpoint omits `WHERE is_internal = false`). Defaulting to `true` makes bugs fail *closed* instead of *open*.

### 14. Simple Intake Form (Request → New Card)
- **Which professions benefit:** Operations/HR (IT/onboarding/leave requests), agencies with clients (creative briefs), marketing (campaign requests), event planners (speaker/vendor submissions), education.
- **User problem & evidence:** Without standardized intake, requests trickle in via email/chat missing deadlines, specs, or attachments—creating endless follow-up ([Asana Forms]; [Notion Forms]; [monday WorkForms]).
- **Smallest useful version:** One fixed-schema intake link per board (Title, Brief/Description, Priority, Requested Due Date, optional Label) that drops submissions into the board's first column. Start **authenticated-only** (any workspace member) or behind an unguessable token with rate limiting.
- **What to leave out:** Drag-and-drop custom form builder, conditional branching logic, custom fields, file uploads from anonymous submitters, CAPTCHA integrations.
- **Needs a database change:** **Yes** (`board_intake_forms` table).
- **Needs an outside account or secret:** **No**
- **Effort:** **M**
- **Risk:** Medium–High (spam/abuse risk if open to the public internet without rate limiting).

### 15. Recurring Cards
- **Which professions benefit:** Operations/HR (monthly payroll, quarterly reviews), marketing/content (weekly newsletter/social series), education (weekly lesson prep), freelancers (monthly invoicing).
- **User problem & evidence:** Teams recreate the exact same operational tasks every week/month or forget repeating chores ([Asana Recurring Tasks]).
- **Smallest useful version:** "Repeat: Weekly / Biweekly / Monthly" dropdown on a card. When the card moves to the board's designated Done column (just like Asana's simple model), create a fresh clone in the first column with shifted `due_date`, copied assignees/labels/unchecked checklist items, and **no comments**.
- **What to leave out:** Complex RRULE cron expressions, generating 12 future ghost instances ahead of time, "skip holidays" calendars.
- **Needs a database change:** **Yes** (`recurrence_rule` column on `cards` + `done_column_id` or last-column convention).
- **Needs an outside account or secret:** **No**
- **Effort:** **M**
- **Risk:** Medium. Needs clear protection against accidentally spawning duplicates if someone drags a card Done → In Progress → Done twice.

---

## 4. Board Templates by Profession (7 Teams)

All templates use **exact column names** and realistic starter cards that work in Flowboard **today**—and note in parentheses where upcoming features (Labels `#2`, Checklists `#4`, Cover Images `#1`, Approvals `#5`) make them shine even more.

### 1. Designers & Creative Studios — *Design Production*
- **Columns:** `Briefs & Backlog` | `Exploration` | `In Progress` | `Internal Review` | `Client Review` | `Changes Requested` | `Approved & Delivered`
- **Starter cards:**
  - `Brand Refresh — Homepage Hero` *(add cover image + Figma link + checklist: Desktop 1440, Mobile 390, Export SVG/PNG)*
  - `Q1 Campaign Ad Set (3 sizes)` *(approval state: Needs review)*
  - `Typography & Color Direction Board` *(add R2 moodboard images)*
  - `Packaging Dieline v1` *(checklist: Bleed check, Barcode safe zone, CMYK export)*
  - `Kickoff Brief: Client Goals & Assets` *(Google Drive link attached)*

### 2. Marketing & Content Teams — *Content Calendar & Campaigns*
- **Columns:** `Ideas` | `Briefed` | `Drafting` | `Review & Legal` | `Scheduled` | `Published`
- **Starter cards:**
  - `Monthly Newsletter — Product Highlights` *(label: Email; checklist: Subject line, Copy edit, Links QA, Test send)*
  - `Blog: Customer Story Case Study` *(label: Blog; Google Doc link)*
  - `Instagram Carousel: 5 Quick Tips` *(label: Social; cover image preview)*
  - `Launch Announcement Video Script` *(label: Video; approval state: Needs review)*
  - `Paid Ad Creative Refresh` *(label: Paid Ads)*

### 3. Event Planners — *Event Runbook*
- **Columns:** `Planning & Research` | `Vendors & Quotes` | `Booked & Confirmed` | `Logistics & Comms` | `Day-Of Checklist` | `Post-Event Wrap`
- **Starter cards:**
  - `Venue Contract & Floor Plan` *(checklist: Capacity confirmed, Deposit paid, Insurance cert, Load-in times)*
  - `Catering & Dietary Counts` *(due 14 days pre-event; Google Sheet link)*
  - `AV & Stage Run-of-Show` *(checklist: Mic check, Slide deck backup, Recording test)*
  - `Speaker Bios & Headshots` *(add speaker headshots as covers)*
  - `Attendee Reminder Email (48h before)`
  - `Post-Event Feedback Survey & Photos`

### 4. Agencies with Clients — *Client Delivery Hub*
- **Columns:** `Client Requests` | `Scoped & Ready` | `In Production` | `Ready for Client Review` | `Revisions` | `Approved` | `Handed Off`
- **Starter cards:**
  - `Kickoff Call Notes & Brand Guidelines` *(Google Drive link)*
  - `Deliverable 1: Landing Page Design` *(Figma link + approval state: Needs review)*
  - `Deliverable 2: Social Launch Pack` *(cover image + image versions)*
  - `Copy Deck — Website Refresh` *(Google Doc link)*
  - `Scope Check & Sign-Off Log` *(internal-only comment thread once #13 ships)*

### 5. Operations & HR — *New Hire Onboarding*
- **Columns:** `Offer Accepted` | `Pre-Boarding` | `Day 1` | `Week 1–2` | `30 / 60 / 90 Check-Ins` | `Complete`
- **Starter cards:**
  - `Paperwork & Payroll Setup` *(checklist: Signed offer, Tax form, Direct deposit, Handbook signed)*
  - `Hardware & Tool Access` *(checklist: Laptop shipped, Email created, Flowboard invite, Google Drive folders)*
  - `Day 1 Welcome Schedule` *(Google Doc link)*
  - `Compliance & Security Training`
  - `30-Day Manager Check-In` *(recurring template pattern for every hire)*

### 6. Freelancers — *Client & Business Pipeline*
- **Columns:** `Leads` | `Proposal Sent` | `Active Work` | `Waiting on Client` | `Approved` | `Invoiced & Paid`
- **Starter cards:**
  - `New Lead — Discovery Call Notes` *(priority: Medium)*
  - `Website Redesign Proposal` *(Google Doc link; due date for follow-up)*
  - `Active Deliverable — Logo Concepts` *(cover image + Figma link + approval state: Needs review)*
  - `Revision Round 1 Feedback` *(waiting on client)*
  - `Monthly Retainer Invoice` *(recurring once #15 ships)*

### 7. Education & Training — *Course & Module Planner*
- **Columns:** `Curriculum Ideas` | `Lesson Planning` | `Materials Ready` | `In Class / Assigned` | `Grading & Review` | `Completed`
- **Starter cards:**
  - `Course Syllabus & Schedule` *(Google Doc link)*
  - `Week 1: Intro Slides & Reading List` *(checklist: Slides done, PDF readings linked, Quiz drafted)*
  - `Week 2: Workshop Activity` *(label: Lab)*
  - `Midterm Project Rubric` *(approval state: Approved)*
  - `Final Presentations — Feedback Notes`

---

## 5. Top 5 to Build First (with Reasons)

Build these **five `S`-effort features first**. Every single one requires **zero external accounts/secrets**, carries **low risk**, works cleanly inside Flowboard's private-by-default model, and delivers immediate value across non-software professions:

1. **Card Cover Images & Gallery Toggle (#1)** — Instant visual identity for designers, marketers, agencies, and event planners using the private R2 images Flowboard *already* stores. Turns Flowboard from a text-only board into something creative teams actually enjoy opening.
2. **Labels / Color-Coded Tags (#2)** — The highest-leverage missing primitive across all 7 professions. Eliminates cramped titles and integrates directly with tonight's new single Filter menu.
3. **Assignment & Approval Inbox Notifications (#3)** — Fixes a real broken loop today: people can be assigned cards, yet never learn about it in their inbox. Builds trust immediately before adding more workflow states.
4. **Flat Card Checklists (#4)** — Non-software workflows (event setup, HR onboarding, content QA, print prep) are step-driven. A simple flat checklist with a `3/5` badge replaces awkward workaround cards and buried descriptions.
5. **Card Approval States (#5)** — Gives designers, agencies, and marketing teams real `Needs review` / `Changes requested` / `Approved` sign-off with an audit trail in existing activity history—and lays the foundation for Image Versions (#9), Visual Proofing (#10), and Client Review Links (#12) next.

*(Quick follow-on: **#6 Built-In Profession Templates** needs zero database changes and can ship in parallel or right after #2/#4 so templates come pre-populated with labels and checklists. **#8 Figma On-Demand Embeds** is also `S` effort with zero DB change/secrets if you want an extra designer-focused quick win.)*

---

## 6. What I Would NOT Build

| Do NOT Build | Why |
| :--- | :--- |
| **Figma OAuth app, Embed API (`postMessage`), or `GET /v1/oembed` proxy** | Forces the owner to configure/maintain an OAuth app and secrets, adds browser-origin fragility, and gives little benefit over client-side `embed.figma.com` URLs + "Open in Figma" fallback. |
| **Slack / GitHub / GitLab / Jira / Zapier integrations & webhooks** | Requires external apps/secrets, targets software teams primarily (not Flowboard's target audience), and creates high ongoing support overhead. |
| **Freehand canvas / Milanote-style infinite moodboard** | Competes head-on with Milanote/FigJam, explodes front-end complexity, and confuses non-technical clients (verified in Reddit design threads). |
| **Video frame-accurate proofing & multi-page PDF markup** | Frame.io and Ziflow spend huge engineering budgets on transcoding, streaming, and multi-page annotation. R2 image proofing covers 80% of small-team creative needs at 10% of the cost. |
| **Multi-stage conditional approval routing (Ziflow-style)** | Overkill for small teams on free/cheap plans. A single card-level approval state (`Needs review` / `Changes requested` / `Approved`) keeps workflows understandable. |
| **Full Notion-style rich-text block editor or relational custom fields** | Huge build/maintenance cost and invites over-customization fatigue—the exact thing non-tech teams complain about in Notion and Airtable. |
| **Social auto-publishing (CoSchedule-style)** | Requires per-network OAuth approvals (Meta, LinkedIn, X, TikTok), API costs, and token maintenance. Stay a calm planning/review workspace, not a scheduler. |
| **Time tracking, invoicing, or WIP limits** | Different product categories (Harvest/Toggl, Stripe) or software-agile concepts that add UI clutter for creative, event, HR, and education teams. |
| **Anonymous public board links or full client portals in v1** | High security/leakage risk against Flowboard's private-by-default model. When ready for client review, ship **single-card expiring review links (#12)** paired with **internal-by-default comments (#13)**. |

---

## 7. Verified on the Web vs. My Own Judgement

### Verified Directly on the Web
- **Figma Embed Kit 2.0 rules:** `embed.figma.com/{design|board|proto|slides|deck}/{file_key}` URL format, required `embed-host` param, optional `node-id`, `starting-point-node-id`, `page-id`, `page-selector`, `mode=dev`, `theme`, `hide-ui`, `footer`, `scaling` params; Storage Access API usage; OAuth `client-id` + registered embed origins required only for the Embed API (`postMessage`); legacy `www.figma.com/embed` losing Embed API support.
- **Figma oEmbed API rule:** `GET https://api.figma.com/v1/oembed` (oEmbed 1.0) is a Tier 3 REST endpoint requiring the `file_metadata:read` scope.
- **Figma embed permission/browser limits:** Public ("Anyone with the link" + "Can view") embeds need no Figma login; private files require login + explicit access; password-protected files block/hide inline previews; browser-only; third-party cookie prompts; reported logged-in HTTP 500/401 `refreshOnReadyForEmbed` bug.
- **Competitor capabilities:**
  - *Air:* visual proofing, version stacking, approval statuses with audit trail, gallery/table/kanban board views.
  - *Filestage, Ziflow, Frame.io v4:* pinned/contextual comments, side-by-side/version stacking, guest review links with zero account signup (Frame.io v4 asks name + email on first comment; guest reviewers can't edit/delete prior-session comments after closing).
  - *Milanote:* nested visual boards, web clipper, Pexels library, contextual comments, client sharing, 100+ templates.
  - *Trello:* card covers (banner/full-height), checklists, labels, templates, Premium calendar view.
  - *Asana:* 3-state approval tasks (`Approved` / `Request changes` / `Rejected`), intake forms, task/project templates, recurring tasks regenerating on completion, inbox notifications.
  - *Basecamp:* internal/hidden-from-clients by default, including template-level visibility settings.
  - *Notion / Airtable / monday.com:* gallery views with image covers, native forms, board/calendar views, guest/interface sharing patterns.
  - *CoSchedule:* marketing calendar, relative campaign templates, task approvers.
- **User sentiment & pain points (Reddit & Figma Community):** Vague design feedback without pins; non-tech clients bouncing from complex visual portals; Trello becoming cluttered on scaling content calendars; Airtable's spreadsheet learning curve; Notion's passive due-date reminders, blank-page setup, 16:9 gallery cropping, and cover-inside-page annoyance; Asana notification fatigue and subtask reminder gaps; Figma iframe cookie/login/localhost/500 issues.

### My Own Product Judgement
- **The specific ranking order (1–15)** and **Top 5 to build first** recommendation.
- **Effort (`S`/`M`/`L`), Risk ratings, and DB-change flags** (estimated from the brief—items marked `No*` should be verified against your actual Postgres schema for enum constraints).
- **Smallest useful versions** and **"What to leave out"** cuts tailored to a very small team on free/cheap Cloudflare/Postgres/R2 plans.
- **Board template column names and starter cards** for the 7 professions (synthesized from competitor templates and Reddit workflows, adapted to Flowboard's current card model).
- **The "What NOT to build" list** and sequencing (#5, #9, #10, and #13 before #12 Client Review Links).
