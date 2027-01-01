-- Home Test only usage aggregates. No usernames, device addresses, paths or window text.
CREATE TABLE home_usage_seen(
 pc_id TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('app','game')),
 item_id TEXT NOT NULL, launched_at TEXT NOT NULL, last_seen_ms INTEGER NOT NULL,
 PRIMARY KEY(pc_id,session_id,kind,item_id,launched_at)
);
CREATE TABLE home_usage_daily(
 day TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('app','game')), item_id TEXT NOT NULL,
 title TEXT NOT NULL, launches INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(day,kind,item_id)
);
