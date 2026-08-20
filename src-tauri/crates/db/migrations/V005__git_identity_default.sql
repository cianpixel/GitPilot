-- Add is_default flag to git_identities so users can designate a default author.

ALTER TABLE git_identities ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_git_identities_default ON git_identities(is_default DESC);
