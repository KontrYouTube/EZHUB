-- Optional alternate desktop exit PIN, stored only as a salted password hash.
CREATE TABLE desktop_exit_pin(
 id INTEGER PRIMARY KEY CHECK(id=1),
 pin_hash TEXT,
 version INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT,
 update_id TEXT,
 updated_by TEXT REFERENCES users(id)
);
INSERT INTO desktop_exit_pin(id) VALUES(1);
