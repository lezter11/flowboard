-- GitHub pull requests on cards, fed by one signed webhook per project. Additive only: the previous
-- Worker never reads these tables, and 0028 stays reserved for private documents.
-- All tables arrive in this one transaction, so the API checks for project_github_connections alone.

CREATE TABLE project_github_connections (
  -- Part of the public webhook address. It identifies a connection and grants nothing by itself.
  id TEXT PRIMARY KEY CHECK (id ~ '^ghc_[a-f0-9-]{36}$'),
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  -- The webhook secret itself is never stored. It is derived from a Worker-only key, this row's id and
  -- this random salt. secret_key_id is a one-way fingerprint that shows when the Worker key changed.
  secret_salt TEXT CHECK (secret_salt ~ '^[a-f0-9]{64}$'),
  secret_key_id TEXT CHECK (secret_key_id ~ '^[a-f0-9]{16}$'),
  secret_set_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  secret_set_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Lowercase owner/name. Empty means any repository that signs with the secret.
  repositories TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(repositories) <= 20),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  last_delivery_at TIMESTAMPTZ,
  last_delivery_result TEXT CHECK (last_delivery_result IN (
    'ping', 'updated', 'no_card', 'repository_not_listed', 'public_fork', 'project_archived')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disconnected_at TIMESTAMPTZ,
  CONSTRAINT fk_github_connection_project FOREIGN KEY (project_id, workspace_id)
    REFERENCES projects (id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT ck_github_connection_state CHECK (
    (status = 'active' AND secret_salt IS NOT NULL AND secret_key_id IS NOT NULL AND disconnected_at IS NULL)
    OR (status = 'disconnected' AND secret_salt IS NULL AND secret_key_id IS NULL AND disconnected_at IS NOT NULL)),
  CONSTRAINT ck_github_connection_delivery CHECK ((last_delivery_at IS NULL) = (last_delivery_result IS NULL))
);
CREATE UNIQUE INDEX uq_github_connection_active_project
  ON project_github_connections (project_id) WHERE status = 'active';
CREATE INDEX idx_github_connection_disconnected
  ON project_github_connections (disconnected_at) WHERE status = 'disconnected';

-- Processed deliveries, for replay protection. X-GitHub-Delivery is not covered by GitHub's signature,
-- so the hash of the signed body is unique as well: a copied body with a new delivery id is refused.
CREATE TABLE github_webhook_deliveries (
  connection_id TEXT NOT NULL REFERENCES project_github_connections(id) ON DELETE CASCADE,
  delivery_id TEXT NOT NULL CHECK (delivery_id ~ '^[a-f0-9-]{36}$'),
  body_sha256 TEXT NOT NULL CHECK (body_sha256 ~ '^[a-f0-9]{64}$'),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (connection_id, delivery_id),
  CONSTRAINT uq_github_delivery_body UNIQUE (connection_id, body_sha256)
);
CREATE INDEX idx_github_deliveries_received ON github_webhook_deliveries (received_at);

-- One row per pull request that names at least one card. Survives a disconnect: it is card history.
CREATE TABLE github_pull_requests (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  -- GitHub's numeric id stays the same when a repository is renamed or moved.
  repository_id BIGINT NOT NULL CHECK (repository_id > 0),
  repository TEXT NOT NULL CHECK (char_length(repository) BETWEEN 3 AND 201),
  number INTEGER NOT NULL CHECK (number > 0),
  url TEXT NOT NULL CHECK (url LIKE 'https://github.com/%'),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  state TEXT NOT NULL CHECK (state IN ('open', 'draft', 'merged', 'closed')),
  author_login TEXT CHECK (char_length(author_login) BETWEEN 1 AND 100),
  github_updated_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_github_pr_project FOREIGN KEY (project_id, workspace_id)
    REFERENCES projects (id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT uq_github_pr_number UNIQUE (project_id, repository_id, number),
  CONSTRAINT uq_github_pr_context UNIQUE (id, project_id, workspace_id)
);
CREATE INDEX idx_github_pr_updated ON github_pull_requests (updated_at);

CREATE TABLE card_pull_requests (
  card_id TEXT NOT NULL,
  pull_request_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (card_id, pull_request_id),
  -- Both sides carry the same project and workspace, so a cross-project link cannot be stored.
  CONSTRAINT fk_card_pr_card FOREIGN KEY (card_id, project_id, workspace_id)
    REFERENCES cards (id, project_id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT fk_card_pr_pull_request FOREIGN KEY (pull_request_id, project_id, workspace_id)
    REFERENCES github_pull_requests (id, project_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX idx_card_pr_pull_request ON card_pull_requests (pull_request_id);

-- A purged card keeps no private content. A trigger also covers a rolled-back Worker.
CREATE FUNCTION clear_purged_card_pull_requests() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH unlinked AS (
    DELETE FROM card_pull_requests WHERE card_id = NEW.id RETURNING pull_request_id
  )
  DELETE FROM github_pull_requests pr USING unlinked u
  WHERE pr.id = u.pull_request_id AND NOT EXISTS (
    SELECT 1 FROM card_pull_requests other WHERE other.pull_request_id = pr.id AND other.card_id <> NEW.id
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER clear_purged_card_pull_requests
AFTER UPDATE OF state ON cards
FOR EACH ROW
WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state = 'purged')
EXECUTE FUNCTION clear_purged_card_pull_requests();
