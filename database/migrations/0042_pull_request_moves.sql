SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS board_pr_moves (
  board_id text PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  configured_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  opened text,
  merged text,
  revision text NOT NULL,
  FOREIGN KEY (opened, board_id) REFERENCES columns(id, board_id) ON DELETE SET NULL (opened),
  FOREIGN KEY (merged, board_id) REFERENCES columns(id, board_id) ON DELETE SET NULL (merged)
);
DO $$
DECLARE account text;
BEGIN
  EXECUTE format('REVOKE ALL ON %I.board_pr_moves FROM PUBLIC', current_schema());
  FOREACH account IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = account) THEN
      EXECUTE format('REVOKE ALL ON %I.board_pr_moves FROM %I', current_schema(), account);
    END IF;
  END LOOP;
END $$;
