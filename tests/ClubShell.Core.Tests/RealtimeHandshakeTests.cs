using System.Security.Cryptography;
using System.Text;
using ClubShell.Core.Realtime;
using ClubShell.Core.Security;

namespace ClubShell.Core.Tests;

public sealed class RealtimeHandshakeTests
{
    [Fact]
    public void Handshake_uses_fresh_nonce_and_exact_get_target_with_adjusted_time()
    {
        var endpoint = new Uri("wss://device.example.invalid/ws/agent");
        byte[] secret = Enumerable.Range(0, 32).Select(i => (byte)i).ToArray();
        var serverNow = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var first = RealtimeClient.CreateHandshakeProof(endpoint, secret, serverNow);
        var second = RealtimeClient.CreateHandshakeProof(endpoint, secret, serverNow);
        Assert.Equal("1800000000", first.Timestamp);
        Assert.Matches(@"^/ws/agent\?nonce=[0-9a-f]{32}$", first.Uri.PathAndQuery);
        Assert.NotEqual(first.Uri, second.Uri);
        Assert.NotEqual(first.Signature, second.Signature);
        string expected = Convert.ToHexString(HMACSHA256.HashData(secret, Encoding.UTF8.GetBytes(
            first.Timestamp + "GET" + first.Uri.PathAndQuery + Signing.EmptyBodySha256))).ToLowerInvariant();
        Assert.Equal(expected, first.Signature);
    }

    [Theory]
    [InlineData("wss://device.example.invalid/ws/agent?token=synthetic")]
    [InlineData("wss://device.example.invalid/ws/agent?nonce=old")]
    [InlineData("wss://device.example.invalid/ws/agent#fragment")]
    [InlineData("https://device.example.invalid/ws/agent")]
    public void Endpoint_with_credentials_or_ambiguous_request_target_is_refused(string endpoint)
    {
        Assert.Throws<ArgumentException>(() => RealtimeClient.CreateHandshakeProof(new Uri(endpoint), new byte[32], DateTimeOffset.UnixEpoch));
    }
}
