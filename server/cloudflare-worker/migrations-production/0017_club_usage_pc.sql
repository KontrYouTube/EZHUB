-- 1.1: privacy-preserving per-PC daily aggregates. Legacy totals remain available.
CREATE TABLE home_usage_pc_daily(
 day TEXT NOT NULL, pc_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('app','game')),
 item_id TEXT NOT NULL, title TEXT NOT NULL, launches INTEGER NOT NULL DEFAULT 0,
 duration_ms INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(day,pc_id,kind,item_id)
);
CREATE INDEX home_usage_pc_period ON home_usage_pc_daily(pc_id,day);
