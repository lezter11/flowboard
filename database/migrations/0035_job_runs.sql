-- When each scheduled job last finished, so a stopped or failing job is noticed. One row per job; no personal data.
CREATE TABLE job_runs (
  name TEXT PRIMARY KEY CHECK (name ~ '^[a-z][a-z-]{1,40}$'),
  succeeded_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ
);
