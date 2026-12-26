-- NULL preserves the application default for existing/imported profiles.
ALTER TABLE sftp_profiles ADD COLUMN respect_gitignore INTEGER
    CHECK (respect_gitignore IS NULL OR respect_gitignore IN (0, 1));
