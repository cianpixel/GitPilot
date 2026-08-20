-- Add is_default flag to accounts table so users can designate a default GitHub/GitLab account.

ALTER TABLE accounts ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_accounts_default ON accounts(is_default DESC);
