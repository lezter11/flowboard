-- Run at a quiet time. DDL holds locks on cards until commit.
SET LOCAL lock_timeout = '3s';
ALTER TABLE cards ADD COLUMN IF NOT EXISTS repeat_rule jsonb;
CREATE INDEX IF NOT EXISTS cards_repeat_due ON cards(due_date, id)
  WHERE repeat_rule IS NOT NULL AND state = 'active';

CREATE OR REPLACE FUNCTION clear_trashed_repeat() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.repeat_rule := NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION clear_trashed_repeat() FROM PUBLIC;
CREATE OR REPLACE TRIGGER clear_trashed_repeat BEFORE UPDATE OF state ON cards
  FOR EACH ROW WHEN (NEW.state <> 'active') EXECUTE FUNCTION clear_trashed_repeat();
