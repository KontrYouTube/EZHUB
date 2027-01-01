using System.Net;
using ClubShell.Agent.Downloads;

namespace ClubShell.Agent.Tests;

public sealed class ApprovedDownloadTests
{
    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("10.0.0.9")]
    [InlineData("169.254.169.254")]
    [InlineData("100.64.1.3")]
    [InlineData("192.168.1.1")]
    [InlineData("::1")]
    [InlineData("::ffff:127.0.0.1")]
    [InlineData("fc00::1")]
    [InlineData("fe80::1")]
    [InlineData("2001:db8::1")]
    public void LocalOrReservedAddressesNeverAllowed(string address) => Assert.False(ApprovedDownload.IsPublic(IPAddress.Parse(address)));

    [Theory]
    [InlineData("8.8.8.8")]
    [InlineData("2606:4700:4700::1111")]
    public void PublicAddressesAllowed(string address) => Assert.True(ApprovedDownload.IsPublic(IPAddress.Parse(address)));

    [Theory]
    [InlineData("file:///C:/Windows/system.ini", "file.txt")]
    [InlineData("https://localhost/file", "file.txt")]
    [InlineData("https://127.0.0.1/file", "file.txt")]
    [InlineData("https://name:secret@public.example/file", "file.txt")]
    [InlineData("https://public.example:8443/file", "file.txt")]
    [InlineData("https://public.example/file", "../file.txt")]
    [InlineData("https://public.example/file", "NUL.txt")]
    [InlineData("https://public.example/file", "foo.txt:stream")]
    public void InvalidIntentsRejected(string url, string name) => Assert.Throws<ArgumentException>(() => ApprovedDownload.Validate(url, name));

    [Fact]
    public void FingerprintsBindExactLinkAndFilename()
    {
        var a=ApprovedDownload.Validate("https://public.example/file?a=1", "file.txt");
        var b=ApprovedDownload.Validate("https://public.example/file?a=2", "file.txt");
        var c=ApprovedDownload.Validate("https://public.example/file?a=1", "other.txt");
        Assert.NotEqual(a.Fingerprint,b.Fingerprint);
        Assert.NotEqual(a.Fingerprint,c.Fingerprint);
    }

    [Fact]
    public async Task StreamCopyRespectsLimit()
    {
        using var input = new MemoryStream(new byte[16]);
        using var output = new MemoryStream();
        await Assert.ThrowsAsync<InvalidDataException>(()=>ApprovedDownload.CopyBoundedAsync(input,output,8,CancellationToken.None));
        Assert.True(output.Length <= 8);
    }

    [Fact]
    public async Task SuccessfulCopyCountsBytes()
    {
        using var input = new MemoryStream(new byte[7]);
        using var output = new MemoryStream();
        Assert.Equal(7,await ApprovedDownload.CopyBoundedAsync(input,output,8,CancellationToken.None));
        Assert.Equal(7,output.Length);
    }
}
