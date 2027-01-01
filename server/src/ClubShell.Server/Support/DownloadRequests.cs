using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json;
using ClubShell.Contracts.Errors;
using ClubShell.Server.Agents;
using ClubShell.Server.Auth;
using ClubShell.Server.Infrastructure;
using ClubShell.Server.Realtime;
using ClubShell.Server.Sessions;
using Dapper;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Npgsql;

namespace ClubShell.Server.Support;

/// <summary>
/// Private club's one-file authorization broker. The server never downloads or stores URLs.
/// The signed agent supplies an opaque fingerprint; only the same authenticated player's
/// active session, agent connection generation and device can consume its approval once.
/// </summary>
public static class DownloadRequests
{
    private const int MaxPendingPerPc = 5;
    private const int MaxRequestsPerMinute = 15;
    private static readonly TimeSpan Ttl = TimeSpan.FromSeconds(120);

    public static void MapDownloadRequests(this IEndpointRouteBuilder app)
    {
        var pc = app.MapApiGroup("/api/v1/downloads/requests").WithMetadata(new AuthRequirement(AuthMode.User));
        pc.MapPost("", CreateAsync);
        pc.MapGet("/{id:guid}", GetAsync);
        pc.MapPost("/{id:guid}/consume", ConsumeAsync);
        pc.MapPost("/{id:guid}/result", ResultAsync);
        pc.MapPost("/{id:guid}/cancel", CancelAsync);
        pc.MapPost("/{id:guid}/local-approve", LocalApproveAsync);

        var admin = app.MapApiGroup("/api/v1/admin/download-requests").WithMetadata(new AuthRequirement(AuthMode.Staff, OwnerOnly: true));
        admin.MapGet("", ListAsync);
        admin.MapPost("/{id:guid}/approve", ApproveAsync);
        admin.MapPost("/{id:guid}/deny", DenyAsync);
    }

    private sealed record CreateRequest(Guid RequestId, Guid SessionId, string? Fingerprint, string? FileName,
        long? SizeBytes, string? Domain, string? LanIpv4, string? TailscaleIpv4);
    private sealed record ConsumeRequest(string? Fingerprint);
    private sealed record TransferResult(string? Status, long? Bytes);
    private sealed record LocalApproval(string? Username, string? Password);
    private sealed record Requester(PcRow Pc, Guid UserId, byte[] TokenHash);

    // Do not expose untrusted full URLs, the token hash, opaque fingerprint or connection epoch in any response.
    private sealed class Row
    {
        public Guid Id { get; init; }
        public Guid ClubId { get; init; }
        public Guid PcId { get; init; }
        public string PcName { get; init; } = "";
        public int PcNumber { get; init; }
        public Guid UserId { get; init; }
        public string Username { get; init; } = "";
        public Guid SessionId { get; init; }
        public byte[] LoginTokenHash { get; init; } = [];
        public Guid ConnectionEpoch { get; init; }
        public int CredentialVersion { get; init; }
        public string Fingerprint { get; init; } = "";
        public string FileName { get; init; } = "";
        public string Extension { get; init; } = "";
        public long? SizeBytes { get; init; }
        public string Domain { get; init; } = "";
        public string? LanIpv4 { get; init; }
        public string? TailscaleIpv4 { get; init; }
        public string Status { get; init; } = "";
        public DateTimeOffset CreatedAt { get; init; }
        public DateTimeOffset ExpiresAt { get; init; }
        public DateTimeOffset? DecidedAt { get; init; }
        public DateTimeOffset? ConsumedAt { get; init; }
        public string? DecisionBy { get; init; }
        public string? ResultStatus { get; init; }
        public DateTimeOffset? ResultAt { get; init; }
        public long? ResultBytes { get; init; }

        public object Public() => new
        {
            Id, PcId, PcName, PcNumber, UserId, Username, SessionId, FileName, Extension, SizeBytes,
            Domain, LanIpv4, TailscaleIpv4, Status, CreatedAt, ExpiresAt, DecidedAt, ConsumedAt, DecisionBy,
            ResultStatus, ResultAt, ResultBytes
        };
    }

    private const string Select = """
        SELECT id, club_id AS ClubId, pc_id AS PcId, pc_name AS PcName, pc_number AS PcNumber,
               user_id AS UserId, username, session_id AS SessionId, login_token_hash AS LoginTokenHash,
               connection_epoch AS ConnectionEpoch, credential_version AS CredentialVersion,
               fingerprint, file_name AS FileName, extension, size_bytes AS SizeBytes, domain,
               lan_ipv4 AS LanIpv4, tailscale_ipv4 AS TailscaleIpv4, status,
               created_at AS CreatedAt, expires_at AS ExpiresAt, decided_at AS DecidedAt,
               consumed_at AS ConsumedAt, decision_by AS DecisionBy,
               result_status AS ResultStatus, result_at AS ResultAt, result_bytes AS ResultBytes
        FROM download_requests
        """;

    private static async Task<IResult> CreateAsync(HttpContext context, [FromBody] JsonElement body,
        NpgsqlDataSource db, SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var requester = Player(context);
        var r = Api.Read<CreateRequest>(body, "requestId", "sessionId", "fingerprint", "fileName", "domain");
        if (r.RequestId == Guid.Empty || r.SessionId == Guid.Empty)
            throw ApiException.Validation("requestId", "format");
        var fingerprint = Fingerprint(r.Fingerprint);
        var name = FileName(r.FileName);
        var extension = Path.GetExtension(name).TrimStart('.').ToLowerInvariant();
        if (extension.Length > 32)
            throw ApiException.Validation("fileName", "extension");
        if (r.SizeBytes is < 0 or > 9007199254740991L)
            throw ApiException.Validation("sizeBytes", "range");
        var domain = Domain(r.Domain);
        var lan = Ip(r.LanIpv4, false);
        var tailscale = Ip(r.TailscaleIpv4, true);
        var epoch = hub.ConnectionEpoch(requester.Pc.Id) ?? throw Conflict("offline", "Live PC connection required");
        var now = clock.GetUtcNow();
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var userName = await LivePlayerAsync(c, tx, requester.Pc.ClubId, requester.Pc.Id, requester.UserId, r.SessionId,
            requester.TokenHash, requester.Pc.CredentialsVersion, now)
            ?? throw Conflict("session", "An active private player session is required");
        if (hub.ConnectionEpoch(requester.Pc.Id) != epoch)
            throw Conflict("offline", "PC connection changed; request again");
        var recent = await c.ExecuteScalarAsync<int>("""
            SELECT count(*)::int FROM download_requests WHERE pc_id=@pcId AND created_at>@cutoff
            """, new { pcId = requester.Pc.Id, cutoff = now.AddMinutes(-1) }, tx);
        var active = await c.ExecuteScalarAsync<int>("""
            SELECT count(*)::int FROM download_requests
            WHERE pc_id=@pcId AND status IN ('pending','approved') AND expires_at>@now
              AND connection_epoch=@epoch AND login_token_hash=@token
            """, new { pcId = requester.Pc.Id, now, epoch, token = requester.TokenHash }, tx);
        if (recent >= MaxRequestsPerMinute || active >= MaxPendingPerPc)
            throw new ApiException(429, ErrorCode.RateLimited, "Too many download requests", new { retryAfterSec = 60 });

        var inserted = await c.ExecuteAsync("""
            INSERT INTO download_requests (id,club_id,pc_id,pc_name,pc_number,user_id,username,session_id,
                login_token_hash,connection_epoch,credential_version,fingerprint,file_name,extension,size_bytes,
                domain,lan_ipv4,tailscale_ipv4,status,created_at,expires_at)
            VALUES (@id,@clubId,@pcId,@pcName,@pcNumber,@userId,@userName,@sessionId,@token,@epoch,@version,
                @fingerprint,@name,@extension,@size,@domain,@lan,@tailscale,'pending',@now,@expires)
            ON CONFLICT(id) DO NOTHING
            """, new
        {
            id = r.RequestId, clubId = requester.Pc.ClubId, pcId = requester.Pc.Id, pcName = requester.Pc.Name,
            pcNumber = requester.Pc.Number, requester.UserId, userName, r.SessionId, token = requester.TokenHash, epoch,
            version = requester.Pc.CredentialsVersion, fingerprint, name, extension, size = r.SizeBytes, domain, lan,
            tailscale, now, expires = now + Ttl
        }, tx);
        if (inserted != 1)
            throw Conflict("duplicate", "Request identifier was already used");
        await AuditAsync(c, tx, r.RequestId, now, "pending", "player", requester.UserId);
        var row = await LockAsync(c, tx, requester.Pc.ClubId, r.RequestId);
        await tx.CommitAsync(context.RequestAborted);
        return Results.Json(row.Public(), statusCode: 201);
    }

    private static async Task<IResult> GetAsync(HttpContext context, Guid id, NpgsqlDataSource db,
        SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var requester = Player(context);
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var row = await LockAsync(c, tx, requester.Pc.ClubId, id);
        Own(row, requester);
        row = await ReconcileAsync(c, tx, row, hub, clock.GetUtcNow());
        await tx.CommitAsync(context.RequestAborted);
        return Results.Ok(row.Public());
    }

    private static async Task<IResult> ConsumeAsync(HttpContext context, Guid id, [FromBody] JsonElement body,
        NpgsqlDataSource db, SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var requester = Player(context);
        var fingerprint = Fingerprint(Api.Read<ConsumeRequest>(body, "fingerprint").Fingerprint);
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var row = await LockAsync(c, tx, requester.Pc.ClubId, id);
        Own(row, requester);
        var now = clock.GetUtcNow();
        row = await ReconcileAsync(c, tx, row, hub, now);
        now = clock.GetUtcNow();
        if (Pending(row) && row.ExpiresAt <= now)
            row = await TransitionAsync(c, tx, row, "expired", now, "system", null);
        if (row.Status != "approved" || !TokenMatches(row, requester) || !string.Equals(row.Fingerprint, fingerprint, StringComparison.Ordinal)
            || hub.ConnectionEpoch(row.PcId) != row.ConnectionEpoch)
        {
            await tx.CommitAsync(context.RequestAborted);
            throw Conflict("notApproved", "This exact file has no unused approval");
        }
        // The request and active session/token rows are locked through reconciliation; no second consumer
        // can observe approved, even when the HTTP response is lost. Never retry a consume response.
        row = await TransitionAsync(c, tx, row, "consumed", now, "player", requester.UserId);
        if (hub.ConnectionEpoch(row.PcId) != row.ConnectionEpoch)
            throw Conflict("offline", "Connection changed before authorization was consumed");
        await tx.CommitAsync(context.RequestAborted);
        return Results.Ok(row.Public());
    }

    /// <summary>
    /// Signed player Agent reporting the already consumed transfer of this exact request.
    /// Completion is independent of authorization consumption; no result can authorize another transfer.
    /// A lost connection or replaced player token prevents remote reporting, but the Agent keeps its local sanitized log.
    /// </summary>
    private static async Task<IResult> ResultAsync(HttpContext context, Guid id, [FromBody] JsonElement body,
        NpgsqlDataSource db, SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var requester = Player(context);
        var result = Api.Read<TransferResult>(body, "status");
        if (body.EnumerateObject().Any(p => p.Name is not ("status" or "bytes")))
            throw ApiException.Validation("body", "schema", "Only status and bytes are accepted");
        var action = result.Status switch
        {
            "completed" => "downloadCompleted",
            "failed" => "downloadFailed",
            "cancelled" => "downloadCancelled",
            _ => throw ApiException.Validation("status", "enum")
        };
        if (result.Bytes is < 0 or > 9007199254740991L)
            throw ApiException.Validation("bytes", "range");

        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var row = await LockAsync(c, tx, requester.Pc.ClubId, id);
        Own(row, requester);
        // The prior 120s deadline limits *claiming* only, never the actual transfer duration.
        if (row.Status != "consumed" || row.ResultStatus is not null || !TokenMatches(row, requester)
            || hub.ConnectionEpoch(row.PcId) != row.ConnectionEpoch
            || await LivePlayerAsync(c, tx, row.ClubId, row.PcId, row.UserId, row.SessionId, row.LoginTokenHash,
                row.CredentialVersion, clock.GetUtcNow()) is null
            || hub.ConnectionEpoch(row.PcId) != row.ConnectionEpoch)
            throw Conflict("resultUnavailable", "No consumed transfer for this live player connection or result already reported");

        var now = clock.GetUtcNow();
        if (row.ConsumedAt is { } consumed && now < consumed)
            now = consumed; // preserve order even if the system wall clock moved backwards.
        var changed = await c.ExecuteAsync("""
            UPDATE download_requests SET result_status=@status,result_at=@now,result_bytes=@bytes
            WHERE id=@id AND status='consumed' AND result_status IS NULL
            """, new { row.Id, result.Status, now, result.Bytes }, tx);
        if (changed != 1)
            throw Conflict("resultUnavailable", "Transfer result already reported");
        await AuditAsync(c, tx, row.Id, now, action, "player", requester.UserId);
        row = await LockAsync(c, tx, row.ClubId, row.Id);
        await tx.CommitAsync(context.RequestAborted);
        return Results.Ok(row.Public());
    }

    private static async Task<IResult> CancelAsync(HttpContext context, Guid id, NpgsqlDataSource db,
        SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var requester = Player(context);
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var row = await LockAsync(c, tx, requester.Pc.ClubId, id);
        Own(row, requester);
        var now = clock.GetUtcNow();
        row = await ReconcileAsync(c, tx, row, hub, now);
        if (Pending(row))
            row = await TransitionAsync(c, tx, row, "cancelled", now, "player", requester.UserId);
        await tx.CommitAsync(context.RequestAborted);
        return Results.Ok(row.Public());
    }

    private static async Task<IResult> LocalApproveAsync(HttpContext context, Guid id, [FromBody] JsonElement body,
        NpgsqlDataSource db, SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var requester = Player(context);
        var input = Api.Read<LocalApproval>(body, "username", "password");
        // Password verification uses its own existing rate-limit transaction, never nested under a request row lock.
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using (var check = await c.BeginTransactionAsync(context.RequestAborted))
        {
            var candidate = await LockAsync(c, check, requester.Pc.ClubId, id);
            Own(candidate, requester);
            candidate = await ReconcileAsync(c, check, candidate, hub, clock.GetUtcNow());
            await check.CommitAsync(context.RequestAborted);
            if (candidate.Status != "pending" || !TokenMatches(candidate, requester))
                throw Conflict("closed", "Request is no longer pending");
        }
        var club = await SessionService.ClubAsync(c, null, requester.Pc.ClubId);
        var adminId = await PlayerAuthEndpoints.VerifyPrivateAdminAsync(context, c, club, input.Username, input.Password, clock);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var row = await LockAsync(c, tx, requester.Pc.ClubId, id);
        Own(row, requester);
        return await DecideAsync(context, c, tx, row, adminId, "approved", hub, clock, requester);
    }

    private static async Task<IResult> ListAsync(HttpContext context, NpgsqlDataSource db,
        SessionService sessions, AgentSocketHub hub, TimeProvider clock)
    {
        RequirePrivate(sessions);
        var staff = Admin(context);
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        var rows = (await c.QueryAsync<Row>(Select + " WHERE club_id=@clubId ORDER BY created_at DESC,id DESC LIMIT 200",
            new { staff.ClubId })).ToList();
        var items = new List<object>(rows.Count);
        // Terminal rows need no locks; individual transactions reconcile only live approvals while agents consume.
        foreach (var candidate in rows)
        {
            if (!Pending(candidate))
            {
                items.Add(candidate.Public());
                continue;
            }

            await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
            var row = await LockAsync(c, tx, staff.ClubId, candidate.Id);
            row = await ReconcileAsync(c, tx, row, hub, clock.GetUtcNow());
            await tx.CommitAsync(context.RequestAborted);
            items.Add(row.Public());
        }
        return Results.Ok(new { items });
    }

    private static Task<IResult> ApproveAsync(HttpContext context, Guid id, NpgsqlDataSource db,
        SessionService sessions, AgentSocketHub hub, TimeProvider clock) =>
        WebDecideAsync(context, id, db, sessions, hub, clock, "approved");

    private static Task<IResult> DenyAsync(HttpContext context, Guid id, NpgsqlDataSource db,
        SessionService sessions, AgentSocketHub hub, TimeProvider clock) =>
        WebDecideAsync(context, id, db, sessions, hub, clock, "denied");

    private static async Task<IResult> WebDecideAsync(HttpContext context, Guid id, NpgsqlDataSource db,
        SessionService sessions, AgentSocketHub hub, TimeProvider clock, string decision)
    {
        RequirePrivate(sessions);
        var staff = Admin(context);
        await using var c = await db.OpenConnectionAsync(context.RequestAborted);
        await using var tx = await c.BeginTransactionAsync(context.RequestAborted);
        var row = await LockAsync(c, tx, staff.ClubId, id);
        return await DecideAsync(context, c, tx, row, staff.PrivateUserId!.Value, decision, hub, clock);
    }

    private static async Task<IResult> DecideAsync(HttpContext context, NpgsqlConnection c, NpgsqlTransaction tx,
        Row row, Guid admin, string decision, AgentSocketHub hub, TimeProvider clock, Requester? requester = null)
    {
        var now = clock.GetUtcNow();
        row = await ReconcileAsync(c, tx, row, hub, now);
        now = clock.GetUtcNow();
        if (Pending(row) && row.ExpiresAt <= now)
            row = await TransitionAsync(c, tx, row, "expired", now, "system", null);
        if (row.Status != "pending" || requester is not null && !TokenMatches(row, requester))
        {
            await tx.CommitAsync(context.RequestAborted);
            throw Conflict("closed", "Request is no longer pending");
        }
        // Re-check the actual account in the database while the decision is locked.
        var adminLive = await c.QuerySingleOrDefaultAsync<Guid?>("""
            SELECT u.id FROM users u JOIN clubs c ON c.network_id=u.network_id
            LEFT JOIN client_profiles p ON p.club_id=c.id AND p.user_id=u.id
            WHERE c.id=@club AND u.id=@admin AND lower(u.username)='admin' AND u.role='admin'
              AND NOT u.banned AND u.deleted_at IS NULL AND NOT coalesce(p.blacklisted,false)
            FOR SHARE OF u
            """, new { club = row.ClubId, admin }, tx);
        if (adminLive is null)
            throw ApiException.Forbidden("adminOnly", "Administrator account required");
        if (hub.ConnectionEpoch(row.PcId) != row.ConnectionEpoch)
            throw Conflict("offline", "PC connection changed; request again");
        row = await TransitionAsync(c, tx, row, decision, now, "admin", admin);
        await tx.CommitAsync(context.RequestAborted);
        return Results.Ok(row.Public());
    }

    private static bool Pending(Row row) => row.Status is "pending" or "approved";

    private static async Task<Row> ReconcileAsync(NpgsqlConnection c, NpgsqlTransaction tx, Row row,
        AgentSocketHub hub, DateTimeOffset now)
    {
        if (!Pending(row))
            return row;
        if (row.ExpiresAt <= now)
            return await TransitionAsync(c, tx, row, "expired", now, "system", null);
        if (hub.ConnectionEpoch(row.PcId) != row.ConnectionEpoch ||
            await LivePlayerAsync(c, tx, row.ClubId, row.PcId, row.UserId, row.SessionId, row.LoginTokenHash,
                row.CredentialVersion, now) is null)
            return await TransitionAsync(c, tx, row, "cancelled", now, "system", null);
        return row;
    }

    private static async Task<string?> LivePlayerAsync(NpgsqlConnection c, NpgsqlTransaction tx, Guid clubId,
        Guid pcId, Guid userId, Guid sessionId, byte[] token, int version, DateTimeOffset now) =>
        await c.QuerySingleOrDefaultAsync<string>("""
            SELECT u.username FROM sessions s
            JOIN user_tokens t ON t.pc_id=s.pc_id AND t.user_id=s.user_id
            JOIN users u ON u.id=s.user_id
            JOIN pcs p ON p.id=s.pc_id AND p.club_id=s.club_id
            LEFT JOIN client_profiles cp ON cp.club_id=s.club_id AND cp.user_id=s.user_id
            WHERE s.id=@sessionId AND s.club_id=@clubId AND s.pc_id=@pcId AND s.user_id=@userId
              AND s.private_session AND s.state='active' AND t.token_hash=@token AND t.expires_at>@now
              AND p.approved AND NOT p.maintenance AND p.deleted_at IS NULL AND p.credentials_version=@version
              AND NOT u.banned AND u.deleted_at IS NULL AND NOT coalesce(cp.blacklisted,false)
            FOR UPDATE OF s,t
            """, new { clubId, pcId, userId, sessionId, token, version, now }, tx);

    private static async Task<Row> LockAsync(NpgsqlConnection c, NpgsqlTransaction tx, Guid clubId, Guid id) =>
        await c.QuerySingleOrDefaultAsync<Row>(Select + " WHERE id=@id AND club_id=@clubId FOR UPDATE", new { id, clubId }, tx)
        ?? throw ApiException.NotFound("downloadRequest");

    private static async Task<Row> TransitionAsync(NpgsqlConnection c, NpgsqlTransaction tx, Row row, string status,
        DateTimeOffset now, string actor, Guid? actorId)
    {
        await c.ExecuteAsync("""
            UPDATE download_requests SET status=@status,
                decided_at=CASE WHEN @status IN ('approved','denied','cancelled','expired') THEN coalesce(decided_at,@now) ELSE decided_at END,
                consumed_at=CASE WHEN @status='consumed' THEN @now ELSE consumed_at END,
                decision_by=CASE WHEN @actor='admin' THEN 'admin' ELSE decision_by END
            WHERE id=@id
            """, new { row.Id, status, now, actor }, tx);
        await AuditAsync(c, tx, row.Id, now, status, actor, actorId);
        return await LockAsync(c, tx, row.ClubId, row.Id);
    }

    private static Task AuditAsync(NpgsqlConnection c, NpgsqlTransaction tx, Guid requestId, DateTimeOffset at,
        string status, string actor, Guid? actorId) =>
        c.ExecuteAsync("""
            INSERT INTO download_request_events(id,request_id,at,action,actor_kind,actor_id)
            VALUES (@id,@requestId,@at,@status,@actor,@actorId)
            """, new { id = Guid.CreateVersion7(at), requestId, at, status, actor, actorId }, tx);

    private static Requester Player(HttpContext context) => new(
        context.Features.GetRequiredFeature<AgentContext>().Pc,
        context.Features.GetRequiredFeature<UserContext>().UserId,
        UserTokens.HashOf(context.Request.Headers[AgentAuthMiddleware.UserTokenHeader].ToString()));

    private static StaffContext Admin(HttpContext context)
    {
        var staff = context.Features.GetRequiredFeature<StaffContext>();
        return staff.IsOwner && staff.PrivateUserId is not null
            ? staff : throw ApiException.Forbidden("adminOnly", "Sign in as the private administrator");
    }

    private static void RequirePrivate(SessionService sessions)
    {
        if (!sessions.PrivateClub)
            throw ApiException.Forbidden("privateClub", "Private club download authorization required");
    }

    private static void Own(Row row, Requester requester)
    {
        if (row.PcId != requester.Pc.Id || row.UserId != requester.UserId)
            throw ApiException.NotFound("downloadRequest");
    }

    private static bool TokenMatches(Row row, Requester requester) =>
        CryptographicOperations.FixedTimeEquals(row.LoginTokenHash, requester.TokenHash);

    private static ApiException Conflict(string reason, string message) =>
        new(409, ErrorCode.Conflict, message, new { reason });

    private static string Fingerprint(string? value)
    {
        if (value is not { Length: 64 } || !value.All(Uri.IsHexDigit))
            throw ApiException.Validation("fingerprint", "format");
        return value.ToLowerInvariant();
    }

    private static string FileName(string? value)
    {
        if (value is not { Length: > 0 and <= 255 } || value != value.Trim() || value is "." or ".." ||
            value.EndsWith('.') || value.Any(c => char.IsControl(c) || "\\/:*?\"<>|".Contains(c)))
            throw ApiException.Validation("fileName", "format");
        return value;
    }

    private static string Domain(string? value)
    {
        if (value is not { Length: > 0 and <= 253 } || value != value.Trim() || value.Any(c => char.IsControl(c) || "/\\?#@:".Contains(c)))
            throw ApiException.Validation("domain", "hostname");
        string host;
        try { host = new IdnMapping().GetAscii(value).ToLowerInvariant(); }
        catch (ArgumentException) { throw ApiException.Validation("domain", "hostname"); }
        if (Uri.CheckHostName(host) is not (UriHostNameType.Dns or UriHostNameType.IPv4))
            throw ApiException.Validation("domain", "hostname");
        return host;
    }

    private static string? Ip(string? value, bool tailscale)
    {
        if (value is null)
            return null;
        var field = tailscale ? "tailscaleIpv4" : "lanIpv4";
        if (!IPAddress.TryParse(value, out var address) || address.AddressFamily != AddressFamily.InterNetwork ||
            address.ToString() != value || IPAddress.IsLoopback(address) || address.Equals(IPAddress.Any))
            throw ApiException.Validation(field, "ipv4");
        var bytes = address.GetAddressBytes();
        if (tailscale && !(bytes[0] == 100 && bytes[1] >= 64 && bytes[1] < 128))
            throw ApiException.Validation(field, "tailscaleRange");
        return address.ToString();
    }
}