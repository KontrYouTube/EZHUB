namespace ClubShell.Core.Updates;

/// <summary>Independent installer observer decisions. No downgrade or uninstall is synthesized.</summary>
public enum PrivateUpgradeDisposition
{
    /// <summary>Do not start an installer.</summary>
    Blocked,
    /// <summary>New installation is running and both versions/identity were observed.</summary>
    Verified,
    /// <summary>MSI transaction failed and the original healthy installation was observed.</summary>
    TransactionRolledBack,
    /// <summary>State is not known healthy, do not retry or claim rollback.</summary>
    RecoveryRequired
}

/// <summary>Independent local observation after MSI returns, not a mere exit-code assumption.</summary>
public sealed record PrivateUpgradeObservation(string AgentVersion, string ShellVersion,
    bool AgentAndShellHealthy, bool Connected, string ConfigHash, string IdentityHash);

/// <summary>Bounded fixed MSI execution contract and result interpretation for a future independently hosted helper.</summary>
public static class PrivateUpgradeRecovery
{
    /// <summary>Require equal original component versions, verified signed seed and next artifact, live approval and an idle device.</summary>
    public static bool CanBegin(PrivateUpgradeObservation initial, string targetVersion, bool baselineVerified, bool targetVerified,
        bool freshAuthorization, bool localIdle, bool independentRecoveryAccepted) =>
        independentRecoveryAccepted && baselineVerified && targetVerified && freshAuthorization && localIdle &&
        initial.AgentAndShellHealthy && initial.Connected && initial.AgentVersion == initial.ShellVersion &&
        PrivateReleaseTrust.IsVersion(initial.AgentVersion) && PrivateReleaseTrust.IsVersion(targetVersion) &&
        Version.Parse(targetVersion) > Version.Parse(initial.AgentVersion) &&
        PrivateReleaseTrust.IsDigest(initial.ConfigHash) && PrivateReleaseTrust.IsDigest(initial.IdentityHash);

    /// <summary>Classify only observed state. Successful MSI return alone never means a healthy install; failed return alone never means rollback.</summary>
    public static PrivateUpgradeDisposition ObserveResult(int? msiExitCode, PrivateUpgradeObservation initial,
        string targetVersion, PrivateUpgradeObservation? after)
    {
        if (after is null || !after.AgentAndShellHealthy || !after.Connected ||
            after.ConfigHash != initial.ConfigHash || after.IdentityHash != initial.IdentityHash)
            return PrivateUpgradeDisposition.RecoveryRequired;
        if (msiExitCode == 0 && after.AgentVersion == targetVersion && after.ShellVersion == targetVersion)
            return PrivateUpgradeDisposition.Verified;
        if (msiExitCode is not null and not 0 && after.AgentVersion == initial.AgentVersion && after.ShellVersion == initial.ShellVersion)
            return PrivateUpgradeDisposition.TransactionRolledBack;
        // Reboot required, partially changed pair, unknown process exit or post-commit failures need independent local recovery.
        return PrivateUpgradeDisposition.RecoveryRequired;
    }
}
