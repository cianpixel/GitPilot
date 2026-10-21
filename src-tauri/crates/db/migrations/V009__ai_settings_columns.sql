-- Migration V009: Per-provider AI settings columns.

-- Explicit commit-message language. `NULL` means "auto": follow the
-- language of the repository's recent commits, else English.
ALTER TABLE ai_settings_v2 ADD COLUMN commit_message_language TEXT;

-- Configurable style-learning budget. Style learning used to hard-code
-- 30 commits *with* their bodies, which dominates the prompt. Bodies
-- teach the repo's explanation style but cost the most tokens, so
-- small-context local models can turn them off.
ALTER TABLE ai_settings_v2 ADD COLUMN style_history_count INTEGER NOT NULL DEFAULT 5;

ALTER TABLE ai_settings_v2 ADD COLUMN style_include_bodies INTEGER NOT NULL DEFAULT 1;

-- Configurable diff payload shape. Git's default 3-line context drags
-- 6 unchanged lines per edit into the prompt, and whole-file dumps for
-- new files are the biggest single token sink.
ALTER TABLE ai_settings_v2 ADD COLUMN diff_context_lines INTEGER NOT NULL DEFAULT 3;

ALTER TABLE ai_settings_v2 ADD COLUMN diff_max_new_file_lines INTEGER NOT NULL DEFAULT 0;
