using System.ComponentModel;
using System.Security.Cryptography;
using System.Security.Principal;
using ClubShell.Windows.Native;
using System.Runtime.Versioning;
using ClubShell.Agent.Games;
using ClubShell.Agent.Games.Accounts;
using ClubShell.Agent.Session;
using ClubShell.Contracts.Sessions;
using ClubShell.Contracts.Commands;
using ClubShell.Windows.Sessions;
using ClubShell.Agent.Policy;
using ClubShell.Agent.Saves;
using ClubShell.Agent.Server;
using ClubShell.Contracts.Games;
using ClubShell.Contracts.Ipc;
using ClubShell.Contracts.Pcs;
using ClubShell.Core.Abstractions;
using ClubShell.Core.Configuration;
using ClubShell.Windows.Processes;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Ipc.Handlers;

/// <summary>
/// <c>games.*</c> and <c>apps.*</c> requests (IPC_PROTOCOL.md §7.3, §7.4). Games go through <see cref="GameLibrary"/>
/// and <see cref="GameLaunchService"/>, their art and trailers from <c>cache\media</c> once cached
/// (<see cref="GameMediaCache"/>); the apps catalogue (<c>GET /apps</c>) is cached in <c>cache\apps.json</c> and
/// filtered by the process allow-list, and apps are started in the kiosk session through <see cref="ProcessLauncher"/>.
/// <see cref="RunningApps"/> tells which apps run (<c>apps.running</c>), what <c>apps.kill</c> ends, and makes a second
/// <c>apps.launch</c> of a running app answer <c>alreadyRunning</c> instead of opening another copy.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class GameHandlers : IIpcHandlerGroup
{
    private readonly GameLibrary _library;
    private readonly GameDetector _detector;
    private readonly GameMediaCache _media;
    private readonly GameLaunchService _launch;
    private readonly IServerClient _server;
    private readonly ProcessLauncher _processes;
    private readonly IKioskSessionLocator _kiosk;
    private readonly ServerConnection _connection;
    private readonly ShellSettingsStore _shellSettings;
    private readonly ProcessAllowlistModule? _allowlist;
    private readonly IPlayerSaves? _saves;
    private readonly ILogger<GameHandlers> _logger;
    private readonly ContractFileCache<AppsListResponse> _apps;
    private readonly PrivateAppCatalog _privateApps;
    private readonly IKioskProfilePaths _profile;
    private readonly SessionManager _sessions;
    private readonly IKioskCredentials _kioskCredentials;
    private readonly BrowserPrivacyService? _browserPrivacy;
    private readonly RunningApps _running;
    private readonly IAppProcessSource _sessionProcesses;
    private readonly ProcessKiller _killer;
    private readonly IOptionsMonitor<AgentSettings> _settings;
    private long _lastPrivateAppRefresh;
    private int _tlauncherLaunching;

    /// <summary>
    /// Creates the group. <paramref name="allowlist"/> is optional; without it only <see cref="App.Allowed"/> gates app
    /// launches. With <paramref name="saves"/> a game launch first waits for the player's saves (SHELL_CHANGES 23).
    /// </summary>
    public GameHandlers(
        GameLibrary library,
        GameMediaCache media,
        GameLaunchService launch,
        IServerClient server,
        ProcessLauncher processes,
        IKioskSessionLocator kiosk,
        ServerConnection connection,
        ShellSettingsStore shellSettings,
        IOptionsMonitor<AgentSettings> settings,
        ILogger<GameHandlers> logger,
        RunningApps runningApps,
        IAppProcessSource sessionProcesses,
        ProcessKiller killer,
        GameDetector detector,
        IKioskProfilePaths profile,
        SessionManager sessions,
        IKioskCredentials kioskCredentials,
        ProcessAllowlistModule? allowlist = null,
        IPlayerSaves? saves = null, BrowserPrivacyService? browserPrivacy = null)
    {
        ArgumentNullException.ThrowIfNull(library);
        ArgumentNullException.ThrowIfNull(media);
        ArgumentNullException.ThrowIfNull(launch);
        ArgumentNullException.ThrowIfNull(server);
        ArgumentNullException.ThrowIfNull(processes);
        ArgumentNullException.ThrowIfNull(kiosk);
        ArgumentNullException.ThrowIfNull(connection);
        ArgumentNullException.ThrowIfNull(shellSettings);
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(logger);
        ArgumentNullException.ThrowIfNull(runningApps);
        ArgumentNullException.ThrowIfNull(sessionProcesses);
        ArgumentNullException.ThrowIfNull(killer);
        _running = runningApps;
        _sessionProcesses = sessionProcesses;
        _killer = killer;
        _settings = settings;
        _library = library;
        _detector = detector;
        _media = media;
        _launch = launch;
        _server = server;
        _processes = processes;
        _kiosk = kiosk;
        _connection = connection;
        _shellSettings = shellSettings;
        _allowlist = allowlist;
        _saves = saves;
        _logger = logger;
        _apps = new ContractFileCache<AppsListResponse>(Path.Combine(settings.CurrentValue.CacheDir, "apps.json"), logger);
        _privateApps = new PrivateAppCatalog(detector, profile, () => _settings.CurrentValue.SecureDir,
            () => GuestDesktopApps.ProvisionAndDiscover(kiosk.ActiveSessionId, kioskCredentials.Sid, profile.UserProfile,
                ManagedDesktopAppsProvisioner.ProtectedDirectory, logger));
        _profile = profile;
        _sessions = sessions;
        _kioskCredentials = kioskCredentials;
        _browserPrivacy = browserPrivacy;
    }

    /// <inheritdoc />
    public void Register(MessageDispatcher dispatcher)
    {
        ArgumentNullException.ThrowIfNull(dispatcher);
        dispatcher.RegisterOptional<GamesListRequest, GamesListResponse>(IpcMessages.Games.List, ListAsync);
        dispatcher.Register<GamesGetRequest, Game>(IpcMessages.Games.Get, GetAsync);
        dispatcher.Register<GamesLaunchRequest, LaunchResult>(IpcMessages.Games.Launch, LaunchAsync);
        dispatcher.RegisterOptional<GamesKillRequest, GamesKillResponse>(IpcMessages.Games.Kill, (_, request, cancellationToken) => _launch.KillAsync(request ?? new GamesKillRequest(), cancellationToken));
        dispatcher.RegisterNoPayload<GamesRunningResponse>(IpcMessages.Games.Running, (_, _) => Task.FromResult(_launch.Running()));
        dispatcher.Register<GamesInstallStatusRequest, GameInstallStatus>(IpcMessages.Games.InstallStatus, (_, request, cancellationToken) => _library.GetInstallStatusAsync(request.GameId, cancellationToken));

        dispatcher.RegisterNoPayload<AppsListResponse>(IpcMessages.Apps.List, ListAppsAsync);
        dispatcher.Register<AppsLaunchRequest, AppsLaunchResponse>(IpcMessages.Apps.Launch, LaunchAppAsync);
        dispatcher.RegisterNoPayload<AppsRunningResponse>(IpcMessages.Apps.Running, (_, _) => Task.FromResult(new AppsRunningResponse(RunningAppsNow())));
        dispatcher.Register<AppsKillRequest, GamesKillResponse>(IpcMessages.Apps.Kill, KillAppAsync);
    }

    /// <summary>Private club uses local detection; other deployments keep the existing cached server catalogue.</summary>
    public Task<AppsListResponse> ListAppsAsync(IpcContext context, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return _settings.CurrentValue.Session.PrivateClub
            ? ListPrivateAppsAsync(cancellationToken)
            : ListConfiguredAppsAsync(cancellationToken);
    }

    /// <summary>The server selects known launcher IDs only. Ignore its paths, titles and arguments; resolve them locally.
    /// Legacy private servers return an empty list; keep the original four cards. In the home-test server all presets
    /// are returned with their allowed flag, so even a wholly disabled selection remains distinct from legacy mode.</summary>
    private async Task<AppsListResponse> ListPrivateAppsAsync(CancellationToken cancellationToken)
    {
        AppsListResponse? cached = _apps.Get();
        long now = Environment.TickCount64;
        long last = Volatile.Read(ref _lastPrivateAppRefresh);
        if (_connection.Connectivity == ConnectivityState.Online && (last == 0 || now - last >= 30_000) &&
            Interlocked.CompareExchange(ref _lastPrivateAppRefresh, now, last) == last)
        {
            try
            {
                EtagResponse<AppsListResponse> response = await _server.GetAppsAsync(cached is null ? null : _apps.ETag, cancellationToken).ConfigureAwait(false);
                if (!response.NotModified)
                {
                    cached = response.Require();
                    _apps.Set(cached, response.ETag);
                }
            }
            catch (Exception ex) when (ex is HttpRequestException || ex is ServerApiException { IsRetryable: true })
            {
                _logger.LogWarning("Private app catalog unavailable; using cached local presets");
            }
        }

        return new AppsListResponse(PrivateAppsFromCache(cached));
    }

    private IReadOnlyList<App> PrivateAppsFromCache(AppsListResponse? cached)
    {
        IReadOnlySet<Guid>? selected = cached is { Items.Count: > 0 }
            ? cached.Items.Where(a => a.Allowed).Select(a => a.Id).ToHashSet()
            : null;
        IReadOnlySet<Guid>? disabled = cached is { Items.Count: > 0 }
            ? cached.Items.Where(a => !a.Allowed).Select(a => a.Id).ToHashSet()
            : null;
        return _privateApps.List(IsAllowed, selected, IsExplicitlyAllowed, disabled);
    }

    private async Task<AppsListResponse> ListConfiguredAppsAsync(CancellationToken cancellationToken)
    {
        if (!_shellSettings.Features.Apps)
        {
            return new AppsListResponse(Array.Empty<App>());
        }

        AppsListResponse? cached = _apps.Get();
        AppsListResponse catalogue;
        if (_connection.Connectivity == ConnectivityState.Online)
        {
            try
            {
                EtagResponse<AppsListResponse> response = await _server.GetAppsAsync(cached is null ? null : _apps.ETag, cancellationToken).ConfigureAwait(false);
                if (response.NotModified && cached is not null)
                {
                    catalogue = cached;
                }
                else
                {
                    catalogue = response.Require();
                    _apps.Set(catalogue, response.ETag);
                }
            }
            catch (Exception ex) when (cached is not null && (ex is HttpRequestException || ex is ServerApiException { IsRetryable: true }))
            {
                _logger.LogWarning("apps.list: server unavailable; serving the cached catalogue");
                catalogue = cached;
            }
        }
        else
        {
            catalogue = cached ?? throw IpcError.AgentOffline().ToException();
        }

        IReadOnlyList<App> items = catalogue.Items.Select(app => app with { Allowed = app.Allowed && IsAllowed(app.ExePath) }).ToList();
        return new AppsListResponse(items);
    }

    private async Task<GamesListResponse> ListAsync(IpcContext context, GamesListRequest? request, CancellationToken cancellationToken)
    {
        GamesListResponse list = await _library.ListAsync(request ?? new GamesListRequest(), cancellationToken).ConfigureAwait(false);
        return list with { Items = list.Items.Select(_media.Localize).ToList() };
    }

    private async Task<Game> GetAsync(IpcContext context, GamesGetRequest request, CancellationToken cancellationToken)
    {
        if (request.GameId == Guid.Empty)
        {
            throw IpcError.Validation("gameId", "required").ToException();
        }

        Game game = await _library.GetAsync(request.GameId, cancellationToken).ConfigureAwait(false)
                    ?? throw IpcError.NotFound($"Game {request.GameId}").ToException();
        return _media.Localize(game);
    }

    private async Task<LaunchResult> LaunchAsync(IpcContext context, GamesLaunchRequest request, CancellationToken cancellationToken)
    {
        if (request.GameId == Guid.Empty)
        {
            throw IpcError.Validation("gameId", "required").ToException();
        }

        if (request.Resolution is { } resolution && (resolution.Width <= 0 || resolution.Height <= 0))
        {
            throw IpcError.Validation("resolution", "range").ToException();
        }

        if (_saves is not null)
        {
            // The game must find the player's saves where it looks for them: the launch waits for the attach (up to
            // games.playerSaves.attachTimeoutSec; the Shell shows "loading your saves" meanwhile, saves.status).
            await _saves.WaitForAttachAsync(cancellationToken).ConfigureAwait(false);
        }

        LaunchResult result = await _launch.LaunchAsync(request, cancellationToken).ConfigureAwait(false);
        if (!result.Ok)
        {
            // §7.3: over IPC, failures are errors, never ok = false.
            throw (result.Error ?? IpcError.GameLaunchFailed("launch", "Launch failed")).ToException();
        }

        return result;
    }

    private async Task<AppsLaunchResponse> LaunchAppAsync(IpcContext context, AppsLaunchRequest request, CancellationToken cancellationToken)
    {
        if (request.AppId == Guid.Empty)
        {
            throw IpcError.Validation("appId", "required").ToException();
        }

        bool privateClub = _settings.CurrentValue.Session.PrivateClub;
        if (privateClub && (_sessions.Current is null || _sessions.State != SessionState.Active))
        {
            throw IpcError.SessionNotActive().ToException();
        }

        if (privateClub && !string.IsNullOrWhiteSpace(request.Args))
        {
            throw IpcError.Validation("args", "Private club applications use fixed launch arguments").ToException();
        }

        AppsListResponse catalogue = privateClub
            ? await ListPrivateAppsAsync(cancellationToken).ConfigureAwait(false)
            : await ListConfiguredAppsAsync(cancellationToken).ConfigureAwait(false);
        App app = catalogue.Items.FirstOrDefault(a => a.Id == request.AppId) ?? throw IpcError.NotFound($"App {request.AppId}").ToException();
        if (!app.Allowed)
        {
            throw IpcError.PolicyDenied(IsAllowed(app.ExePath) ? "apps.allowed" : ProcessAllowlistModule.SectionKey).ToException();
        }

        if (string.IsNullOrWhiteSpace(app.ExePath) || !File.Exists(app.ExePath))
        {
            if (privateClub)
            {
                throw IpcError.GameNotInstalled(app.Id).ToException();
            }

            throw IpcError.GameLaunchFailed("resolve", $"Executable of '{app.Title}' was not found").ToException();
        }

        if (privateClub && (string.Equals(Path.GetFileName(app.ExePath), "chrome.exe", StringComparison.OrdinalIgnoreCase) || string.Equals(Path.GetFileName(app.ExePath), "msedge.exe", StringComparison.OrdinalIgnoreCase)))
        {
            try
            {
                if (!(_browserPrivacy?.ApplyGuestDownloadsNow() ?? GuestDownloadPolicy.Apply(_kioskCredentials.Sid, true)))
                    throw IpcError.PolicyDenied("guestBrowserDownloads").ToException();
            }
            catch (Exception ex) when (ex is UnauthorizedAccessException or IOException or System.Security.SecurityException or ArgumentException or PlatformNotSupportedException)
            {
                throw IpcError.PolicyDenied("guestBrowserDownloads").ToException();
            }
        }

        int sessionId = _kiosk.ActiveSessionId ??
            (SandboxHomeDiagnostics.IsActiveSession(_settings.CurrentValue, _kioskCredentials.UserName, context.WtsSessionId)
                ? context.WtsSessionId : throw IpcError.GameLaunchFailed("session", "No interactive kiosk session").ToException());

        // A second tap on the tile used to start a second copy (a second Discord, a second Steam asking to log in again).
        // The running one is brought to the front by the Shell instead.
        // Compatibility path only for the exact locally approved FACEIT executable and the current kiosk session.
        // A new Shell can start this under its existing standard Windows token. No elevation or policy exception.
        bool localFaceit = privateClub && request.LocalFaceitLaunch == true && context.WtsSessionId == sessionId
            && app.IsLocalProfileApproval && !string.IsNullOrWhiteSpace(_profile.LocalAppData)
            && string.Equals(app.ExePath, Path.Combine(_profile.LocalAppData, "FACEIT", "FACEIT-launcher.exe"), StringComparison.OrdinalIgnoreCase);
        bool clubTLauncher = privateClub && RunningApps.IsClubTLauncher(app);
        if (clubTLauncher && Interlocked.CompareExchange(ref _tlauncherLaunching, 1, 0) != 0)
            throw IpcError.Conflict("TLauncher is already starting", "alreadyRunning").ToException();
        try
        {
            IReadOnlyList<int> runningPids = app.IsLocalSteamGameShortcut ? Array.Empty<int>() : AppPids(app, sessionId);
            if (runningPids.Count > 0 && (localFaceit || clubTLauncher || request.Force != true))
            {
                RunningApp? running = _running.Resolve(new[] { app }, _sessionProcesses.Snapshot(sessionId), GamePids()).FirstOrDefault();
                int pid = running?.Pid ?? runningPids[0];
                _logger.LogInformation("App {Title} ({AppId}) is already running as pid {Pid}; not started again", app.Title, app.Id, pid);
                return new AppsLaunchResponse(true, pid, running?.StartedAt ?? DateTimeOffset.UtcNow, AlreadyRunning: true, Pids: running?.Pids ?? runningPids, PreventDuplicate: localFaceit || clubTLauncher);
            }
            if (clubTLauncher && RunningApps.IsTLauncherStarting(app, _running.LaunchOf(app.Id), DateTimeOffset.UtcNow))
                throw IpcError.Conflict("TLauncher is still starting", "alreadyRunning").ToException();

            string? launchArgs = privateClub
                ? PrivateAppCatalog.Definitions.FirstOrDefault(d => d.Id == app.Id)?.Args ?? app.LocalLaunchArgs
                : GameLaunchService.SanitizeArgs(request.Args);
            using FileStream? profileApproval = app.IsLocalProfileApproval ? _privateApps.OpenProfileApproval(app.ExePath) : null;
            if (app.IsLocalProfileApproval && profileApproval is null) throw IpcError.PolicyDenied("apps.approvalChanged").ToException();
            if (localFaceit && string.IsNullOrWhiteSpace(launchArgs))
            {
                // The native Shell rechecks the exact digest and opens the file read-only with no write/delete sharing
                // until process creation. Older Shells continue using the original launch protocol.
                string hash = Convert.ToHexString(SHA256.HashData(profileApproval!)).ToLowerInvariant();
                _logger.LogInformation("Approved FACEIT launch delegated to the current kiosk user's native shell");
                return new AppsLaunchResponse(true, 0, DateTimeOffset.UtcNow, LocalFaceitPath: app.ExePath,
                    LocalFaceitSha256: hash, PreventDuplicate: true);
            }
            var spec = new ProcessStartSpec
            {
                Exe = app.ExePath,
                // D-112: a browser from the catalogue opens a private window (the policies force it anyway).
                Args = (_browserPrivacy?.ForcePrivateBrowser ?? _settings.CurrentValue.Games.Browser.Incognito)
                    ? BrowserLaunchArgs.WithPrivateWindow(app.ExePath, launchArgs)
                    : launchArgs,
                WorkingDir = Path.GetDirectoryName(app.ExePath),
                SessionId = (uint)sessionId,
            };

            try
            {
                using LaunchedProcess launched = await _processes.LaunchAsync(spec, cancellationToken).ConfigureAwait(false);
                _logger.LogInformation("App {Title} ({AppId}) launched as pid {Pid} in session {Session}", app.Title, app.Id, launched.Pid, sessionId);
                if (!app.IsLocalSteamGameShortcut) _running.Record(app.Id, launched.Pid, launched.StartedAt);
                return new AppsLaunchResponse(true, launched.Pid, launched.StartedAt, Pids: new[] { launched.Pid });
            }
            catch (Win32Exception ex)
            {
                _logger.LogWarning(ex, "App {Title} could not be started", app.Title);
                throw IpcError.GameLaunchFailed("createProcess", ex.Message, ex.NativeErrorCode).ToException();
            }
            catch (InvalidOperationException ex)
            {
                _logger.LogWarning(ex, "App {Title} could not be started", app.Title);
                throw IpcError.GameLaunchFailed("createProcess", ex.Message).ToException();
            }
        }
        finally { if (clubTLauncher) Interlocked.Exchange(ref _tlauncherLaunching, 0); }
    }

    /// <summary>
    /// <c>apps.kill</c>: ends every process of the app in the player's session, descendants first. Never a game's, the
    /// Shell's, the Agent's or Windows' own (<see cref="RunningApps"/>, <see cref="ProcessKiller.SystemCritical"/>). The Shell
    /// has asked the app's windows to close already; what is left is terminated.
    /// </summary>
    private Task<GamesKillResponse> KillAppAsync(IpcContext context, AppsKillRequest request, CancellationToken cancellationToken)
    {
        if (request.AppId == Guid.Empty)
        {
            throw IpcError.Validation("appId", "required").ToException();
        }

        int sessionId = _kiosk.ActiveSessionId ?? throw IpcError.NotFound($"Running app {request.AppId}").ToException();
        App app = Catalogue().FirstOrDefault(a => a.Id == request.AppId) ?? throw IpcError.NotFound($"App {request.AppId}").ToException();
        if (!app.Allowed || app.IsLocalSteamGameShortcut) throw IpcError.PolicyDenied("apps.allowed").ToException();
        IReadOnlyList<AppProcess> processes = _sessionProcesses.Snapshot(sessionId);
        IReadOnlyList<int> pids = RunningApps.Match(app, _running.LaunchOf(app.Id), processes, GamePids());
        if (pids.Count == 0)
        {
            throw IpcError.NotFound($"Running app {app.Title}").ToException();
        }

        // Youngest first: a parent that respawns its children (a browser, an updater) is gone before it notices.
        var started = processes.GroupBy(p => p.Pid).ToDictionary(g => g.Key, g => g.First().StartedAt ?? DateTimeOffset.MinValue);
        var killed = new List<int>();
        foreach (int pid in pids.OrderByDescending(p => started.GetValueOrDefault(p, DateTimeOffset.MinValue)))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_killer.KillProcess(pid, TimeSpan.Zero) is { } dead)
            {
                killed.Add(dead.Pid);
            }
        }

        _logger.LogInformation("App {Title} ({AppId}) closed: {Killed} of {Count} processes", app.Title, app.Id, killed.Count, pids.Count);
        return Task.FromResult(new GamesKillResponse(killed.Count, killed));
    }

    /// <summary>The running apps of the cached catalogue (no server round trip: the Shell polls this).</summary>
    private IReadOnlyList<RunningApp> RunningAppsNow()
    {
        if (_kiosk.ActiveSessionId is not { } sessionId)
        {
            return Array.Empty<RunningApp>();
        }

        IReadOnlyList<App> catalogue = Catalogue();
        return catalogue.Count == 0
            ? Array.Empty<RunningApp>()
            : _running.Resolve(catalogue.Where(a => a.Allowed && !a.IsLocalSteamGameShortcut).ToArray(), _sessionProcesses.Snapshot(sessionId), GamePids());
    }

    /// <summary>Only the verified standard Windows guest, never an unrelated administrator session.</summary>
    private int? VerifiedTelemetrySession()
    {
        if (SandboxHomeDiagnostics.IsEnabled(_settings.CurrentValue, _kioskCredentials.UserName))
        {
            var active = WtsSessions.Enumerate()
                .Where(s => SandboxHomeDiagnostics.IsActiveSession(_settings.CurrentValue, _kioskCredentials.UserName, (int)s.Id))
                .ToArray();
            return active.Length == 1 ? (int)active[0].Id : null;
        }

        if (!_settings.CurrentValue.Session.PrivateClub || _kiosk.ActiveSessionId is not int sessionId || sessionId <= 0 ||
            string.IsNullOrWhiteSpace(_kioskCredentials.Sid)) return null;
        using var token = ProcessAsUser.GetUserToken((uint)sessionId);
        using var identity = new WindowsIdentity(token.DangerousGetHandle());
        var admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        return identity.User?.Value.Equals(_kioskCredentials.Sid, StringComparison.Ordinal) == true &&
            !identity.IsSystem && identity.Groups?.Contains(admins) != true &&
            !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ? sessionId : null;
    }

    private static string? SteamId(App app) =>
        app.IsLocalSteamGameShortcut && app.LocalLaunchArgs is { } args &&
        args.StartsWith("-applaunch ", StringComparison.Ordinal) ? args[11..] : null;

    /// <summary>Observed activity in the current guest session. Never report arbitrary processes or paths.</summary>
    internal IReadOnlyList<HeartbeatRunningApp>? HomeUsageApps()
    {
        try
        {
            if (_sessions.Current is not { } session || VerifiedTelemetrySession() is not { } sessionId) return null;
            var catalogue = Catalogue().Where(a => a.Allowed && !string.IsNullOrEmpty(a.ExePath)).ToArray();
            var processes = _sessionProcesses.Snapshot(sessionId);
            var trackedGames = GamePids().ToHashSet();
            var observed = new List<HeartbeatRunningApp>();
            // A Steam launcher process is not a game. Count only actual processes inside a verified install.
            foreach (var app in catalogue.Where(a => a.IsLocalSteamGameShortcut).Take(64))
            {
                if (SteamId(app) is not { } steamId || _library.Snapshot.Any(g => g.Launcher == LauncherType.Steam && g.LauncherAppId == steamId) ||
                    _detector.ApprovedSteamInstall(steamId) is not { } game) continue;
                string root = game.Directory.TrimEnd('\\') + "\\";
                var matching = processes.Where(p => p.StartedAt is { } at && at >= session.StartedAt &&
                    p.ImagePath is { } path && path.StartsWith(root, StringComparison.OrdinalIgnoreCase) &&
                    DesktopAppShortcuts.IsSafeExecutable(path)).ToArray();
                if (matching.Length == 0) continue;
                trackedGames.UnionWith(matching.Select(p => p.Pid));
                observed.Add(new HeartbeatRunningApp(app.Id, game.Title, matching.Min(p => p.StartedAt!.Value), "game"));
            }

            var apps = catalogue.Where(a => !a.IsLocalSteamGameShortcut).ToArray();
            foreach (RunningApp app in _running.Resolve(apps, processes, trackedGames))
            {
                DateTimeOffset? startedAt = _running.LaunchOf(app.AppId)?.StartedAt ??
                    processes.FirstOrDefault(p => p.Pid == app.Pid)?.StartedAt;
                // Do not invent start times or attribute pre-session background processes to this guest.
                if (startedAt is { } started && started >= session.StartedAt)
                    observed.Add(new HeartbeatRunningApp(app.AppId, app.Title, started));
            }
            return observed.Take(64).ToArray();
        }
        catch (Exception ex) when (ex is Win32Exception or UnauthorizedAccessException or IOException or InvalidOperationException or ArgumentException or System.Security.SecurityException)
        {
            _logger.LogDebug("Could not sample club app activity");
            return null;
        }
    }

    /// <summary>Approved catalogue entries and locally verified installation status; no paths or guest account details.</summary>
    internal IReadOnlyList<HeartbeatClubItem>? ClubInventory()
    {
        try
        {
            if (VerifiedTelemetrySession() is null) return null;
            var rows = _library.Snapshot.Select(g => new HeartbeatClubItem(g.Id, g.Title, "game", g.Installed)).ToList();
            foreach (App app in Catalogue().Where(a => a.Allowed).Take(96))
            {
                if (SteamId(app) is { } steamId)
                {
                    if (_library.Snapshot.Any(g => g.Launcher == LauncherType.Steam && g.LauncherAppId == steamId)) continue;
                    var game = _detector.ApprovedSteamInstall(steamId);
                    // No guest-controlled title for a shortcut without verified installation.
                    if (game is { } installed) rows.Add(new HeartbeatClubItem(app.Id, installed.Title, "game", true));
                    continue;
                }
                rows.Add(new HeartbeatClubItem(app.Id, app.Title, "app", !string.IsNullOrEmpty(app.ExePath) && File.Exists(app.ExePath)));
            }
            return rows.Where(x => !string.IsNullOrWhiteSpace(x.Title) && x.Title.Length <= 120 && !x.Title.Any(char.IsControl))
                .DistinctBy(x => (x.Kind, x.Id)).Take(96).ToArray();
        }
        catch (Exception ex) when (ex is Win32Exception or UnauthorizedAccessException or IOException or InvalidOperationException or ArgumentException or System.Security.SecurityException)
        {
            _logger.LogDebug("Club inventory unavailable");
            return null;
        }
    }

    private IReadOnlyList<int> AppPids(App app, int sessionId) =>
        RunningApps.Match(app, _running.LaunchOf(app.Id), _sessionProcesses.Snapshot(sessionId), GamePids());

    private IReadOnlyList<App> Catalogue() => _settings.CurrentValue.Session.PrivateClub
        ? PrivateAppsFromCache(_apps.Get())
        : _shellSettings.Features.Apps ? _apps.Get()?.Items ?? Array.Empty<App>() : Array.Empty<App>();

    /// <summary>Pids of the running games: never an app's, so closing Steam does not take the game it started down.</summary>
    private HashSet<int> GamePids() => _launch.Running().Items.Select(r => r.Pid).ToHashSet();

    private bool IsExplicitlyAllowed(string exePath) => _allowlist?.IsExplicitlyAllowed(exePath) == true;

    private bool IsAllowed(string exePath) => _allowlist is null || string.IsNullOrWhiteSpace(exePath) || _allowlist.IsAllowed(exePath);
}
