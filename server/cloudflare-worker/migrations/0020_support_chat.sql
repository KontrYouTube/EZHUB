-- Session-scoped support chat. No changes to existing tables or generic logs.
CREATE TABLE support_chat_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('guest','staff')),
  text TEXT NOT NULL CHECK(typeof(text)='text' AND length(text) BETWEEN 1 AND 500 AND instr(text,char(0))=0),
  created_at TEXT NOT NULL,
  -- An ID names only one message, even across guest/staff directions.
  UNIQUE(session_id,id)
);
CREATE INDEX support_chat_session_time ON support_chat_messages(session_id,created_at,seq);
CREATE INDEX support_chat_rate ON support_chat_messages(session_id,direction,created_at);
CREATE INDEX support_chat_retention ON support_chat_messages(created_at);
CREATE TABLE support_chat_seen (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  through_seq INTEGER NOT NULL CHECK(typeof(through_seq)='integer' AND through_seq>=0)
);

-- Purge in the same mutation that closes or changes any session identity.
-- INSERT also handles replacement of the same session ID, even if SQLite's
-- recursive DELETE triggers are disabled. AFTER UPDATE covers closure/reopen.
CREATE TRIGGER support_chat_session_update AFTER UPDATE OF id,pc_id,user_id,ended_at,private_admin ON sessions
WHEN OLD.id IS NOT NEW.id OR OLD.pc_id IS NOT NEW.pc_id OR OLD.user_id IS NOT NEW.user_id OR OLD.ended_at IS NOT NEW.ended_at OR OLD.private_admin IS NOT NEW.private_admin
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (OLD.id,NEW.id); DELETE FROM support_chat_seen WHERE session_id IN (OLD.id,NEW.id); END;
CREATE TRIGGER support_chat_session_insert AFTER INSERT ON sessions
BEGIN
  DELETE FROM support_chat_messages WHERE session_id=NEW.id; DELETE FROM support_chat_seen WHERE session_id=NEW.id; END;
CREATE TRIGGER support_chat_session_delete AFTER DELETE ON sessions
BEGIN
  DELETE FROM support_chat_messages WHERE session_id=OLD.id; DELETE FROM support_chat_seen WHERE session_id=OLD.id; END;

-- Auth/seat revocation must also erase chat even if a session end has not yet
-- happened. Keep changes scoped to exactly the affected principal or seat.
CREATE TRIGGER support_chat_user_update AFTER UPDATE OF id,banned,deleted_at,role,auth_version,password_hash ON users
WHEN OLD.id IS NOT NEW.id OR OLD.banned IS NOT NEW.banned OR OLD.deleted_at IS NOT NEW.deleted_at
  OR OLD.role IS NOT NEW.role OR OLD.auth_version IS NOT NEW.auth_version OR OLD.password_hash IS NOT NEW.password_hash
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (SELECT id FROM sessions WHERE user_id IN (OLD.id,NEW.id)); DELETE FROM support_chat_seen WHERE session_id IN (SELECT id FROM sessions WHERE user_id IN (OLD.id,NEW.id)); END;
CREATE TRIGGER support_chat_user_insert AFTER INSERT ON users
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (SELECT id FROM sessions WHERE user_id=NEW.id); DELETE FROM support_chat_seen WHERE session_id IN (SELECT id FROM sessions WHERE user_id=NEW.id); END;
CREATE TRIGGER support_chat_user_delete BEFORE DELETE ON users
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (SELECT id FROM sessions WHERE user_id=OLD.id); DELETE FROM support_chat_seen WHERE session_id IN (SELECT id FROM sessions WHERE user_id=OLD.id); END;
CREATE TRIGGER support_chat_device_update AFTER UPDATE OF id,hwid,number,approved,deleted_at,credentials_version,signing_secret ON devices
WHEN OLD.id IS NOT NEW.id OR OLD.hwid IS NOT NEW.hwid OR OLD.number IS NOT NEW.number OR OLD.approved IS NOT NEW.approved
  OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.credentials_version IS NOT NEW.credentials_version OR OLD.signing_secret IS NOT NEW.signing_secret
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (SELECT id FROM sessions WHERE pc_id IN (OLD.id,NEW.id)); DELETE FROM support_chat_seen WHERE session_id IN (SELECT id FROM sessions WHERE pc_id IN (OLD.id,NEW.id)); END;
CREATE TRIGGER support_chat_device_insert AFTER INSERT ON devices
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (SELECT id FROM sessions WHERE pc_id=NEW.id); DELETE FROM support_chat_seen WHERE session_id IN (SELECT id FROM sessions WHERE pc_id=NEW.id); END;
CREATE TRIGGER support_chat_device_delete BEFORE DELETE ON devices
BEGIN
  DELETE FROM support_chat_messages WHERE session_id IN (SELECT id FROM sessions WHERE pc_id=OLD.id); DELETE FROM support_chat_seen WHERE session_id IN (SELECT id FROM sessions WHERE pc_id=OLD.id); END;
