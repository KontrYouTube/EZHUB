using System.Buffers.Binary;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using ClubShell.Contracts.Games;

namespace ClubShell.Agent.Games;

/// <summary>Discovers only direct .lnk files inside the two explicitly designated Desktop subfolders.
/// Never invokes the shortcut, resolves its Shell namespace, loads its icon, or follows a remote target.
/// A guest-owned shortcut must point at a selected known launcher or an expressly approved executable.
/// A protected Common Desktop shortcut can additionally name a protected locally installed application.</summary>
[SupportedOSPlatform("windows")]
public static class DesktopAppShortcuts
{
    public sealed record Shortcut(string Title, string Target, string Source, bool Managed, string? Arguments = null, string? SteamAppId = null, bool VisibilityOnly = false, bool OwnerRestricted = false);
    private static readonly string[] Folders = ["Приложения", "Applications"];
    private const int MaxShortcuts = 128;
    private const int MaxLinkBytes = 64 * 1024;
    private static readonly Guid LinkClassId = new("00021401-0000-0000-C000-000000000046");
    private static readonly HashSet<string> TrustedOwners = new(StringComparer.Ordinal)
    {
        "S-1-5-18", "S-1-5-32-544", "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464",
    };
    private static readonly HashSet<string> UnsafeExecutables = new(StringComparer.OrdinalIgnoreCase)
    {
        "cmd.exe", "powershell.exe", "powershell_ise.exe", "pwsh.exe", "wscript.exe", "cscript.exe",
        "mshta.exe", "rundll32.exe", "regsvr32.exe", "regedit.exe", "msiexec.exe", "explorer.exe",
        "taskmgr.exe", "mmc.exe", "control.exe", "runas.exe", "wt.exe", "WindowsTerminal.exe",
        "clubshellagent.exe", "clubshell-shell.exe", "clubshell.exe", "msbuild.exe", "dotnet.exe",
        "python.exe", "pythonw.exe", "node.exe", "bash.exe", "wsl.exe", "ssh.exe",
        // Other browsers do not participate in the existing managed Chrome/Edge download policy.
        "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "browser.exe", "waterfox.exe", "tor.exe",
        "reg.exe", "schtasks.exe", "sc.exe", "net.exe", "netsh.exe", "diskpart.exe", "certutil.exe", "curl.exe", "wget.exe",
    };

    public static IReadOnlyList<Shortcut> Discover(string guestProfile, string commonDesktop, string? managedDirectory = null)
    {
        var roots = new[] { (Path.Combine(guestProfile, "Desktop"), false), (commonDesktop, true) };
        return DiscoverDirectories(roots, managedDirectory);
    }

    // Production calls the two scans separately. Managed folders are read by the Agent;
    // the guest's resolved known Desktop is read only while impersonating that same guest.
    public static IReadOnlyList<Shortcut> DiscoverManaged(string commonDesktop, string? managedDirectory = null) =>
        DiscoverDirectories([(commonDesktop, true)], managedDirectory);

    public static IReadOnlyList<Shortcut> DiscoverGuestDesktop(string desktop) =>
        DiscoverDirectories([(desktop, false)], null);

    private static IReadOnlyList<Shortcut> DiscoverDirectories(IEnumerable<(string Root, bool Managed)> roots, string? managedDirectory)
    {
        var result = new List<Shortcut>();
        int examined = 0;
        var directories = roots.Where(r => !string.IsNullOrWhiteSpace(r.Root))
            .SelectMany(r => Folders.Select(folder => (Path.Combine(r.Root, folder), r.Managed)))
            .ToList();
        if (!string.IsNullOrWhiteSpace(managedDirectory)) directories.Add((managedDirectory, true));
        foreach ((string dir, bool managed) in directories.OrderByDescending(d => d.Item2))
        {
            try
            {
                if (!IsSafeLocalPath(dir, directory: true)) continue;
                bool trustedDirectory = managed && IsAdminProtectedDirectory(dir);
                foreach (string source in Directory.EnumerateFiles(dir, "*", SearchOption.TopDirectoryOnly))
                {
                    string extension = Path.GetExtension(source);
                    bool isUrl = extension.Equals(".url", StringComparison.OrdinalIgnoreCase);
                    if (!isUrl && !extension.Equals(".lnk", StringComparison.OrdinalIgnoreCase)) continue;
                    if (examined++ >= MaxShortcuts) return result;
                    if (!IsSafeLocalPath(source, directory: false)) continue;
                    string title = Path.GetFileNameWithoutExtension(source).Trim();
                    if (title.Length is 0 or > 120 || title.Any(char.IsControl)) continue;
                    bool trustedManaged = managed && IsAdminProtected(source);
                    bool ownerRestricted = trustedDirectory && !trustedManaged && IsAdminProtectedPath(source, directory: false, acceptOwnerRestrictedShortcut: true);
                    if (trustedDirectory && !trustedManaged && !ownerRestricted)
                    {
                        result.Add(new Shortcut(title, string.Empty, source, true, VisibilityOnly: true));
                        continue;
                    }
                    if (isUrl && managed && !trustedManaged && !ownerRestricted) continue;
                    try
                    {
                        using var stream = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read);
                        if (stream.Length is < 1 or > MaxLinkBytes)
                        {
                            if (trustedDirectory || !managed) result.Add(new Shortcut(title, string.Empty, source, managed, VisibilityOnly: true));
                            continue;
                        }
                        byte[] data = new byte[(int)stream.Length];
                        stream.ReadExactly(data);
                        if (isUrl)
                        {
                            // Guest URL IDs are only for deduplication against an existing managed card, never as launch authority.
                            result.Add(new Shortcut(title, string.Empty, source, managed, SteamAppId: trustedManaged || !managed ? ReadSteamAppId(data) : null, VisibilityOnly: !trustedManaged));
                            continue;
                        }
                        if (ReadTarget(data, trustedManaged) is not { } target || !TryReadArguments(data, out string? arguments))
                        {
                            if (trustedDirectory || !managed) result.Add(new Shortcut(title, string.Empty, source, managed, VisibilityOnly: true));
                            continue;
                        }
                        result.Add(new Shortcut(title, target, source, managed, arguments, OwnerRestricted: ownerRestricted));
                    }
                    catch (Exception e) when (IsFilesystemError(e)) { }
                }
            }
            catch (Exception e) when (IsFilesystemError(e)) { }
        }
        return result;
    }

    /// <summary>Keep approved preset cards and merge only validated local links. Recompute this on every launch;
    /// the id is bound to the canonical target, rather than to a mutable shortcut filename.</summary>
    public static IReadOnlyList<App> Merge(
        IReadOnlyList<App> presets,
        IReadOnlyList<PrivateAppCatalog.Definition> known,
        IEnumerable<Shortcut> shortcuts,
        Func<string, bool> allowed,
        Func<string, bool> explicitlyAllowed,
        Func<string, bool> protectedPath,
        Func<string, bool> safeExecutable,
        IReadOnlyList<App>? knownLocal = null, Func<string, bool>? approvedProfileApp = null, IReadOnlySet<Guid>? explicitlyDisabled = null)
    {
        var result = presets.ToList();
        var paths = presets.Where(a => !string.IsNullOrWhiteSpace(a.ExePath))
            .Select(a => a.ExePath).ToHashSet(StringComparer.OrdinalIgnoreCase);

        void AddPending(Shortcut shortcut, string reason = "untrustedShortcut")
        {
            if (result.Any(a => a.Title.Equals(shortcut.Title, StringComparison.OrdinalIgnoreCase))) return;
            // A copied guest .url can identify an already-existing managed Steam card; it cannot create an allowed one.
            if (IsValidSteamId(shortcut.SteamAppId))
            {
                Guid steamId = new(SHA256.HashData(Encoding.UTF8.GetBytes("ClubShell/DesktopShortcut/v2:steam:" + shortcut.SteamAppId)).AsSpan(0, 16));
                if (result.Any(a => a.Id == steamId)) return;
            }
            Guid id = new(SHA256.HashData(Encoding.UTF8.GetBytes("ClubShell/DesktopShortcut/pending:" + shortcut.Source.ToUpperInvariant())).AsSpan(0, 16));
            if (!result.Any(a => a.Id == id)) result.Add(new App(id, shortcut.Title, string.Empty, string.Empty, AppCategories.Tool, false) { BlockReason = reason });
        }

        foreach (Shortcut shortcut in shortcuts)
        {
            bool trustedManaged = shortcut.Managed && protectedPath(shortcut.Source);
            if (shortcut.VisibilityOnly)
            {
                AddPending(shortcut);
                continue;
            }
            if (string.IsNullOrEmpty(shortcut.Target))
            {
                if (!trustedManaged || result.Any(a => a.Title.Equals(shortcut.Title, StringComparison.OrdinalIgnoreCase))) continue;
                // Advertised/PIDL-only local installer links may still identify a known launcher by its exact title.
                // Resolve it through the same local catalogue, never via arbitrary shell namespace or link arguments.
                App? installed = Path.GetExtension(shortcut.Source).Equals(".lnk", StringComparison.OrdinalIgnoreCase)
                    ? knownLocal?.FirstOrDefault(a => a.Title.Equals(shortcut.Title, StringComparison.OrdinalIgnoreCase) &&
                        !string.IsNullOrWhiteSpace(a.ExePath))
                    : null;
                if (installed is not null)
                {
                    if (explicitlyDisabled?.Contains(installed.Id) == true) { AddPending(shortcut, "clubPolicy"); continue; }
                    if (!result.Any(a => a.Id == installed.Id))
                        result.Add(installed with { Allowed = safeExecutable(installed.ExePath) && protectedPath(installed.ExePath) && allowed(installed.ExePath) });
                    continue;
                }
                bool validSteam = IsValidSteamId(shortcut.SteamAppId);
                Guid? steamId = known.FirstOrDefault(d => d.ExeName == "steam.exe")?.Id;
                if (steamId is { } disabledSteam && explicitlyDisabled?.Contains(disabledSteam) == true) { AddPending(shortcut, "clubPolicy"); continue; }
                App? selectedSteam = validSteam ? presets.FirstOrDefault(a => a.Allowed &&
                    a.Id == steamId && !string.IsNullOrWhiteSpace(a.ExePath)) : null;
                // Selected Steam is exactly the already authorized preset, not a new arbitrary application.
                // A locally selected, otherwise unselected Steam executable must additionally be protected.
                App? steam = selectedSteam ?? (validSteam ? knownLocal?.FirstOrDefault(a => a.Allowed &&
                    a.Id == steamId && !string.IsNullOrWhiteSpace(a.ExePath) && protectedPath(a.ExePath)) : null);
                bool canLaunch = steam is not null && safeExecutable(steam.ExePath) && allowed(steam.ExePath);
                string identity = validSteam ? "steam:" + shortcut.SteamAppId : "source:" + shortcut.Source.ToUpperInvariant();
                Guid id = new(SHA256.HashData(Encoding.UTF8.GetBytes("ClubShell/DesktopShortcut/v2:" + identity)).AsSpan(0, 16));
                if (result.Any(a => a.Id == id)) continue;
                result.Add(new App(id, shortcut.Title, canLaunch ? steam!.ExePath : string.Empty, string.Empty, AppCategories.Tool, canLaunch)
                {
                    LocalLaunchArgs = canLaunch ? "-applaunch " + shortcut.SteamAppId : null,
                    IsLocalSteamGameShortcut = canLaunch,
                });
                continue;
            }
            string? target = NormalizeLocalPath(shortcut.Target);
            if (target is null || paths.Contains(target)) continue;
            PrivateAppCatalog.Definition? definition = known.FirstOrDefault(d => d.MatchesExecutable(Path.GetFileName(target)));
            if (definition is not null && explicitlyDisabled?.Contains(definition.Id) == true) { AddPending(shortcut, "clubPolicy"); continue; }
            bool targetProtected = protectedPath(target);
            bool profileApproved = !targetProtected && string.IsNullOrEmpty(shortcut.Arguments) && safeExecutable(target) && approvedProfileApp?.Invoke(target) == true;
            bool approved = explicitlyAllowed(target) || trustedManaged || profileApproved;
            if (!approved && !shortcut.OwnerRestricted) { if (!shortcut.Managed) AddPending(shortcut); continue; }
            bool permitted = approved && safeExecutable(target) && (targetProtected || profileApproved) && allowed(target);
            if (definition is { RequireTrustedInstallation: true, Args: not null } && !targetProtected) permitted = false;
            bool argsAllowed = TryFixedShortcutArgs(target, shortcut.Arguments, out string? launchArgs);
            // Never promote a guest-owned shortcut with arbitrary arguments.
            if (!trustedManaged && !string.IsNullOrEmpty(shortcut.Arguments)) argsAllowed = false;
            if (!trustedManaged && !shortcut.OwnerRestricted && (!permitted || !argsAllowed)) { if (!shortcut.Managed) AddPending(shortcut); continue; }
            // Preserve the selected preset ID and fixed args when a protected shortcut helps find a missing launcher.
            // A shortcut can never resurrect a deselected preset or launch another copy under a custom identity.
            if (definition is not null)
            {
                int i = result.FindIndex(a => a.Id == definition.Id && string.IsNullOrEmpty(a.ExePath));
                if (i >= 0 && permitted)
                {
                    result[i] = result[i] with { ExePath = target, Allowed = true, IsLocalProfileApproval = profileApproved, BlockReason = null };
                    paths.Add(target);
                }
                else if ((trustedManaged || shortcut.OwnerRestricted) && !result.Any(a => a.Id == definition.Id))
                {
                    // A protected administrator shortcut is an explicit local selection. Global process policy
                    // still gates launch; a guest cannot re-enable a deselected preset.
                    result.Add(new App(definition.Id, definition.Title, target, string.Empty, definition.Category, permitted) { IsLocalProfileApproval = permitted && profileApproved });
                    paths.Add(target);
                }
                else if (!shortcut.Managed && !result.Any(a => a.Id == definition.Id)) AddPending(shortcut);
                continue;
            }
            bool canRun = permitted && argsAllowed;
            // A blocked alias cannot reserve a target and suppress a valid shortcut. Distinct approved fixed
            // argument profiles have distinct identities; identical executable/argument pairs remain deduplicated.
            string identityKey = canRun
                ? "ClubShell/DesktopShortcut/v1:" + target.ToUpperInvariant() + (launchArgs is null ? string.Empty : "\0" + launchArgs)
                : "ClubShell/DesktopShortcut/blocked:" + shortcut.Source.ToUpperInvariant();
            Guid cardId = new(SHA256.HashData(Encoding.UTF8.GetBytes(identityKey)).AsSpan(0, 16));
            if (result.Any(a => a.Id == cardId)) continue;
            string category = string.Equals(Path.GetFileName(target), "msedge.exe", StringComparison.OrdinalIgnoreCase)
                ? AppCategories.Browser : AppCategories.Tool;
            result.Add(new App(cardId, shortcut.Title, target, string.Empty, category, canRun)
            { LocalLaunchArgs = canRun ? launchArgs : null, IsLocalProfileApproval = canRun && profileApproved });
        }
        return result;
    }

    // Parse only the bounded local LinkInfo target; no COM/Shell calls on untrusted guest-created .lnk files.
    // Unsupported (PIDL-only, network, relative, URI, elevation) links are ignored.
    // Only protected administrator-managed sources may have their argument field ignored entirely.
    public static string? ReadTarget(ReadOnlySpan<byte> data, bool discardArguments = false)
    {
        const uint HasIdList = 1, HasLinkInfo = 2, HasArguments = 0x20, RunAsUser = 0x2000;
        try
        {
            if (data.Length is < 76 or > MaxLinkBytes || U32(data, 0) != 76 ||
                new Guid(data.Slice(4, 16)) != LinkClassId) return null;
            uint flags = U32(data, 20);
            if ((flags & HasLinkInfo) == 0 || (flags & RunAsUser) != 0 ||
                (!discardArguments && (flags & HasArguments) != 0)) return null;
            int offset = 76;
            if ((flags & HasIdList) != 0)
                offset += 2 + BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(offset, 2));
            int size = checked((int)U32(data, offset));
            ReadOnlySpan<byte> info = data.Slice(offset, size);
            int header = checked((int)U32(info, 4));
            if (header < 28 || header > size || U32(info, 8) != 1) return null;
            int baseOffset = checked((int)U32(info, 16));
            int suffixOffset = checked((int)U32(info, 24));
            int baseUnicode = header >= 36 ? checked((int)U32(info, 28)) : 0;
            int suffixUnicode = header >= 36 ? checked((int)U32(info, 32)) : 0;
            string? path = ReadTerminated(info, baseUnicode != 0 ? baseUnicode : baseOffset, header, baseUnicode != 0);
            string? suffix = ReadTerminated(info, suffixUnicode != 0 ? suffixUnicode : suffixOffset, header, suffixUnicode != 0);
            if (string.IsNullOrWhiteSpace(path) || suffix is null) return null;
            return NormalizeLocalPath(path + suffix);
        }
        catch (Exception e) when (e is ArgumentException or OverflowException) { return null; }
    }

    // Parse only StringData fields of a bounded local link. No Shell/COM resolution.
    public static bool TryReadArguments(ReadOnlySpan<byte> data, out string? arguments)
    {
        arguments = null;
        try
        {
            if (data.Length is < 76 or > MaxLinkBytes || U32(data, 0) != 76) return false;
            uint flags = U32(data, 20);
            if ((flags & 0x20) == 0) return true;
            int offset = 76;
            if ((flags & 1) != 0) offset += 2 + BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(offset, 2));
            if ((flags & 2) != 0) offset = checked(offset + (int)U32(data, offset));
            bool unicode = (flags & 0x80) != 0;
            foreach (uint bit in new uint[] { 4, 8, 16, 32 })
            {
                if ((flags & bit) == 0) continue;
                int chars = BinaryPrimitives.ReadUInt16LittleEndian(data.Slice(offset, 2));
                offset += 2;
                int length = checked(chars * (unicode ? 2 : 1));
                ReadOnlySpan<byte> field = data.Slice(offset, length);
                offset += length;
                if (bit != 32) continue;
                if (chars > 512) return false;
                if (!unicode)
                {
                    foreach (byte value in field) if (value >= 128) return false;
                }
                string text = unicode ? new UnicodeEncoding(false, false, true).GetString(field) : Encoding.ASCII.GetString(field);
                if (text.Any(char.IsControl)) return false;
                arguments = text;
                return true;
            }
            return false;
        }
        catch (Exception e) when (e is ArgumentException or OverflowException) { return false; }
    }

    internal static bool TryFixedShortcutArgs(string path, string? args, out string? normalized)
    {
        normalized = null;
        if (string.IsNullOrWhiteSpace(args)) return true;

        string name = Path.GetFileName(path);
        // Browser flags always remain the existing private-window / download-policy controlled flags.
        if (name.Equals("chrome.exe", StringComparison.OrdinalIgnoreCase) ||
            name.Equals("msedge.exe", StringComparison.OrdinalIgnoreCase)) return true;

        // A bounded known GoldSrc CS launch profile. Never pass arbitrary shortcut fields or console commands.
        if (!name.Equals("hl.exe", StringComparison.OrdinalIgnoreCase)) return false;
        string[] tokens = args.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (tokens.Length < 2 || !tokens[0].Equals("-game", StringComparison.OrdinalIgnoreCase) ||
            !tokens[1].Equals("cstrike", StringComparison.OrdinalIgnoreCase)) return false;
        var extras = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string token in tokens.Skip(2))
        {
            if (token is not ("-steam" or "-noforcemparms" or "-noforcemaccel" or "-noforcemspd") ||
                !extras.Add(token)) return false;
        }
        normalized = "-game cstrike" + string.Concat(tokens.Skip(2).Select(t => " " + t));
        return true;
    }

    private static bool IsValidSteamId(string? appId) =>
        appId is { Length: > 0 and <= 10 } && appId.All(char.IsAsciiDigit) &&
        uint.TryParse(appId, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out uint value) && value > 0;

    /// <summary>Accept only a numeric Steam game ID in a local Internet shortcut; never open a URL or execute a shell protocol.</summary>
    public static string? ReadSteamAppId(ReadOnlySpan<byte> data)
    {
        if (data.Length is < 1 or > MaxLinkBytes) return null;
        try
        {
            string text = data.StartsWith(new byte[] { 0xff, 0xfe })
                ? new UnicodeEncoding(false, false, true).GetString(data[2..])
                : new UTF8Encoding(false, true).GetString(data).TrimStart('\uFEFF');
            string? url = null;
            bool inShortcut = false;
            foreach (string raw in text.Split('\n'))
            {
                string line = raw.Trim();
                if (line.StartsWith('['))
                {
                    inShortcut = line.Equals("[InternetShortcut]", StringComparison.OrdinalIgnoreCase);
                    continue;
                }
                if (!inShortcut || !line.StartsWith("URL=", StringComparison.OrdinalIgnoreCase)) continue;
                if (url is not null) return null;
                url = line[4..];
            }
            if (url is null) return null;
            const string runGame = "steam://rungameid/";
            const string run = "steam://run/";
            string? id = url.StartsWith(runGame, StringComparison.OrdinalIgnoreCase) ? url[runGame.Length..] :
                url.StartsWith(run, StringComparison.OrdinalIgnoreCase) ? url[run.Length..] : null;
            return IsValidSteamId(id) ? id : null;
        }
        catch (ArgumentException) { return null; }
    }

    private static uint U32(ReadOnlySpan<byte> data, int offset) =>
        BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(offset, 4));

    private static string? ReadTerminated(ReadOnlySpan<byte> info, int offset, int header, bool unicode)
    {
        if (offset < header || offset >= info.Length) return null;
        if (!unicode)
        {
            ReadOnlySpan<byte> tail = info[offset..];
            int end = tail.IndexOf((byte)0);
            if (end < 0) return null;
            // Do not guess the kiosk ANSI code page: Unicode offsets cover non-ASCII links.
            foreach (byte b in tail[..end]) if (b >= 128) return null;
            return Encoding.ASCII.GetString(tail[..end]);
        }
        for (int end = offset; end + 1 < info.Length; end += 2)
            if (info[end] == 0 && info[end + 1] == 0)
                return new UnicodeEncoding(false, false, true).GetString(info[offset..end]);
        return null;
    }

    public static string? NormalizeLocalPath(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || path.Length > 1024 || path.Length < 4 ||
            !char.IsAsciiLetter(path[0]) || path[1] != ':' || path[2] != '\\' ||
            path.AsSpan(2).Contains(':') || path.Contains('/') || path.Any(char.IsControl) ||
            path.Split('\\').Any(p => p is "." or ".." || p.EndsWith(' ') || p.EndsWith('.'))) return null;
        try { return Path.GetFullPath(path); }
        catch (Exception e) when (IsFilesystemError(e)) { return null; }
    }

    public static bool IsSafeExecutable(string path)
    {
        if (!string.Equals(Path.GetExtension(path), ".exe", StringComparison.OrdinalIgnoreCase) ||
            UnsafeExecutables.Contains(Path.GetFileName(path)) || !IsSafeLocalPath(path, directory: false)) return false;
        string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if (!string.IsNullOrEmpty(windows) && path.StartsWith(windows.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase))
            return false;
        return true;
    }

    internal static bool IsSafeLocalPath(string path, bool directory)
    {
        string? normalized = NormalizeLocalPath(path);
        if (normalized is null) return false;
        try
        {
            if (new DriveInfo(Path.GetPathRoot(normalized)!).DriveType != DriveType.Fixed) return false;
            // Walk from the drive root before touching any leaf, so junctions are not followed to a remote share.
            string root = Path.GetPathRoot(normalized)!;
            string[] parts = normalized[root.Length..].Split('\\', StringSplitOptions.RemoveEmptyEntries);
            string current = root;
            for (int i = 0; i < parts.Length; i++)
            {
                current = Path.Combine(current, parts[i]);
                FileAttributes attrs = File.GetAttributes(current);
                if ((attrs & FileAttributes.ReparsePoint) != 0) return false;
                bool expectedDirectory = i < parts.Length - 1 || directory;
                if (((attrs & FileAttributes.Directory) != 0) != expectedDirectory) return false;
            }
            return parts.Length > 0;
        }
        catch (Exception e) when (IsFilesystemError(e)) { return false; }
    }

    /// <summary>Conservatively require an admin/SYSTEM/TrustedInstaller-owned file and ancestry, without any
    /// untrusted principal allowed to rewrite/delete it or replace it via parent permissions. The immediate
    /// containing directory must not allow untrusted sibling creation (DLL replacement is also a risk).</summary>
    internal static bool IsAdminProtected(string path) => IsAdminProtectedPath(path, directory: false);

    internal static bool IsAdminProtectedDirectory(string path) => IsAdminProtectedPath(path, directory: true);

    // The standard ProgramData parent grants Users Write (create siblings/metadata), but not rights to replace
    // its protected populated ClubShell child. The approval file and its immediate directory remain strict.
    internal static bool IsAdminProtectedApprovalStore(string path) => IsAdminProtectedPath(path, directory: false, allowAncestorMetadataWrite: true);

    private static bool IsAdminProtectedPath(string path, bool directory, bool acceptOwnerRestrictedShortcut = false, bool allowAncestorMetadataWrite = false)
    {
        if (!IsSafeLocalPath(path, directory)) return false;
        try
        {
            FileSystemInfo current = directory ? new DirectoryInfo(path) : new FileInfo(path);
            bool strict = true;
            while (true)
            {
                FileSystemSecurity security = current is DirectoryInfo dir ? dir.GetAccessControl() : ((FileInfo)current).GetAccessControl();
                if (security.GetOwner(typeof(SecurityIdentifier)) is not SecurityIdentifier owner) return false;
                // Explorer can retain the Player as the file owner after a UAC-authorized copy into the shared folder.
                // Inherit an OWNER RIGHTS read-only ACE to suppress the owner's implicit WRITE_DAC. This exception
                // applies to shortcut source files only, never executables, directories or writable target paths.
                if (!TrustedOwners.Contains(owner.Value) &&
                    !(acceptOwnerRestrictedShortcut && current is FileInfo && (Path.GetExtension(current.Name).Equals(".lnk", StringComparison.OrdinalIgnoreCase) ||
                        Path.GetExtension(current.Name).Equals(".url", StringComparison.OrdinalIgnoreCase)) &&
                        HasRestrictedOwnerAccess(security))) return false;
                if (new RawSecurityDescriptor(security.GetSecurityDescriptorBinaryForm(), 0).DiscretionaryAcl is null) return false;
                bool driveRoot = current is DirectoryInfo rootDir && rootDir.Parent is null;
                foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                {
                    if (rule.AccessControlType != AccessControlType.Allow ||
                        (rule.PropagationFlags & PropagationFlags.InheritOnly) != 0 ||
                        TrustedOwners.Contains(rule.IdentityReference.Value)) continue;
                    if (allowAncestorMetadataWrite && !strict
                        ? CanReplaceProtectedAncestor(rule.FileSystemRights, driveRoot)
                        : CanModifyProtectedPath(rule.FileSystemRights, strict, driveRoot)) return false;
                }
                DirectoryInfo? parent = current is DirectoryInfo d ? d.Parent : ((FileInfo)current).Directory;
                if (parent is null) return true;
                strict = current is FileInfo;
                current = parent;
            }
        }
        catch (Exception e) when (IsFilesystemError(e)) { return false; }
    }

    /// <summary>OWNER RIGHTS removes the implicit owner WRITE_DAC only when an effective inherited ACE constrains that owner.
    /// The caller still verifies every other write ACE and all ancestor directories.</summary>
    public static bool HasRestrictedOwnerAccess(FileSystemSecurity security)
    {
        var rules = security.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>()
            .Where(r => r.IdentityReference.Value == "S-1-3-4" &&
                (r.PropagationFlags & PropagationFlags.InheritOnly) == 0 &&
                r.AccessControlType == AccessControlType.Allow).ToArray();
        return rules.Any(r => r.IsInherited && r.FileSystemRights.HasFlag(FileSystemRights.ReadAndExecute)) &&
            rules.All(r => !CanModifyProtectedPath(r.FileSystemRights, strict: true, driveRoot: false));
    }

    // An NTFS volume root itself cannot be renamed, deleted or replaced with a junction.
    // Its default Modify ACE is not DeleteChild and cannot replace a protected top-level directory.
    // Still reject rights that would delete children or rewrite the ACL/owner of the root.
    public static bool CanModifyProtectedPath(FileSystemRights rights, bool strict, bool driveRoot)
    {
        FileSystemRights dangerous = FileSystemRights.DeleteSubdirectoriesAndFiles |
            FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        if (!driveRoot)
            dangerous |= FileSystemRights.Delete | FileSystemRights.WriteAttributes | FileSystemRights.WriteExtendedAttributes;
        if (strict) dangerous |= FileSystemRights.WriteData | FileSystemRights.AppendData;
        return (rights & dangerous) != 0 || ((int)rights & 0x50000000) != 0;
    }
    // For approval storage only, ancestor create/metadata-write is not authority to replace the protected child.
    // Reject deletion, child deletion, access/ownership changes and generic grants. IsSafeLocalPath also rejects
    // every reparse point, while immediate containing directories retain the full strict rule.
    public static bool CanReplaceProtectedAncestor(FileSystemRights rights, bool driveRoot)
    {
        FileSystemRights dangerous = FileSystemRights.DeleteSubdirectoriesAndFiles |
            FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        if (!driveRoot) dangerous |= FileSystemRights.Delete;
        return (rights & dangerous) != 0 || ((int)rights & 0x50000000) != 0;
    }

    private static bool IsFilesystemError(Exception e) =>
        e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException or System.Security.SecurityException;
}
