CREATE TABLE devices (
 id TEXT PRIMARY KEY, hwid TEXT NOT NULL UNIQUE, machine_name TEXT NOT NULL,
 number INTEGER NOT NULL UNIQUE, approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
 deleted_at TEXT, signing_secret TEXT, credentials_version INTEGER NOT NULL DEFAULT 0,
 ip_address TEXT NOT NULL DEFAULT '', mac_address TEXT NOT NULL DEFAULT '',
 agent_version TEXT NOT NULL DEFAULT '0.0.0', hardware TEXT NOT NULL DEFAULT '{}',
 last_seen_at TEXT, network TEXT, shell_version TEXT NOT NULL DEFAULT '0.0.0',
 maintenance INTEGER NOT NULL DEFAULT 0 CHECK(maintenance IN(0,1))
);
CREATE TABLE users(
 id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 password_hash TEXT, role TEXT NOT NULL CHECK(role IN ('member','admin')),
 banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN(0,1)), deleted_at TEXT,
 display_name TEXT NOT NULL, auth_version INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 account_edit_id TEXT,
 CHECK(length(username) BETWEEN 3 AND 32 AND username=lower(username) AND username GLOB '[a-z0-9]*' AND username NOT GLOB '*[^a-z0-9._-]*'),
 CHECK(username<>'admin' OR role='admin')
);
CREATE TABLE sessions(
 id TEXT PRIMARY KEY, pc_id TEXT NOT NULL REFERENCES devices(id), user_id TEXT NOT NULL REFERENCES users(id),
 started_at TEXT NOT NULL, ended_at TEXT, end_reason TEXT, private_admin INTEGER NOT NULL DEFAULT 0 CHECK(private_admin IN (0,1))
);
CREATE UNIQUE INDEX sessions_open_pc ON sessions(pc_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX sessions_open_player ON sessions(user_id) WHERE ended_at IS NULL AND private_admin=0;
CREATE TABLE user_tokens(
 token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),pc_id TEXT NOT NULL REFERENCES devices(id),
 session_id TEXT NOT NULL REFERENCES sessions(id),auth_version INTEGER NOT NULL,expires_at TEXT NOT NULL,
 UNIQUE(user_id,pc_id)
);
CREATE TABLE admin_tokens(
 token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),auth_version INTEGER NOT NULL,
 created_at TEXT NOT NULL,last_used_at TEXT NOT NULL
);
CREATE TABLE refresh_tokens(
 token_hash TEXT PRIMARY KEY,pc_id TEXT NOT NULL REFERENCES devices(id),credentials_version INTEGER NOT NULL,
 expires_at TEXT NOT NULL,used_at TEXT
);
CREATE INDEX refresh_pc ON refresh_tokens(pc_id);
CREATE TABLE auth_attempts(
 scope TEXT NOT NULL, window_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
 PRIMARY KEY(scope)
);
CREATE TABLE auth_replays(
 pc_id TEXT NOT NULL,timestamp TEXT NOT NULL,signature TEXT NOT NULL, expires_at INTEGER NOT NULL,
 PRIMARY KEY(pc_id,timestamp,signature)
);
CREATE TABLE auth_events(
 id TEXT PRIMARY KEY,kind TEXT NOT NULL,user_id TEXT REFERENCES users(id),pc_id TEXT REFERENCES devices(id),
 at TEXT NOT NULL,detail TEXT
);
CREATE INDEX auth_events_at ON auth_events(at);
