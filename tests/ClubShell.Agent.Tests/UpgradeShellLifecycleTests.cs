using ClubShell.Agent.Updates;
using Xunit;

namespace ClubShell.Agent.Tests;

public sealed class UpgradeShellLifecycleTests
{
    private const string Expected = @"C:\Program Files\ClubShell\Shell\clubshell-shell.exe";
    private const string Old = @"C:\Config.Msi\216f6b9.rbf";
    private const string Hash = "C6E46604D0B1F7DD05C03075AC4F1EE09CE8DC9AD26F70CBA19A4FC4C24EEFF8";

    [Fact]
    public void Normal_shutdown_preserves_shell_and_only_verified_install_requests_stop_it()
    {
        Assert.False(UpgradeShellLifecycle.ShouldStopShell(true, false));
        Assert.True(UpgradeShellLifecycle.ShouldStopShell(true, true));
        Assert.True(UpgradeShellLifecycle.ShouldStopShell(false, false));
    }

    [Fact]
    public void Migration_recognizes_only_previously_verified_shell_displaced_by_msi()
    {
        Assert.True(UpgradeShellLifecycle.IsKnownDisplacedShell(Old, @"C:\", Hash, Expected, Expected, true, true, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(Old, @"C:\", Hash, Expected, Expected, false, true, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(Old, @"C:\", Hash, Expected, Expected, true, false, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(Old, @"C:\", Hash, Expected, Expected, true, true, false));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(Old, @"C:\", new string('A',64), Expected, Expected, true, true, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(@"C:\Users\player\216f6b9.rbf", @"C:\", Hash, Expected, Expected, true, true, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(@"C:\Config.Msi\nested\216f6b9.rbf", @"C:\", Hash, Expected, Expected, true, true, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(Expected, @"C:\", Hash, Expected, Expected, true, true, true));
        Assert.False(UpgradeShellLifecycle.IsKnownDisplacedShell(Old, @"C:\", Hash, @"C:\Users\player\shell.exe", Expected, true, true, true));
    }

    [Fact]
    public void Unlocked_or_missing_marker_is_not_an_upgrade()
    {
        Assert.False(UpgradeShellLifecycle.IsProtectedLockHeld(Path.GetTempPath(), UpgradeShellLifecycle.InstallLockName));
    }
}
