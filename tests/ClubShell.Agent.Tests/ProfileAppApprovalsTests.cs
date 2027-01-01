using System.Security.Cryptography;
using System.Security.AccessControl;
using ClubShell.Agent.Games;

namespace ClubShell.Agent.Tests;

public sealed class ProfileAppApprovalsTests
{
    [WindowsFact]
    public void OnlyAppDataOfConfiguredProfileIsEligible()
    {
        const string profile = @"C:\Users\Player";
        Assert.True(ProfileAppApprovals.IsProfilePath(profile, @"C:\Users\Player\AppData\Local\FACEIT\FACEIT.exe"));
        Assert.True(ProfileAppApprovals.IsProfilePath(profile, @"C:\Users\Player\AppData\Roaming\.minecraft\TLauncher.exe"));
        Assert.False(ProfileAppApprovals.IsProfilePath(profile, @"C:\Users\Player2\AppData\Local\FACEIT\FACEIT.exe"));
        Assert.False(ProfileAppApprovals.IsProfilePath(profile, @"C:\Users\Player\Downloads\game.exe"));
        Assert.False(ProfileAppApprovals.IsProfilePath(profile, @"C:\Users\Player\AppData\Local\Temp\game.exe"));
        Assert.False(ProfileAppApprovals.IsProfilePath(profile, @"C:\Users\Player\AppData\Local\FACEIT\..\game.exe"));
    }

    [WindowsFact]
    public void ProgramDataWriteMetadataDoesNotReplaceProtectedApprovalChild()
    {
        // Stock ProgramData grants BUILTIN Users Write. It cannot delete/replace its existing protected child.
        Assert.True(DesktopAppShortcuts.CanModifyProtectedPath(FileSystemRights.Write, strict: true, driveRoot: false));
        Assert.False(DesktopAppShortcuts.CanReplaceProtectedAncestor(FileSystemRights.Write, driveRoot: false));
        Assert.True(DesktopAppShortcuts.CanReplaceProtectedAncestor(FileSystemRights.Delete, driveRoot: false));
        Assert.True(DesktopAppShortcuts.CanReplaceProtectedAncestor(FileSystemRights.DeleteSubdirectoriesAndFiles, driveRoot: true));
        Assert.True(DesktopAppShortcuts.CanReplaceProtectedAncestor(FileSystemRights.ChangePermissions, driveRoot: false));
        Assert.True(DesktopAppShortcuts.CanReplaceProtectedAncestor(FileSystemRights.TakeOwnership, driveRoot: false));
    }

    [WindowsFact]
    public void HashApprovalRejectsChangedBytesAndWrongPath()
    {
        string original = Convert.ToHexString(SHA256.HashData(new byte[] { 1, 2, 3 }));
        const string path = @"C:\Users\Player\AppData\Local\FACEIT\FACEIT.exe";
        string[] lines = [$"{original}\t{path}", "invalid"];
        Assert.True(ProfileAppApprovals.IsHashApproved(lines, path, original));
        Assert.False(ProfileAppApprovals.IsHashApproved(lines, path, new string('A', 64)));
        Assert.False(ProfileAppApprovals.IsHashApproved(lines, path.Replace("FACEIT.exe", "other.exe"), original));
        Assert.False(ProfileAppApprovals.IsHashApproved([$"{original}\tC:\\Users\\Player\\AppData\\Local\\FACEIT\\*.exe"], path, original));
    }
}
