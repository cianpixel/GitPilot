-- Migration V010: Add local_path column to sftp_profiles
ALTER TABLE sftp_profiles ADD COLUMN local_path TEXT;

