using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;

namespace ClubShell.Agent.Games;

/// <summary>Explicit local Windows-administrator approval of a specific executable hash in the configured kiosk
/// profile. These applications still run only with the logged-on kiosk user's token, never elevated. Their other
/// user-writable files remain outside the protected-application trust boundary; this is an opt-in compatibility mode.</summary>
[SupportedOSPlatform("windows")]
public static class ProfileAppApprovals
{
    public const string FileName = "profile-app-approvals.txt";
    private const int MaxBytes = 64 * 1024;
    private const int MaxEntries = 64;

    public static bool IsProfilePath(string profile, string path)
    {
        string? root = DesktopAppShortcuts.NormalizeLocalPath(profile);
        string? target = DesktopAppShortcuts.NormalizeLocalPath(path);
        if (root is null || target is null) return false;
        foreach (string kind in new[] { "Local", "Roaming" })
        {
            string prefix = Path.Combine(root, "AppData", kind) + "\\";
            if (!target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
            string relative = target[prefix.Length..];
            int separator = relative.IndexOf('\\');
            if (separator <= 0 || !Path.GetExtension(target).Equals(".exe", StringComparison.OrdinalIgnoreCase)) return false;
            string first = relative[..separator];
            return !new[] { "Temp", "Microsoft", "Packages", "Windows", "INetCache" }.Contains(first, StringComparer.OrdinalIgnoreCase);
        }
        return false;
    }

    public static bool IsHashApproved(IEnumerable<string> entries, string path, string hash)
    {
        if (hash.Length != 64 || !hash.All(Uri.IsHexDigit)) return false;
        return entries.Take(MaxEntries).Any(line => line.Length > 65 && line[64] == '\t' &&
            line.AsSpan(0, 64).Equals(hash, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(line[65..], path, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>Fail closed without a locally protected approval file. Keep the approved executable open for read
    /// through process creation so the leaf cannot simply be overwritten while launching.</summary>
    public static FileStream? OpenApproved(string secureDir, string profile, string path)
    {
        string? target = DesktopAppShortcuts.NormalizeLocalPath(path);
        if (target is null || !IsProfilePath(profile, target) || !DesktopAppShortcuts.IsSafeExecutable(target)) return null;
        FileStream? executable = null;
        try
        {
            string approvals = Path.Combine(secureDir, FileName);
            if (!DesktopAppShortcuts.IsAdminProtectedApprovalStore(approvals)) return null;
            using var input = new FileStream(approvals, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (input.Length is < 1 or > MaxBytes) return null;
            using var reader = new StreamReader(input, new UTF8Encoding(false, true), detectEncodingFromByteOrderMarks: true);
            string[] entries = reader.ReadToEnd().Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);
            if (entries.Length > MaxEntries || !entries.Any(line => line.Length > 65 && line[64] == '\t' && string.Equals(line[65..], target, StringComparison.OrdinalIgnoreCase))) return null;
            executable = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (executable.Length is < 1 or > 512 * 1024 * 1024 || !IsHashApproved(entries, target, Convert.ToHexString(SHA256.HashData(executable)))) return null;
            executable.Position = 0;
            var verified = executable;
            executable = null;
            return verified;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or System.Security.SecurityException or NotSupportedException) { return null; }
        finally { executable?.Dispose(); }
    }
}
