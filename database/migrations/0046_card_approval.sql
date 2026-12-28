-- Run at a quiet time. DDL holds locks on cards until commit.
SET LOCAL lock_timeout = '3s';
-- Inherits the cards table's existing runtime-only privileges.
ALTER TABLE cards ADD COLUMN IF NOT EXISTS approval jsonb;

-- A later edit must not present revised work as already approved.
CREATE OR REPLACE FUNCTION clear_old_card_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.state = 'purged' OR
     (NEW.title, NEW.description, NEW.priority, NEW.due_date, NEW.document_links)
       IS DISTINCT FROM
     (OLD.title, OLD.description, OLD.priority, OLD.due_date, OLD.document_links) THEN
    NEW.approval := NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION clear_old_card_approval() FROM PUBLIC;
CREATE OR REPLACE TRIGGER clear_old_card_approval BEFORE UPDATE ON cards
FOR EACH ROW WHEN (OLD.approval IS NOT NULL) EXECUTE FUNCTION clear_old_card_approval();
