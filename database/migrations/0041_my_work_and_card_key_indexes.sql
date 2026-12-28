-- Additive indexes for My work and GitHub exampleCardKey lookups.
-- Run at a quiet time: the migration runner wraps each file in a transaction, so
-- non-concurrent CREATE INDEX pauses writes on card_assignees and cards until commit.
-- Capture EXPLAIN (ANALYZE, BUFFERS) on a 500-user synthetic dataset before closure.
SET LOCAL lock_timeout = '5s';

-- Covers both cross-project (user_id) and single-project (user_id, project_id) My work
-- lookups and lets PostgreSQL satisfy card_id directly from the index (no heap fetch
-- on card_assignees for historical done/trashed/archived assignments).
CREATE INDEX IF NOT EXISTS idx_card_assignees_user_project_card
  ON card_assignees (user_id, project_id, card_id);

-- Prevents github.ts exampleCardKey (ORDER BY card_number LIMIT 1 scoped to one project)
-- from walking the global cards_card_number_key index across tenants or sorting every
-- card in the project just to return one example key.
CREATE INDEX IF NOT EXISTS idx_cards_active_project_card_number
  ON cards (project_id, card_number)
  WHERE state = 'active' AND duplicate_of_card_id IS NULL;
