using System.Text.Json;
using ClubShell.Server.Admin;
using ClubShell.Server.Agents;
using ClubShell.Server.Infrastructure;
using ClubShell.Server.Sessions;
using Dapper;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace ClubShell.Server.Auth;

public static class PrivateWebAuth
{
    public static void MapPrivateWebAuth(this IEndpointRouteBuilder app)
    {
        var api = app.MapApiGroup("/api/v1/admin").WithMetadata(new AuthRequirement(AuthMode.None));
        api.MapPost("/private-login", LoginAsync);
        api.MapGet("/private-bootstrap", BootstrapStatusAsync);
        api.MapPost("/private-bootstrap", BootstrapAsync);
    }

    public static AdminStaffMember Member(Guid userId) => new(userId.ToString(), "admin", "admin", true, true, false);

    private static async Task<ClubInfo> ClubAsync(NpgsqlConnection c, string? clubCode = null)
    {
        var code = string.IsNullOrWhiteSpace(clubCode) ? null : clubCode.Trim().ToUpperInvariant();
        var ids = (await c.QueryAsync<Guid>("SELECT id FROM clubs WHERE NOT disabled AND (@code IS NULL OR code=@code) ORDER BY created_at,id LIMIT 2", new { code })).ToList();
        if (ids.Count != 1) throw ApiException.Validation("clubCode", "required", "A single enabled private club or its club code is required");
        return await SessionService.ClubAsync(c, null, ids[0]);
    }

    private static Task<bool> RequiredAsync(NpgsqlConnection c, ClubInfo club) =>
        c.ExecuteScalarAsync<bool>("""
            SELECT NOT EXISTS(SELECT 1 FROM users WHERE network_id=@NetworkId AND lower(username)='admin'
                AND role='admin' AND password_hash IS NOT NULL AND NOT transient)
            """, new { club.NetworkId });

    private static async Task<IResult> BootstrapStatusAsync(string? clubCode, NpgsqlDataSource db, SessionsOptions sessions)
    {
        if (!sessions.PrivateClub) throw PrivateClubAccounts.Disabled();
        await using var c = await db.OpenConnectionAsync();
        var club = await ClubAsync(c, clubCode);
        return AdminJson.Ok(new { required = await RequiredAsync(c, club) });
    }

    private static async Task<IResult> LoginAsync(HttpContext context, [FromBody] JsonElement body, NpgsqlDataSource db,
        SessionsOptions sessions, PrivateAdminTokens tokens, TimeProvider clock)
    {
        if (!sessions.PrivateClub) throw PrivateClubAccounts.Disabled();
        var input = Api.Read<LoginRequest>(body, "username", "password");
        await using var c = await db.OpenConnectionAsync();
        var club = await ClubAsync(c, input.ClubCode);
        var userId = await PlayerAuthEndpoints.VerifyPrivateAdminAsync(context, c, club, input.Username, input.Password, clock);
        await using var tx = await c.BeginTransactionAsync();
        // Lock credential row during token issuance. A concurrent password reset cannot leave an old-password token behind.
        var hash = await c.QuerySingleOrDefaultAsync<string>("""
            SELECT u.password_hash FROM users u
            WHERE u.id=@userId AND u.network_id=@NetworkId AND lower(u.username)='admin' AND u.role='admin'
                AND NOT u.banned AND NOT u.transient AND u.deleted_at IS NULL
                AND NOT EXISTS(SELECT 1 FROM client_profiles p WHERE p.user_id=u.id AND p.club_id=@clubId AND p.blacklisted)
            FOR UPDATE OF u
            """, new { userId, club.NetworkId, clubId = club.Id }, tx);
        if (!Passwords.Verify(hash, input.Password!)) throw ApiException.Unauthorized("badCredentials", "Wrong credentials");
        var token = await tokens.IssueAsync(c, tx, userId, club);
        var now = clock.GetUtcNow();
        await c.ExecuteAsync("UPDATE users SET last_seen_at=@now WHERE id=@userId", new { userId, now }, tx);
        await Audit.WriteAsync(c, tx, new StaffContext(null, "admin", "admin", club.Id, club.NetworkId, userId), now, "privateAdminLogin", userId);
        await tx.CommitAsync();
        return AdminJson.Ok(new AdminLoginResponse(token, Member(userId), null));
    }

    private static async Task<IResult> BootstrapAsync(HttpContext context, [FromBody] JsonElement body, NpgsqlDataSource db,
        SessionsOptions sessions, StaffTokens legacyStaff, PrivateAdminTokens tokens, TimeProvider clock)
    {
        if (!sessions.PrivateClub) throw PrivateClubAccounts.Disabled();
        var input = Api.Read<BootstrapRequest>(body, "ownerPin", "password");
        if (!StaffAdminEndpoints.IsPin(input.OwnerPin!)) throw ApiException.Validation("ownerPin", "digits4to8");
        if (input.Password is not { Length: >= 8 and <= 64 }) throw ApiException.Validation("password", "length");
        await using var c = await db.OpenConnectionAsync();
        var club = await ClubAsync(c, input.ClubCode);
        if (!await RequiredAsync(c, club)) throw ApiException.Forbidden("bootstrapComplete", "The administrator account already exists");
        var legacy = await legacyStaff.LoginAsync(input.OwnerPin!, input.ClubCode, context.Connection.RemoteIpAddress, null)
            ?? throw ApiException.Unauthorized("invalidPin", "Existing owner PIN is required");
        try
        {
            if (!legacy.Staff.IsOwner || legacy.Staff.StaffId is null || legacy.Staff.ClubId != club.Id)
                throw ApiException.Forbidden("ownerOnly", "Existing owner PIN is required");
            await using var tx = await c.BeginTransactionAsync();
            await c.ExecuteAsync("SELECT pg_advisory_xact_lock(hashtextextended(@NetworkId::text || '/private-account/admin',0))", new { club.NetworkId }, tx);
            var old = await c.QuerySingleOrDefaultAsync<ExistingAccount>("""
                SELECT id, role, password_hash, banned, deleted_at IS NOT NULL AS deleted, transient
                FROM users WHERE network_id=@NetworkId AND lower(username)='admin' FOR UPDATE
                """, new { club.NetworkId }, tx);
            if (old is { Role: "admin", PasswordHash: not null })
                throw ApiException.Forbidden("bootstrapComplete", "The administrator account already exists");
            if (old is { Banned: true } or { Deleted: true } or { Transient: true } ||
                (old is not null && old.Role is not ("member" or "admin")))
                throw ApiException.Forbidden("accountConflict", "The reserved administrator account requires separate owner recovery");
            if (old?.PasswordHash is { } oldHash && !Passwords.Verify(oldHash, input.Password))
                throw ApiException.Forbidden("accountConflict", "Supply the existing administrator account password to preserve its credentials");
            var id = old?.Id ?? Guid.CreateVersion7(clock.GetUtcNow());
            var now = clock.GetUtcNow();
            var passwordHash = old?.PasswordHash ?? Passwords.Hash(input.Password);
            if (old is null)
                await c.ExecuteAsync("""
                    INSERT INTO users (id,network_id,username,display_name,role,password_hash,created_at)
                    VALUES (@id,@NetworkId,'admin','admin','admin',@passwordHash,@now)
                    """, new { id, club.NetworkId, passwordHash, now }, tx);
            else
                await c.ExecuteAsync("UPDATE users SET role='admin',password_hash=@passwordHash WHERE id=@id", new { id, passwordHash }, tx);

            await c.ExecuteAsync("""
                INSERT INTO wallets(user_id,network_id,updated_at) VALUES (@id,@NetworkId,@now) ON CONFLICT DO NOTHING;
                INSERT INTO client_profiles(club_id,user_id,updated_at) VALUES (@clubId,@id,@now) ON CONFLICT DO NOTHING;
                DELETE FROM login_failures WHERE network_id=@NetworkId AND username='admin';
                """, new { id, club.NetworkId, clubId = club.Id, now }, tx);
            await Audit.WriteAsync(c, tx, legacy.Staff, now, "clientPassword", id, detail: "admin initial provisioning");
            var token = await tokens.IssueAsync(c, tx, id, club);
            await Audit.WriteAsync(c, tx, new StaffContext(null, "admin", "admin", club.Id, club.NetworkId, id), now, "privateAdminLogin", id);
            await tx.CommitAsync();
            return AdminJson.Ok(new AdminLoginResponse(token, Member(id), null));
        }
        finally
        {
            // Legacy owner credentials never produce a usable private web session.
            await legacyStaff.RevokeAsync(legacy.Token);
        }
    }

    private sealed record LoginRequest(string? Username, string? Password, string? ClubCode);
    private sealed record BootstrapRequest(string? OwnerPin, string? Password, string? ClubCode);
    private sealed class ExistingAccount
    {
        public Guid Id { get; init; }
        public string Role { get; init; } = "";
        public string? PasswordHash { get; init; }
        public bool Banned { get; init; }
        public bool Deleted { get; init; }
        public bool Transient { get; init; }
    }
}
