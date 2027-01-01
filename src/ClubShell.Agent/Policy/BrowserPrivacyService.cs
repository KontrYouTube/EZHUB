using ClubShell.Core.Configuration;
using ClubShell.Agent.Watchdog;
using ClubShell.Agent.Ipc;
using ClubShell.Agent.Server;
using ClubShell.Contracts.Pcs;
using ClubShell.Contracts.Users;
using ClubShell.Contracts.Sessions;
using ClubShell.Core.Abstractions;

using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Policy;

/// <summary>
/// D-112: keeps the browsers private (<see cref="BrowserPolicyWriter"/>) as <c>games.browser</c> says: at start, after
/// every settings change (the owner's switch arrives with the server config) and every
/// <see cref="BrowserPrivacySettings.VerifyIntervalSec"/>, so a value someone removed is back within minutes. A failed
/// write is logged and retried on the next round; it never stops the Agent.
/// </summary>
public sealed class BrowserPrivacyService : IHostedService, IDisposable
{
    private readonly BrowserPolicyWriter _writer;
    private readonly IOptionsMonitor<AgentSettings> _settings;
    private readonly ILogger<BrowserPrivacyService> _logger;
    private readonly IKioskCredentials? _kiosk;
    private readonly AdminMaintenance? _maintenance;
    private readonly ShellUserContext? _users;
    private readonly ServerConnection? _connection;
    private readonly ISessionService? _sessions;
    private readonly SemaphoreSlim _wake = new(0, 1);
    private readonly object _gate = new();
    private IDisposable? _onChange;
    private CancellationTokenSource? _cts;
    private Task? _loop;
    private bool? _lastEnabled;
    private bool _disposed;

    /// <summary>Creates the service.</summary>
    public BrowserPrivacyService(IPolicyValueStore store, IOptionsMonitor<AgentSettings> settings, ILogger<BrowserPrivacyService> logger, IKioskCredentials? kiosk = null, AdminMaintenance? maintenance = null, ShellUserContext? users = null, ServerConnection? connection = null, ISessionService? sessions = null)
    {
        ArgumentNullException.ThrowIfNull(store);
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(logger);
        _writer = new BrowserPolicyWriter(store);
        _settings = settings;
        _logger = logger;
        _kiosk = kiosk;
        _maintenance = maintenance;
        _users = users;
        _connection = connection;
        _sessions = sessions;
    }

    /// <summary>Whether the last round found the switch on (<see langword="null"/> before the first round).</summary>
    public bool? Enabled => _lastEnabled;

    /// <inheritdoc />
    public Task StartAsync(CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ApplyNow();
        if (_maintenance is not null) _maintenance.Changed += OnMaintenanceChanged;
        if (_users is not null) _users.Changed += OnUserChanged;
        if (_connection is not null) _connection.StateChanged += OnConnectivityChanged;
        if (_sessions is not null) _sessions.Changed += OnSessionChanged;
        _onChange = _settings.OnChange((_, _) => Signal());
        _cts = new CancellationTokenSource();
        _loop = RunAsync(_cts.Token);
        return Task.CompletedTask;
    }

    /// <summary>Leaves the policies in place: the browsers stay private while the Agent restarts or updates.</summary>
    public async Task StopAsync(CancellationToken cancellationToken)
    {
        if (_maintenance is not null) _maintenance.Changed -= OnMaintenanceChanged;
        if (_users is not null) _users.Changed -= OnUserChanged;
        if (_connection is not null) _connection.StateChanged -= OnConnectivityChanged;
        if (_sessions is not null) _sessions.Changed -= OnSessionChanged;
        _onChange?.Dispose();
        _onChange = null;
        if (_cts is { } cts)
        {
            await cts.CancelAsync().ConfigureAwait(false);
        }

        if (_loop is { } loop)
        {
            try
            {
                await loop.WaitAsync(cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // Loop cancelled or host stop timed out.
            }
        }
    }

    /// <summary>One round: writes or removes the policies as the settings say now. Returns what it did, <see langword="null"/> on failure.</summary>
    public BrowserPolicyResult? ApplyNow()
    {
        lock (_gate)
        {
            bool enabled = ForcePrivateBrowser;
            if (_kiosk is not null)
            {
                try { if (!ApplyGuestDownloadsNow()) _logger.LogWarning("Guest browser policy is not effective"); }
                catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or System.Security.SecurityException or ArgumentException or PlatformNotSupportedException)
                { _logger.LogWarning("Guest download policy could not be applied"); }
            }
            try
            {
                BrowserPolicyResult result = _writer.Apply(enabled);
                if (_lastEnabled != enabled)
                {
                    _logger.LogInformation(
                        enabled
                            ? "Browsers always private (Chrome incognito, Edge InPrivate, Yandex incognito forced by policy): {Written} value(s) written"
                            : "Browser privacy switched off: {Restored} policy value(s) restored, {Left} changed by someone else left as they are",
                        enabled ? result.Written : result.Restored,
                        result.Left);
                }
                else if (result.Written > 0)
                {
                    _logger.LogWarning("{Written} browser policy value(s) were missing or changed and were written back", result.Written);
                }

                _lastEnabled = enabled;
                return result;
            }
            catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or System.Security.SecurityException or PlatformNotSupportedException)
            {
                _logger.LogWarning(ex, "Browser policies could not be {Action}", enabled ? "written" : "removed");
                return null;
            }
        }
    }

    /// <inheritdoc />
    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        if (_maintenance is not null) _maintenance.Changed -= OnMaintenanceChanged;
        if (_users is not null) _users.Changed -= OnUserChanged;
        if (_connection is not null) _connection.StateChanged -= OnConnectivityChanged;
        if (_sessions is not null) _sessions.Changed -= OnSessionChanged;
        _onChange?.Dispose();
        _cts?.Dispose();
        _wake.Dispose();
    }

    public static bool MustForcePrivateBrowser(bool configured, bool privateDesktop, bool validatedAdmin) =>
        configured && !privateDesktop && !validatedAdmin;

    public bool ForcePrivateBrowser => MustForcePrivateBrowser(_settings.CurrentValue.Games.Browser.Incognito,
        _maintenance?.PrivateDesktop == true, _settings.CurrentValue.Session.PrivateClub && ValidatedAdmin);
    /// <summary>Default block in private club unless there is an explicit exception.</summary>
    public static bool MustBlockDownloads(bool privateClub, bool deviceAllowed, bool privateDesktop, bool validatedAdmin) =>
        privateClub && !deviceAllowed && !privateDesktop && !validatedAdmin;

    /// <summary>Current explicit admin login must be online, active and unexpired; never trust the shell UI role.</summary>
    public bool ValidatedAdmin => _users?.User is { Role: UserRole.Admin } user && !_users.IsSigningOut &&
        _users.Mode == ConnectivityState.Online && _connection?.Connectivity == ConnectivityState.Online &&
        _users.ExpiresAt > DateTimeOffset.UtcNow && _sessions?.State == SessionState.Active &&
        _sessions.Current?.UserId == user.Id;

    /// <summary>Authenticated per-device config value.</summary>
    public bool GuestDownloadsAllowed => _settings.CurrentValue.Games.Browser.AllowGuestDownloads;
    /// <summary>Current effective desired permission.</summary>
    public bool EffectiveDownloadsAllowed => !MustBlockDownloads(_settings.CurrentValue.Session.PrivateClub,
        GuestDownloadsAllowed, _maintenance?.PrivateDesktop == true, ValidatedAdmin);

    /// <summary>Synchronously verify the same kiosk-only policy before a browser launch.</summary>
    public bool ApplyGuestDownloadsNow()
    {
        lock (_gate)
            {
            if (_kiosk is null) return false;
            string? sid = string.IsNullOrWhiteSpace(_kiosk.Sid)
                ? SandboxHomeDiagnostics.ActiveSid(_settings.CurrentValue, _kiosk.UserName) : _kiosk.Sid;
            return GuestDownloadPolicy.Apply(sid, !EffectiveDownloadsAllowed);
        }
    }

    private void OnMaintenanceChanged(object? sender, bool active) => ApplyNow();
    private void OnUserChanged(object? sender, EventArgs e) => ApplyNow();
    private void OnConnectivityChanged(object? sender, ConnectivityState state) => ApplyNow();
    private void OnSessionChanged(object? sender, SessionEvent e) => ApplyNow();

    private void Signal()
    {
        try
        {
            _wake.Release();
        }
        catch (SemaphoreFullException)
        {
            // A round is already pending.
        }
        catch (ObjectDisposedException)
        {
            // Stopping.
        }
    }

    private async Task RunAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            var interval = TimeSpan.FromSeconds(Math.Max(30, _settings.CurrentValue.Games.Browser.VerifyIntervalSec));
            if (_users?.User?.Role == UserRole.Admin && _users.ExpiresAt is { } expires)
            {
                TimeSpan remaining = expires - DateTimeOffset.UtcNow;
                if (remaining > TimeSpan.Zero && remaining < interval) interval = remaining;
            }
            try
            {
                await _wake.WaitAsync(interval, cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }

            ApplyNow();
        }
    }
}
