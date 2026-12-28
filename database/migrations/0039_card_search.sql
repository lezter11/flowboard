-- The migration runner wraps each file in a transaction. Run at a quiet time:
-- card edits pause until commit while the two trigram indexes are built.
SET LOCAL lock_timeout = '5s';

-- Supabase may already have pg_trgm in extensions. Resolve its actual schema
-- without changing search_path or moving an existing extension.
-- Use a stable schema on fresh databases. A disposable per-test schema
-- must never own an extension used by indexes in other schemas.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
      CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
    ELSE
      CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
    END IF;
  END IF;
END $$;

DO $$
DECLARE
  trgm_schema name;
BEGIN
  SELECT n.nspname INTO STRICT trgm_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_cards_active_title_trgm ON cards
    USING gin (title %I.gin_trgm_ops)
    WHERE state = ''active'' AND duplicate_of_card_id IS NULL', trgm_schema);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_cards_active_description_trgm ON cards
    USING gin (description %I.gin_trgm_ops)
    WHERE state = ''active'' AND duplicate_of_card_id IS NULL', trgm_schema);
END $$;
