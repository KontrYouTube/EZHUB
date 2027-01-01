-- Scoped one-use enrollment capability. Only a hash is stored. No plaintext key or machine secret enters audit history.
CREATE TABLE enrollment_keys(
 id TEXT PRIMARY KEY,
 token_hash TEXT NOT NULL UNIQUE,
 number INTEGER NOT NULL CHECK(number BETWEEN 1 AND 5),
 created_by TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 revoked_at TEXT,
 consumed_at TEXT,
 pc_id TEXT UNIQUE REFERENCES devices(id),
 identity_hash TEXT,
 completed_at TEXT,
 discarded_at TEXT,
 CHECK(expires_at>created_at),
 CHECK((consumed_at IS NULL AND pc_id IS NULL AND identity_hash IS NULL) OR (consumed_at IS NOT NULL AND pc_id IS NOT NULL AND identity_hash IS NOT NULL)),
 CHECK(completed_at IS NULL OR consumed_at IS NOT NULL),
 CHECK(discarded_at IS NULL OR (consumed_at IS NOT NULL AND revoked_at IS NOT NULL AND completed_at IS NULL))
);
CREATE INDEX enrollment_keys_number ON enrollment_keys(number,expires_at);
CREATE INDEX enrollment_keys_created ON enrollment_keys(created_at);
-- The marker confirms seat approval occurred with the validated enrollment guard.
ALTER TABLE devices ADD COLUMN approval_marker TEXT;
CREATE TABLE enrollment_transition_guard(ok INTEGER NOT NULL CHECK(ok=1));
