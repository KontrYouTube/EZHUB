using FluentMigrator;
namespace ClubShell.Server.Db.Migrations;

[Migration(2026122601, "private club sessions without tariffs")]
public sealed class M0034_PrivateSessions : Migration
{
    public override void Up() => Execute.Sql("""
        ALTER TABLE sessions ALTER COLUMN tariff_id DROP NOT NULL;
        ALTER TABLE sessions ADD COLUMN private_session boolean NOT NULL DEFAULT false;
        ALTER TABLE sessions ADD CONSTRAINT sessions_private_unmetered CHECK (
            (NOT private_session AND tariff_id IS NOT NULL) OR
            (private_session AND tariff_id IS NULL AND NOT is_prepaid AND purchased_sec = 0
             AND price_per_hour_snapshot = 0 AND charged_total = 0 AND refunded_total = 0
             AND debt_limit IS NULL AND ends_at IS NULL)
        );
        """);

    // Never discard private history on downgrade.
    public override void Down() => Execute.Sql("""
        ALTER TABLE sessions ALTER COLUMN tariff_id SET NOT NULL;
        ALTER TABLE sessions DROP CONSTRAINT sessions_private_unmetered;
        ALTER TABLE sessions DROP COLUMN private_session;
        """);
}
