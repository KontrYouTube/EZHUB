using System.Runtime.Versioning;
using System.Security.Principal;
using Microsoft.Win32;

namespace ClubShell.Agent.Policy;

/// <summary>Guest-only browser policy and separate rollback ledger. An explicit device setting or verified administrator context may release only our values.
/// The policy is reapplied periodically and before catalogue launch; this is not a filesystem/OS DLP product.</summary>
[SupportedOSPlatform("windows")]
public static class GuestDownloadPolicy
{
    private static readonly object Gate = new();

    /// <summary>Chrome and Edge regular download restriction, including ordinary file-picker and print paths.</summary>
    public static IReadOnlyList<BrowserPolicyRule> Rules { get; } =
    [
        new("Chrome", BrowserPolicyWriter.ChromeKey, "DownloadRestrictions", 3),
        new("Chrome", BrowserPolicyWriter.ChromeKey, "PrintingEnabled", 0),
        new("Chrome", BrowserPolicyWriter.ChromeKey, "AllowFileSelectionDialogs", 0),
        new("Edge", BrowserPolicyWriter.EdgeKey, "DownloadRestrictions", 3),
        new("Edge", BrowserPolicyWriter.EdgeKey, "PrintingEnabled", 0),
        new("Edge", BrowserPolicyWriter.EdgeKey, "AllowFileSelectionDialogs", 0),
    ];

    /// <summary>Apply solely to the loaded kiosk SID hive. Machine-policy conflicts cause launch to be refused.</summary>
    public static bool Apply(string? sid, bool enabled)
    {
        if (string.IsNullOrWhiteSpace(sid)) return false;
        _ = new SecurityIdentifier(sid); // normalize and reject non-SID paths
        lock (Gate)
        {
            using var users = RegistryKey.OpenBaseKey(RegistryHive.Users, RegistryView.Registry64);
            using var guest = users.OpenSubKey(sid, writable: false);
            if (guest is null) return false;
            string ledger = @"SOFTWARE\ClubShell\GuestDownloadPolicy\" + sid;
            var store = new RegistryPolicyValueStore(sid, ledger);
            var writer = new BrowserPolicyWriter(store, Rules, ledger);
            writer.Apply(enabled);
            var machine = new RegistryPolicyValueStore();
            if (!enabled) return Rules.Where(r => r.Name == "DownloadRestrictions").All(r =>
                store.Get(r.Key, r.Name)?.IsDword(3) != true && machine.Get(r.Key, r.Name)?.IsDword(3) != true);
            return Rules.All(r => store.Get(r.Key, r.Name)?.IsDword(r.Value) == true &&
                (machine.Get(r.Key,r.Name) is not { } value || value.IsDword(r.Value)));
        }
    }
}
