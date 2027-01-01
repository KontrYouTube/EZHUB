using ClubShell.Agent.Updates;
using Xunit;

namespace ClubShell.Agent.Tests;

public sealed class PrivateReleaseConsentTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 29, 0, 0, 0, TimeSpan.Zero);
    private const string First = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private const string Second = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    [Fact]
    public void Download_requires_current_valid_offer_and_separate_install_confirmation()
    {
        var c = new PrivateReleaseConsent();
        c.Observe(First, "1.0.48", 4096, Now.AddDays(1), Now);
        Assert.Equal("download", c.Prompt(Now)?.Phase);
        Assert.False(c.CanDownload(First, Now));
        Assert.False(c.Decide(Second, "download", Now));
        Assert.False(c.Decide(First, "install", Now));
        Assert.True(c.Decide(First, "download", Now));
        Assert.True(c.CanDownload(First, Now));
        Assert.Equal("downloading", c.Prompt(Now)?.Phase);
        c.MarkStaged(First, Now);
        Assert.Equal("install", c.Prompt(Now)?.Phase);
        Assert.False(c.InstallConfirmed(First, Now));
        Assert.True(c.Decide(First, "install", Now));
        Assert.True(c.InstallConfirmed(First, Now));
        Assert.Equal("waiting", c.Prompt(Now)?.Phase);
    }

    [Fact]
    public void Download_progress_is_bound_to_verified_bytes_and_cannot_authorize_install()
    {
        var c = new PrivateReleaseConsent();
        c.Observe(First, "1.0.50", 4096, Now.AddDays(1), Now);
        Assert.True(c.Decide(First, "download", Now));
        Assert.Equal("downloading", c.Prompt(Now)?.Phase);
        Assert.Equal(0, c.Prompt(Now)?.DownloadedBytes);
        c.MarkDownloadProgress(Second, 2048, Now);
        Assert.Equal(0, c.Prompt(Now)?.DownloadedBytes);
        c.MarkDownloadProgress(First, 2048, Now);
        Assert.Equal(2048, c.Prompt(Now)?.DownloadedBytes);
        c.MarkDownloadProgress(First, 99999, Now);
        Assert.Equal(2048, c.Prompt(Now)?.DownloadedBytes);
        Assert.False(c.Decide(First, "install", Now));
        c.MarkDownloadProgress(First, 4096, Now);
        Assert.Equal("verifying", c.Prompt(Now)?.Phase);
        c.MarkStaged(First, Now);
        Assert.Equal("install", c.Prompt(Now)?.Phase);
        Assert.True(c.Decide(First, "install", Now));
        Assert.Equal("waiting", c.Prompt(Now)?.Phase);
    }
    [Fact]
    public void Deferral_is_thirty_minutes_and_bound_to_release_and_phase()
    {
        var c = new PrivateReleaseConsent();
        c.Observe(First, "1.0.48", 4096, Now.AddDays(1), Now);
        Assert.True(c.Decide(First, "defer", Now));
        Assert.Null(c.Prompt(Now.AddMinutes(29)));
        Assert.False(c.Decide(First, "download", Now.AddMinutes(29)));
        Assert.Equal("download", c.Prompt(Now.AddMinutes(30))?.Phase);
        c.Observe(Second, "1.0.49", 4096, Now.AddDays(1), Now.AddMinutes(5));
        Assert.False(c.CanDownload(First, Now.AddMinutes(5)));
        Assert.Equal(Second, c.Prompt(Now.AddMinutes(5))?.ReleaseId);
        Assert.True(c.Decide(Second, "download", Now.AddMinutes(5)));
        c.MarkStaged(Second, Now.AddMinutes(5));
        Assert.True(c.Decide(Second, "defer", Now.AddMinutes(5)));
        Assert.Null(c.Prompt(Now.AddMinutes(34)));
        Assert.Equal("install", c.Prompt(Now.AddMinutes(35))?.Phase);
    }

    [Fact]
    public void Expired_canceled_and_restarted_offers_fail_closed()
    {
        var c = new PrivateReleaseConsent();
        c.Observe(First, "1.0.48", 4096, Now.AddMinutes(1), Now);
        Assert.True(c.Decide(First, "download", Now));
        Assert.False(c.CanDownload(First, Now.AddMinutes(1)));
        Assert.Null(c.Prompt(Now.AddMinutes(1)));
        c.Clear();
        Assert.False(c.Decide(First, "download", Now));
        Assert.False(new PrivateReleaseConsent().CanDownload(First, Now));
    }
}
