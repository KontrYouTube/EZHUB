-- Per-device reported state is metadata only. The registered hardware identity and credentials live in devices.
CREATE TABLE IF NOT EXISTS device_state (
  pc_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'offline' CHECK(status IN ('free','busy','locked','maintenance','offline','booked')),
  session_id TEXT,
  shell_connected INTEGER NOT NULL DEFAULT 0 CHECK(shell_connected IN (0,1)),
  readiness_json TEXT,
  last_metrics_json TEXT,
  last_metrics_at TEXT,
  last_heartbeat_at TEXT,
  connection_epoch TEXT,
  connection_expires_at TEXT,
  connection_updated_at TEXT,
  connection_credentials_version INTEGER
);
CREATE TABLE IF NOT EXISTS device_commands (
  id TEXT PRIMARY KEY,
  pc_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  connection_epoch TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('lock','unlock','message','reboot','shutdown')),
  payload_json TEXT,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  delivered_at TEXT,
  acked_at TEXT,
  ack_json TEXT
);
CREATE INDEX IF NOT EXISTS device_commands_pending ON device_commands(pc_id, connection_epoch, expires_at);
