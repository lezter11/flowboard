SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS daily_summary (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  timezone text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  unsubscribe_key text UNIQUE CHECK (unsubscribe_key IS NULL OR (enabled AND length(unsubscribe_key)=64)),
  last_day date
);
CREATE TABLE IF NOT EXISTS summary_budget (
  day date PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);
DO $$
DECLARE target text;
BEGIN
  EXECUTE format('REVOKE ALL ON %I.daily_summary, %I.summary_budget FROM PUBLIC',current_schema(),current_schema());
  FOREACH target IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname=target) THEN
      EXECUTE format('REVOKE ALL ON %I.daily_summary, %I.summary_budget FROM %I', current_schema(),current_schema(),target);
    END IF;
  END LOOP;
END $$;
