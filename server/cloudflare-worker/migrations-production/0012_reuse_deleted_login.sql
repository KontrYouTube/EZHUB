-- Old and new accounts may share a historical login but must have distinct principal IDs.
ALTER TABLE users ADD COLUMN archived_username TEXT;
ALTER TABLE cashiers ADD COLUMN archived_username TEXT;
