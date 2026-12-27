-- Per-user pinned boards (up to 5 stored boards per user, enforced under a per-user
-- advisory lock in apps/api/src/adapters/pinned-boards.ts). Additive only: older Workers ignore it.
-- Deleting a user, project, workspace, or board cascades here automatically (including sample deletion).
-- No RLS policies are enabled here, matching migrations 0001-0036; scripts/upgrade-database.mjs grants
-- SELECT, INSERT, UPDATE, DELETE to the dedicated runtime role and revokes all access from anon/authenticated.
CREATE TABLE pinned_boards (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  pinned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, board_id),
  FOREIGN KEY (board_id, project_id, workspace_id)
    REFERENCES boards(id, project_id, workspace_id) ON DELETE CASCADE
);

-- Lookup order for GET /api/v1/me/pinned-boards and FK cascade indexes.
CREATE INDEX idx_pinned_boards_user_pinned_at
  ON pinned_boards (user_id, pinned_at ASC, board_id ASC);
CREATE INDEX idx_pinned_boards_board
  ON pinned_boards (board_id);
CREATE INDEX idx_pinned_boards_project
  ON pinned_boards (project_id);
CREATE INDEX idx_pinned_boards_workspace
  ON pinned_boards (workspace_id);

-- Close default web grants before the upgrade utility grants the app login access.
REVOKE ALL ON TABLE pinned_boards FROM PUBLIC;
DO $$
DECLARE web_role text;
BEGIN
  FOR web_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I.pinned_boards FROM %I', current_schema(), web_role);
  END LOOP;
END $$;
