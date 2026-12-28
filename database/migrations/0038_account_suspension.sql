-- Keep the Google subject and profile reserved while the person's access is suspended.
-- Deploy the new API before using remove-account.mjs --suspend so sign-in enforces suspended_at.
SET LOCAL lock_timeout = '5s';
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
