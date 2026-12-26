# Maintaining guided tours

Write steps in apps/web/src/lib/tours.ts. Use one short title and one or two sentences per step. Name the action and describe its result. Attach a literal data-tour value to the real button or link, or pass tour to its shared trigger. Use editOnly for card changes and manageOnly for board administration. For a closed phone sidebar, supply fallback and fallbackBody pointing to navigation. Missing controls are skipped. Keep the welcome sequence within seven steps on a populated board.

Add a matching release in the Settings release notes panel. Register its ID in GUIDE_IDS in packages/contracts and extend the SQL check with a new additive migration. Set the server release date and eligible release in the guides route at publication. Regenerate OpenAPI and embedded migrations, then run the web, contract, guide, auth matrix and browser tests. Verify on a narrow phone with a Viewer and on desktop with an Owner. Confirm that opening a tour never submits a work form.

A browser remembers each outcome under the signed-in account ID. A successful eligibility read retries missing receipts after an upgrade. If the read fails, automatic prompts wait for a later load. Manual replay remains available. The first saved outcome wins, so replaying cannot erase the original choice.

The confirmed first-tour cutoff is 2026-12-26 00:00 UTC. People who joined at or after that instant have never had a tour, so they qualify for welcome. Earlier accounts qualify for plan-and-link. Keep this boundary separate from the date shown in release notes.

Before releasing a tour change, build the static site (`NEXT_EXPORT=true npm run build:web`) and run `node scripts/e2e/tour-export.mjs`. It starts tours from Projects, Inbox and Settings on the built site.
