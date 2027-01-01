using ClubShell.Core.Updates;

namespace ClubShell.Agent.Updates;

/// <summary>Only obsolete, authenticated packages are eligible for cleanup after a matching recovery seed is verified.</summary>
public static class PrivateReleaseRetention
{
    public static bool CanPrune(string version, string agent, string shell, bool baselineVerified, bool exactBaseline = false) =>
        baselineVerified && agent == shell && PrivateReleaseTrust.IsVersion(agent) &&
        PrivateReleaseTrust.IsVersion(version) && (Version.Parse(version) < Version.Parse(agent) ||
            (version == agent && exactBaseline));

    /// <summary>Only an incomplete protected staging folder without an installable MSI may be discarded.</summary>
    public static bool CanPruneIncomplete(IEnumerable<string> names) => names.All(name =>
        name is "ClubShell.tmp" or "manifest.json" or "manifest.sig");
}
