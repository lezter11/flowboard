SET LOCAL lock_timeout = '3s';
ALTER TABLE project_invitations ADD COLUMN IF NOT EXISTS board_ids text[];
