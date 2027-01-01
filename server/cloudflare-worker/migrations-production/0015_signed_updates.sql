-- Signed updater metadata only. Package bytes live in bounded immutable KV chunk keys.
CREATE TABLE update_releases(
 id TEXT PRIMARY KEY,
 version TEXT NOT NULL UNIQUE,
 version_order INTEGER NOT NULL UNIQUE,
 size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 134217728),
 sha256 TEXT NOT NULL,
 release_notes TEXT NOT NULL,
 published_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 publisher_key_id TEXT NOT NULL,
 signed_manifest TEXT NOT NULL,
 manifest_signature TEXT NOT NULL,
 package_signature TEXT NOT NULL,
 chunk_count INTEGER NOT NULL CHECK(chunk_count BETWEEN 1 AND 32),
 status TEXT NOT NULL CHECK(status IN ('draft','ready','deleting','retired')),
 created_by TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 transition_id TEXT
);
CREATE TABLE update_chunks(
 release_id TEXT NOT NULL REFERENCES update_releases(id),
 idx INTEGER NOT NULL CHECK(idx BETWEEN 0 AND 31),
 size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 4194304),
 sha256 TEXT NOT NULL,
 uploaded_at TEXT,
 upload_nonce TEXT,
 upload_until TEXT,
 PRIMARY KEY(release_id,idx)
);
CREATE TABLE update_targets(
 release_id TEXT NOT NULL REFERENCES update_releases(id),
 pc_id TEXT NOT NULL REFERENCES devices(id),
 credential_version INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('queued','downloading','staged','waiting','applying','verified','failed','canceled')),
 apply_authorized INTEGER NOT NULL DEFAULT 0 CHECK(apply_authorized IN (0,1)),
 updated_at TEXT NOT NULL,
 installed_agent_version TEXT,
 installed_shell_version TEXT,
 error_code TEXT,
 transition_id TEXT,
 PRIMARY KEY(release_id,pc_id)
);
CREATE INDEX update_targets_pc ON update_targets(pc_id,state);
CREATE TABLE update_release_guard(ok INTEGER NOT NULL CHECK(ok=1));
