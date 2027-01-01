using System.ComponentModel;
using System.Runtime.Versioning;
using System.Security.Principal;
using ClubShell.Windows.Native;
using ClubShell.Windows.Sessions;

namespace ClubShell.Agent.Games;

/// <summary>
/// The player's actual Windows Desktop is not always &lt;profile&gt;\Desktop. Resolve and access it
/// using the authenticated interactive kiosk account, never LocalSystem or a caller-provided path.
/// Guest shortcuts are untrusted even if a redirected location happens to contain a protected file.
/// </summary>
[SupportedOSPlatform("windows")]
public static class GuestDesktopApps
{
    /// <summary>Called when the watchdog first launches/attaches the shell, and again on catalog requests.</summary>
    public static IReadOnlyList<DesktopAppShortcuts.Shortcut> ProvisionAndDiscover(
        int? sessionId, string kioskSid, string guestProfile, string managedDirectory, ILogger logger, bool discover = true)
    {
        if (sessionId is not >= 0 || string.IsNullOrWhiteSpace(kioskSid)) return [];
        try
        {
            using var token = ProcessAsUser.GetUserToken((uint)sessionId.Value);
            using var identity = new WindowsIdentity(token.DangerousGetHandle());
            SecurityIdentifier? sid = identity.User;
            var admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            if (sid is null || !sid.Value.Equals(kioskSid, StringComparison.Ordinal) ||
                identity.IsSystem || identity.Groups?.Contains(admins) == true ||
                new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                return [];

            // Even if a malicious or changing path escapes the checks, it can only be accessed
            // with the standard guest's own permissions. Never read/copy/write as SYSTEM.
            return WindowsIdentity.RunImpersonated(identity.AccessToken, () =>
            {
                string? desktop = Shell32.GetKnownFolderPath(KnownFolders.FOLDERID_Desktop,
                    NativeConst.KF_FLAG_DONT_VERIFY, token.DangerousGetHandle());
                string? folder = EnsureFolder(guestProfile, desktop, sid, out bool created);
                if (folder is null) return Array.Empty<DesktopAppShortcuts.Shortcut>();
                if (created)
                    SeedNewFolder(folder, managedDirectory);
                return discover ? DesktopAppShortcuts.DiscoverGuestDesktop(Path.GetDirectoryName(folder)!) :
                    Array.Empty<DesktopAppShortcuts.Shortcut>();
            });
        }
        catch (Exception e) when (e is Win32Exception or IOException or UnauthorizedAccessException or ArgumentException or
            InvalidOperationException or NotSupportedException or System.Security.SecurityException)
        {
            logger.LogDebug("Guest applications folder unavailable: {Type}", e.GetType().Name);
            return [];
        }
    }

    /// <summary>
    /// Filesystem-only part; production invokes it under the verified standard-user token.
    /// Supports a local redirected Desktop within the profile, or a guest-owned existing local
    /// Desktop outside it. Refuses UNC paths, reparse points, system/admin-owned external roots.
    /// Creates missing directory components only inside the actual profile. No ACL changes.
    /// </summary>
    public static string? EnsureFolder(string guestProfile, string? knownDesktop, SecurityIdentifier guestSid, out bool created)
    {
        created = false;
        string? profile = DesktopAppShortcuts.NormalizeLocalPath(guestProfile);
        string? desktop = knownDesktop is null ? null : DesktopAppShortcuts.NormalizeLocalPath(knownDesktop);
        if (profile is null || desktop is null || !DesktopAppShortcuts.IsSafeLocalPath(profile, directory: true))
            return null;
        try
        {
            string prefix = profile.TrimEnd('\\') + "\\";
            if (desktop.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                // Profile may exist before its Desktop has been initialized. Walk only its descendants.
                string current = profile;
                foreach (string part in desktop[prefix.Length..].Split('\\', StringSplitOptions.RemoveEmptyEntries))
                {
                    current = Path.Combine(current, part);
                    if (!EnsureLocalDirectory(current, out _)) return null;
                }
            }
            else
            {
                // A user-chosen external local desktop is safe only if owned by this same player.
                // In particular we never scan an arbitrary protected installation/administrator folder.
                if (desktop.Equals(profile, StringComparison.OrdinalIgnoreCase) ||
                    !DesktopAppShortcuts.IsSafeLocalPath(desktop, directory: true) ||
                    new DirectoryInfo(desktop).GetAccessControl().GetOwner(typeof(SecurityIdentifier)) is not SecurityIdentifier owner ||
                    !owner.Equals(guestSid)) return null;
            }
            string folder = Path.Combine(desktop, ManagedDesktopAppsProvisioner.DirectoryName);
            return EnsureLocalDirectory(folder, out created) ? folder : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or
            NotSupportedException or System.Security.SecurityException)
        {
            created = false;
            return null;
        }
    }

    private static bool EnsureLocalDirectory(string path, out bool created)
    {
        created = false;
        try { _ = File.GetAttributes(path); }
        catch (FileNotFoundException) { created = true; }
        catch (DirectoryNotFoundException) { created = true; }
        if (created)
        {
            // Parent is already verified by the caller and creation is impersonated.
            Directory.CreateDirectory(path);
        }
        return DesktopAppShortcuts.IsSafeLocalPath(path, directory: true);
    }

    private static void SeedNewFolder(string folder, string managedDirectory)
    {
        // Copy only existing protected administrator shortcuts, never executable payloads.
        // Existing player files are never replaced or deleted; source remains protected and unchanged.
        if (!DesktopAppShortcuts.IsAdminProtectedDirectory(managedDirectory)) return;
        try
        {
            foreach (string source in Directory.EnumerateFiles(managedDirectory, "*", SearchOption.TopDirectoryOnly).Take(128))
            {
                string ext = Path.GetExtension(source);
                if (!ext.Equals(".lnk", StringComparison.OrdinalIgnoreCase) &&
                    !ext.Equals(".url", StringComparison.OrdinalIgnoreCase)) continue;
                try
                {
                    if (!DesktopAppShortcuts.IsAdminProtected(source) || new FileInfo(source).Length is < 1 or > 65536)
                        continue;
                    if (!DesktopAppShortcuts.IsSafeLocalPath(folder, directory: true)) return;
                    string dest = Path.Combine(folder, Path.GetFileName(source));
                    File.Copy(source, dest, overwrite: false);
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Security.SecurityException) { }
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Security.SecurityException) { }
    }
}
