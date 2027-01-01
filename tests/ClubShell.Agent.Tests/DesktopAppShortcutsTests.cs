using System.Buffers.Binary;
using System.Text;
using System.Security.AccessControl;
using ClubShell.Agent.Games;
using ClubShell.Contracts.Games;

namespace ClubShell.Agent.Tests;

public sealed class DesktopAppShortcutsTests
{
    [WindowsFact]
    public void FirstProfileCreatesRealRedirectedLocalDesktopAndNeverOverwritesItsFolder()
    {
        string root = Path.Combine(Path.GetTempPath(), "clubshell-first-desktop-" + Guid.NewGuid().ToString("N"));
        try
        {
            string profile = Path.Combine(root, "Player");
            Directory.CreateDirectory(profile);
            var sid = (System.Security.Principal.SecurityIdentifier)new DirectoryInfo(profile).GetAccessControl()
                .GetOwner(typeof(System.Security.Principal.SecurityIdentifier))!;
            string desktop = Path.Combine(profile, "OneDrive", "Desktop");
            string expected = Path.Combine(desktop, "Приложения");
            Assert.Equal(expected, GuestDesktopApps.EnsureFolder(profile, desktop, sid, out bool created));
            Assert.True(created);
            Assert.True(Directory.Exists(expected));
            Assert.False(Directory.Exists(Path.Combine(profile, "Desktop")));
            string shortcut = Path.Combine(expected, "New Game.lnk");
            File.WriteAllBytes(shortcut, Link(@"C:\Games\Guest.exe"));
            Assert.Equal(expected, GuestDesktopApps.EnsureFolder(profile, desktop, sid, out created));
            Assert.False(created);
            Assert.True(File.Exists(shortcut));
            var discovered = Assert.Single(DesktopAppShortcuts.DiscoverGuestDesktop(desktop));
            Assert.Equal("New Game", discovered.Title);
            Assert.False(discovered.Managed);
            Assert.Null(GuestDesktopApps.EnsureFolder(profile, @"\\server\share\Desktop", sid, out _));
            Assert.Null(GuestDesktopApps.EnsureFolder(profile, profile, sid, out _));
            string external = Path.Combine(root, "other");
            Directory.CreateDirectory(external);
            var unrelated = new System.Security.Principal.SecurityIdentifier("S-1-5-18");
            if (!sid.Equals(unrelated))
                Assert.Null(GuestDesktopApps.EnsureFolder(profile, external, unrelated, out _));
            Assert.False(Directory.Exists(Path.Combine(external, "Приложения")));
            // Existing non-directory is untouched.
            string collision = Path.Combine(profile, "AnotherDesktop");
            Directory.CreateDirectory(collision);
            File.WriteAllText(Path.Combine(collision, "Приложения"), "untouched");
            Assert.Null(GuestDesktopApps.EnsureFolder(profile, collision, sid, out _));
            Assert.Equal("untouched", File.ReadAllText(Path.Combine(collision, "Приложения")));
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }


    [WindowsFact]
    public void GuestInternetShortcutIsDiscoveredButCannotAuthorizeAProtocol()
    {
        string root = Path.Combine(Path.GetTempPath(), "clubshell-guest-urls-" + Guid.NewGuid().ToString("N"));
        try
        {
            string directory = Path.Combine(root, "Desktop", "Приложения");
            Directory.CreateDirectory(directory);
            File.WriteAllText(Path.Combine(directory, "Unapproved Steam game.url"), "[InternetShortcut]\r\nURL=steam://run/730\r\n");
            File.WriteAllText(Path.Combine(directory, "Website.url"), "[InternetShortcut]\r\nURL=https://example.invalid/\r\n");
            var links = DesktopAppShortcuts.Discover(root, string.Empty);
            Assert.Equal(2, links.Count);
            Assert.All(links, x => { Assert.False(x.Managed); Assert.True(x.VisibilityOnly); });
            var list = DesktopAppShortcuts.Merge([], PrivateAppCatalog.Definitions, links, _ => true, _ => true, _ => true, _ => true);
            Assert.Equal(2, list.Count);
            Assert.All(list, x => { Assert.False(x.Allowed); Assert.Empty(x.ExePath); Assert.Null(x.LocalLaunchArgs); });
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }


    [WindowsFact]
    public void ParsesOnlyLocalArgumentFreeExecutableLinks()
    {
        const string target = @"C:\Program Files\Vendor\Game.exe";
        Assert.Equal(target, DesktopAppShortcuts.ReadTarget(Link(target)));
        Assert.Equal(@"C:\Игры\Игра.exe", DesktopAppShortcuts.ReadTarget(Link(@"C:\Игры\Игра.exe", unicode: true)));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(target, flags: 0x22)));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(target, flags: 0x2002)));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(target, infoFlags: 3)));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(@"\\server\share\App.exe")));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(@"C:\Game\..\App.exe")));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(@"C:\Game\App.exe:stream")));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(@"C:\Game\Relative.exe")[..90]));
    }

    [WindowsFact]
    public void DiscoversDirectNamedDesktopFoldersAndSkipsUnsafeLinks()
    {
        string root = Path.Combine(Path.GetTempPath(), "clubshell-desktop-" + Guid.NewGuid().ToString("N"));
        string profile = Path.Combine(root, "guest");
        string common = Path.Combine(root, "public", "Desktop");
        try
        {
            string guestApps = Path.Combine(profile, "Desktop", "Приложения");
            string managedApps = Path.Combine(common, "Applications");
            Directory.CreateDirectory(guestApps);
            Directory.CreateDirectory(managedApps);
            Directory.CreateDirectory(Path.Combine(guestApps, "Nested"));
            File.WriteAllBytes(Path.Combine(guestApps, "Guest Game.lnk"), Link(@"C:\Games\Guest.exe"));
            File.WriteAllBytes(Path.Combine(guestApps, "Bad args.lnk"), Link(@"C:\Games\Guest.exe", flags: 0x22));
            File.WriteAllBytes(Path.Combine(guestApps, "Nested", "ignored.lnk"), Link(@"C:\Games\Other.exe"));
            File.WriteAllBytes(Path.Combine(managedApps, "Managed Game.lnk"), Link(@"C:\Games\Managed.exe"));
            var links = DesktopAppShortcuts.Discover(profile, common);
            Assert.Equal(3, links.Count);
            Assert.Contains(links, x => x.Title == "Bad args" && x.VisibilityOnly && !x.Managed);
            Assert.Contains(links, x => x.Title == "Guest Game" && !x.Managed);
            Assert.Contains(links, x => x.Title == "Managed Game" && x.Managed);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [WindowsFact]
    public void DiscoversProtectedLocationWhenCommonDesktopIsUnavailable()
    {
        string root = Path.Combine(Path.GetTempPath(), "clubshell-managed-" + Guid.NewGuid().ToString("N"));
        string managed = Path.Combine(root, "Program Files", "ClubShell", "Applications");
        try
        {
            Directory.CreateDirectory(managed);
            File.WriteAllBytes(Path.Combine(managed, "Installed app.lnk"), Link(@"C:\Program Files\Vendor\App.exe"));
            var links = DesktopAppShortcuts.Discover(Path.Combine(root, "guest"), Path.Combine(root, "missing-desktop"), managed);
            var app = Assert.Single(links);
            Assert.Equal("Installed app", app.Title);
            Assert.True(app.Managed);
            Assert.Equal(Path.Combine(managed, "Installed app.lnk"), app.Source);
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }
    }

    [WindowsFact]
    public void ServerDisabledPresetCannotBeResurrectedByManagedOrApprovedShortcutAlias()
    {
        var faceit = PrivateAppCatalog.Definitions.Single(d => d.Title == "FACEIT");
        var epic = PrivateAppCatalog.Definitions.Single(d => d.Title == "Epic Games Launcher");
        var links = new[] {
            new DesktopAppShortcuts.Shortcut("FACEIT", @"C:\Users\Player\AppData\Local\FACEIT\FACEIT-launcher.exe", @"C:\Users\Player\Desktop\Приложения\FACEIT.lnk", false),
            new DesktopAppShortcuts.Shortcut("Epic", @"C:\Program Files\Epic Games\EpicGamesLauncher.exe", @"C:\Program Files\ClubShell\Applications\Epic.lnk", true),
        };
        var blocked = DesktopAppShortcuts.Merge([], PrivateAppCatalog.Definitions, links, _ => true, _ => true, _ => true, _ => true,
            approvedProfileApp: _ => true, explicitlyDisabled: new HashSet<Guid> { faceit.Id, epic.Id });
        Assert.Equal(2, blocked.Count);
        Assert.All(blocked, app => { Assert.False(app.Allowed); Assert.Empty(app.ExePath); Assert.Equal("clubPolicy", app.BlockReason); });
    }

    [WindowsFact]
    public void ManagedAndExplicitlyApprovedShortcutsMergeWithoutDuplicatesOrDisabledPresets()
    {
        var selected = PrivateAppCatalog.Build(d => d.ExeName == "chrome.exe"
            ? @"C:\Program Files\Chrome\chrome.exe" : null, _ => true);
        var source = new[] {
            new DesktopAppShortcuts.Shortcut("Chrome", @"C:\Program Files\Chrome\chrome.exe", @"C:\Guest\Chrome.lnk", false),
            new DesktopAppShortcuts.Shortcut("Other Chrome", @"C:\Other\chrome.exe", @"C:\Public\Chrome.lnk", true),
            new DesktopAppShortcuts.Shortcut("Disabled Epic", @"C:\Games\EpicGamesLauncher.exe", @"C:\Public\Epic.lnk", true),
            new DesktopAppShortcuts.Shortcut("My Game", @"C:\Games\Game.exe", @"C:\Public\Game.lnk", true),
            new DesktopAppShortcuts.Shortcut("Duplicate", @"C:\Games\Game.exe", @"C:\Public\Game2.lnk", true),
            new DesktopAppShortcuts.Shortcut("Untrusted", @"C:\Games\Other.exe", @"C:\Guest\Other.lnk", false),
            new DesktopAppShortcuts.Shortcut("Approved", @"C:\Games\Allowed.exe", @"C:\Guest\Approved.lnk", false),
            new DesktopAppShortcuts.Shortcut("Denied", @"C:\Games\Denied.exe", @"C:\Public\Denied.lnk", true),
            new DesktopAppShortcuts.Shortcut("Writable", @"C:\Games\Writable.exe", @"C:\Public\Writable.lnk", true),
        };
        var merged = DesktopAppShortcuts.Merge(selected, PrivateAppCatalog.Definitions, source,
            p => !p.EndsWith("Denied.exe", StringComparison.Ordinal),
            p => p.EndsWith("Allowed.exe", StringComparison.Ordinal),
            p => !p.EndsWith("Writable.exe", StringComparison.Ordinal),
            _ => true);
        Assert.Equal(10, merged.Count);
        Assert.False(merged.Single(a => a.Title == "Untrusted").Allowed);
        Assert.Empty(merged.Single(a => a.Title == "Untrusted").ExePath);
        Assert.Contains(merged, a => a.Title == "My Game");
        Assert.Contains(merged, a => a.Title == "Approved");
        Assert.Contains(merged, a => a.Title == "Epic Games Launcher" && a.Allowed);
        Assert.False(merged.Single(a => a.Title == "Denied").Allowed);
        Assert.False(merged.Single(a => a.Title == "Writable").Allowed);
        Assert.Equal(merged.Select(a => a.Id), DesktopAppShortcuts.Merge(selected, PrivateAppCatalog.Definitions, source,
            p => !p.EndsWith("Denied.exe", StringComparison.Ordinal), p => p.EndsWith("Allowed.exe", StringComparison.Ordinal),
            p => !p.EndsWith("Writable.exe", StringComparison.Ordinal), _ => true).Select(a => a.Id));
    }

    [WindowsFact]
    public void ManagedLinkCanFillMissingSelectedPresetWithoutChangingId()
    {
        var selected = PrivateAppCatalog.Build(_ => null, _ => true);
        var merged = DesktopAppShortcuts.Merge(selected, PrivateAppCatalog.Definitions,
            [new("Browser", @"C:\Program Files\Chrome\chrome.exe", @"C:\Public\Chrome.lnk", true)],
            _ => true, _ => false, _ => true, _ => true);
        App chrome = merged.Single(a => a.Title == "Google Chrome");
        Assert.Equal(selected.Single(a => a.Title == "Google Chrome").Id, chrome.Id);
        Assert.Equal(@"C:\Program Files\Chrome\chrome.exe", chrome.ExePath);
    }

    [WindowsFact]
    public void ParsesBoundedShortcutArgumentsWithoutShellResolution()
    {
        const string args = "-game cstrike -steam -noforcemparms";
        byte[] link = Link(@"C:\Program Files\CS\hl.exe", flags: 0x22);
        byte[] field = Encoding.ASCII.GetBytes(args);
        byte[] complete = new byte[link.Length + 2 + field.Length];
        link.CopyTo(complete, 0);
        BinaryPrimitives.WriteUInt16LittleEndian(complete.AsSpan(link.Length, 2), (ushort)field.Length);
        field.CopyTo(complete, link.Length + 2);
        Assert.True(DesktopAppShortcuts.TryReadArguments(complete, out string? parsed));
        Assert.Equal(args, parsed);
        Assert.False(DesktopAppShortcuts.TryReadArguments(complete[..^1], out _));
    }

    [WindowsFact]
    public void AdministratorManagedGameShowsBlockedUntilTargetIsProtected()
    {
        var source = new[] { new DesktopAppShortcuts.Shortcut("CS 1.6", @"C:\Games\hl.exe", @"C:\Public\CS.lnk", true, "-game cstrike -steam -noforcemparms") };
        var blocked = Assert.Single(DesktopAppShortcuts.Merge([], [], source, _ => true, _ => false, p => p.EndsWith(".lnk", StringComparison.Ordinal), _ => true));
        Assert.False(blocked.Allowed);
        var allowed = Assert.Single(DesktopAppShortcuts.Merge([], [], source, _ => true, _ => false, _ => true, _ => true));
        Assert.True(allowed.Allowed);
        Assert.Equal("-game cstrike -steam -noforcemparms", allowed.LocalLaunchArgs);
        Assert.DoesNotContain("LocalLaunchArgs", System.Text.Json.JsonSerializer.Serialize(allowed), StringComparison.OrdinalIgnoreCase);
        var malicious = source[0] with { Arguments = "-game cstrike +exec arbitrary.cfg" };
        Assert.False(Assert.Single(DesktopAppShortcuts.Merge([], [], [malicious], _ => true, _ => false, _ => true, _ => true)).Allowed);
    }

    [WindowsFact]
    public void ManagedSteamGameShortcutUsesOnlyApprovedSteamLauncherAndNumericId()
    {
        const string steam = @"C:\Program Files\Steam\steam.exe";
        Assert.Equal("730", DesktopAppShortcuts.ReadSteamAppId(Encoding.ASCII.GetBytes("[InternetShortcut]\r\nURL=steam://rungameid/730\r\n")));
        Assert.Null(DesktopAppShortcuts.ReadSteamAppId(Encoding.ASCII.GetBytes("[InternetShortcut]\r\nURL=steam://rungameid/730?x=cmd\r\n")));
        var preset = PrivateAppCatalog.Build(d => d.ExeName == "steam.exe" ? steam : null, _ => true);
        var source = new[] { new DesktopAppShortcuts.Shortcut("Counter-Strike 2", "", @"C:\Public\CS2.url", true, SteamAppId: "730") };
        var list = DesktopAppShortcuts.Merge(preset, PrivateAppCatalog.Definitions, source, _ => true, _ => false, _ => true, _ => true);
        App cs = list.Single(a => a.Title == "Counter-Strike 2");
        Assert.True(cs.Allowed);
        Assert.Equal(steam, cs.ExePath);
        Assert.Equal("-applaunch 730", cs.LocalLaunchArgs);
        Assert.True(cs.IsLocalSteamGameShortcut);
        Assert.NotEqual(preset.Single(a => a.Title == "Steam").Id, cs.Id);
        var invalid = source[0] with { SteamAppId = "730 & cmd.exe" };
        Assert.False(Assert.Single(DesktopAppShortcuts.Merge([], [], [invalid], _ => true, _ => false, _ => true, _ => true)).Allowed);
        Assert.Empty(DesktopAppShortcuts.Merge([], [], [source[0] with { Managed = false }], _ => true, _ => false, _ => true, _ => true));
    }

    [WindowsFact]
    public void UnresolvedAdminLauncherShortcutUsesOnlyItsKnownProtectedLocalExecutable()
    {
        var local = PrivateAppCatalog.Build(d => d.ExeName == "EpicGamesLauncher.exe" ? @"C:\Program Files\Epic\EpicGamesLauncher.exe" : null,
            _ => true, PrivateAppCatalog.Definitions.Select(d => d.Id).ToHashSet());
        var source = new[] { new DesktopAppShortcuts.Shortcut("Epic Games Launcher", "", @"C:\Public\Epic.lnk", true) };
        var allowed = Assert.Single(DesktopAppShortcuts.Merge([], PrivateAppCatalog.Definitions, source, _ => true, _ => false, _ => true, _ => true, local));
        Assert.True(allowed.Allowed);
        Assert.Equal(local.Single(a => a.Title == "Epic Games Launcher").Id, allowed.Id);
        var blocked = Assert.Single(DesktopAppShortcuts.Merge([], PrivateAppCatalog.Definitions, source, _ => false, _ => false, _ => true, _ => true, local));
        Assert.False(blocked.Allowed);
    }

    [WindowsFact]
    public void BlockedShortcutCannotSuppressValidGoldSrcShortcutToSameExecutable()
    {
        var source = new[] {
            new DesktopAppShortcuts.Shortcut("Bad", @"C:\Games\hl.exe", @"C:\Public\Bad.lnk", true, "-game cstrike +exec x.cfg"),
            new DesktopAppShortcuts.Shortcut("CS 1.6", @"C:\Games\hl.exe", @"C:\Public\Good.lnk", true, "-game cstrike -steam"),
        };
        var cards = DesktopAppShortcuts.Merge([], [], source, _ => true, _ => false, _ => true, _ => true);
        Assert.Contains(cards, a => a.Title == "Bad" && !a.Allowed);
        Assert.Contains(cards, a => a.Title == "CS 1.6" && a.Allowed);
    }

    [WindowsFact]
    public void LocalSteamUriCannotAuthorizeUnselectedWritableLauncher()
    {
        var local = PrivateAppCatalog.Build(d => d.ExeName == "steam.exe" ? @"C:\Games\Steam\steam.exe" : null, _ => true);
        var source = new[] { new DesktopAppShortcuts.Shortcut("CS2", "", @"C:\Public\CS2.url", true, SteamAppId: "730") };
        var blocked = DesktopAppShortcuts.Merge([], PrivateAppCatalog.Definitions, source, _ => true, _ => false, p => p.EndsWith(".url", StringComparison.Ordinal), _ => true, local);
        Assert.False(Assert.Single(blocked).Allowed);
        var protectedLocal = DesktopAppShortcuts.Merge([], PrivateAppCatalog.Definitions, source, _ => true, _ => false, _ => true, _ => true, local);
        Assert.True(Assert.Single(protectedLocal).Allowed);
    }

    [WindowsFact]
    public void UnresolvableProtectedLinkStillHasBlockedCard()
    {
        var source = new[] { new DesktopAppShortcuts.Shortcut("Unknown launcher", "", @"C:\Public\Unknown.lnk", true) };
        App card = Assert.Single(DesktopAppShortcuts.Merge([], [], source, _ => true, _ => false, _ => true, _ => true));
        Assert.Equal("Unknown launcher", card.Title);
        Assert.False(card.Allowed);
        Assert.Empty(card.ExePath);
    }

    [WindowsFact]
    public void RejectsWindowsAndInterpreterTargets()
    {
        Assert.False(DesktopAppShortcuts.IsSafeExecutable(Path.Combine(Environment.SystemDirectory, "cmd.exe")));
        Assert.False(DesktopAppShortcuts.IsSafeExecutable(@"C:\Tools\python.exe"));
        Assert.False(DesktopAppShortcuts.IsSafeExecutable(@"C:\Tools\app.ps1"));
    }

    [WindowsFact]
    public void VolumeRootDefaultModifyDoesNotAuthorizeReplacingItsProtectedChild()
    {
        Assert.False(DesktopAppShortcuts.CanModifyProtectedPath(FileSystemRights.Modify, strict: false, driveRoot: true));
        Assert.True(DesktopAppShortcuts.CanModifyProtectedPath(FileSystemRights.Modify, strict: false, driveRoot: false));
        Assert.True(DesktopAppShortcuts.CanModifyProtectedPath(FileSystemRights.DeleteSubdirectoriesAndFiles, strict: false, driveRoot: true));
        Assert.True(DesktopAppShortcuts.CanModifyProtectedPath(FileSystemRights.ChangePermissions, strict: false, driveRoot: true));
    }
    [WindowsFact]
    public void ManagedBrowserArgumentsCanBeDiscardedButNeverElevationOrRemoteTarget()
    {
        const string edge = @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe";
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(edge, flags: 0x22)));
        Assert.Equal(edge, DesktopAppShortcuts.ReadTarget(Link(edge, flags: 0x22), discardArguments: true));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(edge, flags: 0x2022), discardArguments: true));
        Assert.Null(DesktopAppShortcuts.ReadTarget(Link(@"\\server\share\msedge.exe", flags: 0x22), discardArguments: true));
        Assert.False(DesktopAppShortcuts.IsSafeExecutable(@"C:\Tools\powershell.exe"));
        Assert.False(DesktopAppShortcuts.IsSafeExecutable(@"C:\Tools\app.ps1"));
    }

    [WindowsFact]
    public void NewManagedFolderOnlyGrantsStandardUsersReadExecute()
    {
        var security = ManagedDesktopAppsProvisioner.CreateSecurity();
        Assert.True(security.AreAccessRulesProtected);
        Assert.Equal("S-1-5-32-544", security.GetOwner(typeof(System.Security.Principal.SecurityIdentifier))?.Value);
        var rules = security.GetAccessRules(true, true, typeof(System.Security.Principal.SecurityIdentifier))
            .Cast<FileSystemAccessRule>().ToArray();
        Assert.Equal(4, rules.Length);
        Assert.All(rules, rule => Assert.Equal(AccessControlType.Allow, rule.AccessControlType));
        var users = Assert.Single(rules, rule => rule.IdentityReference.Value == "S-1-5-32-545");
        Assert.False(DesktopAppShortcuts.CanModifyProtectedPath(users.FileSystemRights, strict: true, driveRoot: false));
        Assert.True(users.FileSystemRights.HasFlag(FileSystemRights.ReadAndExecute));
        Assert.All(rules.Where(rule => rule.IdentityReference.Value is "S-1-5-18" or "S-1-5-32-544"),
            rule => Assert.True(rule.FileSystemRights.HasFlag(FileSystemRights.FullControl)));
    }

    [WindowsFact]
    public void OwnerRightsAceAllowsOnlyReadOnlyInheritedShortcutOwnership()
    {
        var safe = new FileSecurity();
        safe.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;ID;FRFX;;;OW)(A;;FA;;;SY)(A;;FA;;;BA)");
        Assert.True(DesktopAppShortcuts.HasRestrictedOwnerAccess(safe));
        var noRestriction = new FileSecurity();
        noRestriction.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;;FRFX;;;BU)(A;;FA;;;SY)(A;;FA;;;BA)");
        Assert.False(DesktopAppShortcuts.HasRestrictedOwnerAccess(noRestriction));
        var writable = new FileSecurity();
        writable.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;ID;FA;;;OW)(A;;FA;;;SY)(A;;FA;;;BA)");
        Assert.False(DesktopAppShortcuts.HasRestrictedOwnerAccess(writable));
        var dir = ManagedDesktopAppsProvisioner.CreateSecurity();
        Assert.Contains(dir.GetAccessRules(true, true, typeof(System.Security.Principal.SecurityIdentifier)).Cast<FileSystemAccessRule>(),
            ace => ace.IdentityReference.Value == "S-1-3-4" && ace.InheritanceFlags.HasFlag(InheritanceFlags.ObjectInherit) &&
                !DesktopAppShortcuts.CanModifyProtectedPath(ace.FileSystemRights, strict: true, driveRoot: false));
    }

    [WindowsFact]
    public void CopiedUntrustedShortcutIsVisibleButNeverLaunchable()
    {
        // The folder may be protected while an Explorer-moved file still carries its original writable owner ACL.
        var entry = new DesktopAppShortcuts.Shortcut("ChatGPT", string.Empty, @"C:\Public\ChatGPT.lnk", true, VisibilityOnly: true);
        App card = Assert.Single(DesktopAppShortcuts.Merge([], [], [entry], _ => true, _ => false, _ => false, _ => true));
        Assert.Equal("ChatGPT", card.Title);
        Assert.False(card.Allowed);
        Assert.Empty(card.ExePath);
    }

    [WindowsFact]
    public void OwnerRestrictedSourceIsVisibleButCannotGrantNewPermission()
    {
        const string target = @"C:\Program Files\Vendor\Game.exe";
        var entry = new DesktopAppShortcuts.Shortcut("Downloaded game", target, @"C:\Public\Game.lnk", true, OwnerRestricted: true);
        bool Protected(string path) => path.Equals(target, StringComparison.OrdinalIgnoreCase);
        var blocked = Assert.Single(DesktopAppShortcuts.Merge([], [], [entry], _ => true, _ => false, Protected, _ => true));
        Assert.False(blocked.Allowed);
        var permitted = Assert.Single(DesktopAppShortcuts.Merge([], [], [entry], _ => true, _ => true, Protected, _ => true));
        Assert.True(permitted.Allowed);
        var argsEntry = entry with { Arguments = "untrusted argument" };
        Assert.False(Assert.Single(DesktopAppShortcuts.Merge([], [], [argsEntry], _ => true, _ => true, Protected, _ => true)).Allowed);
    }

    [WindowsFact]
    public void ApprovedProfileAppCanLaunchWithoutProtectedExeButOnlyWithNoArguments()
    {
        const string target = @"C:\Users\player\AppData\Local\FACEIT\FACEIT-launcher.exe";
        var shortcut = new DesktopAppShortcuts.Shortcut("FACEIT", target, @"C:\Public\FACEIT.lnk", true, OwnerRestricted: true);
        var before = Assert.Single(DesktopAppShortcuts.Merge([], [], [shortcut], _ => true, _ => false, _ => false, _ => true));
        Assert.False(before.Allowed);
        var after = Assert.Single(DesktopAppShortcuts.Merge([], [], [shortcut], _ => true, _ => false, _ => false, _ => true, approvedProfileApp: p => p == target));
        Assert.True(after.Allowed);
        Assert.True(after.IsLocalProfileApproval);
        var denied = Assert.Single(DesktopAppShortcuts.Merge([], [], [shortcut], _ => false, _ => false, _ => false, _ => true, approvedProfileApp: _ => true));
        Assert.False(denied.Allowed);
        var args = Assert.Single(DesktopAppShortcuts.Merge([], [], [shortcut with { Arguments = "--unsafe" }], _ => true, _ => false, _ => false, _ => true, approvedProfileApp: _ => true));
        Assert.False(args.Allowed);
        var unsafeTarget = Assert.Single(DesktopAppShortcuts.Merge([], [], [shortcut], _ => true, _ => false, _ => false, _ => false, approvedProfileApp: _ => true));
        Assert.False(unsafeTarget.Allowed);
    }
    private static byte[] Link(string target, uint flags = 2, uint infoFlags = 1, bool unicode = false)
    {
        int header = unicode ? 36 : 28;
        byte[] path = unicode ? Encoding.Unicode.GetBytes(target + "\0") : Encoding.ASCII.GetBytes(target + "\0");
        byte[] data = new byte[76 + header + path.Length + (unicode ? 2 : 1)];
        U32(data, 0, 76);
        new Guid("00021401-0000-0000-C000-000000000046").TryWriteBytes(data.AsSpan(4, 16));
        U32(data, 20, flags);
        U32(data, 76, (uint)(data.Length - 76));
        U32(data, 80, (uint)header);
        U32(data, 84, infoFlags);
        if (unicode)
        {
            U32(data, 104, (uint)header);
            U32(data, 108, (uint)(header + path.Length));
        }
        else
        {
            U32(data, 92, (uint)header);
            U32(data, 100, (uint)(header + path.Length));
        }
        path.CopyTo(data, 76 + header);
        return data;
    }

    private static void U32(byte[] data, int offset, uint value) =>
        BinaryPrimitives.WriteUInt32LittleEndian(data.AsSpan(offset), value);
}
