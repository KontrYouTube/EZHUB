-- Additive upgrade of original six-account schema. No rows or FK targets rewritten.
ALTER TABLE users ADD COLUMN account_edit_id TEXT;
