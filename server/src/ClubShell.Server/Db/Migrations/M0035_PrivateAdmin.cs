using FluentMigrator;

namespace ClubShell.Server.Db.Migrations;

/// <summary>Private administrator authentication shares the existing user account, but web tokens are independent of PC tokens.</summary>
[Migration(2026122602, "private administrator web tokens and concurrent PC sessions")]
public sealed class M0035_PrivateAdmin : Migration
{
    public override void Up() => Execute.Sql("""
        CREATE TABLE private_admin_tokens (
            token_hash bytea PRIMARY KEY,
            user_id uuid NOT NULL REFERENCES users(id),
            club_id uuid NOT NULL REFERENCES clubs(id),
            created_at timestamptz NOT NULL,
            last_used_at timestamptz NOT NULL,
            expires_at timestamptz NOT NULL
        );
        CREATE INDEX private_admin_tokens_user ON private_admin_tokens(user_id);
        CREATE INDEX private_admin_tokens_expiry ON private_admin_tokens(expires_at);

        ALTER TABLE sessions ADD COLUMN private_admin_session boolean NOT NULL DEFAULT false;
        ALTER TABLE sessions ADD CONSTRAINT private_admin_is_private CHECK (NOT private_admin_session OR private_session);
        UPDATE sessions s SET private_admin_session = true FROM users u
        WHERE s.user_id=u.id AND s.private_session AND u.role='admin' AND lower(u.username)='admin';
        DROP INDEX sessions_open_user;
        CREATE UNIQUE INDEX sessions_open_user ON sessions(user_id) WHERE state <> 'ended' AND NOT private_admin_session;
        """);

    public override void Down() => Execute.Sql("""
        DROP INDEX sessions_open_user;
        CREATE UNIQUE INDEX sessions_open_user ON sessions(user_id) WHERE state <> 'ended';
        ALTER TABLE sessions DROP CONSTRAINT private_admin_is_private;
        ALTER TABLE sessions DROP COLUMN private_admin_session;
        DROP TABLE private_admin_tokens;
        """);
}
