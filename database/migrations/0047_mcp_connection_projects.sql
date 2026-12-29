-- Forward-only. Run in a quiet window before rolling out the API.
SET LOCAL lock_timeout = '3s';
ALTER TABLE mcp_oauth_connections
  ALTER COLUMN project_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS mcp_oauth_connections_project_id_fkey,
  ADD CONSTRAINT mcp_oauth_connections_project_id_fkey FOREIGN KEY (project_id)
    REFERENCES projects(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS mcp_oauth_connection_projects (
  connection_id text NOT NULL REFERENCES mcp_oauth_connections(id) ON DELETE CASCADE,
  project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(connection_id, project_id)
);
CREATE INDEX IF NOT EXISTS mcp_connection_projects_project ON mcp_oauth_connection_projects(project_id);
REVOKE ALL ON mcp_oauth_connection_projects FROM PUBLIC;
DO $$
DECLARE account text;
BEGIN
  FOR account IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
    EXECUTE format('REVOKE ALL ON %I.mcp_oauth_connection_projects FROM %I',current_schema(),account);
  END LOOP;
  -- FOR SHARE needs an UPDATE privilege. Runtime can update only the timestamp.
  FOR account IN SELECT DISTINCT grantee FROM information_schema.table_privileges
    WHERE table_schema=current_schema() AND table_name='mcp_oauth_connections'
      AND privilege_type='INSERT' AND grantee NOT IN ('PUBLIC','anon','authenticated',current_user) LOOP
    EXECUTE format('GRANT SELECT, INSERT, DELETE, UPDATE (added_at) ON %I.mcp_oauth_connection_projects TO %I',current_schema(),account);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION copy_mcp_connection_project() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path FROM CURRENT AS $$
BEGIN
  INSERT INTO mcp_oauth_connection_projects(connection_id,project_id) VALUES (NEW.id,NEW.project_id);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION copy_mcp_connection_project() FROM PUBLIC;
CREATE OR REPLACE TRIGGER copy_mcp_connection_project AFTER INSERT ON mcp_oauth_connections
FOR EACH ROW WHEN (NEW.project_id IS NOT NULL) EXECUTE FUNCTION copy_mcp_connection_project();

INSERT INTO mcp_oauth_connection_projects(connection_id,project_id)
SELECT id,project_id FROM mcp_oauth_connections WHERE project_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- A rollback may expose only a surviving grant. Never resurrect a removed one on rerun.
CREATE OR REPLACE FUNCTION remove_mcp_connection_project() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path FROM CURRENT AS $$
BEGIN
  -- The SET NULL and CASCADE actions can fire in either order.
  UPDATE mcp_oauth_connections SET project_id=(
    SELECT min(project_id) FROM mcp_oauth_connection_projects WHERE connection_id=OLD.connection_id
  )
    WHERE id=OLD.connection_id AND (project_id=OLD.project_id OR project_id IS NULL);
  IF NOT EXISTS (SELECT FROM mcp_oauth_connection_projects WHERE connection_id=OLD.connection_id) THEN
    UPDATE mcp_oauth_connections SET revoked_at=clock_timestamp(),revocation_reason='no_projects'
      WHERE id=OLD.connection_id AND revoked_at IS NULL;
    DELETE FROM mcp_oauth_access_tokens WHERE connection_id=OLD.connection_id;
    DELETE FROM mcp_oauth_refresh_tokens WHERE connection_id=OLD.connection_id;
    DELETE FROM mcp_oauth_authorization_codes WHERE connection_id=OLD.connection_id;
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION remove_mcp_connection_project() FROM PUBLIC;
CREATE OR REPLACE TRIGGER remove_mcp_connection_project AFTER DELETE ON mcp_oauth_connection_projects
FOR EACH ROW EXECUTE FUNCTION remove_mcp_connection_project();
