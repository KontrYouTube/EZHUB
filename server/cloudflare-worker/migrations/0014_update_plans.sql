-- Shared future-update plans. Additive only, independent of software release packages.
CREATE TABLE IF NOT EXISTS update_plans(
 id TEXT PRIMARY KEY NOT NULL,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 description TEXT NOT NULL DEFAULT '' CHECK(length(description)<=4000),
 status TEXT NOT NULL CHECK(status IN ('planned','inProgress','completed','rejected','postponed')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 created_by TEXT NOT NULL,
 updated_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS update_plans_recency ON update_plans(updated_at DESC,id DESC);
