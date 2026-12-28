-- Only newly approved connections can receive cards:change.
--
-- Quiet-time run:
--   The migration runner wraps each file in a single transaction (BEGIN ... COMMIT).
--   DROP CONSTRAINT takes ACCESS EXCLUSIVE until commit, so splitting ADD CONSTRAINT
--   into NOT VALID + VALIDATE CONSTRAINT inside this file would NOT release locks
--   earlier or unblock concurrent reads/writes. Run during a quiet window; the three
--   OAuth tables hold only short-lived/active metadata, and lock_timeout aborts cleanly
--   if traffic holds locks past 5 seconds.
--
-- Rollback before reverting API/Worker to a version predating cards:change:
--   Older Zod schemas reject 'cards:change' and cap scopes at 5 (connections/requests)
--   or 4 (access tokens). Before rolling back the application, clear/revoke grants
--   carrying 'cards:change':
--     UPDATE mcp_oauth_authorization_requests
--       SET decided_at = COALESCE(decided_at, clock_timestamp()),
--           state = NULL, session_hash = NULL, csrf_hash = NULL,
--           browser_binding_hash = repeat('0', 64)
--       WHERE 'cards:change' = ANY(scopes) AND decided_at IS NULL;
--     UPDATE mcp_oauth_connections
--       SET revoked_at = COALESCE(revoked_at, clock_timestamp()),
--           revocation_reason = COALESCE(revocation_reason, 'rollback_cards_change')
--       WHERE 'cards:change' = ANY(scopes) AND revoked_at IS NULL;
--     UPDATE mcp_oauth_access_tokens
--       SET revoked_at = COALESCE(revoked_at, clock_timestamp())
--       WHERE 'cards:change' = ANY(scopes) AND revoked_at IS NULL;
--     UPDATE personal_access_tokens
--       SET revoked_at = COALESCE(revoked_at, clock_timestamp()),
--           updated_at = clock_timestamp()
--       WHERE 'cards:change' = ANY(scopes) AND revoked_at IS NULL;
--   After those updates, the schema itself may stay forward-only because the older
--   scope rules are a strict subset of these constraints.
SET LOCAL lock_timeout = '5s';
ALTER TABLE mcp_oauth_authorization_requests
  DROP CONSTRAINT IF EXISTS mcp_oauth_authorization_requests_scopes_check,
  ADD CONSTRAINT mcp_oauth_authorization_requests_scopes_check CHECK (
    cardinality(scopes) BETWEEN 1 AND 6
    AND scopes <@ ARRAY['projects:read','boards:read','cards:read','cards:create','cards:change','offline_access']::TEXT[]
  );
ALTER TABLE mcp_oauth_connections
  DROP CONSTRAINT IF EXISTS mcp_oauth_connections_scopes_check,
  ADD CONSTRAINT mcp_oauth_connections_scopes_check CHECK (
    cardinality(scopes) BETWEEN 1 AND 6
    AND scopes <@ ARRAY['projects:read','boards:read','cards:read','cards:create','cards:change','offline_access']::TEXT[]
  );
ALTER TABLE mcp_oauth_access_tokens
  DROP CONSTRAINT IF EXISTS mcp_oauth_access_tokens_scopes_check,
  ADD CONSTRAINT mcp_oauth_access_tokens_scopes_check CHECK (
    cardinality(scopes) BETWEEN 1 AND 5
    AND scopes <@ ARRAY['projects:read','boards:read','cards:read','cards:create','cards:change']::TEXT[]
  );
