using System.Runtime.Versioning;
using System.Security.Principal;
using ClubShell.Agent.Downloads;
using ClubShell.Agent.Games;
using ClubShell.Agent.Games.Accounts;
using ClubShell.Agent.Policy;
using ClubShell.Agent.Server;
using ClubShell.Contracts.Ipc;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Users;
using ClubShell.Contracts.Pcs;
using ClubShell.Contracts.Sessions;
using ClubShell.Core.Abstractions;
using ClubShell.Core.Configuration;
using ClubShell.Windows.Network;
using ClubShell.Windows.Sessions;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Ipc.Handlers;

/// <summary>Explicit download broker. No download runs without one fresh server consumption for this PC/session.</summary>
[SupportedOSPlatform("windows")]
public sealed class DownloadHandlers : IIpcHandlerGroup, IDisposable
{
    private readonly IServerClient _server;
    private readonly ServerConnection _connection;
    private readonly ISessionService _sessions;
    private readonly ShellUserContext _users;
    private readonly IKioskSessionLocator _kiosk;
    private readonly IKioskProfilePaths _profile;
    private readonly IKioskCredentials _credentials;
    private readonly IOptionsMonitor<AgentSettings> _settings;
    private readonly NetworkProbe _network;
    private readonly ILogger<DownloadHandlers> _logger;
    private readonly BrowserPrivacyService? _browserPrivacy;
    private readonly SettingsLoader? _settingsLoader;
    private readonly SemaphoreSlim _operation = new(1);
    private readonly object _gate = new();
    private Pending? _current;
    private bool _disposed;

    private sealed class Pending(Guid id, Guid user, Guid session, Guid pc, int wts, DownloadIntent intent)
    {
        internal Guid User { get; } = user;
        internal Guid Session { get; } = session;
        internal Guid Pc { get; } = pc;
        internal int Wts { get; } = wts;
        internal DownloadIntent? Intent { get; set; } = intent;
        internal CancellationTokenSource Cancel { get; } = new();
        internal DownloadStatus Status { get; set; } = new(id, "pending", DateTimeOffset.UtcNow.AddSeconds(120), intent.FileName, intent.Uri.IdnHost);
    }

    /// <summary>Agent-wide broker bound to the live player, Windows session, and server connectivity.</summary>
    public DownloadHandlers(IServerClient server, ServerConnection connection, ISessionService sessions, ShellUserContext users,
        IKioskSessionLocator kiosk, IKioskProfilePaths profile, IKioskCredentials credentials,
        IOptionsMonitor<AgentSettings> settings, NetworkProbe network, ILogger<DownloadHandlers> logger, BrowserPrivacyService? browserPrivacy = null, SettingsLoader? settingsLoader = null)
    {
        _server=server; _connection=connection; _sessions=sessions; _users=users; _kiosk=kiosk;
        _profile=profile; _credentials=credentials; _settings=settings; _network=network; _logger=logger;
        _browserPrivacy=browserPrivacy; _settingsLoader=settingsLoader;
        _connection.StateChanged += OnConnection;
        _users.Changed += OnUser;
        _sessions.Changed += OnSession;
    }

    /// <inheritdoc />
    public void Register(MessageDispatcher dispatcher)
    {
        dispatcher.RegisterNoPayload<DownloadPolicyState>(IpcMessages.Sys.DownloadPolicy, ReadPolicyAsync, IpcAuthLevel.User);
        dispatcher.Register<DownloadPolicyChange, DownloadPolicyState>(IpcMessages.Sys.SetDownloadPolicy, SetPolicyAsync, IpcAuthLevel.Session);
        dispatcher.Register<DownloadRequest, DownloadStatus>(IpcMessages.Downloads.Request, (_, _, _) => IndividualDownloadDisabled());
        dispatcher.Register<DownloadIdRequest, DownloadStatus>(IpcMessages.Downloads.Status, (_, _, _) => IndividualDownloadDisabled());
        dispatcher.Register<DownloadLocalApproveRequest, DownloadStatus>(IpcMessages.Downloads.ApproveLocal, (_, _, _) => IndividualDownloadDisabled());
        dispatcher.Register<DownloadIdRequest, DownloadStatus>(IpcMessages.Downloads.Cancel, (_, _, _) => IndividualDownloadDisabled());
    }

    /// <summary>The private client uses one administrator-password policy switch per PC, not individual file requests.</summary>
    public static Task<DownloadStatus> IndividualDownloadDisabled() =>
        Task.FromException<DownloadStatus>(IpcError.Forbidden("Individual download requests are disabled").ToException());

    private Task<DownloadPolicyState> ReadPolicyAsync(IpcContext context, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!_settings.CurrentValue.Session.PrivateClub || _browserPrivacy is null)
            throw IpcError.Forbidden("Private club only").ToException();
        if (!_browserPrivacy.ApplyGuestDownloadsNow()) throw IpcError.PolicyDenied("guestBrowserDownloads").ToException();
        return Task.FromResult(new DownloadPolicyState(_browserPrivacy.GuestDownloadsAllowed, _browserPrivacy.EffectiveDownloadsAllowed));
    }

    private async Task<DownloadPolicyState> SetPolicyAsync(IpcContext context, DownloadPolicyChange request, CancellationToken cancellationToken)
    {
        RequireOnline(context, allowSandboxDiagnostic: true);
        if (_browserPrivacy is null || _settingsLoader is null ||
            _connection.PcId is not { } pcId || _sessions.Current?.PcId != pcId)
            throw IpcError.Forbidden("Current PC required").ToException();
        // Only a currently authenticated administrator may omit fresh credentials. A player's local
        // prompt never changes their role, unlocks Windows, or receives an admin credential/token.
        bool signedInAdmin = _browserPrivacy.ValidatedAdmin && context.RequireUser().Role == UserRole.Admin;
        if (!signedInAdmin || request.Username is not null || request.Password is not null)
        {
            if (string.IsNullOrWhiteSpace(request.Username) || request.Username.Length > 32 ||
                string.IsNullOrEmpty(request.Password) || request.Password.Length > 128)
                throw IpcError.Unauthorized("Administrator credentials required", "badCredentials").ToException();
        }
        // The authenticated device + active user are bound by the server; the password is checked
        // as part of committing this exact per-PC operation, not in a separate authorization round-trip.
        var result = await _server.SetDownloadPolicyAsync(pcId, request, cancellationToken).ConfigureAwait(false);
        RequireOnline(context, allowSandboxDiagnostic: true);
        var config = await _server.GetConfigAsync(pcId, null, cancellationToken).ConfigureAwait(false);
        if (config.Value is not { } current) throw IpcError.AgentOffline().ToException();
        _settingsLoader.ApplyServerOverrides(current);
        if (_browserPrivacy.GuestDownloadsAllowed != result.AllowGuestDownloads || !_browserPrivacy.ApplyGuestDownloadsNow())
            throw IpcError.PolicyDenied("guestBrowserDownloads").ToException();
        return new DownloadPolicyState(_browserPrivacy.GuestDownloadsAllowed, _browserPrivacy.EffectiveDownloadsAllowed);
    }

    private bool IsBound(Pending p) => !_disposed && _settings.CurrentValue.Session.PrivateClub &&
        _users.User?.Id == p.User && _sessions.Current?.Id == p.Session && _sessions.State == SessionState.Active &&
        _kiosk.ActiveSessionId == p.Wts && _connection.Connectivity == ConnectivityState.Online;

    private static bool Terminal(string status) => status is "completed" or "failed" or "cancelled" or "expired" or "rejected";

    private void TerminalLocked(Pending p, string status, string? error = null)
    {
        if (Terminal(p.Status.Status)) return;
        p.Status = p.Status with { Status = status, Error = error };
        p.Intent = null;
        if (status != "completed") p.Cancel.Cancel();
    }

    private void Invalidate()
    {
        lock (_gate)
        {
            if (_current is { } p && !IsBound(p)) TerminalLocked(p, "cancelled", "sessionOrConnectionChanged");
        }
    }

    private void OnConnection(object? sender, ConnectivityState state) => Invalidate();
    private void OnUser(object? sender, EventArgs e)
    {
        Invalidate();
    }
    private void OnSession(object? sender, SessionEvent e) => Invalidate();

    private void RequireOnline(IpcContext context, bool allowSandboxDiagnostic = false)
    {
        if (!_settings.CurrentValue.Session.PrivateClub) throw IpcError.Forbidden("Private club only").ToException();
        if (_connection.Connectivity != ConnectivityState.Online) throw IpcError.AgentOffline().ToException();
        if (_sessions.State != SessionState.Active || context.Session?.Id != _sessions.Current?.Id ||
            context.RequireUser().Id != _users.User?.Id || (context.WtsSessionId != _kiosk.ActiveSessionId &&
            !(allowSandboxDiagnostic && SandboxHomeDiagnostics.IsActiveSession(_settings.CurrentValue, _credentials.UserName, context.WtsSessionId))))
            throw IpcError.SessionNotActive().ToException();
    }

    private Pending RequirePending(IpcContext context, Guid id)
    {
        lock (_gate)
        {
            if (_current is not { } p || p.Status.Id != id || p.User != context.User?.Id ||
                p.Session != context.Session?.Id || p.Wts != context.WtsSessionId)
                throw IpcError.NotFound("Download request").ToException();
            return p;
        }
    }

    private void MatchRow(Pending p, DownloadServerRow row)
    {
        if (row.Id != p.Status.Id || row.PcId != p.Pc || row.UserId != p.User || row.SessionId != p.Session ||
            row.FileName != p.Status.FileName || !string.Equals(row.Domain,p.Status.Host,StringComparison.OrdinalIgnoreCase))
            throw IpcError.Forbidden("Download binding mismatch").ToException();
    }

    private DownloadStatus Current(Pending p)
    {
        lock (_gate) return p.Status;
    }

    private async Task<DownloadStatus> RequestAsync(IpcContext context, DownloadRequest request, CancellationToken ct)
    {
        RequireOnline(context);
        DownloadIntent intent;
        try { intent = ApprovedDownload.Validate(request.Url, request.FileName); }
        catch (ArgumentException) { throw IpcError.Validation("url", "Only a valid public HTTP(S) link and safe file name are accepted").ToException(); }

        await _operation.WaitAsync(ct).ConfigureAwait(false);
        Pending? p=null;
        try
        {
            lock (_gate)
            {
                if (_current is { } old && !Terminal(old.Status.Status)) throw IpcError.Conflict("A download request is already active").ToException();
                var session = context.RequireSession();
                p=new Pending(Guid.NewGuid(), context.RequireUser().Id, session.Id, session.PcId, context.WtsSessionId, intent);
                _current=p;
            }
            var net = _network.GetSnapshot();
            var row=await _server.CreateDownloadAsync(new(p.Status.Id,p.Session,intent.Fingerprint,intent.FileName,null,intent.Uri.IdnHost,
                net.LanIpv4,net.TailscaleIpv4),ct).ConfigureAwait(false);
            MatchRow(p,row);
            lock (_gate)
            {
                if (!IsBound(p)) TerminalLocked(p,"cancelled", "sessionOrConnectionChanged");
                if (!Terminal(p.Status.Status))
                    p.Status=p.Status with { ExpiresAt=row.ExpiresAt, PcName=row.PcName };
            }
            _=ExpireAsync(p);
            return Current(p);
        }
        catch
        {
            if (p is not null) lock (_gate) TerminalLocked(p,"failed","requestFailed");
            throw;
        }
        finally { _operation.Release(); }
    }

    private async Task ExpireAsync(Pending p)
    {
        TimeSpan delay=Current(p).ExpiresAt-DateTimeOffset.UtcNow;
        try { await Task.Delay(delay > TimeSpan.Zero ? delay : TimeSpan.Zero,p.Cancel.Token).ConfigureAwait(false); }
        catch (OperationCanceledException) { return; }
        lock (_gate)
        {
            if (p.Status.Status is "pending" or "approved") TerminalLocked(p,"expired");
        }
    }

    private async Task<DownloadStatus> StatusAsync(IpcContext context, DownloadIdRequest request, CancellationToken ct)
    {
        await _operation.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            var p=RequirePending(context,request.Id);
            Invalidate();
            if (Terminal(Current(p).Status) || Current(p).Status=="downloading") return Current(p);
            RequireOnline(context);
            var row=await _server.GetDownloadAsync(request.Id,ct).ConfigureAwait(false);
            await FollowServerAsync(p,row,ct).ConfigureAwait(false);
            return Current(p);
        }
        finally { _operation.Release(); }
    }

    private async Task<DownloadStatus> ApproveAsync(IpcContext context, DownloadLocalApproveRequest request, CancellationToken ct)
    {
        RequireOnline(context);
        var credentials = AdminDesktopAuthorization.ValidateCredentials(new(request.Username, request.Password));
        await _operation.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            var p=RequirePending(context,request.Id);
            if (Terminal(Current(p).Status) || Current(p).Status=="downloading") return Current(p);
            var row=await _server.ApproveDownloadAsync(request.Id,credentials,ct).ConfigureAwait(false);
            await FollowServerAsync(p,row,ct).ConfigureAwait(false);
            return Current(p);
        }
        finally { _operation.Release(); }
    }

    private async Task<DownloadStatus> CancelAsync(IpcContext context, DownloadIdRequest request, CancellationToken ct)
    {
        var p=RequirePending(context,request.Id);
        lock (_gate) TerminalLocked(p,"cancelled");
        await _operation.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (IsBound(p))
            {
                try { await _server.CancelDownloadAsync(request.Id,ct).ConfigureAwait(false); }
                catch (Exception ex) when (ex is HttpRequestException or ServerApiException or OperationCanceledException) { }
            }
            return Current(p);
        }
        finally { _operation.Release(); }
    }

    private async Task FollowServerAsync(Pending p, DownloadServerRow row, CancellationToken ct)
    {
        MatchRow(p,row);
        DownloadIntent? intent;
        lock (_gate)
        {
            if (Terminal(p.Status.Status)) return;
            if (!IsBound(p)) { TerminalLocked(p,"cancelled","sessionOrConnectionChanged"); return; }
            if (row.Status=="denied") { TerminalLocked(p,"rejected"); return; }
            if (row.Status is "expired" or "cancelled") { TerminalLocked(p,row.Status); return; }
            if (row.Status=="pending") return;
            if (row.Status!="approved" || DateTimeOffset.UtcNow >= row.ExpiresAt)
            {
                TerminalLocked(p,row.Status=="approved" ? "expired" : "failed","approvalNotAvailable"); return;
            }
            p.Status=p.Status with { Status="approved" };
            intent=p.Intent;
        }
        if (intent is null) return;
        DownloadServerRow consumed;
        try
        {
            // Never start on a lost or ambiguous response, nor retry after an already consumed server authorization.
            consumed=await _server.ConsumeDownloadAsync(row.Id,new(intent.Fingerprint),ct).ConfigureAwait(false);
            MatchRow(p,consumed);
            if (consumed.Status!="consumed") throw IpcError.Forbidden("Download approval was not consumed").ToException();
        }
        catch
        {
            lock (_gate) TerminalLocked(p,"failed","consumeFailed");
            throw;
        }
        lock (_gate)
        {
            if (Terminal(p.Status.Status) || !IsBound(p))
            {
                TerminalLocked(p,"cancelled");
                _=Task.Run(()=>ReportResultAsync(p));
                return;
            }
            p.Status=p.Status with { Status="downloading" };
            p.Intent=null;
            p.Cancel.CancelAfter(TimeSpan.FromMinutes(5));
        }
        _=Task.Run(()=>TransferAsync(p,intent));
    }

    private async Task TransferAsync(Pending p, DownloadIntent intent)
    {
        try
        {
            using var token=ProcessAsUser.GetUserToken((uint)p.Wts,elevated:false);
            using var identity=new WindowsIdentity(token.DangerousGetHandle());
            if (identity.User?.Value != _credentials.Sid || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                throw new UnauthorizedAccessException("Not a standard kiosk user");
            if (!IsBound(p)) throw new OperationCanceledException();
            long size=await WindowsIdentity.RunImpersonatedAsync(identity.AccessToken,
                ()=>ApprovedDownload.FetchAsync(intent,_profile.UserProfile,p.Cancel.Token)).ConfigureAwait(false);
            lock (_gate)
            {
                // A successful atomic file move is the actual outcome even if a final-moment cancel raced with it.
                p.Status=p.Status with { Status="completed", SizeBytes=size, Error=null };
            }
        }
        catch (OperationCanceledException) { lock (_gate) TerminalLocked(p,"cancelled","transferCancelled"); }
        catch (Exception) { lock (_gate) TerminalLocked(p,"failed","transferFailed"); } // never log link/query/exception
        finally { await ReportResultAsync(p).ConfigureAwait(false); }
    }

    private async Task ReportResultAsync(Pending p)
    {
        DownloadStatus status=Current(p);
        string result=status.Status is "completed" or "cancelled" ? status.Status : "failed";
        long? bytes=result=="completed" ? status.SizeBytes : null;
        _logger.LogInformation("Approved download {Id}: {Status}, bytes={Bytes}",status.Id,result,bytes);
        if (!IsBound(p))
        {
            _logger.LogWarning("Download {Id}: result not sent because original session or link changed",status.Id);
            return;
        }
        try
        {
            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(10));
            await _server.ReportDownloadResultAsync(status.Id,new(result,bytes),timeout.Token).ConfigureAwait(false);
        }
        catch (Exception)
        {
            // The local transfer outcome remains truthful even when its audit report cannot be acknowledged.
            _logger.LogWarning("Download {Id}: server did not acknowledge result",status.Id);
        }
    }

    /// <inheritdoc />
    public void Dispose()
    {
        _disposed=true;
        _connection.StateChanged-=OnConnection;
        _users.Changed-=OnUser;
        _sessions.Changed-=OnSession;
        Invalidate();
    }
}
