-- Cashiers are web-only principals. Existing users and sessions stay untouched.
CREATE TABLE cashiers (
 id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
 banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN(0,1)),
 auth_version INTEGER NOT NULL DEFAULT 1, account_edit_id TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK(length(username) BETWEEN 3 AND 32 AND username=lower(username) AND username GLOB '[a-z0-9]*' AND username NOT GLOB '*[^a-z0-9._-]*'),
 CHECK(username NOT IN ('admin','ez1','ez2','ez3','ez4','ez5'))
);
CREATE TABLE cashier_tokens(
 token_hash TEXT PRIMARY KEY,cashier_id TEXT NOT NULL REFERENCES cashiers(id),
 auth_version INTEGER NOT NULL,created_at TEXT NOT NULL,last_used_at TEXT NOT NULL
);
CREATE INDEX cashier_tokens_id ON cashier_tokens(cashier_id);
CREATE INDEX auth_attempts_window ON auth_attempts(window_at);
ALTER TABLE club_events ADD COLUMN cashier_id TEXT REFERENCES cashiers(id);
ALTER TABLE auth_events ADD COLUMN cashier_id TEXT REFERENCES cashiers(id);
ALTER TABLE admin_calls ADD COLUMN acked_by_cashier_id TEXT REFERENCES cashiers(id);