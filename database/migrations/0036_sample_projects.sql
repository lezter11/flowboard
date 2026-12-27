ALTER TABLE projects ADD COLUMN is_sample BOOLEAN NOT NULL DEFAULT FALSE;
CREATE FUNCTION protect_sample_flag() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_sample IS DISTINCT FROM OLD.is_sample THEN
    RAISE EXCEPTION 'Sample status is permanent';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_sample_flag BEFORE UPDATE ON projects
FOR EACH ROW EXECUTE FUNCTION protect_sample_flag();


-- One practice project per workspace, whatever a future caller forgets to check.
CREATE UNIQUE INDEX one_sample_per_workspace ON projects (workspace_id) WHERE is_sample;

-- Actor-scoped invitation receipts can belong to any invitee. Restrict
-- erasure to matching outcomes without scanning unrelated tenants' retries.
CREATE INDEX sample_actor_receipt_project ON idempotency_receipts
  ((response_body->'data'->>'projectId')) WHERE scope_type='actor';
