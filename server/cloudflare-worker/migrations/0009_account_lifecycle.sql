-- Cashier historical FK targets are permanent, canonical login names are independent of legacy internal labels.
ALTER TABLE cashiers ADD COLUMN login_name TEXT;
ALTER TABLE cashiers ADD COLUMN deleted_at TEXT;
UPDATE cashiers SET login_name=username;
CREATE UNIQUE INDEX cashier_login_name ON cashiers(COALESCE(login_name,username) COLLATE NOCASE);
-- Force atomic rollback if either half of a cross-principal account transition fails its version/identity guard.
CREATE TABLE account_transition_guard(ok INTEGER NOT NULL CHECK(ok=1));
