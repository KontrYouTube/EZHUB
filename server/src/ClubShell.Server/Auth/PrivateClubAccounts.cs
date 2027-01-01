using System.Text.Json;
using ClubShell.Server.Admin;
using ClubShell.Server.Agents;
using ClubShell.Server.Infrastructure;
using ClubShell.Server.Realtime;
using Dapper;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace ClubShell.Server.Auth;

/// <summary>Fixed private-club accounts. Only the authenticated private administrator may assign account passwords.</summary>
public static class PrivateClubAccounts
{
    public static readonly IReadOnlyList<string> Names = ["ez1", "ez2", "ez3", "ez4", "ez5", "admin"];
    public static string RoleOf(string username) => username == "admin" ? "admin" : "member";
    public static bool Allowed(string username, string role) =>
        Names.Contains(username) && role == RoleOf(username);
    public static ApiException Disabled() => ApiException.Forbidden("privateClubOnly", "This operation is only available in private club mode");

    /// <summary>Existing reserved player accounts have the same least-privilege role; never change their IDs, passwords or histories.</summary>
    public static async Task NormalizePlayersAsync(NpgsqlDataSource db, SessionsOptions options)
    {
        if (!options.PrivateClub) return;
        await using var c = await db.OpenConnectionAsync();
        await c.ExecuteAsync("""
            UPDATE users SET role='member' WHERE lower(username) IN ('ez1','ez2','ez3','ez4','ez5')
                AND NOT transient AND deleted_at IS NULL AND role <> 'member'
            """);
    }

    public static void MapPrivateClubAccounts(this IEndpointRouteBuilder app)
    {
        var api = app.MapApiGroup("/api/v1/admin/private-accounts")
            .WithMetadata(new AuthRequirement(AuthMode.Staff, OwnerOnly: true));
        api.MapGet("", ListAsync);
        api.MapPost("", ProvisionAsync);
    }

    private static async Task<IResult> ListAsync(HttpContext context, NpgsqlDataSource db, SessionsOptions options)
    {
        if (!options.PrivateClub) throw Disabled();
        var staff = context.Features.GetRequiredFeature<StaffContext>();
        await using var c = await db.OpenConnectionAsync();
        var rows = (await c.QueryAsync<Account>(
            """
            SELECT id, lower(username) AS username, role, password_hash IS NOT NULL AS password_set
            FROM users WHERE network_id = @NetworkId AND lower(username) = ANY(@names) AND deleted_at IS NULL
            """, new { staff.NetworkId, names = Names.ToArray() })).ToDictionary(x => x.Username);
        return AdminJson.Ok(new { items = Names.Select(name =>
        {
            var row = rows.GetValueOrDefault(name);
            return new { id = row?.Id, username = name, role = RoleOf(name), exists = row is not null,
                passwordSet = row?.PasswordSet == true && row.Role == RoleOf(name) };
        }).ToList() });
    }

    private static async Task<IResult> ProvisionAsync(HttpContext context, [FromBody] JsonElement body, NpgsqlDataSource db,
        SessionsOptions options, Pushes pushes, TimeProvider clock)
    {
        if (!options.PrivateClub) throw Disabled();
        var staff = context.Features.GetRequiredFeature<StaffContext>();
        if (staff.PrivateUserId is null) throw ApiException.Forbidden("adminOnly", "Sign in as the private administrator to provision accounts");
        var input = Api.Read<ProvisionRequest>(body, "username", "password");
        var username = input.Username?.Trim().ToLowerInvariant() ?? "";
        if (!Names.Contains(username)) throw ApiException.Validation("username", "enum");
        if (input.Password is not { Length: >= 8 and <= 64 }) throw ApiException.Validation("password", "length");
        var passwordHash = Passwords.Hash(input.Password);
        var role = RoleOf(username);
        var now = clock.GetUtcNow();
        Guid id;
        IReadOnlyList<Guid> revoked;

        await using (var c = await db.OpenConnectionAsync())
        await using (var tx = await c.BeginTransactionAsync())
        {
            await c.ExecuteAsync("SELECT pg_advisory_xact_lock(hashtextextended(@NetworkId::text || '/private-account/' || @username, 0))",
                new { staff.NetworkId, username }, tx);
            var old = await c.QuerySingleOrDefaultAsync<(Guid Id, bool Deleted, bool Transient)?>(
                "SELECT id, deleted_at IS NOT NULL, transient FROM users WHERE network_id = @NetworkId AND lower(username) = @username FOR UPDATE",
                new { staff.NetworkId, username }, tx);
            if (old is { } record && (record.Deleted || record.Transient))
                throw ApiException.Forbidden("accountConflict", "The reserved name is occupied by a deleted or transient account; review it separately");
            id = old?.Id ?? Guid.CreateVersion7(now);
            if (old is null)
            {
                await c.ExecuteAsync("""
                    INSERT INTO users (id, network_id, username, display_name, role, password_hash, created_at)
                    VALUES (@id,@NetworkId,@username,@username,@role,@passwordHash,@now)
                    """, new { id, staff.NetworkId, username, role, passwordHash, now }, tx);
            }
            else
            {
                await c.ExecuteAsync("UPDATE users SET role = @role, password_hash = @passwordHash WHERE id = @id",
                    new { id, role, passwordHash }, tx);
            }

            // Retain the original wire DTO and DB history; the compatibility wallet is never charged.
            await c.ExecuteAsync("""
                INSERT INTO wallets (user_id, network_id, updated_at) VALUES (@id,@NetworkId,@now) ON CONFLICT DO NOTHING;
                INSERT INTO client_profiles (club_id,user_id,updated_at) VALUES (@ClubId,@id,@now) ON CONFLICT DO NOTHING;
                DELETE FROM login_failures WHERE network_id = @NetworkId AND username = @username;
                """, new { id, staff.NetworkId, staff.ClubId, now, username }, tx);
            revoked = (await c.QueryAsync<Guid>("DELETE FROM user_tokens WHERE user_id = @id RETURNING pc_id", new { id }, tx)).ToList();
            await c.ExecuteAsync("DELETE FROM private_admin_tokens WHERE user_id=@id", new { id }, tx);
            // Existing audit type is allowed and includes only the account name, never the secret.
            await Audit.WriteAsync(c, tx, staff, now, "clientPassword", id, detail: username);
            await tx.CommitAsync();
        }

        await pushes.UserRevokedAsync(id, "passwordReset", revoked);
        return AdminJson.Ok(new { id, username, role });
    }

    private sealed record ProvisionRequest(string? Username, string? Password);
    private sealed class Account
    {
        public Guid Id { get; init; }
        public string Username { get; init; } = "";
        public string Role { get; init; } = "";
        public bool PasswordSet { get; init; }
    }
}
