-- Home-test catalog selections. Empty table intentionally falls back to the four original apps.
CREATE TABLE IF NOT EXISTS private_app_catalog(id TEXT PRIMARY KEY,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)));
