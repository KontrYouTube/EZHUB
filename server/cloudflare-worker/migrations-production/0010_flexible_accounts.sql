-- Expand device/player and administrator account names without losing any row, tokens or foreign keys.
-- D1 migrations execute in a transaction. Keep all foreign key checks enabled.
-- Rename originals so SQLite retains their original FK relationships while new tables are populated.
ALTER TABLE users RENAME TO old_0010_users;
ALTER TABLE sessions RENAME TO old_0010_sessions;
ALTER TABLE user_tokens RENAME TO old_0010_user_tokens;
ALTER TABLE admin_tokens RENAME TO old_0010_admin_tokens;
ALTER TABLE auth_events RENAME TO old_0010_auth_events;
ALTER TABLE admin_calls RENAME TO old_0010_admin_calls;
ALTER TABLE player_prefs RENAME TO old_0010_player_prefs;
ALTER TABLE session_events RENAME TO old_0010_session_events;
ALTER TABLE game_launch_reports RENAME TO old_0010_game_launch_reports;
ALTER TABLE club_events RENAME TO old_0010_club_events;
CREATE TABLE users(
 id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 password_hash TEXT, role TEXT NOT NULL CHECK(role IN ('member','admin')),
 banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN(0,1)), deleted_at TEXT,
 display_name TEXT NOT NULL, auth_version INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 account_edit_id TEXT,
 CHECK(length(username) BETWEEN 3 AND 32 AND username=lower(username) AND username GLOB '[a-z0-9]*' AND username NOT GLOB '*[^a-z0-9._-]*'),
 CHECK(username<>'admin' OR (role='admin' AND banned=0 AND deleted_at IS NULL))
);
CREATE TABLE sessions(
 id TEXT PRIMARY KEY, pc_id TEXT NOT NULL REFERENCES devices(id), user_id TEXT NOT NULL REFERENCES users(id),
 started_at TEXT NOT NULL, ended_at TEXT, end_reason TEXT, private_admin INTEGER NOT NULL DEFAULT 0 CHECK(private_admin IN (0,1))
);
CREATE TABLE user_tokens(
 token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),pc_id TEXT NOT NULL REFERENCES devices(id),
 session_id TEXT NOT NULL REFERENCES sessions(id),auth_version INTEGER NOT NULL,expires_at TEXT NOT NULL,
 UNIQUE(user_id,pc_id)
);
CREATE TABLE admin_tokens(
 token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),auth_version INTEGER NOT NULL,
 created_at TEXT NOT NULL,last_used_at TEXT NOT NULL
);
CREATE TABLE auth_events(
 id TEXT PRIMARY KEY,kind TEXT NOT NULL,user_id TEXT REFERENCES users(id),pc_id TEXT REFERENCES devices(id),
 at TEXT NOT NULL,detail TEXT
);
ALTER TABLE auth_events ADD COLUMN cashier_id TEXT REFERENCES cashiers(id);
CREATE TABLE admin_calls(id TEXT PRIMARY KEY,pc_id TEXT NOT NULL REFERENCES devices(id),user_id TEXT REFERENCES users(id),username TEXT,category TEXT NOT NULL,message TEXT,source TEXT NOT NULL,at TEXT NOT NULL,received_at TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('open','acked','resolved')),acked_at TEXT,acked_by TEXT REFERENCES users(id),resolved_at TEXT,idempotency_key TEXT,UNIQUE(pc_id,at),UNIQUE(pc_id,idempotency_key));
ALTER TABLE admin_calls ADD COLUMN acked_by_cashier_id TEXT REFERENCES cashiers(id);
CREATE TABLE player_prefs(user_id TEXT PRIMARY KEY REFERENCES users(id),prefs_json TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE session_events(session_id TEXT NOT NULL REFERENCES sessions(id),event_id TEXT NOT NULL,pc_id TEXT NOT NULL REFERENCES devices(id),type TEXT NOT NULL,at TEXT NOT NULL,data_json TEXT,PRIMARY KEY(session_id,event_id));
CREATE TABLE game_launch_reports(id TEXT PRIMARY KEY,pc_id TEXT NOT NULL REFERENCES devices(id),user_id TEXT NOT NULL REFERENCES users(id),game_id TEXT NOT NULL,at TEXT NOT NULL,report_json TEXT NOT NULL);
CREATE TABLE club_events(id TEXT PRIMARY KEY,kind TEXT NOT NULL,user_id TEXT REFERENCES users(id),pc_id TEXT REFERENCES devices(id),at TEXT NOT NULL,detail TEXT);
ALTER TABLE club_events ADD COLUMN cashier_id TEXT REFERENCES cashiers(id);
INSERT INTO users SELECT * FROM old_0010_users;
INSERT INTO sessions SELECT * FROM old_0010_sessions;
INSERT INTO user_tokens SELECT * FROM old_0010_user_tokens;
INSERT INTO admin_tokens SELECT * FROM old_0010_admin_tokens;
INSERT INTO auth_events SELECT * FROM old_0010_auth_events;
INSERT INTO admin_calls SELECT * FROM old_0010_admin_calls;
INSERT INTO player_prefs SELECT * FROM old_0010_player_prefs;
INSERT INTO session_events SELECT * FROM old_0010_session_events;
INSERT INTO game_launch_reports SELECT * FROM old_0010_game_launch_reports;
INSERT INTO club_events SELECT * FROM old_0010_club_events;
CREATE TABLE migration_0010_guard(ok INTEGER NOT NULL CHECK(ok=1));
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM users)=(SELECT count(*) FROM old_0010_users) AND NOT EXISTS(SELECT * FROM users EXCEPT SELECT * FROM old_0010_users) AND NOT EXISTS(SELECT * FROM old_0010_users EXCEPT SELECT * FROM users);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM sessions)=(SELECT count(*) FROM old_0010_sessions) AND NOT EXISTS(SELECT * FROM sessions EXCEPT SELECT * FROM old_0010_sessions) AND NOT EXISTS(SELECT * FROM old_0010_sessions EXCEPT SELECT * FROM sessions);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM user_tokens)=(SELECT count(*) FROM old_0010_user_tokens) AND NOT EXISTS(SELECT * FROM user_tokens EXCEPT SELECT * FROM old_0010_user_tokens) AND NOT EXISTS(SELECT * FROM old_0010_user_tokens EXCEPT SELECT * FROM user_tokens);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM admin_tokens)=(SELECT count(*) FROM old_0010_admin_tokens) AND NOT EXISTS(SELECT * FROM admin_tokens EXCEPT SELECT * FROM old_0010_admin_tokens) AND NOT EXISTS(SELECT * FROM old_0010_admin_tokens EXCEPT SELECT * FROM admin_tokens);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM auth_events)=(SELECT count(*) FROM old_0010_auth_events) AND NOT EXISTS(SELECT * FROM auth_events EXCEPT SELECT * FROM old_0010_auth_events) AND NOT EXISTS(SELECT * FROM old_0010_auth_events EXCEPT SELECT * FROM auth_events);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM admin_calls)=(SELECT count(*) FROM old_0010_admin_calls) AND NOT EXISTS(SELECT * FROM admin_calls EXCEPT SELECT * FROM old_0010_admin_calls) AND NOT EXISTS(SELECT * FROM old_0010_admin_calls EXCEPT SELECT * FROM admin_calls);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM player_prefs)=(SELECT count(*) FROM old_0010_player_prefs) AND NOT EXISTS(SELECT * FROM player_prefs EXCEPT SELECT * FROM old_0010_player_prefs) AND NOT EXISTS(SELECT * FROM old_0010_player_prefs EXCEPT SELECT * FROM player_prefs);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM session_events)=(SELECT count(*) FROM old_0010_session_events) AND NOT EXISTS(SELECT * FROM session_events EXCEPT SELECT * FROM old_0010_session_events) AND NOT EXISTS(SELECT * FROM old_0010_session_events EXCEPT SELECT * FROM session_events);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM game_launch_reports)=(SELECT count(*) FROM old_0010_game_launch_reports) AND NOT EXISTS(SELECT * FROM game_launch_reports EXCEPT SELECT * FROM old_0010_game_launch_reports) AND NOT EXISTS(SELECT * FROM old_0010_game_launch_reports EXCEPT SELECT * FROM game_launch_reports);
INSERT INTO migration_0010_guard SELECT (SELECT count(*) FROM club_events)=(SELECT count(*) FROM old_0010_club_events) AND NOT EXISTS(SELECT * FROM club_events EXCEPT SELECT * FROM old_0010_club_events) AND NOT EXISTS(SELECT * FROM old_0010_club_events EXCEPT SELECT * FROM club_events);
DROP TABLE migration_0010_guard;
DROP TABLE old_0010_club_events;
DROP TABLE old_0010_game_launch_reports;
DROP TABLE old_0010_session_events;
DROP TABLE old_0010_player_prefs;
DROP TABLE old_0010_admin_calls;
DROP TABLE old_0010_auth_events;
DROP TABLE old_0010_admin_tokens;
DROP TABLE old_0010_user_tokens;
DROP TABLE old_0010_sessions;
DROP TABLE old_0010_users;
CREATE UNIQUE INDEX sessions_open_pc ON sessions(pc_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX sessions_open_player ON sessions(user_id) WHERE ended_at IS NULL AND private_admin=0;
CREATE INDEX auth_events_at ON auth_events(at);
CREATE INDEX calls_status ON admin_calls(status,received_at);
CREATE INDEX club_events_at ON club_events(at);
