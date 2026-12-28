SET LOCAL lock_timeout = '3s';
CREATE TABLE IF NOT EXISTS request_forms (
  board_id text PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  -- Managers can reopen settings to copy the same share link, so retain its readable token.
  token text UNIQUE
);
CREATE TABLE IF NOT EXISTS board_requests (
  card_id text PRIMARY KEY,
  board_id text NOT NULL REFERENCES request_forms(board_id) ON DELETE CASCADE,
  requester text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_title text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS request_person_time ON board_requests(requester,submitted_at DESC);
CREATE INDEX IF NOT EXISTS request_board_time ON board_requests(board_id,submitted_at DESC);
DO $$
DECLARE web_role text;
BEGIN
  EXECUTE format('REVOKE ALL ON %I.request_forms, %I.board_requests FROM PUBLIC', current_schema(), current_schema());
  FOR web_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
    EXECUTE format('REVOKE ALL ON %I.request_forms, %I.board_requests FROM %I', current_schema(),current_schema(),web_role);
  END LOOP;
END $$;
