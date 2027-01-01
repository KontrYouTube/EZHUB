using ClubShell.Agent.Watchdog;
using ClubShell.Contracts.Ipc;
using ClubShell.Contracts.Users;
using ClubShell.Core.Abstractions;

namespace ClubShell.Agent.Ipc.Handlers;

/// <summary>
/// Opens an untimed, session-bound private desktop only after freshly verified online admin credentials.
/// It never signs the current player out, elevates their Windows account or issues an admin token to the UI.
/// Local PIN maintenance remains a separate offline recovery path.
/// </summary>
public static class AdminDesktopAuthorization
{
    public sealed record CurrentAdmin(Guid UserId, Guid ClubSessionId, int WindowsSessionId);

    /// <summary>Revalidate the current signed-in administrator with the server. The UI role alone cannot unlock Windows.</summary>
    public static async Task<OkResponse> OpenCurrentAsync(Func<CurrentAdmin?> active, IServerClient server,
        AdminMaintenance maintenance, CancellationToken ct)
    {
        CurrentAdmin? original = active();
        if (original is null || original.WindowsSessionId <= 0 || original.UserId == Guid.Empty || original.ClubSessionId == Guid.Empty)
            throw IpcError.Unauthorized("Current administrator session required", "badCredentials").ToException();
        User verified;
        try { verified = await server.GetUserAsync(original.UserId, ct).ConfigureAwait(false); }
        catch (ServerApiException ex) { throw ex.ToIpcError().ToException(); }
        ct.ThrowIfCancellationRequested();
        if (verified.Id != original.UserId || verified.Role != UserRole.Admin)
            throw IpcError.Unauthorized("Administrator role refused", "badCredentials").ToException();
        if (active() != original) throw IpcError.Conflict("The current session changed; authenticate again").ToException();
        maintenance.BeginPrivateDesktop((uint)original.WindowsSessionId);
        return OkResponse.Instance;
    }
    // Validate shape, not role: the signed-device request must be verified by the trusted server,
    // which checks the actual account's current administrator role. Never rewrite credentials.
    internal static SysAdminDesktopRequest ValidateCredentials(SysAdminDesktopRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        string? username = request.Username?.Trim();
        if (request.CurrentAdminSession || request.DesktopPin is not null || string.IsNullOrEmpty(username) || username.Length > 32 ||
            string.IsNullOrEmpty(request.Password) || request.Password.Length > 128)
        {
            throw IpcError.Unauthorized("Administrator credentials required", "badCredentials").ToException();
        }

        return request with { Username = username };
    }

    /// <summary>Verify the administrator on the server, then authorize only the original console session.</summary>
    public static async Task<OkResponse> OpenAsync(
        SysAdminDesktopRequest request, bool online, Func<int?> activeSession, IServerClient server,
        AdminMaintenance maintenance, CancellationToken cancellationToken)
    {
        request = ValidateCredentials(request);

        if (!online)
        {
            throw IpcError.AgentOffline().ToException();
        }

        int? original = activeSession();
        if (original is null || original <= 0)
        {
            throw IpcError.Forbidden("Administrator desktop is only available in the active kiosk session").ToException();
        }

        ClubAdminVerification verified;
        try
        {
            verified = await server.VerifyClubAdminAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch (ServerApiException ex)
        {
            throw ex.ToIpcError().ToException();
        }

        if (verified is not { Verified: true })
        {
            throw IpcError.Unauthorized("Administrator credentials refused", "badCredentials").ToException();
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (activeSession() != original)
        {
            throw IpcError.Conflict("The kiosk session changed during verification; authenticate again").ToException();
        }

        maintenance.BeginPrivateDesktop((uint)original.Value);
        return OkResponse.Instance;
    }

    /// <summary>Separate online-only exit PIN. Bind server verification to the current Windows and club session.</summary>
    public static async Task<OkResponse> OpenPinAsync(
        SysAdminDesktopRequest request, Func<int?> activeSession, Func<Guid?> currentClubSession,
        IServerClient server, AdminMaintenance maintenance, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var pin = request.DesktopPin;
        if (request.CurrentAdminSession || pin is null || pin.Length != 5 || pin.Any(c => c < '0' || c > '9') ||
            !string.IsNullOrEmpty(request.Username) || !string.IsNullOrEmpty(request.Password))
            throw IpcError.Unauthorized("Desktop exit PIN required", "invalidPin").ToException();
        int? original = activeSession();
        Guid? club = currentClubSession();
        if (original is null || original <= 0 || club is null || club == Guid.Empty)
            throw IpcError.SessionNotActive().ToException();
        ClubAdminVerification verified;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            verified = await server.VerifyDesktopExitAsync(new(pin, club.Value), timeout.Token).ConfigureAwait(false);
        }
        catch (ServerApiException ex)
        {
            throw ex.ToIpcError().ToException();
        }
        timeout.Token.ThrowIfCancellationRequested();
        if (verified is not { Verified: true })
            throw IpcError.Unauthorized("Desktop exit PIN refused", "invalidPin").ToException();
        if (activeSession() != original || currentClubSession() != club)
            throw IpcError.Conflict("The current session changed; authenticate again").ToException();
        maintenance.BeginPrivateDesktop((uint)original.Value);
        return OkResponse.Instance;
    }
}