using System.Runtime.Versioning;
using ClubShell.Agent.Games.Accounts;
using ClubShell.Contracts.Games;
using Microsoft.Win32;

namespace ClubShell.Agent.Games;

/// <summary>Known local applications of the private-club build. IDs and names are stable across PCs and upgrades;
/// every executable is resolved on the Agent, not supplied by a web view or the remote catalogue.</summary>
[SupportedOSPlatform("windows")]
public sealed class PrivateAppCatalog(GameDetector detector, IKioskProfilePaths profile, Func<string>? secureDir = null, Func<IReadOnlyList<DesktopAppShortcuts.Shortcut>>? guestShortcuts = null)
{
    public sealed record Definition(Guid Id, string Title, string ExeName, string Category, string? Args = null,
        bool RequireTrustedInstallation = false, string? AlternateExeName = null)
    {
        public bool MatchesExecutable(string? name) => ExeName.Equals(name, StringComparison.OrdinalIgnoreCase) ||
            (AlternateExeName is not null && AlternateExeName.Equals(name, StringComparison.OrdinalIgnoreCase));
    }

    private const int MaxFaceitProfileEntries = 64;

    public static IReadOnlyList<Definition> Definitions { get; } = Array.AsReadOnly(new[]
    {
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000001"), "Steam", "steam.exe", AppCategories.Tool),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000002"), "Riot Client", "RiotClientServices.exe", AppCategories.Tool),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000003"), "Roblox", "RobloxPlayerBeta.exe", AppCategories.Tool, "--app"),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000004"), "Google Chrome", "chrome.exe", AppCategories.Browser),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000005"), "Epic Games Launcher", "EpicGamesLauncher.exe", AppCategories.Tool),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000006"), "Battle.net", "Battle.net.exe", AppCategories.Tool),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000007"), "EA app", "EADesktop.exe", AppCategories.Tool),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000008"), "Ubisoft Connect", "UbisoftConnect.exe", AppCategories.Tool),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000009"), "Discord", "Discord.exe", AppCategories.Voice, RequireTrustedInstallation: true),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000010"), "FACEIT", "FACEIT.exe", AppCategories.Tool, RequireTrustedInstallation: true, AlternateExeName: "FACEIT-launcher.exe"),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000011"), "FACEIT Anti-Cheat", "FACEITClient.exe", AppCategories.Tool, RequireTrustedInstallation: true),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000012"), "TLauncher", "TLauncher.exe", AppCategories.Tool, RequireTrustedInstallation: true),
        new Definition(Guid.Parse("f5110100-7e6f-4b69-9010-000000000013"), "CS 1.6 GoldClient", "hl.exe", AppCategories.Tool, "-game cstrike -steam -noforcemparms", RequireTrustedInstallation: true),
    });

    public IReadOnlyList<App> List(Func<string, bool> allowed, IReadOnlySet<Guid>? selected = null,
        Func<string, bool>? explicitlyAllowed = null, IReadOnlySet<Guid>? explicitlyDisabled = null)
    {
        IReadOnlyList<App> local = Build(Resolve, allowed, Definitions.Select(d => d.Id).ToHashSet(),
            DesktopAppShortcuts.IsSafeExecutable, DesktopAppShortcuts.IsAdminProtected, IsProfileAppApproved);
        IReadOnlyList<App> presets = selected is null ? local.Take(4).ToArray()
            : local.Where(a => selected.Contains(a.Id)).ToArray();
        return DesktopAppShortcuts.Merge(presets, Definitions,
            DesktopAppShortcuts.DiscoverManaged(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), ManagedDesktopAppsProvisioner.ProtectedDirectory)
                .Concat(guestShortcuts?.Invoke() ?? []).Take(128),
            allowed, explicitlyAllowed ?? (_ => false), DesktopAppShortcuts.IsAdminProtected, DesktopAppShortcuts.IsSafeExecutable, local, IsProfileAppApproved, explicitlyDisabled);
    }

    public FileStream? OpenProfileApproval(string path) => secureDir is null ? null : ProfileAppApprovals.OpenApproved(secureDir(), profile.UserProfile, path);

    private bool IsProfileAppApproved(string path)
    {
        using FileStream? file = OpenProfileApproval(path);
        return file is not null;
    }

    /// <summary>Missing apps remain visible, with an empty executable path. A policy rejection is independent of install state.</summary>
    public static IReadOnlyList<App> Build(Func<Definition, string?> resolve, Func<string, bool> allowed,
        IReadOnlySet<Guid>? selected = null, Func<string, bool>? safeExecutable = null,
        Func<string, bool>? protectedTarget = null, Func<string, bool>? approvedProfileApp = null) =>
        (selected is null ? Definitions.Take(4) : Definitions.Where(d => selected.Contains(d.Id))).Select(d =>
        {
            string path = resolve(d) ?? string.Empty;
            var app = new App(d.Id, d.Title, path, string.Empty, d.Category, path.Length == 0 || allowed(path));
            if (!app.Allowed) return app with { BlockReason = "clubPolicy" };
            if (!d.RequireTrustedInstallation || path.Length == 0) return app;
            // A server-selected preset is not executable trust. New entries must also have a protected
            // executable directory or the existing explicit administrator-approved profile hash.
            if (safeExecutable?.Invoke(path) != true) return app with { Allowed = false, BlockReason = "unsafeInstall" };
            if (protectedTarget?.Invoke(path) == true) return app;
            if (d.Args is not null) return app with { Allowed = false, BlockReason = "protectedInstallRequired" };
            if (approvedProfileApp?.Invoke(path) == true) return app with { IsLocalProfileApproval = true };
            return app with { Allowed = false, BlockReason = "localApprovalRequired" };
        }).ToArray();

    private string? Resolve(Definition d)
    {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);

        if (d.ExeName == "hl.exe")
        {
            string systemDrive = Path.GetPathRoot(Environment.SystemDirectory) ?? Path.GetPathRoot(pf) ?? @"C:\";
            return ResolveGoldClientExecutable(pf, pf86, systemDrive,
                DesktopAppShortcuts.IsSafeExecutable, DesktopAppShortcuts.IsAdminProtected);
        }
        string local = profile.LocalAppData;
        string[] faceitVersions = d.ExeName == "FACEIT.exe"
            ? FaceitVersionDirectories(local, static path => DesktopAppShortcuts.IsSafeLocalPath(path, directory: true))
            : [];
        IEnumerable<string?> candidates = d.ExeName switch
        {
            "steam.exe" => new[] { detector.ResolveLauncherExe(LauncherType.Steam), AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) },
            "RiotClientServices.exe" => new[] { detector.ResolveLauncherExe(LauncherType.Riot), AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) },
            "EpicGamesLauncher.exe" => new[] { detector.ResolveLauncherExe(LauncherType.Epic), AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) }
                .Concat(EpicStandardPaths(pf, pf86).Where(path => DesktopAppShortcuts.IsSafeExecutable(path) && DesktopAppShortcuts.IsAdminProtected(path))),
            "Battle.net.exe" => new[] { detector.ResolveLauncherExe(LauncherType.BattleNet), AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) },
            "EADesktop.exe" => new[] { detector.ResolveLauncherExe(LauncherType.Ea), AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) },
            "UbisoftConnect.exe" => new[] { detector.ResolveLauncherExe(LauncherType.Ubisoft), AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) },
            "chrome.exe" => new[] { AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32),
                Path.Combine(pf, "Google", "Chrome", "Application", d.ExeName), Path.Combine(pf86, "Google", "Chrome", "Application", d.ExeName),
                Path.Combine(local, "Google", "Chrome", "Application", d.ExeName) },
            "RobloxPlayerBeta.exe" => new[] { AppPath(d.ExeName, RegistryView.Registry64), AppPath(d.ExeName, RegistryView.Registry32) }
                .Concat(RobloxVersions(local)).Concat(RobloxVersions(pf)).Concat(RobloxVersions(pf86)),
            "Discord.exe" => new[] { Path.Combine(pf, "Discord", d.ExeName), Path.Combine(pf86, "Discord", d.ExeName) }.Concat(DiscordVersions(local)),
            "FACEIT.exe" => new[] { Path.Combine(pf, "FACEIT", d.ExeName), Path.Combine(pf86, "FACEIT", d.ExeName), Path.Combine(local, "FACEIT", d.ExeName) }
                .Concat(faceitVersions.Select(dir => Path.Combine(dir, d.ExeName)).Where(DesktopAppShortcuts.IsSafeExecutable)),
            "FACEITClient.exe" => new[] { Path.Combine(pf, "FACEIT AC", d.ExeName), Path.Combine(pf86, "FACEIT AC", d.ExeName) },
            "TLauncher.exe" => new[] { Path.Combine(pf, "EZHUB-TLauncher", d.ExeName), Path.Combine(pf86, "EZHUB-TLauncher", d.ExeName), Path.Combine(profile.UserProfile, "AppData", "Roaming", ".minecraft", d.ExeName) },
            _ => Array.Empty<string?>(),
        };
        string? found = FindExecutable(d.ExeName, candidates);
        if (found is null && d.AlternateExeName is { } alternate)
            found = FindExecutable(alternate, new[] { Path.Combine(pf, "FACEIT", alternate), Path.Combine(pf86, "FACEIT", alternate), Path.Combine(local, "FACEIT", alternate) }
                .Concat(faceitVersions.Select(dir => Path.Combine(dir, alternate)).Where(DesktopAppShortcuts.IsSafeExecutable)));
        return found;
    }

    internal static string? ResolveGoldClientExecutable(
        string programFiles, string programFilesX86, string systemDrive,
        Func<string, bool> safeExecutable, Func<string, bool> protectedExecutable)
    {
        const string folder = "CS 1.6 GoldClient";
        const string executable = "hl.exe";
        var candidates = new List<string>(7);
        foreach (string root in new[] { programFiles, programFilesX86 }
            .Where(Path.IsPathFullyQualified).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            candidates.Add(Path.Combine(root, "EZHUB Games", folder, executable));
            candidates.Add(Path.Combine(root, folder, executable));
        }
        if (Path.IsPathFullyQualified(systemDrive))
        {
            candidates.Add(Path.Combine(systemDrive, "EZHUB-Games", folder, executable));
            // Some installer versions append the product directory even when the user includes it.
            candidates.Add(Path.Combine(systemDrive, "EZHUB-Games", folder, folder, executable));
            candidates.Add(Path.Combine(systemDrive, "Games", folder, executable));
        }
        // A protected installation takes priority. Keep an untrusted candidate only for the blocked UI diagnostic;
        // Build and the launch gate still reject it. A profile hash cannot authorize fixed GoldSrc arguments.
        string[] local = candidates.Where(safeExecutable).ToArray();
        return FindExecutable(executable, local.Where(protectedExecutable)) ?? FindExecutable(executable, local);
    }

    internal static IEnumerable<string> EpicStandardPaths(string programFiles, string programFilesX86)
    {
        foreach (string root in new[] { programFiles, programFilesX86 }
            .Where(Path.IsPathFullyQualified).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            yield return Path.Combine(root, "Epic Games", "Launcher", "Portal", "Binaries", "Win64", "EpicGamesLauncher.exe");
            yield return Path.Combine(root, "Epic Games", "Launcher", "Portal", "Binaries", "Win32", "EpicGamesLauncher.exe");
        }
    }

    internal static string[] FaceitVersionDirectories(string localAppData, Func<string, bool> safeDirectory)
    {
        if (!Path.IsPathFullyQualified(localAppData)) return [];
        string root = Path.Combine(localAppData, "FACEIT");
        try
        {
            if (!safeDirectory(root)) return [];
            // Count every immediate entry (including nonmatching names), so the guest cannot cause an unbounded scan.
            string[] entries = Directory.EnumerateFileSystemEntries(root).Take(MaxFaceitProfileEntries + 1).ToArray();
            if (entries.Length > MaxFaceitProfileEntries) return [];
            var versions = new List<(string Path, Version Version)>();
            foreach (string entry in entries)
            {
                string name = Path.GetFileName(entry);
                if (!name.StartsWith("app-", StringComparison.OrdinalIgnoreCase)) continue;
                string suffix = name[4..];
                if (suffix.Length > 43 || !suffix.All(c => char.IsAsciiDigit(c) || c == '.') ||
                    !Version.TryParse(suffix, out Version? version) || !safeDirectory(entry)) continue;
                versions.Add((entry, version));
            }
            return versions.OrderByDescending(x => x.Version).ThenBy(x => x.Path, StringComparer.OrdinalIgnoreCase)
                .Select(x => x.Path).ToArray();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return []; }
    }

    private static string[] DiscordVersions(string root)
    {
        if (string.IsNullOrWhiteSpace(root)) return [];
        try
        {
            string folder = Path.Combine(root, "Discord");
            return Directory.Exists(folder) ? Directory.GetDirectories(folder, "app-*", SearchOption.TopDirectoryOnly)
                .OrderByDescending(Directory.GetLastWriteTimeUtc).ThenBy(x => x, StringComparer.OrdinalIgnoreCase)
                .Select(x => Path.Combine(x, "Discord.exe")).ToArray() : [];
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return []; }
    }

    /// <summary>Only local, absolute paths to an existing exact executable name. No shell commands, UNC shares or relative paths.</summary>
    public static string? FindExecutable(string name, IEnumerable<string?> candidates)
    {
        foreach (string? path in candidates)
        {
            if (string.IsNullOrWhiteSpace(path) || path.StartsWith(@"\\", StringComparison.Ordinal) || !Path.IsPathFullyQualified(path)) continue;
            try
            {
                string full = Path.GetFullPath(path);
                if (string.Equals(Path.GetFileName(full), name, StringComparison.OrdinalIgnoreCase) && File.Exists(full)) return full;
            }
            catch (Exception e) when (e is ArgumentException or IOException or UnauthorizedAccessException or NotSupportedException) { }
        }
        return null;
    }

    private static string? AppPath(string name, RegistryView view)
    {
        try
        {
            using var hive = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view);
            using var key = hive.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + name);
            return (key?.GetValue(null) as string)?.Trim('"');
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Security.SecurityException) { return null; }
    }

    private static IEnumerable<string> RobloxVersions(string root)
    {
        if (string.IsNullOrWhiteSpace(root)) return Array.Empty<string>();
        try
        {
            string versions = Path.Combine(root, "Roblox", "Versions");
            return Directory.Exists(versions)
                ? Directory.GetDirectories(versions, "version-*", SearchOption.TopDirectoryOnly)
                    .OrderByDescending(Directory.GetLastWriteTimeUtc)
                    .ThenBy(p => p, StringComparer.OrdinalIgnoreCase)
                    .Select(p => Path.Combine(p, "RobloxPlayerBeta.exe")).ToArray()
                : Array.Empty<string>();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return Array.Empty<string>(); }
    }
}
