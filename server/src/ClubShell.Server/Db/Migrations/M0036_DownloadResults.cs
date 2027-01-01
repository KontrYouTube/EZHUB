using FluentMigrator;

namespace ClubShell.Server.Db.Migrations;

[Migration(2026122606, "private download transfer result audit")]
public sealed class M0036_DownloadResults : Migration
{
    public override void Up() => Execute.Sql("""
        ALTER TABLE download_requests ADD COLUMN result_status text NULL
            CHECK (result_status IN ('completed','failed','cancelled'));
        ALTER TABLE download_requests ADD COLUMN result_at timestamptz NULL;
        ALTER TABLE download_requests ADD COLUMN result_bytes bigint NULL
            CHECK (result_bytes BETWEEN 0 AND 9007199254740991);
        ALTER TABLE download_requests ADD CONSTRAINT download_request_result_after_consume CHECK (
            (result_status IS NULL AND result_at IS NULL AND result_bytes IS NULL) OR
            (status='consumed' AND consumed_at IS NOT NULL AND result_status IS NOT NULL AND result_at IS NOT NULL AND result_at>=consumed_at)
        );
        ALTER TABLE download_request_events DROP CONSTRAINT download_request_events_action_check;
        ALTER TABLE download_request_events ADD CONSTRAINT download_request_events_action_check CHECK
            (action IN ('pending','approved','denied','consumed','cancelled','expired','downloadCompleted','downloadFailed','downloadCancelled'));
        """);

    // Permit reversible empty-schema migrations but never remove real transfer results/audit history.
    public override void Down() => Execute.Sql("""
        LOCK TABLE download_requests, download_request_events IN ACCESS EXCLUSIVE MODE;
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM download_requests WHERE result_status IS NOT NULL OR result_at IS NOT NULL OR result_bytes IS NOT NULL)
                OR EXISTS (SELECT 1 FROM download_request_events WHERE action IN ('downloadCompleted','downloadFailed','downloadCancelled')) THEN
                RAISE EXCEPTION 'Download result audit history exists; restore a pre-upgrade backup instead of downgrading.';
            END IF;
        END $$;
        ALTER TABLE download_request_events DROP CONSTRAINT download_request_events_action_check;
        ALTER TABLE download_request_events ADD CONSTRAINT download_request_events_action_check CHECK
            (action IN ('pending','approved','denied','consumed','cancelled','expired'));
        ALTER TABLE download_requests DROP CONSTRAINT download_request_result_after_consume;
        ALTER TABLE download_requests DROP COLUMN result_bytes, DROP COLUMN result_at, DROP COLUMN result_status;
        """);
}