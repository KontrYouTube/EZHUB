-- Indexed, append-only authorization history. No URL, password, or downloaded content.
CREATE TABLE download_requests (
  id TEXT PRIMARY KEY,
  pc_id TEXT NOT NULL,
  pc_name TEXT NOT NULL,
  pc_number INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  session_id TEXT NOT NULL,
  login_token_hash TEXT NOT NULL,
  connection_epoch TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  auth_version INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  file_name TEXT NOT NULL,
  extension TEXT NOT NULL,
  size_bytes INTEGER CHECK(size_bytes IS NULL OR (size_bytes BETWEEN 0 AND 9007199254740991)),
  domain TEXT NOT NULL,
  lan_ipv4 TEXT,
  tailscale_ipv4 TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','consumed','cancelled','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  consumed_at TEXT,
  decision_by TEXT,
  result_status TEXT CHECK(result_status IS NULL OR result_status IN ('completed','failed','cancelled')),
  result_at TEXT,
  result_bytes INTEGER CHECK(result_bytes IS NULL OR (result_bytes BETWEEN 0 AND 9007199254740991)),
  transition_id TEXT,
  CHECK(expires_at >= created_at),
  CHECK((status='consumed' AND consumed_at IS NOT NULL) OR (status<>'consumed' AND consumed_at IS NULL)),
  CHECK((result_status IS NULL AND result_at IS NULL AND result_bytes IS NULL) OR
        (status='consumed' AND result_status IS NOT NULL AND result_at IS NOT NULL AND result_at>=consumed_at))
);
CREATE INDEX download_requests_recent ON download_requests(created_at DESC,id DESC);
CREATE INDEX download_requests_pc_recent ON download_requests(pc_id,created_at DESC);
CREATE INDEX download_requests_pc_pending ON download_requests(pc_id,login_token_hash,connection_epoch,expires_at)
  WHERE status IN ('pending','approved');
CREATE TABLE download_request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES download_requests(id),
  at TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('pending','approved','denied','consumed','cancelled','expired',
      'downloadCompleted','downloadFailed','downloadCancelled')),
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('player','admin','system')),
  actor_id TEXT
);
CREATE INDEX download_request_events_request ON download_request_events(request_id,at);
