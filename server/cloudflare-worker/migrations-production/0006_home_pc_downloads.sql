CREATE TABLE IF NOT EXISTS home_pc_downloads (
  pc_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  allow_guest_downloads INTEGER NOT NULL DEFAULT 0 CHECK(allow_guest_downloads IN (0,1))
);
