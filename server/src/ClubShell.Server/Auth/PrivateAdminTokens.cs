using ClubShell.Server.Infrastructure;
using ClubShell.Server.Admin;
using ClubShell.Server.Sessions;
using Dapper;
using Npgsql;

namespace ClubShell.Server.Auth;

/// <summary>Separate administrator web bearer sessions: each login has its own opaque, hashed, revocable token.</summary>
public sealed class PrivateAdminTokens(NpgsqlDataSource db, AuthOptions options, TimeProvider clock)
{
    public async Task<string> IssueAsync(NpgsqlConnection c, NpgsqlTransaction tx, Guid userId, ClubInfo club)
    {
        var token = "pa_" + UserTokens.NewToken();
        var now = clock.GetUtcNow();
        await c.ExecuteAsync("""
            INSERT INTO private_admin_tokens (token_hash,user_id,club_id,created_at,last_used_at,expires_at)
            VALUES (@hash,@userId,@clubId,@now,@now,@expires)
            """, new { hash = UserTokens.HashOf(token), userId, clubId = club.Id, now, expires = now.AddDays(options.StaffTokenAbsoluteDays) }, tx);
        return token;
    }

    public async Task<StaffContext?> ValidateAsync(string? token)
    {
        if (token is null || !token.StartsWith("pa_", StringComparison.Ordinal)) return null;
        var now = clock.GetUtcNow();
        await using var c = await db.OpenConnectionAsync();
        var row = await c.QuerySingleOrDefaultAsync<(Guid UserId, Guid ClubId, Guid NetworkId)?>( """
            UPDATE private_admin_tokens t SET last_used_at=@now
            FROM users u, clubs cl
            WHERE t.token_hash=@hash AND t.user_id=u.id AND t.club_id=cl.id AND u.network_id=cl.network_id
                AND NOT cl.disabled AND lower(u.username)='admin' AND u.role='admin'
                AND NOT u.banned AND NOT u.transient AND u.deleted_at IS NULL AND u.password_hash IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM client_profiles p WHERE p.user_id=u.id AND p.club_id=cl.id AND p.blacklisted)
                AND t.expires_at>@now AND t.last_used_at>@idle
            RETURNING u.id, cl.id, cl.network_id
            """, new { hash = UserTokens.HashOf(token), now, idle = now.AddHours(-options.StaffTokenSlidingHours) });
        return row is { } found ? new StaffContext(null, "admin", "admin", found.ClubId, found.NetworkId, found.UserId) : null;
    }

    public async Task RevokeAsync(string? token)
    {
        if (token is null || !token.StartsWith("pa_", StringComparison.Ordinal)) return;
        await using var c = await db.OpenConnectionAsync();
        await using var tx = await c.BeginTransactionAsync();
        var row = await c.QuerySingleOrDefaultAsync<(Guid UserId, Guid ClubId)?>(
            "DELETE FROM private_admin_tokens WHERE token_hash=@hash RETURNING user_id,club_id", new { hash = UserTokens.HashOf(token) }, tx);
        if (row is { } revoked)
        {
            var network = await c.QuerySingleAsync<Guid>("SELECT network_id FROM clubs WHERE id=@ClubId", new { revoked.ClubId }, tx);
            await Audit.WriteAsync(c, tx, new StaffContext(null, "admin", "admin", revoked.ClubId, network, revoked.UserId), clock.GetUtcNow(), "privateAdminLogout", revoked.UserId);
        }
        await tx.CommitAsync();
    }
}
