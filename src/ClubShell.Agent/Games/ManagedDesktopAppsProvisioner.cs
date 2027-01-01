using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using ClubShell.Core.Configuration;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Games;

/// <summary>Provision the private-club administrator-managed application folder on the Common Desktop.
/// Refuses redirected, reparse or unprotected parents; applies only the inherited read-only OWNER RIGHTS rule to an already protected managed folder.
/// The Agent runs under LocalSystem; standard guests receive only read/execute access.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class ManagedDesktopAppsProvisioner(
    IOptionsMonitor<AgentSettings> settings, ILogger<ManagedDesktopAppsProvisioner> logger) : IHostedService
{
    public const string DirectoryName = "Приложения";

    public static string ProtectedDirectory => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ClubShell", "Applications");

    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (!settings.CurrentValue.Session.PrivateClub) return Task.CompletedTask;
        cancellationToken.ThrowIfCancellationRequested();
        string common = Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory);
        if (!string.IsNullOrWhiteSpace(common) && TryProvision(Path.Combine(common, DirectoryName)))
            return Task.CompletedTask;

        // The default or customized Public Desktop may grant ordinary users Modify rights.
        // Keep the catalogue in the protected installation directory instead of modifying Windows ACLs.
        if (TryProvision(ProtectedDirectory))
            logger.LogInformation("Administrator-managed apps folder provisioned under the protected installation directory");
        else
            logger.LogWarning("No protected administrator-managed apps folder is available");
        return Task.CompletedTask;
    }

    private bool TryProvision(string path)
    {
        try
        {
            if (Path.GetDirectoryName(path) is not { } parent ||
                !DesktopAppShortcuts.IsAdminProtectedDirectory(parent)) return false;
            // Existing unsafe objects are never modified. Secure managed folders may receive the OWNER RIGHTS restriction.
            try
            {
                _ = File.GetAttributes(path);
                if (!DesktopAppShortcuts.IsAdminProtectedDirectory(path)) return false;
                EnsureOwnerRestriction(path);
                return DesktopAppShortcuts.IsAdminProtectedDirectory(path);
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
            new DirectoryInfo(path).Create(CreateSecurity());
            return DesktopAppShortcuts.IsAdminProtectedDirectory(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or
            NotSupportedException or System.Security.SecurityException)
        {
            logger.LogWarning("Managed apps folder not provisioned: {Type}", e.GetType().Name);
            return false;
        }
    }

    /// <summary>Build only the new folder's ACL; never apply it to a parent or existing directory.</summary>
    public static DirectorySecurity CreateSecurity()
    {
        var security = new DirectorySecurity();
        var system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var users = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
        security.SetOwner(admins);
        security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        const InheritanceFlags inheritance = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        security.AddAccessRule(new FileSystemAccessRule(system, FileSystemRights.FullControl,
            inheritance, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(admins, FileSystemRights.FullControl,
            inheritance, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new FileSystemAccessRule(users, FileSystemRights.ReadAndExecute,
            inheritance, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(OwnerRestrictionRule());
        return security;
    }

    private static FileSystemAccessRule OwnerRestrictionRule() =>
        new(new SecurityIdentifier("S-1-3-4"), FileSystemRights.ReadAndExecute,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow);

    private static void EnsureOwnerRestriction(string path)
    {
        var dir = new DirectoryInfo(path);
        DirectorySecurity security = dir.GetAccessControl();
        bool present = security.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>()
            .Any(r => r.IdentityReference.Value == "S-1-3-4" && r.AccessControlType == AccessControlType.Allow &&
                r.InheritanceFlags.HasFlag(InheritanceFlags.ObjectInherit) &&
                r.PropagationFlags == PropagationFlags.None &&
                r.FileSystemRights.HasFlag(FileSystemRights.ReadAndExecute) &&
                !DesktopAppShortcuts.CanModifyProtectedPath(r.FileSystemRights, strict: true, driveRoot: false));
        if (present) return;
        // Caller checked the folder and all parents. Add only this narrow inherited restriction.
        security.AddAccessRule(OwnerRestrictionRule());
        dir.SetAccessControl(security);
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
