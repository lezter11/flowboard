-- A receipt is private to one account. Replaying a guide never resets its first receipt.
CREATE TABLE user_guides (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guide_id TEXT NOT NULL CHECK (guide_id IN ('welcome', 'plan-and-link', 'card-workflow', 'board-management', 'collaboration')),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'skipped', 'dismissed')),
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, guide_id)
);
