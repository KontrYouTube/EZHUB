using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text.Json;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Errors;
using ClubShell.Contracts.Games;
using ClubShell.Contracts.Ipc;
using ClubShell.Contracts.Pcs;
using ClubShell.Contracts.Serialization;
using ClubShell.Contracts.Sessions;
using ClubShell.Contracts.Shop;
using ClubShell.Contracts.Users;
using ClubShell.Contracts.Wallet;
using ClubShell.Core.Abstractions;
using ClubShell.Core.Configuration;
using ClubShell.Core.Security;
using ClubShell.Core.Updates;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Polly.CircuitBreaker;
using Polly.Timeout;

namespace ClubShell.Core.Http;

/// <summary>Version of the running component, derived from the entry assembly's informational version.</summary>
public static class ClubShellVersion
{
    /// <summary>Semver of the running process (build metadata after <c>+</c> stripped); <c>0.0.0</c> when unknown.</summary>
    public static string Current { get; } = Resolve();

    private static string Resolve()
    {
        var assembly = Assembly.GetEntryAssembly() ?? typeof(ClubShellVersion).Assembly;
        var informational = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        if (!string.IsNullOrWhiteSpace(informational))
        {
            var plus = informational.IndexOf('+', StringComparison.Ordinal);
            return plus > 0 ? informational[..plus] : informational;
        }

        var version = assembly.GetName().Version;
        return version is null ? "0.0.0" : $"{version.Major}.{version.Minor}.{Math.Max(0, version.Build)}";
    }
}

/// <summary>
/// <see cref="IServerClient"/> over the resilient <see cref="RetryPolicy.HttpClientName"/> client: Bearer agent JWT with
/// HMAC request signing (SERVER_API.md §2.2), single-flight token refresh on <c>401</c>, one automatic retry after a
/// <c>clockSkew</c> rejection using <c>X-Server-Time</c>, <c>Idempotency-Key</c> on creating POSTs, ETag conditional GETs,
/// and error-envelope parsing into <see cref="ServerApiException"/>. Register/login responses are stored in the
/// <see cref="ITokenStore"/> automatically; a re-registration is signed with the stored secret (D-78).
/// </summary>
public sealed class ServerClient : IServerClient, IDisposable
{
    private const string TraceHeader = "X-Trace-Id";
    private const string AgentVersionHeader = "X-Agent-Version";
    private const string ShellVersionHeader = "X-Shell-Version";
    private const string UserTokenHeader = "X-User-Token";
    private const string ClubKeyHeader = "X-Club-Key";
    private const string ReasonClockSkew = "clockSkew";
    private const string ReasonUserToken = "userToken";
    private const string DefaultArch = "x64";

    /// <summary>
    /// <c>401</c> reasons about what the player typed or holds, not the agent's token: never answered with a refresh and a
    /// retry, which would count a wrong password or PIN twice toward the sign-in lockout.
    /// </summary>
    private static readonly HashSet<string> FinalUnauthorizedReasons = new(StringComparer.Ordinal)
    {
        ReasonUserToken,
        "badCredentials",
        "badSecret",
        "invalidPin",
    };

    private static readonly AsyncLocal<Guid?> CurrentTrace = new();

    private readonly HttpClient _http;
    private readonly Lazy<HttpClient> _releaseHttp;
    private readonly ITokenStore _tokens;
    private readonly ClubKeyStore _clubKey;
    private readonly Hwid _hwid;
    private readonly IClock _clock;
    private readonly IOptionsMonitor<AgentSettings> _settings;
    private readonly ILogger<ServerClient> _logger;
    private readonly SemaphoreSlim _refreshLock = new(1, 1);
    private long _serverOffsetTicks;
    private bool _disposed;

    /// <summary>Creates the client over the <see cref="RetryPolicy.HttpClientName"/> named client.</summary>
    public ServerClient(
        IHttpClientFactory httpClientFactory,
        ITokenStore tokens,
        ClubKeyStore clubKey,
        Hwid hwid,
        IClock clock,
        IOptionsMonitor<AgentSettings> settings,
        ILogger<ServerClient> logger)
    {
        ArgumentNullException.ThrowIfNull(httpClientFactory);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(clubKey);
        ArgumentNullException.ThrowIfNull(hwid);
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(logger);
        _http = httpClientFactory.CreateClient(RetryPolicy.HttpClientName);
        _releaseHttp = new(() => httpClientFactory.CreateClient(RetryPolicy.PrivateReleaseHttpClientName));
        _tokens = tokens;
        _clubKey = clubKey;
        _hwid = hwid;
        _clock = clock;
        _settings = settings;
        _logger = logger;
    }

    private enum AuthMode
    {
        None,
        Club,
        Agent,
        User,
    }

    /// <inheritdoc />
    public TimeSpan ServerTimeOffset => TimeSpan.FromTicks(Volatile.Read(ref _serverOffsetTicks));

    /// <inheritdoc />
    public DateTimeOffset ServerNow => _clock.UtcNow + ServerTimeOffset;

    /// <inheritdoc />
    public string ShellVersion { get; set; } = "0.0.0";

    /// <inheritdoc />
    public string? AcceptLanguage { get; set; }

    /// <inheritdoc />
    public event EventHandler<UserTokenRejectedEventArgs>? UserTokenRejected;

    /// <summary>Agent version sent as <c>X-Agent-Version</c> / <c>User-Agent</c>.</summary>
    public string AgentVersion { get; } = ClubShellVersion.Current;

    /// <summary>
    /// Sets the <c>X-Trace-Id</c> for calls made in the current async flow until the returned scope is disposed
    /// (the Agent passes the IPC envelope id, ARCHITECTURE.md §10).
    /// </summary>
    public static IDisposable BeginTrace(Guid traceId)
    {
        var previous = CurrentTrace.Value;
        CurrentTrace.Value = traceId;
        return new TraceScope(previous);
    }

    #region Agents / PCs

    /// <inheritdoc />
    public async Task<AgentRegisterResponse> RegisterAsync(AgentRegisterRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var response = await SendJsonAsync<AgentRegisterRequest, AgentRegisterResponse>(HttpMethod.Post, Endpoints.AgentsRegister, request, AuthMode.Club, null, cancellationToken).ConfigureAwait(false);
        await _tokens.SetAgentAsync(new AgentTokens(response.PcId, response.AccessToken, response.RefreshToken, response.SigningSecret, response.ExpiresAt), cancellationToken).ConfigureAwait(false);
        ApplyServerTime(response.ServerTime);
        _logger.LogInformation("Registered as PC {PcId} ({PcName})", response.PcId, response.Pc.Name);
        return response;
    }

    /// <inheritdoc />
    public async Task<AgentRefreshResponse> RefreshAsync(CancellationToken cancellationToken)
    {
        await _refreshLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var current = _tokens.Agent ?? throw NotRegistered();
            return await RefreshCoreAsync(current, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    /// <inheritdoc />
    public async Task<HeartbeatResponse> HeartbeatAsync(Guid pcId, HeartbeatRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var response = await SendJsonAsync<HeartbeatRequest, HeartbeatResponse>(HttpMethod.Post, Endpoints.AgentHeartbeat(pcId), request, AuthMode.Agent, null, cancellationToken).ConfigureAwait(false);
        ApplyServerTime(response.ServerTime);
        return response;
    }

    /// <inheritdoc />
    public Task SendTelemetryAsync(Guid pcId, TelemetryBatch batch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(batch);
        return SendJsonNoContentAsync(HttpMethod.Post, Endpoints.AgentTelemetry(pcId), batch, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task<EtagResponse<AgentServerConfig>> GetConfigAsync(Guid pcId, string? etag, CancellationToken cancellationToken) =>
        GetConditionalAsync<AgentServerConfig>(Endpoints.AgentConfig(pcId), etag, AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<EtagResponse<Policy>> GetPoliciesAsync(Guid pcId, string? etag, CancellationToken cancellationToken) =>
        GetConditionalAsync<Policy>(Endpoints.AgentPolicies(pcId), etag, AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<ServerCommandsResponse> GetCommandsAsync(Guid pcId, CancellationToken cancellationToken) =>
        GetAsync<ServerCommandsResponse>(Endpoints.AgentCommands(pcId), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task AckCommandAsync(Guid pcId, Guid commandId, CommandAck ack, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(ack);
        return SendJsonNoContentAsync(HttpMethod.Post, Endpoints.AgentCommandAck(pcId, commandId), ack, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task<StaffVerifyResponse> VerifyStaffPinAsync(Guid pcId, StaffVerifyRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<StaffVerifyRequest, StaffVerifyResponse>(HttpMethod.Post, Endpoints.AgentStaffVerify(pcId), request, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<SupportChatHistory> SupportChatAsync(AgentTokens agent, UserTokens user, Guid epoch,
        SupportChatSend? message, CancellationToken cancellationToken)
    {
        const int ResponseCap = 400 * 1024;
        bool Current() => !cancellationToken.IsCancellationRequested && agent == _tokens.Agent &&
            _tokens.User is { } heldPlayer && user.HasSameCredentials(heldPlayer) &&
            !agent.IsExpired(ServerNow) && !heldPlayer.IsExpired(ServerNow) && epoch != Guid.Empty &&
            _settings.CurrentValue.Session.PrivateClub && _settings.CurrentValue.Server.SigningEnabled;
        static ServerApiException Refused(ErrorCode code = ErrorCode.Conflict, HttpStatusCode status = HttpStatusCode.Conflict) =>
            new(code, status, null, null, "Support chat request was not confirmed");
        if (!Current()) throw Refused();
        if (message is not null && (message.Id == Guid.Empty || string.IsNullOrWhiteSpace(message.Text) ||
            message.Text.Length > SupportChatProtocol.MaxTextLength))
            throw Refused(ErrorCode.Validation, HttpStatusCode.BadRequest);

        Uri uri = Endpoints.BuildUri(_settings.CurrentValue.Server.BaseUrl, Endpoints.AgentSupportChat(agent.PcId, epoch));
        if (uri.Scheme != "https" || uri.IdnHost != "device.example.invalid" || uri.Port != 443 ||
            uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
            !uri.AbsolutePath.StartsWith("/api/v1/agents/", StringComparison.Ordinal))
            throw Refused(ErrorCode.Forbidden, HttpStatusCode.Forbidden);

        byte[]? body = message is null ? null : JsonDefaults.SerializeToUtf8Bytes(message);
        try
        {
            using var request = new HttpRequestMessage(message is null ? HttpMethod.Get : HttpMethod.Post, uri);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", agent.AccessToken);
            request.Headers.Add(UserTokenHeader, user.AccessToken);
            request.Headers.CacheControl = new CacheControlHeaderValue { NoCache = true, NoStore = true };
            if (body is not null)
            {
                request.Content = new ByteArrayContent(body);
                request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            }
            byte[] secret = agent.DecodeSigningSecret();
            try
            {
                long timestamp = ServerNow.ToUnixTimeSeconds();
                request.Headers.Add(Signing.TimestampHeader, timestamp.ToString(CultureInfo.InvariantCulture));
                request.Headers.Add(Signing.SignatureHeader, Signing.Sign(secret, timestamp, request.Method.Method,
                    uri.PathAndQuery, body is null ? Signing.EmptyBodySha256 : Signing.Sha256Hex(body)));
            }
            finally { System.Security.Cryptography.CryptographicOperations.ZeroMemory(secret); }
            if (!Current()) throw Refused();

            // No retry, refresh, redirect, guest outbox, or logging of bodies. Never consume an error body.
            using var response = await _releaseHttp.Value.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken)
                .ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
                throw Refused(ErrorCodes.FromHttpStatus((int)response.StatusCode), response.StatusCode);
            if (!Current() || response.Content.Headers.ContentLength is > ResponseCap ||
                response.Content.Headers.ContentType?.MediaType != "application/json") throw Refused();

            await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
            using var memory = new MemoryStream();
            var chunk = new byte[8192];
            try
            {
                int count;
                while ((count = await stream.ReadAsync(chunk, cancellationToken).ConfigureAwait(false)) != 0)
                {
                    if (memory.Length > ResponseCap - count || !Current()) throw Refused();
                    memory.Write(chunk.AsSpan(0, count));
                }
                if (!Current()) throw Refused();
                var result = JsonDefaults.Deserialize<SupportChatHistory>(memory.GetBuffer().AsSpan(0, (int)memory.Length));
                if (result is null || result.SessionId == Guid.Empty || !ValidSupportChatHistory(result) || !Current()) throw Refused();
                return result;
            }
            finally
            {
                System.Security.Cryptography.CryptographicOperations.ZeroMemory(chunk);
                System.Security.Cryptography.CryptographicOperations.ZeroMemory(memory.GetBuffer());
            }
        }
        catch (JsonException) { throw Refused(ErrorCode.ServerUnavailable, HttpStatusCode.ServiceUnavailable); }
        catch (HttpRequestException) { throw Refused(ErrorCode.ServerUnavailable, HttpStatusCode.ServiceUnavailable); }
        catch (IOException) { throw Refused(ErrorCode.ServerUnavailable, HttpStatusCode.ServiceUnavailable); }
        finally
        {
            if (body is not null) System.Security.Cryptography.CryptographicOperations.ZeroMemory(body);
        }
    }

    private static bool ValidSupportChatHistory(SupportChatHistory history) =>
        history.Messages is not null && history.Messages.Count <= SupportChatProtocol.MaxMessages &&
        history.Messages.All(message => message is not null && message.Id != Guid.Empty &&
            message.Direction is "guest" or "staff" && !string.IsNullOrWhiteSpace(message.Text) &&
            message.Text.Length <= SupportChatProtocol.MaxTextLength && message.At != default) &&
        history.Messages.Select(message => message.Id).Distinct().Count() == history.Messages.Count;

    /// <inheritdoc />
    public async Task<AuthResponse> IssuePlayerTokenAsync(Guid pcId, Guid userId, CancellationToken cancellationToken)
    {
        var response = await PostEmptyAsync<AuthResponse>(Endpoints.AgentPlayerToken(pcId, userId), AuthMode.Agent, cancellationToken).ConfigureAwait(false);
        await StoreUserTokensAsync(response, cancellationToken).ConfigureAwait(false);
        return response;
    }

    /// <inheritdoc />
    public Task<PcsResponse> GetPcsAsync(string? zone, CancellationToken cancellationToken) =>
        GetAsync<PcsResponse>(Endpoints.Pcs + new QueryBuilder().Add("zone", zone), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<Pc> GetPcAsync(Guid pcId, CancellationToken cancellationToken) =>
        GetAsync<Pc>(Endpoints.Pc(pcId), AuthMode.Agent, cancellationToken);

    #endregion

    #region Downloads

    private const string DownloadRequests = "downloads/requests";
    /// <inheritdoc />
    public Task<DownloadPolicyServerResult> SetDownloadPolicyAsync(Guid pcId, DownloadPolicyChange request, CancellationToken cancellationToken) =>
        SendJsonAsync<DownloadPolicyChange, DownloadPolicyServerResult>(HttpMethod.Patch, $"agents/{pcId:D}/download-policy", request, AuthMode.User, null, cancellationToken);
    /// <inheritdoc />
    public Task<DownloadServerRow> CreateDownloadAsync(DownloadCreateServerRequest request, CancellationToken cancellationToken) =>
        SendJsonAsync<DownloadCreateServerRequest, DownloadServerRow>(HttpMethod.Post, DownloadRequests, request, AuthMode.User, null, cancellationToken);
    /// <inheritdoc />
    public Task<DownloadServerRow> GetDownloadAsync(Guid id, CancellationToken cancellationToken) =>
        GetAsync<DownloadServerRow>($"{DownloadRequests}/{id:D}", AuthMode.User, cancellationToken);
    /// <inheritdoc />
    public Task<DownloadServerRow> ApproveDownloadAsync(Guid id, SysAdminDesktopRequest credentials, CancellationToken cancellationToken) =>
        SendJsonAsync<SysAdminDesktopRequest, DownloadServerRow>(HttpMethod.Post, $"{DownloadRequests}/{id:D}/local-approve", credentials, AuthMode.User, null, cancellationToken);
    /// <inheritdoc />
    public Task<DownloadServerRow> ConsumeDownloadAsync(Guid id, DownloadConsumeServerRequest request, CancellationToken cancellationToken) =>
        SendJsonAsync<DownloadConsumeServerRequest, DownloadServerRow>(HttpMethod.Post, $"{DownloadRequests}/{id:D}/consume", request, AuthMode.User, null, cancellationToken);
    /// <inheritdoc />
    public Task<DownloadServerRow> CancelDownloadAsync(Guid id, CancellationToken cancellationToken) =>
        PostEmptyAsync<DownloadServerRow>($"{DownloadRequests}/{id:D}/cancel", AuthMode.User, cancellationToken);
    /// <inheritdoc />
    public Task<DownloadServerRow> ReportDownloadResultAsync(Guid id, DownloadResultServerRequest result, CancellationToken cancellationToken) =>
        SendJsonAsync<DownloadResultServerRequest, DownloadServerRow>(HttpMethod.Post,$"{DownloadRequests}/{id:D}/result",result,AuthMode.User,null,cancellationToken);

    #endregion

    #region Auth / users

    /// <inheritdoc />
    public Task<ClubAdminVerification> VerifyClubAdminAsync(SysAdminDesktopRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (request.DesktopPin is not null) throw new ArgumentException("Desktop PIN cannot verify admin credentials.", nameof(request));
        return SendJsonAsync<SysAdminDesktopRequest, ClubAdminVerification>(HttpMethod.Post, Endpoints.AuthAdminVerify, request, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task<ClubAdminVerification> VerifyDesktopExitAsync(DesktopExitVerification request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<DesktopExitVerification, ClubAdminVerification>(HttpMethod.Post, Endpoints.AuthDesktopExitVerify, request, AuthMode.User, null, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<AuthResponse> LoginAsync(AuthRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var response = await SendJsonAsync<AuthRequest, AuthResponse>(HttpMethod.Post, Endpoints.AuthLogin, request, AuthMode.Agent, null, cancellationToken).ConfigureAwait(false);
        await StoreUserTokensAsync(response, cancellationToken).ConfigureAwait(false);
        return response;
    }

    /// <inheritdoc />
    public Task<QrLoginStart> StartQrLoginAsync(QrStartRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<QrStartRequest, QrLoginStart>(HttpMethod.Post, Endpoints.AuthQrStart, request, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<QrLoginStatus> GetQrLoginStatusAsync(string qrToken, CancellationToken cancellationToken)
    {
        var status = await GetAsync<QrLoginStatus>(Endpoints.AuthQr(qrToken), AuthMode.Agent, cancellationToken).ConfigureAwait(false);
        if (status.Auth is { } auth)
        {
            await StoreUserTokensAsync(auth, cancellationToken).ConfigureAwait(false);
        }

        return status;
    }

    /// <inheritdoc />
    public async Task<AuthResponse> GuestLoginAsync(GuestAuthRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var response = await SendJsonAsync<GuestAuthRequest, AuthResponse>(HttpMethod.Post, Endpoints.AuthGuest, request, AuthMode.Agent, null, cancellationToken).ConfigureAwait(false);
        await StoreUserTokensAsync(response, cancellationToken).ConfigureAwait(false);
        return response;
    }

    /// <inheritdoc />
    public async Task<AuthResponse> RegisterPlayerAsync(RegisterAuthRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        // No idempotency key, so the retry policy never repeats it: a lost answer must not make a second account.
        var response = await SendJsonAsync<RegisterAuthRequest, AuthResponse>(HttpMethod.Post, Endpoints.AuthRegister, request, AuthMode.Agent, null, cancellationToken).ConfigureAwait(false);
        await StoreUserTokensAsync(response, cancellationToken).ConfigureAwait(false);
        return response;
    }

    /// <inheritdoc />
    public async Task LogoutAsync(LogoutRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        try
        {
            await SendJsonNoContentAsync(HttpMethod.Post, Endpoints.AuthLogout, request, AuthMode.User, null, cancellationToken).ConfigureAwait(false);
        }
        catch (ServerApiException ex) when (!ex.IsRetryable)
        {
            // Refused (the token is already gone server-side): nothing is left to revoke with it.
            await _tokens.SetUserAsync(null, CancellationToken.None).ConfigureAwait(false);
            throw;
        }

        // Kept after a transport failure or a cancellation: the Agent replays the sign-out with it from its outbox.
        await _tokens.SetUserAsync(null, CancellationToken.None).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public Task<User> GetUserAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<User>(Endpoints.User(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<User> UpdateUserAsync(Guid userId, ProfileUpdateRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<ProfileUpdateRequest, User>(HttpMethod.Patch, Endpoints.User(userId), request, AuthMode.User, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task<UserStats> GetUserStatsAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<UserStats>(Endpoints.UserStats(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<ProfileAchievementsResponse> GetUserAchievementsAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<ProfileAchievementsResponse>(Endpoints.UserAchievements(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<Loyalty> GetUserLoyaltyAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<Loyalty>(Endpoints.UserLoyalty(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<UserPrefs> GetUserPrefsAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<UserPrefs>(Endpoints.UserPrefs(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<UserPrefs> SaveUserPrefsAsync(Guid userId, UserPrefs prefs, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(prefs);
        return SendJsonAsync<UserPrefs, UserPrefs>(HttpMethod.Put, Endpoints.UserPrefs(userId), prefs, AuthMode.User, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task VerifyPinAsync(Guid userId, PinVerifyRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonNoContentAsync(HttpMethod.Post, Endpoints.UserPinVerify(userId), request, AuthMode.User, null, cancellationToken);
    }

    #endregion

    #region Sessions

    /// <inheritdoc />
    public Task<Session?> GetCurrentSessionAsync(Guid pcId, CancellationToken cancellationToken) =>
        GetOrNoContentAsync<Session>(Endpoints.SessionsCurrent + new QueryBuilder().Add("pcId", pcId), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<Session> CreateSessionAsync(SessionCreateRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<SessionCreateRequest, Session>(HttpMethod.Post, Endpoints.Sessions, request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task<Session> PauseSessionAsync(Guid sessionId, CancellationToken cancellationToken) =>
        PostEmptyAsync<Session>(Endpoints.SessionPause(sessionId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<Session> ResumeSessionAsync(Guid sessionId, CancellationToken cancellationToken) =>
        PostEmptyAsync<Session>(Endpoints.SessionResume(sessionId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public async Task<SessionEndResult> EndSessionAsync(Guid sessionId, SessionEndReport report, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(report);

        // The player's token goes only with the player's own reasons: with it the server accepts user/idle and nothing
        // else (403 staffOnly). Time up, a cash desk command or a restart are the Agent's ends, sent as the Agent.
        var auth = report.Reason is SessionEndReason.User or SessionEndReason.Idle ? AuthMode.User : AuthMode.Agent;
        try
        {
            return await SendJsonAsync<SessionEndReport, SessionEndResult>(HttpMethod.Post, Endpoints.SessionEnd(sessionId), report, auth, null, cancellationToken).ConfigureAwait(false);
        }
        catch (ServerApiException ex) when (ex.Code == ErrorCode.SessionNotActive && TryGetEndedSession(ex, out var session))
        {
            _logger.LogInformation("Session {SessionId} was already ended server-side", sessionId);
            return new SessionEndResult(session, Money.Zero, Money.Zero);
        }
    }

    /// <inheritdoc />
    public Task<Session> ExtendSessionAsync(Guid sessionId, SessionExtendRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<SessionExtendRequest, Session>(HttpMethod.Post, Endpoints.SessionExtend(sessionId), request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task PostSessionEventsAsync(Guid sessionId, SessionEventsBatch batch, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(batch);
        return SendJsonNoContentAsync(HttpMethod.Post, Endpoints.SessionEvents(sessionId), batch, AuthMode.Agent, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task<SessionHandoff> GetSessionHandoffAsync(Guid sessionId, CancellationToken cancellationToken) =>
        GetAsync<SessionHandoff>(Endpoints.SessionHandoff(sessionId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<SessionQuote> QuoteSessionAsync(SessionQuoteRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<SessionQuoteRequest, SessionQuote>(HttpMethod.Post, Endpoints.SessionsQuote, request, AuthMode.User, null, cancellationToken);
    }

    #endregion

    #region Games / apps

    /// <inheritdoc />
    public Task<EtagResponse<GamesListResponse>> GetGamesAsync(string? zone, int? page, int? pageSize, string? etag, CancellationToken cancellationToken)
    {
        var query = new QueryBuilder().Add("zone", zone).Add("page", page).Add("pageSize", pageSize);
        return GetConditionalAsync<GamesListResponse>(Endpoints.Games + query, etag, AuthMode.User, cancellationToken);
    }

    /// <inheritdoc />
    public Task<Game> GetGameAsync(Guid gameId, CancellationToken cancellationToken) =>
        GetAsync<Game>(Endpoints.Game(gameId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<AccountLease> LeaseAccountAsync(Guid gameId, Guid sessionId, CancellationToken cancellationToken) =>
        GetAsync<AccountLease>(Endpoints.GameAccountLease(gameId) + new QueryBuilder().Add("sessionId", sessionId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public async Task ReleaseAccountLeaseAsync(Guid gameId, Guid leaseId, AccountLeaseRelease release, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(release);
        try
        {
            await SendJsonNoContentAsync(HttpMethod.Post, Endpoints.GameAccountLeaseRelease(gameId, leaseId), release, AuthMode.Agent, null, cancellationToken).ConfigureAwait(false);
        }
        catch (ServerApiException ex) when (ex.Code == ErrorCode.NotFound)
        {
            _logger.LogDebug("Lease {LeaseId} already released", leaseId);
        }
    }

    /// <inheritdoc />
    public Task<AccountLease> RenewAccountLeaseAsync(Guid gameId, Guid leaseId, CancellationToken cancellationToken) =>
        PostEmptyAsync<AccountLease>(Endpoints.GameAccountLeaseRenew(gameId, leaseId), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<SaveUploadTarget> GetSaveUploadTargetAsync(Guid gameId, Guid leaseId, CancellationToken cancellationToken) =>
        GetAsync<SaveUploadTarget>(Endpoints.GameAccountSaveUpload(gameId, leaseId), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<PlayerSettingsBundle?> GetPlayerSettingsAsync(Guid userId, Guid gameId, CancellationToken cancellationToken) =>
        GetOrNoContentAsync<PlayerSettingsBundle>(Endpoints.UserGameSetting(userId, gameId), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<SaveUploadTarget> GetPlayerSettingsUploadTargetAsync(Guid userId, Guid gameId, CancellationToken cancellationToken) =>
        PostEmptyAsync<SaveUploadTarget>(Endpoints.UserGameSettingUploadTarget(userId, gameId), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<PlayerSettingsBundle> CommitPlayerSettingsAsync(Guid userId, Guid gameId, PlayerSettingsCommitRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<PlayerSettingsCommitRequest, PlayerSettingsBundle>(HttpMethod.Put, Endpoints.UserGameSetting(userId, gameId), request, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task<PlayerSettingsListResponse> ListPlayerSettingsAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<PlayerSettingsListResponse>(Endpoints.UserGameSettings(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public async Task DeletePlayerSettingsAsync(Guid userId, Guid gameId, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(HttpMethod.Delete, Endpoints.UserGameSetting(userId, gameId), null, AuthMode.User, null, null, cancellationToken).ConfigureAwait(false);
        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public Task SendLaunchReportAsync(Guid gameId, LaunchReport report, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(report);
        return SendJsonNoContentAsync(HttpMethod.Post, Endpoints.GameLaunchReport(gameId), report, AuthMode.Agent, null, cancellationToken);
    }

    /// <inheritdoc />
    public Task<EtagResponse<AppsListResponse>> GetAppsAsync(string? etag, CancellationToken cancellationToken) =>
        GetConditionalAsync<AppsListResponse>(Endpoints.Apps, etag, AuthMode.Agent, cancellationToken);

    #endregion

    #region Wallet / tariffs

    /// <inheritdoc />
    public Task<Balance> GetBalanceAsync(Guid userId, CancellationToken cancellationToken) =>
        GetAsync<Balance>(Endpoints.WalletBalance(userId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<PagedResult<Transaction>> GetTransactionsAsync(Guid userId, WalletHistoryRequest query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var q = new QueryBuilder()
            .Add("page", query.Page)
            .Add("pageSize", query.PageSize)
            .Add("from", query.From)
            .Add("to", query.To)
            .AddEnum("type", query.Type);
        return GetAsync<PagedResult<Transaction>>(Endpoints.WalletTransactions(userId) + q, AuthMode.User, cancellationToken);
    }

    /// <inheritdoc />
    public Task<EtagResponse<TariffsResponse>> GetTariffsAsync(string? zone, string? etag, CancellationToken cancellationToken) =>
        GetConditionalAsync<TariffsResponse>(Endpoints.Tariffs + new QueryBuilder().Add("zone", zone), etag, AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<TopupIntent> CreateTopupIntentAsync(Guid userId, TopupIntentCreateRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<TopupIntentCreateRequest, TopupIntent>(HttpMethod.Post, Endpoints.WalletTopupIntent(userId), request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task<TopupIntent> GetTopupIntentAsync(Guid userId, Guid intentId, CancellationToken cancellationToken) =>
        GetAsync<TopupIntent>(Endpoints.WalletTopupIntentStatus(userId, intentId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<WalletRedeemPromoResponse> RedeemPromoAsync(Guid userId, string code, CancellationToken cancellationToken) =>
        SendJsonAsync<WalletRedeemPromoRequest, WalletRedeemPromoResponse>(
            HttpMethod.Post, Endpoints.WalletPromo(userId), new WalletRedeemPromoRequest(code), AuthMode.User, Guid.NewGuid(), cancellationToken);

    #endregion

    #region Shop

    /// <inheritdoc />
    public Task<EtagResponse<ShopProductsResponse>> GetProductsAsync(ProductCategory? category, string? etag, CancellationToken cancellationToken) =>
        GetConditionalAsync<ShopProductsResponse>(Endpoints.ShopProducts + new QueryBuilder().AddEnum("category", category), etag, AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<Order> CreateOrderAsync(OrderCreateRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<OrderCreateRequest, Order>(HttpMethod.Post, Endpoints.ShopOrders, request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task<Order> GetOrderAsync(Guid orderId, CancellationToken cancellationToken) =>
        GetAsync<Order>(Endpoints.ShopOrder(orderId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<PagedResult<Order>> GetOrdersAsync(Guid userId, int? page, int? pageSize, bool? activeOnly, CancellationToken cancellationToken)
    {
        var query = new QueryBuilder().Add("userId", userId).Add("page", page).Add("pageSize", pageSize).Add("activeOnly", activeOnly);
        return GetAsync<PagedResult<Order>>(Endpoints.ShopOrders + query, AuthMode.User, cancellationToken);
    }

    /// <inheritdoc />
    public Task<Order> CancelOrderAsync(Guid orderId, CancellationToken cancellationToken) =>
        PostEmptyAsync<Order>(Endpoints.ShopOrderCancel(orderId), AuthMode.User, cancellationToken);

    #endregion

    #region Chat

    /// <inheritdoc />
    public Task<ChatHistoryResponse> GetMessagesAsync(string roomId, Guid? before, int? limit, CancellationToken cancellationToken)
    {
        var query = new QueryBuilder().Add("before", before).Add("limit", limit);
        return GetAsync<ChatHistoryResponse>(Endpoints.ChatMessages(roomId) + query, AuthMode.User, cancellationToken);
    }

    /// <inheritdoc />
    public Task<ChatMessage> PostMessageAsync(string roomId, ChatPostRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<ChatPostRequest, ChatMessage>(HttpMethod.Post, Endpoints.ChatMessages(roomId), request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task<ChatMarkReadResponse> MarkReadAsync(string roomId, ChatReadRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<ChatReadRequest, ChatMarkReadResponse>(HttpMethod.Post, Endpoints.ChatRead(roomId), request, AuthMode.User, null, cancellationToken);
    }

    #endregion

    #region Booking

    /// <inheritdoc />
    public Task<BookingSeatsResponse> GetSeatsAsync(DateOnly day, CancellationToken cancellationToken) =>
        GetAsync<BookingSeatsResponse>(Endpoints.BookingSeats + new QueryBuilder().Add("date", day), AuthMode.Agent, cancellationToken);

    /// <inheritdoc />
    public Task<Booking> ReserveAsync(BookingCreateRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<BookingCreateRequest, Booking>(HttpMethod.Post, Endpoints.BookingReserve, request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<Booking> CancelBookingAsync(Guid bookingId, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(HttpMethod.Delete, Endpoints.Booking(bookingId), null, AuthMode.User, null, null, cancellationToken).ConfigureAwait(false);
        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
        return await ReadBodyAsync<Booking>(response, cancellationToken).ConfigureAwait(false);
    }

    #endregion

    #region Tournaments

    /// <inheritdoc />
    public Task<TournamentsListResponse> GetTournamentsAsync(TournamentState? state, Guid? gameId, CancellationToken cancellationToken)
    {
        var query = new QueryBuilder().AddEnum("state", state).Add("gameId", gameId);
        return GetAsync<TournamentsListResponse>(Endpoints.Tournaments + query, AuthMode.User, cancellationToken);
    }

    /// <inheritdoc />
    public Task<Tournament> JoinTournamentAsync(Guid tournamentId, CancellationToken cancellationToken) =>
        PostEmptyAsync<Tournament>(Endpoints.TournamentJoin(tournamentId), AuthMode.User, cancellationToken);

    /// <inheritdoc />
    public Task<TournamentsLeaderboardResponse> GetLeaderboardAsync(Guid tournamentId, int? limit, CancellationToken cancellationToken) =>
        GetAsync<TournamentsLeaderboardResponse>(Endpoints.TournamentLeaderboard(tournamentId) + new QueryBuilder().Add("limit", limit), AuthMode.User, cancellationToken);

    #endregion

    #region Updates / support / anti-cheat

    /// <inheritdoc />
    public Task<UpdateManifest?> GetUpdateManifestAsync(UpdateChannel channel, UpdateComponent component, string currentVersion, CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(currentVersion);
        var query = new QueryBuilder().Add("component", QueryBuilder.EnumName(component)).Add("current", currentVersion).Add("arch", DefaultArch);
        return GetOrNoContentAsync<UpdateManifest>(Endpoints.UpdateManifest(channel) + query, AuthMode.Agent, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<PrivateReleaseEnvelope?> GetPrivateReleaseAsync(string currentVersion, CancellationToken ct)
    {
        if (!PrivateReleaseTrust.IsVersion(currentVersion)) throw new ArgumentException("Invalid installed version.", nameof(currentVersion));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        using var response = await SendAsync(HttpMethod.Get, "releases/current?current=" + currentVersion, null, AuthMode.Agent, null, null, timeout.Token).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.NoContent) return null;
        if (response.StatusCode != HttpStatusCode.OK) throw new InvalidDataException("Private release request rejected.");
        var bytes = await ReadPrivateReleaseBytesAsync(response, 32768, null, timeout.Token).ConfigureAwait(false);
        return JsonDefaults.Deserialize<PrivateReleaseEnvelope>(bytes) ?? throw new InvalidDataException("Empty release envelope.");
    }

    /// <inheritdoc />
    public async Task<byte[]> GetPrivateReleaseChunkAsync(string releaseId, int index, int expectedLength, CancellationToken ct)
    {
        if (!PrivateReleaseTrust.IsDigest(releaseId) || index is < 0 or >= 32 || expectedLength is <= 0 or > PrivateReleaseTrust.ChunkSize)
            throw new ArgumentException("Invalid release chunk.");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        using var response = await SendAsync(HttpMethod.Get, $"releases/{releaseId}/chunks/{index}", null, AuthMode.Agent, null, null, timeout.Token).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.OK) throw new InvalidDataException("Private release chunk rejected.");
        return await ReadPrivateReleaseBytesAsync(response, expectedLength, expectedLength, timeout.Token).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task ReportPrivateReleaseAsync(string releaseId, PrivateReleaseStatus status, CancellationToken ct)
    {
        if (!PrivateReleaseTrust.IsDigest(releaseId)) throw new ArgumentException("Invalid release ID.", nameof(releaseId));
        ArgumentNullException.ThrowIfNull(status);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(30));
        using var response = await SendAsync(HttpMethod.Post, $"releases/{releaseId}/status", JsonDefaults.SerializeToUtf8Bytes(status), AuthMode.Agent, null, null, timeout.Token).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.NoContent) throw new InvalidDataException("Private release status rejected.");
    }

    private static async Task<byte[]> ReadPrivateReleaseBytesAsync(HttpResponseMessage response, int maximum, int? exact, CancellationToken ct)
    {
        if (response.Content.Headers.ContentLength is { } length && (length > maximum || (exact is not null && length != exact)))
            throw new InvalidDataException("Unexpected release response length.");
        using var data = new MemoryStream(maximum);
        using var stream = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        byte[] buffer = new byte[Math.Min(65536, maximum + 1)];
        int count;
        while ((count = await stream.ReadAsync(buffer, ct).ConfigureAwait(false)) != 0)
        {
            if (data.Length + count > maximum) throw new InvalidDataException("Oversized release response.");
            data.Write(buffer, 0, count);
        }
        if (exact is not null && data.Length != exact) throw new InvalidDataException("Incomplete release chunk.");
        return data.ToArray();
    }

    /// <inheritdoc />
    public Task<SysCallAdminResponse> CallAdminAsync(CallAdminTicketRequest request, Guid idempotencyKey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendJsonAsync<CallAdminTicketRequest, SysCallAdminResponse>(HttpMethod.Post, Endpoints.SupportCallAdmin, request, AuthMode.User, idempotencyKey, cancellationToken);
    }

    /// <inheritdoc />
    public Task ReportAntiCheatAsync(AntiCheatReport report, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(report);
        return SendJsonNoContentAsync(HttpMethod.Post, Endpoints.AnticheatReport, report, AuthMode.Agent, null, cancellationToken);
    }

    #endregion

    /// <inheritdoc />
    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _http.Dispose();
        if (_releaseHttp.IsValueCreated) _releaseHttp.Value.Dispose();
        _refreshLock.Dispose();
        GC.SuppressFinalize(this);
    }

    #region Transport

    private static ServerApiException NotRegistered() =>
        new(ErrorCode.Unauthorized, HttpStatusCode.Unauthorized, null, null, "Agent is not registered (no tokens); call RegisterAsync");

    private static string? ReadTraceId(HttpResponseMessage response) =>
        response.Headers.TryGetValues(TraceHeader, out var values) ? values.FirstOrDefault() : null;

    private static bool TryReadServerTime(HttpResponseMessage response, out DateTimeOffset serverTime)
    {
        serverTime = default;
        return response.Headers.TryGetValues(Signing.ServerTimeHeader, out var values)
            && values.FirstOrDefault() is { } text
            && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out serverTime);
    }

    private static bool TryGetEndedSession(ServerApiException error, out Session session)
    {
        if (error.Error?.Details is { ValueKind: JsonValueKind.Object } details
            && details.TryGetProperty("session", out var element)
            && element.ValueKind == JsonValueKind.Object
            && JsonDefaults.FromElement<Session>(element) is { State: SessionState.Ended } ended)
        {
            session = ended;
            return true;
        }

        session = null!;
        return false;
    }

    private static async Task<ServerApiException> ReadErrorAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        var status = (int)response.StatusCode;
        ServerError? error = null;
        if (response.Content.Headers.ContentLength != 0)
        {
            try
            {
                var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
                await using (stream.ConfigureAwait(false))
                {
                    using var document = await JsonDocument.ParseAsync(stream, default, cancellationToken).ConfigureAwait(false);
                    if (document.RootElement.ValueKind == JsonValueKind.Object
                        && document.RootElement.TryGetProperty("error", out var element)
                        && element.ValueKind == JsonValueKind.Object)
                    {
                        error = ParseServerError(element, status);
                    }
                }
            }
            catch (Exception ex) when (ex is JsonException or IOException or HttpRequestException)
            {
                // Non-JSON error body (proxy page, empty 5xx): fall back to the status mapping below.
            }
        }

        var code = error?.Code ?? ErrorCodes.FromHttpStatus(status);
        return new ServerApiException(code, response.StatusCode, error, error?.TraceId ?? ReadTraceId(response));
    }

    private static ServerError? ParseServerError(JsonElement element, int status)
    {
        try
        {
            return JsonDefaults.FromElement<ServerError>(element);
        }
        catch (JsonException)
        {
            // A newer server may send an error.code this build does not know: keep message/details/traceId and take
            // the code from the HTTP status.
            return new ServerError(
                ErrorCodes.FromHttpStatus(status),
                ReadString(element, "message") ?? string.Empty,
                element.TryGetProperty("details", out var details) && details.ValueKind == JsonValueKind.Object ? details.Clone() : null,
                ReadString(element, "traceId")!); // null when absent, as from the deserializer: X-Trace-Id is the fallback
        }
    }

    private static string? ReadString(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static async Task EnsureSuccessAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        if (!response.IsSuccessStatusCode)
        {
            throw await ReadErrorAsync(response, cancellationToken).ConfigureAwait(false);
        }
    }

    private static async Task<TResponse> ReadBodyAsync<TResponse>(HttpResponseMessage response, CancellationToken cancellationToken)
        where TResponse : class
    {
        try
        {
            var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
            await using (stream.ConfigureAwait(false))
            {
                var value = await JsonDefaults.DeserializeAsync<TResponse>(stream, cancellationToken).ConfigureAwait(false);
                return value ?? throw new ServerApiException(ErrorCode.ProtocolError, response.StatusCode, null, ReadTraceId(response), "Empty response body");
            }
        }
        catch (JsonException ex)
        {
            throw new ServerApiException(ErrorCode.ProtocolError, response.StatusCode, null, ReadTraceId(response), "Malformed response body", ex);
        }
    }

    private async Task<TResponse> GetAsync<TResponse>(string path, AuthMode auth, CancellationToken cancellationToken)
        where TResponse : class
    {
        using var response = await SendAsync(HttpMethod.Get, path, null, auth, null, null, cancellationToken).ConfigureAwait(false);
        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
        return await ReadBodyAsync<TResponse>(response, cancellationToken).ConfigureAwait(false);
    }

    private async Task<TResponse?> GetOrNoContentAsync<TResponse>(string path, AuthMode auth, CancellationToken cancellationToken)
        where TResponse : class
    {
        using var response = await SendAsync(HttpMethod.Get, path, null, auth, null, null, cancellationToken).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.NoContent)
        {
            return null;
        }

        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
        return await ReadBodyAsync<TResponse>(response, cancellationToken).ConfigureAwait(false);
    }

    private async Task<EtagResponse<TResponse>> GetConditionalAsync<TResponse>(string path, string? etag, AuthMode auth, CancellationToken cancellationToken)
        where TResponse : class
    {
        using var response = await SendAsync(HttpMethod.Get, path, null, auth, null, etag, cancellationToken).ConfigureAwait(false);
        if (response.StatusCode == HttpStatusCode.NotModified)
        {
            return EtagResponse<TResponse>.Unchanged(response.Headers.ETag?.Tag ?? etag);
        }

        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
        var value = await ReadBodyAsync<TResponse>(response, cancellationToken).ConfigureAwait(false);
        return new EtagResponse<TResponse>(value, response.Headers.ETag?.Tag, false);
    }

    private async Task<TResponse> PostEmptyAsync<TResponse>(string path, AuthMode auth, CancellationToken cancellationToken)
        where TResponse : class
    {
        using var response = await SendAsync(HttpMethod.Post, path, null, auth, null, null, cancellationToken).ConfigureAwait(false);
        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
        return await ReadBodyAsync<TResponse>(response, cancellationToken).ConfigureAwait(false);
    }

    private async Task<TResponse> SendJsonAsync<TRequest, TResponse>(HttpMethod method, string path, TRequest body, AuthMode auth, Guid? idempotencyKey, CancellationToken cancellationToken)
        where TResponse : class
    {
        using var response = await SendAsync(method, path, JsonDefaults.SerializeToUtf8Bytes(body), auth, idempotencyKey, null, cancellationToken).ConfigureAwait(false);
        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
        return await ReadBodyAsync<TResponse>(response, cancellationToken).ConfigureAwait(false);
    }

    private async Task SendJsonNoContentAsync<TRequest>(HttpMethod method, string path, TRequest body, AuthMode auth, Guid? idempotencyKey, CancellationToken cancellationToken)
    {
        using var response = await SendAsync(method, path, JsonDefaults.SerializeToUtf8Bytes(body), auth, idempotencyKey, null, cancellationToken).ConfigureAwait(false);
        await EnsureSuccessAsync(response, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Sends one logical request: signs, sends, and handles <c>401</c> (clock skew → retry once, expired token → refresh once).</summary>
    private async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, byte[]? body, AuthMode auth, Guid? idempotencyKey, string? etag, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        var traceId = CurrentTrace.Value ?? Guid.NewGuid();
        var refreshed = false;
        var skewCorrected = false;
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var server = _settings.CurrentValue.Server;
            var uri = Endpoints.BuildUri(server.BaseUrl, path);
            if (path.StartsWith("releases/", StringComparison.Ordinal) &&
                (!server.SigningEnabled || uri.Scheme != "https" || uri.Host != "device.example.invalid" || uri.Port != 443 ||
                 !string.IsNullOrEmpty(uri.UserInfo) || !uri.AbsolutePath.StartsWith("/api/v1/releases/", StringComparison.Ordinal)))
                throw new InvalidOperationException("Private updates require signed production HTTPS.");
            var (response, accessToken, userToken) = await SendOnceAsync(method, uri, body, auth, idempotencyKey, etag, server, traceId, cancellationToken).ConfigureAwait(false);
            if (auth is AuthMode.None or AuthMode.Club)
            {
                // Refresh and register: every answer, an error too, carries X-Server-Time. A registration that follows a
                // rejected refresh then signs its proof by the server's clock, even on a PC whose clock is off (D-78).
                if (TryReadServerTime(response, out var answeredAt))
                {
                    ApplyServerTime(answeredAt);
                }

                return response;
            }

            if (response.StatusCode != HttpStatusCode.Unauthorized)
            {
                return response;
            }

            var error = await ReadErrorAsync(response, cancellationToken).ConfigureAwait(false);
            var hasServerTime = TryReadServerTime(response, out var serverTime);
            response.Dispose();
            var reason = error.Reason;
            if (!skewCorrected && hasServerTime && string.Equals(reason, ReasonClockSkew, StringComparison.Ordinal))
            {
                skewCorrected = true;
                ApplyServerTime(serverTime);
                _logger.LogWarning("Server rejected the request signature for clock skew; offset corrected to {Offset} and retrying", ServerTimeOffset);
                continue;
            }

            if (!refreshed && (reason is null || !FinalUnauthorizedReasons.Contains(reason)))
            {
                refreshed = true;
                _logger.LogInformation("Agent token rejected ({Reason}); refreshing", reason ?? "unauthorized");
                await RefreshIfStaleAsync(accessToken, cancellationToken).ConfigureAwait(false);
                continue;
            }

            if (auth == AuthMode.User && string.Equals(reason, ReasonUserToken, StringComparison.Ordinal))
            {
                RaiseUserTokenRejected(error, userToken);
            }

            throw error;
        }
    }

    private async Task<(HttpResponseMessage Response, string? AccessToken, UserTokens? UserToken)> SendOnceAsync(
        HttpMethod method,
        Uri uri,
        byte[]? body,
        AuthMode auth,
        Guid? idempotencyKey,
        string? etag,
        ServerSettings server,
        Guid traceId,
        CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(method, uri);
        request.Headers.Add(TraceHeader, traceId.ToString("D"));
        request.Headers.Add(AgentVersionHeader, AgentVersion);
        request.Headers.Add(ShellVersionHeader, ShellVersion);
        request.Headers.UserAgent.ParseAdd($"ClubShellAgent/{AgentVersion} (Windows NT 10.0)");
        if (AcceptLanguage is { Length: > 0 } language)
        {
            request.Headers.AcceptLanguage.Add(new StringWithQualityHeaderValue(language));
        }

        if (idempotencyKey is { } key)
        {
            request.Headers.Add(RetryPolicy.IdempotencyKeyHeader, key.ToString("D"));
        }

        if (!string.IsNullOrEmpty(etag))
        {
            _ = request.Headers.TryAddWithoutValidation("If-None-Match", etag);
        }

        if (body is not null)
        {
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json") { CharSet = "utf-8" };
        }

        var accessToken = Authorize(request, auth, server, out var userToken);
        var started = _clock.GetTimestamp();
        try
        {
            var client = uri.AbsolutePath.StartsWith("/api/v1/releases/", StringComparison.Ordinal) ? _releaseHttp.Value : _http;
            var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            _logger.LogDebug("{Method} {Path} -> {Status} in {ElapsedMs} ms", method.Method, uri.PathAndQuery, (int)response.StatusCode, _clock.GetElapsedTime(started).TotalMilliseconds);
            return (response, accessToken, userToken);
        }
        catch (HttpRequestException ex)
        {
            throw Transport(ErrorCode.ServerUnavailable, HttpStatusCode.ServiceUnavailable, ex, traceId, uri);
        }
        catch (TimeoutRejectedException ex)
        {
            throw Transport(ErrorCode.Timeout, HttpStatusCode.GatewayTimeout, ex, traceId, uri);
        }
        catch (BrokenCircuitException ex)
        {
            throw Transport(ErrorCode.ServerUnavailable, HttpStatusCode.ServiceUnavailable, ex, traceId, uri);
        }
        catch (OperationCanceledException ex) when (!cancellationToken.IsCancellationRequested)
        {
            throw Transport(ErrorCode.Timeout, HttpStatusCode.GatewayTimeout, ex, traceId, uri);
        }
    }

    private ServerApiException Transport(ErrorCode code, HttpStatusCode status, Exception exception, Guid traceId, Uri uri)
    {
        _logger.LogWarning(exception, "{Path} failed: {Code}", uri.PathAndQuery, code);
        return new ServerApiException(code, status, null, traceId.ToString("D"), $"{code.Describe()}: {exception.Message}", exception);
    }

    private string? Authorize(HttpRequestMessage request, AuthMode auth, ServerSettings server, out UserTokens? userToken)
    {
        userToken = null;
        switch (auth)
        {
            case AuthMode.None:
                return null;

            case AuthMode.Club:
                // agent.json first: a key written there is newer than secure\club.key until the Agent moves it (SHELL_CHANGES 41).
                string? clubKey = server.ClubApiKey is { Length: > 0 } configured ? configured : _clubKey.Read();
                if (string.IsNullOrEmpty(clubKey))
                {
                    throw new ServerApiException(
                        ErrorCode.Unauthorized, HttpStatusCode.Unauthorized, null, null, "No club key (server.clubApiKey and secure\\club.key are empty); cannot register");
                }

                request.Headers.Add(ClubKeyHeader, clubKey);

                // A PC that holds credentials proves it on re-registration: signed with its current secret, so the club
                // key and the HWID alone do not get a PC's credentials (D-78). A secret that cannot be read signs nothing.
                if (server.SigningEnabled && _tokens.Agent is { } held && StoredSecret(held) is { } secret)
                {
                    request.Options.Set(RequestSigningHandler.SignerOption, new RequestSigner(secret, () => ServerNow));
                }

                return null;

            default:
                var tokens = _tokens.Agent ?? throw NotRegistered();
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokens.AccessToken);
                if (server.SigningEnabled)
                {
                    // X-Timestamp/X-Signature are added per attempt by RequestSigningHandler (inside the retry pipeline).
                    request.Options.Set(RequestSigningHandler.SignerOption, new RequestSigner(tokens.DecodeSigningSecret(), () => ServerNow));
                }

                if (auth == AuthMode.User && _tokens.User is { } user)
                {
                    request.Headers.Add(UserTokenHeader, user.AccessToken);
                    userToken = user;
                }

                return tokens.AccessToken;
        }
    }

    private byte[]? StoredSecret(AgentTokens tokens)
    {
        try
        {
            return tokens.DecodeSigningSecret();
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException)
        {
            _logger.LogWarning("The stored signing secret cannot be decoded; registering without proof");
            return null;
        }
    }

    private async Task RefreshIfStaleAsync(string? staleAccessToken, CancellationToken cancellationToken)
    {
        await _refreshLock.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            var current = _tokens.Agent ?? throw NotRegistered();
            if (staleAccessToken is not null && !string.Equals(current.AccessToken, staleAccessToken, StringComparison.Ordinal))
            {
                return; // Another caller already refreshed.
            }

            await RefreshCoreAsync(current, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            _refreshLock.Release();
        }
    }

    private async Task<AgentRefreshResponse> RefreshCoreAsync(AgentTokens current, CancellationToken cancellationToken)
    {
        var hwid = await _hwid.GetAsync(cancellationToken).ConfigureAwait(false);
        var response = await SendJsonAsync<AgentRefreshRequest, AgentRefreshResponse>(HttpMethod.Post, Endpoints.AgentsRefresh, new AgentRefreshRequest(current.RefreshToken, hwid), AuthMode.None, null, cancellationToken).ConfigureAwait(false);
        var rotated = current with
        {
            AccessToken = response.AccessToken,
            RefreshToken = response.RefreshToken,
            ExpiresAt = response.ExpiresAt,
            SigningSecret = response.SigningSecret ?? current.SigningSecret,
        };
        await _tokens.SetAgentAsync(rotated, cancellationToken).ConfigureAwait(false);
        _logger.LogInformation("Agent tokens refreshed; access token valid until {ExpiresAt}", response.ExpiresAt);
        return response;
    }

    /// <summary>
    /// <c>401 userToken</c> on a call that carried <paramref name="sent"/>: reported only when that token is still the one held.
    /// A call without a player token (a sign-in from the offline cache, or none held) proves nothing about anyone's sign-in,
    /// and the answer to a call that left before a new sign-in is about the token it carried, not the new one.
    /// </summary>
    private void RaiseUserTokenRejected(ServerApiException error, UserTokens? sent)
    {
        if (sent is null)
        {
            _logger.LogInformation("A player call without a player token was refused (userToken); no sign-in to end");
            return;
        }

        if (_tokens.User is not { } held || !string.Equals(held.AccessToken, sent.AccessToken, StringComparison.Ordinal))
        {
            _logger.LogInformation("The refused player token of {UserId} is no longer the one held; the current sign-in is kept", sent.UserId);
            return;
        }

        string? problem = error.Error?.Details is { ValueKind: JsonValueKind.Object } details
            && details.TryGetProperty("problem", out var value)
            && value.ValueKind == JsonValueKind.String
                ? value.GetString()
                : null;
        _logger.LogWarning("The player's token was refused ({Problem})", problem ?? "userToken");
        try
        {
            UserTokenRejected?.Invoke(this, new UserTokenRejectedEventArgs(sent.UserId, problem));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "UserTokenRejected listener threw");
        }
    }

    private Task StoreUserTokensAsync(AuthResponse auth, CancellationToken cancellationToken) =>
        _tokens.SetUserAsync(new UserTokens(auth.User.Id, auth.AccessToken, auth.RefreshToken, auth.ExpiresAt), cancellationToken);

    private void ApplyServerTime(DateTimeOffset serverTime) =>
        Interlocked.Exchange(ref _serverOffsetTicks, (serverTime - _clock.UtcNow).Ticks);

    #endregion

    private sealed class TraceScope : IDisposable
    {
        private readonly Guid? _previous;

        public TraceScope(Guid? previous)
        {
            _previous = previous;
        }

        public void Dispose() => CurrentTrace.Value = _previous;
    }
}
