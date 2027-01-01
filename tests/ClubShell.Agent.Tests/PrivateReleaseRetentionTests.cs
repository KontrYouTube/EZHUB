using ClubShell.Agent.Updates;
using Xunit;

namespace ClubShell.Agent.Tests;

public sealed class PrivateReleaseRetentionTests
{
    [Theory]
    [InlineData("1.0.44", "1.0.49", "1.0.49", true, true)]
    [InlineData("1.0.48", "1.0.49", "1.0.49", true, true)]
    [InlineData("1.0.49", "1.0.49", "1.0.49", true, false)]
    [InlineData("1.0.50", "1.0.49", "1.0.49", true, false)]
    [InlineData("1.0.44", "1.0.49", "1.0.48", true, false)]
    [InlineData("1.0.44", "1.0.49", "1.0.49", false, false)]
    [InlineData("../outside", "1.0.49", "1.0.49", true, false)]
    public void Older_packages_only_after_verified_matching_baseline(string version, string agent, string shell, bool verified, bool expected)
    {
        Assert.Equal(expected, PrivateReleaseRetention.CanPrune(version, agent, shell, verified));
    }
    [Fact]
    public void Verified_duplicate_of_current_baseline_can_be_pruned()
    {
        Assert.True(PrivateReleaseRetention.CanPrune("1.0.53", "1.0.53", "1.0.53", true, exactBaseline: true));
        Assert.False(PrivateReleaseRetention.CanPrune("1.0.53", "1.0.53", "1.0.53", false, exactBaseline: true));
        Assert.False(PrivateReleaseRetention.CanPrune("1.0.54", "1.0.53", "1.0.53", true, exactBaseline: true));
    }

    [Theory]
    [InlineData(new string[0], true)]
    [InlineData(new[]{"ClubShell.tmp"}, true)]
    [InlineData(new[]{"manifest.json","manifest.sig","ClubShell.tmp"}, true)]
    [InlineData(new[]{"ClubShell.msi"}, false)]
    [InlineData(new[]{"unrecognized.txt"}, false)]
    public void Incomplete_stage_without_installable_payload_can_be_cleaned(string[] names, bool expected)
        => Assert.Equal(expected, PrivateReleaseRetention.CanPruneIncomplete(names));

}
