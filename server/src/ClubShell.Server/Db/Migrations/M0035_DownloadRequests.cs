using FluentMigrator;

namespace ClubShell.Server.Db.Migrations;

[Migration(2026122605, "private download requests and audit")]
public sealed class M0035_DownloadRequests : Migration
{
    public override void Up() => Execute.Sql("""
        CREATE TABLE download_requests (
            id uuid PRIMARY KEY,
            club_id uuid NOT NULL REFERENCES clubs(id),
            pc_id uuid NOT NULL,
            pc_name text NOT NULL,
            pc_number integer NOT NULL,
            user_id uuid NOT NULL REFERENCES users(id),
            username text NOT NULL,
            session_id uuid NOT NULL REFERENCES sessions(id),
            login_token_hash bytea NOT NULL CHECK (octet_length(login_token_hash)=32),
            connection_epoch uuid NOT NULL,
            credential_version integer NOT NULL,
            fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
            file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
            extension text NOT NULL DEFAULT '',
            size_bytes bigint NULL CHECK (size_bytes >= 0),
            domain text NOT NULL CHECK (length(domain) BETWEEN 1 AND 253),
            lan_ipv4 text NULL,
            tailscale_ipv4 text NULL,
            status text NOT NULL CHECK (status IN ('pending','approved','denied','consumed','cancelled','expired')),
            created_at timestamptz NOT NULL,
            expires_at timestamptz NOT NULL,
            decided_at timestamptz NULL,
            consumed_at timestamptz NULL,
            decision_by text NULL,
            FOREIGN KEY (club_id,pc_id) REFERENCES pcs (club_id,id),
            CHECK (expires_at=created_at+interval '120 seconds')
        );
        CREATE INDEX download_requests_club_recent ON download_requests(club_id,created_at DESC);
        CREATE INDEX download_requests_pc_recent ON download_requests(pc_id,created_at DESC);
        CREATE TABLE download_request_events (
            id uuid PRIMARY KEY,
            request_id uuid NOT NULL REFERENCES download_requests(id),
            at timestamptz NOT NULL,
            action text NOT NULL CHECK (action IN ('pending','approved','denied','consumed','cancelled','expired')),
            actor_kind text NOT NULL CHECK (actor_kind IN ('player','admin','system')),
            actor_id uuid NULL REFERENCES users(id)
        );
        CREATE INDEX download_request_events_request ON download_request_events(request_id,at);
        CREATE TRIGGER download_request_events_append_only BEFORE UPDATE OR DELETE ON download_request_events
            FOR EACH ROW EXECUTE FUNCTION forbid_change();
        """);

    // Empty schema rollback is supported for migrations/tests. Never discard actual authorization history.
    public override void Down() => Execute.Sql("""
        LOCK TABLE download_requests, download_request_events IN ACCESS EXCLUSIVE MODE;
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM download_requests) OR EXISTS (SELECT 1 FROM download_request_events) THEN
                RAISE EXCEPTION 'Download authorization history exists; restore a pre-upgrade backup instead of downgrading.';
            END IF;
        END $$;
        DROP TABLE download_request_events;
        DROP TABLE download_requests;
        """);
}