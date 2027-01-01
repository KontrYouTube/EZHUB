using ClubShell.Agent.Games;

namespace ClubShell.Agent.Tests;

public sealed class PrivateAppCatalogTests
{
    [Fact]
    public void FourStableCardsRemainVisibleWhenNotInstalled()
    {
        var apps = PrivateAppCatalog.Build(_ => null, _ => true);
        Assert.Equal(new[] { "Steam", "Riot Client", "Roblox", "Google Chrome" }, apps.Select(a => a.Title));
        Assert.Equal(4, apps.Select(a => a.Id).Distinct().Count());
        Assert.All(apps, a => { Assert.Empty(a.ExePath); Assert.True(a.Allowed); });
    }

    [Fact]
    public void InstalledAppsRespectPolicyWithoutHidingCards()
    {
        var apps = PrivateAppCatalog.Build(d => $@"C:\Games\{d.ExeName}", _ => false);
        Assert.All(apps, a => { Assert.NotEmpty(a.ExePath); Assert.False(a.Allowed); });
    }

    [Fact]
    public void SelectionAllowsOnlyKnownPresetIdsAndCanRemoveAllCards()
    {
        var epic = PrivateAppCatalog.Definitions.Single(d => d.Title == "Epic Games Launcher");
        var chosen = PrivateAppCatalog.Build(d => Path.Combine("fixture", d.ExeName), _ => true,
            new HashSet<Guid> { epic.Id, Guid.NewGuid() });
        Assert.Single(chosen);
        Assert.Equal(epic.Id, chosen[0].Id);
        Assert.Equal(epic.ExeName, Path.GetFileName(chosen[0].ExePath));
        Assert.Empty(PrivateAppCatalog.Build(_ => null, _ => true, new HashSet<Guid>()));
    }

    [Fact]
    public void ExpandedPresetsRequireLocalTrustInAdditionToServerSelection()
    {
        string[] titles = ["Discord", "FACEIT", "FACEIT Anti-Cheat", "TLauncher", "CS 1.6 GoldClient"];
        var definitions = PrivateAppCatalog.Definitions.Where(d => titles.Contains(d.Title)).ToArray();
        Assert.Equal(5, definitions.Length);
        Assert.Equal(13, PrivateAppCatalog.Definitions.Select(d => d.Id).Distinct().Count());
        var selected = definitions.Select(d => d.Id).ToHashSet();
        var blocked = PrivateAppCatalog.Build(d => $"fixture/{d.ExeName}", _ => true, selected, _ => true, _ => false, _ => false);
        Assert.All(blocked, a =>
        {
            Assert.False(a.Allowed);
            Assert.Equal(a.Title == "CS 1.6 GoldClient" ? "protectedInstallRequired" : "localApprovalRequired", a.BlockReason);
        });
        var profile = PrivateAppCatalog.Build(d => $"fixture/{d.ExeName}", _ => true, selected, _ => true, _ => false, _ => true);
        Assert.All(profile.Where(a => a.Title != "CS 1.6 GoldClient"), a => { Assert.True(a.Allowed); Assert.True(a.IsLocalProfileApproval); });
        var cs = profile.Single(a => a.Title == "CS 1.6 GoldClient");
        Assert.False(cs.Allowed); // even explicit profile approval cannot authorize the fixed game arguments
        Assert.Equal("protectedInstallRequired", cs.BlockReason);
        Assert.False(cs.IsLocalProfileApproval);
        var trusted = PrivateAppCatalog.Build(d => $"fixture/{d.ExeName}", _ => true, selected, _ => true, _ => true, _ => false);
        Assert.All(trusted, a => { Assert.True(a.Allowed); Assert.False(a.IsLocalProfileApproval); Assert.Null(a.BlockReason); });
        var denied = PrivateAppCatalog.Build(d => $"fixture/{d.ExeName}", _ => false, selected, _ => true, _ => true, _ => true);
        Assert.All(denied, a => { Assert.False(a.Allowed); Assert.Equal("clubPolicy", a.BlockReason); });
        var unsafeApps = PrivateAppCatalog.Build(d => $"fixture/{d.ExeName}", _ => true, selected, _ => false, _ => true, _ => true);
        Assert.All(unsafeApps, a => { Assert.False(a.Allowed); Assert.Equal("unsafeInstall", a.BlockReason); });
        Assert.True(definitions.Single(d => d.Title == "FACEIT").MatchesExecutable("FACEIT-launcher.exe"));
    }

    [Fact]
    public void EpicFindsTheStandardWin64AndWin32PathsWithoutRegistryEntries()
    {
        string fixture = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        string pf = Path.Combine(fixture, "Program Files"), pf86 = Path.Combine(fixture, "Program Files (x86)");
        string x64 = Path.Combine(pf, "Epic Games", "Launcher", "Portal", "Binaries", "Win64", "EpicGamesLauncher.exe");
        string x86 = Path.Combine(pf86, "Epic Games", "Launcher", "Portal", "Binaries", "Win32", "EpicGamesLauncher.exe");
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(x64)!);
            Directory.CreateDirectory(Path.GetDirectoryName(x86)!);
            File.WriteAllText(x64, "fixture");
            File.WriteAllText(x86, "fixture");
            Assert.Equal(x64, PrivateAppCatalog.FindExecutable("EpicGamesLauncher.exe", PrivateAppCatalog.EpicStandardPaths(pf, pf86)));
            Assert.Equal(x86, PrivateAppCatalog.FindExecutable("EpicGamesLauncher.exe", PrivateAppCatalog.EpicStandardPaths("", pf86)));
            Assert.Empty(PrivateAppCatalog.EpicStandardPaths("", "relative"));
        }
        finally { Directory.Delete(fixture, recursive: true); }
    }

    [Fact]
    public void GoldClientPrefersTheExactProtectedEzhubInstallOverTheWritableLegacyCopy()
    {
        string fixture = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        string pf = Path.Combine(fixture, "Program Files");
        string underProgramFiles = Path.Combine(pf, "EZHUB Games", "CS 1.6 GoldClient", "hl.exe");
        string managed = Path.Combine(fixture, "EZHUB-Games", "CS 1.6 GoldClient", "hl.exe");
        string appended = Path.Combine(fixture, "EZHUB-Games", "CS 1.6 GoldClient", "CS 1.6 GoldClient", "hl.exe");
        string legacy = Path.Combine(fixture, "Games", "CS 1.6 GoldClient", "hl.exe");
        string unknown = Path.Combine(fixture, "OtherGames", "CS 1.6 GoldClient", "hl.exe");
        try
        {
            foreach (string path in new[] { underProgramFiles, managed, appended, legacy, unknown })
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, "fixture");
            }
            Assert.Equal(underProgramFiles, PrivateAppCatalog.ResolveGoldClientExecutable(pf, "", fixture, _ => true, _ => true));
            Assert.Equal(managed, PrivateAppCatalog.ResolveGoldClientExecutable(pf, "", fixture, _ => true, path => path == managed));
            Assert.Equal(appended, PrivateAppCatalog.ResolveGoldClientExecutable(pf, "", fixture, _ => true, path => path == appended));
            Assert.Equal(legacy, PrivateAppCatalog.ResolveGoldClientExecutable(pf, "", fixture, _ => true, path => path == legacy));
            Assert.Equal(legacy, PrivateAppCatalog.ResolveGoldClientExecutable(pf, "", fixture, path => path == legacy, _ => true));
            // Unknown roots are not scanned, even if declared protected, and an unsafe known path
            // survives only as a diagnostic, never a way to launch with fixed arguments.
            string? untrusted = PrivateAppCatalog.ResolveGoldClientExecutable(pf, "", fixture, _ => true, path => path == unknown);
            Assert.Equal(underProgramFiles, untrusted);
            var definition = PrivateAppCatalog.Definitions.Single(d => d.Title == "CS 1.6 GoldClient");
            var app = Assert.Single(PrivateAppCatalog.Build(_ => untrusted, _ => true, new HashSet<Guid> { definition.Id },
                _ => true, _ => false, _ => true));
            Assert.False(app.Allowed);
            Assert.Equal("protectedInstallRequired", app.BlockReason);
            Assert.False(app.IsLocalProfileApproval);
        }
        finally { Directory.Delete(fixture, recursive: true); }
    }

    [Fact]
    public void FaceitUsesOnlyBoundedLocalVersionDirectoriesAndStillNeedsApproval()
    {
        string fixture = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        string root = Path.Combine(fixture, "FACEIT");
        string old = Path.Combine(root, "app-2.9.5"), current = Path.Combine(root, "app-2.11.5");
        string rejected = Path.Combine(root, "app-6.1.0");
        string invalid = Path.Combine(root, "app-99.0.1-malformed");
        string nested = Path.Combine(root, "extra", "app-9.1.0");
        string file = Path.Combine(root, "app-4.1.0");
        try
        {
            foreach (string dir in new[] { old, current, rejected, invalid, nested }) Directory.CreateDirectory(dir);
            File.WriteAllText(file, "not a directory");
            foreach (string dir in new[] { old, current, rejected, invalid, nested })
                File.WriteAllText(Path.Combine(dir, "FACEIT.exe"), "fixture");
            bool SafeDirectory(string path) => path != rejected && Directory.Exists(path);
            string[] dirs = PrivateAppCatalog.FaceitVersionDirectories(fixture, SafeDirectory);
            Assert.Equal(new[] { current, old }, dirs);
            Assert.Empty(PrivateAppCatalog.FaceitVersionDirectories("relative", SafeDirectory));
            Assert.Empty(PrivateAppCatalog.FaceitVersionDirectories(fixture, path => path != root && SafeDirectory(path)));

            string executable = Path.Combine(current, "FACEIT.exe");
            string? found = PrivateAppCatalog.FindExecutable("FACEIT.exe", dirs.Select(dir => Path.Combine(dir, "FACEIT.exe")));
            Assert.Equal(executable, found);
            var faceit = PrivateAppCatalog.Definitions.Single(d => d.Title == "FACEIT");
            var selected = new HashSet<Guid> { faceit.Id };
            var blocked = Assert.Single(PrivateAppCatalog.Build(_ => found, _ => true, selected, _ => true, _ => false, _ => false));
            Assert.False(blocked.Allowed);
            Assert.Equal("localApprovalRequired", blocked.BlockReason);
            var approved = Assert.Single(PrivateAppCatalog.Build(_ => found, _ => true, selected, _ => true, _ => false, path => path == executable));
            Assert.True(approved.Allowed);
            Assert.True(approved.IsLocalProfileApproval);

            // Even non-versioned entries count towards the limit.
            for (int i = 0; i < 65; i++) File.WriteAllText(Path.Combine(root, $"other{i}"), "fixture");
            Assert.Empty(PrivateAppCatalog.FaceitVersionDirectories(fixture, SafeDirectory));
        }
        finally { Directory.Delete(fixture, recursive: true); }
    }

    [WindowsFact]
    public void DiscoveryOnlyAcceptsExistingLocalExecutableWithExpectedName()
    {
        string dir = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            string fake = Path.Combine(dir, "other.exe");
            string expected = Path.Combine(dir, "chrome.exe");
            File.WriteAllText(fake, "fixture");
            File.WriteAllText(expected, "fixture");
            Assert.Equal(expected, PrivateAppCatalog.FindExecutable("chrome.exe", new[] { fake, @"relative\chrome.exe", @"\\server\share\chrome.exe", expected }));
            Assert.Null(PrivateAppCatalog.FindExecutable("chrome.exe", new[] { fake, Path.Combine(dir, "missing", "chrome.exe") }));
        }
        finally { Directory.Delete(dir, recursive: true); }
    }
}
