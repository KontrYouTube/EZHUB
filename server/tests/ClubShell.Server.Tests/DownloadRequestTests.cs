using System.Net.Http.Json;
using System.Text.Json;
using ClubShell.Server.Realtime;
using Microsoft.Extensions.DependencyInjection;
using FluentMigrator.Runner;

namespace ClubShell.Server.Tests;

public sealed class DownloadRequestFixture : KestrelServerFixture
{
    public DownloadRequestFixture()
    {
        Settings["Sessions:PrivateClub"] = "true";
        Settings["Realtime:PingSec"] = "600";
    }
}

public sealed class DownloadRequestTests(DownloadRequestFixture server) : IClassFixture<DownloadRequestFixture>
{
    private const string Route = "/api/v1/downloads/requests";
    private const string Fingerprint = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    [Fact]
    public async Task Authorization_is_bound_to_exact_file_device_login_session_and_connection()
    {
        var admin = await Players.CreateAsync(server, balance: 0, role: "admin");
        var player = await Players.CreateAsync(server, balance: 0);
        await Players.ExecuteAsync(server, "UPDATE users SET username='admin' WHERE id=@id", new { id = admin.Id });
        await Players.ExecuteAsync(server, "UPDATE users SET username='ez5' WHERE id=@id", new { id = player.Id });
        player = player with { Username = "ez5" };

        var agent = await TestAgent.CreateAsync(server);
        await Players.ExecuteAsync(server, "UPDATE pcs SET number = number+100 WHERE number=5; UPDATE pcs SET number=5 WHERE id=@id", new { id = agent.PcId });
        var signed = await agent.LoginAsync(player);
        var sessionId = signed.GetProperty("session").GetProperty("id").GetGuid();

        object Body(Guid id) => new { requestId = id, sessionId, fingerprint = Fingerprint, fileName = "setup.zip", sizeBytes = 1234, domain = "example.com", lanIpv4 = "192.168.1.20", tailscaleIpv4 = "100.100.1.20" };
        var first = Guid.NewGuid();
        var disconnected = await agent.RawPostAsync(Route, Body(first));
        Assert.Equal(409, disconnected.Status);

        using var socket = await WsTestSocket.ConnectAsync(server, agent.AccessToken);
        var hub = server.Services.GetRequiredService<AgentSocketHub>();
        await Wait.UntilAsync(() => hub.IsConnected(agent.PcId));
        await Task.Delay(100);
        var created = await agent.RawPostAsync(Route, Body(first));
        Assert.Equal(201, created.Status);
        Assert.Equal("pending", created.Body.GetProperty("status").GetString());
        Assert.Equal("zip", created.Body.GetProperty("extension").GetString());
        Assert.False(created.Body.TryGetProperty("fingerprint", out _));
        Assert.Equal(409, (await agent.RawPostAsync(Route, Body(first))).Status);
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{first}/consume", new { fingerprint = Fingerprint })).Status);
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{first}/result", new { status = "completed", bytes = 1234 })).Status);
        Assert.Equal(403, (await agent.RawPostAsync($"{Route}/{first}/local-approve", new { username = "ez5", password = Players.Password })).Status);
        Assert.Equal(401, (await agent.RawPostAsync($"{Route}/{first}/local-approve", new { username = "admin", password = "incorrect" })).Status);
        var approved = await agent.RawPostAsync($"{Route}/{first}/local-approve", new { username = "admin", password = Players.Password });
        Assert.Equal(200, approved.Status);
        Assert.Equal("approved", approved.Body.GetProperty("status").GetString());
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{first}/consume", new { fingerprint = new string('f',64) })).Status);

        var races = await Task.WhenAll(Enumerable.Range(0, 2).Select(_ => agent.RawPostAsync($"{Route}/{first}/consume", new { fingerprint = Fingerprint })));
        Assert.Single(races, x => x.Status == 200 && x.Body.GetProperty("status").GetString() == "consumed");
        Assert.Single(races, x => x.Status == 409);

        // Actual transfer can last longer than the unused approval's TTL; its report is still bound and write-once.
        server.Clock.Advance(TimeSpan.FromSeconds(121));
        var reported = await agent.RawPostAsync($"{Route}/{first}/result", new { status = "completed", bytes = 1234 });
        Assert.Equal(200, reported.Status);
        Assert.Equal("consumed", reported.Body.GetProperty("status").GetString());
        Assert.Equal("completed", reported.Body.GetProperty("resultStatus").GetString());
        Assert.Equal(1234, reported.Body.GetProperty("resultBytes").GetInt64());
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{first}/result", new { status = "failed", bytes = 1 })).Status);

        var second = Guid.NewGuid();
        Assert.Equal(201, (await agent.RawPostAsync(Route, Body(second))).Status);
        Assert.Equal(200, (await agent.RawPostAsync($"{Route}/{second}/local-approve", new { username = "admin", password = Players.Password })).Status);
        using var replacement = await WsTestSocket.ConnectAsync(server, agent.AccessToken);
        await Task.Delay(100);
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{second}/consume", new { fingerprint = Fingerprint })).Status);
        Assert.Equal("cancelled", (await agent.RawGetAsync($"{Route}/{second}")).Body.GetProperty("status").GetString());

        var third = Guid.NewGuid();
        Assert.Equal(201, (await agent.RawPostAsync(Route, Body(third))).Status);
        server.Clock.Advance(TimeSpan.FromSeconds(121));
        Assert.Equal("expired", (await agent.RawGetAsync($"{Route}/{third}")).Body.GetProperty("status").GetString());
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{third}/consume", new { fingerprint = Fingerprint })).Status);
        // The unified web administrator, not a legacy cashier/agent API credential, may decide remotely.
        using var web = server.CreateDefaultClient();
        using var webLogin = await web.PostAsJsonAsync("/api/v1/admin/private-login", new { username = "admin", password = Players.Password });
        var loginBody = await Players.ReadAsync(webLogin, 200);
        var webToken = loginBody.GetProperty("token").GetString()!;
        var fourth = Guid.NewGuid();
        Assert.Equal(201, (await agent.RawPostAsync(Route, Body(fourth))).Status);
        using (var denied = await web.SendAsync(Staff.Request(HttpMethod.Post, $"/download-requests/{fourth}/deny", webToken, new { })))
            Assert.Equal("denied", (await Players.ReadAsync(denied, 200)).GetProperty("status").GetString());
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{fourth}/consume", new { fingerprint = Fingerprint })).Status);

        var fifth = Guid.NewGuid();
        Assert.Equal(201, (await agent.RawPostAsync(Route, Body(fifth))).Status);
        using (var remoteApproved = await web.SendAsync(Staff.Request(HttpMethod.Post, $"/download-requests/{fifth}/approve", webToken, new { })))
            Assert.Equal("approved", (await Players.ReadAsync(remoteApproved, 200)).GetProperty("status").GetString());

        // A different authenticated PC cannot see or consume the original request even if it knows the ID/fingerprint.
        var otherPlayer = await Players.CreateAsync(server, balance: 0);
        await Players.ExecuteAsync(server, "UPDATE users SET username='ez1' WHERE id=@id", new { id = otherPlayer.Id });
        otherPlayer = otherPlayer with { Username = "ez1" };
        var other = await TestAgent.CreateAsync(server);
        await other.LoginAsync(otherPlayer);
        Assert.Equal(404, (await other.RawGetAsync($"{Route}/{fifth}")).Status);
        Assert.Equal(404, (await other.RawPostAsync($"{Route}/{fifth}/consume", new { fingerprint = Fingerprint })).Status);
        Assert.Equal(404, (await other.RawPostAsync($"{Route}/{first}/result", new { status = "completed", bytes = 1234 })).Status);

        // Reissuing a player token, even for the same PC/account/session, invalidates the pending capability.
        var originalToken = agent.UserToken;
        await agent.LoginAsync(player);
        Assert.NotEqual(originalToken, agent.UserToken);
        Assert.Equal("cancelled", (await agent.RawGetAsync($"{Route}/{fifth}")).Body.GetProperty("status").GetString());
        Assert.Equal(409, (await agent.RawPostAsync($"{Route}/{fifth}/consume", new { fingerprint = Fingerprint })).Status);

        using (var list = await web.SendAsync(Staff.Request(HttpMethod.Get, "/download-requests", webToken)))
        {
            var items = (await Players.ReadAsync(list, 200)).GetProperty("items");
            Assert.Equal(5, items.GetArrayLength());
            Assert.All(items.EnumerateArray(), item =>
            {
                Assert.False(item.TryGetProperty("fingerprint", out _));
                Assert.False(item.TryGetProperty("loginTokenHash", out _));
                Assert.False(item.TryGetProperty("connectionEpoch", out _));
                Assert.False(item.TryGetProperty("url", out _));
                Assert.Equal("setup.zip", item.GetProperty("fileName").GetString());
                Assert.Equal("example.com", item.GetProperty("domain").GetString());
            });
        }

        var sixth = Guid.NewGuid();
        Assert.Equal(201, (await agent.RawPostAsync(Route, Body(sixth))).Status);
        Assert.Equal("cancelled", (await agent.RawPostAsync($"{Route}/{sixth}/cancel", new { })).Body.GetProperty("status").GetString());
        using (var afterCancel = await web.SendAsync(Staff.Request(HttpMethod.Post, $"/download-requests/{sixth}/approve", webToken, new { })))
            Assert.Equal(409, (int)afterCancel.StatusCode);

        var seventh = Guid.NewGuid();
        Assert.Equal(201, (await agent.RawPostAsync(Route, Body(seventh))).Status);
        Assert.Equal(200, (await agent.RawPostAsync($"{Route}/{seventh}/local-approve", new { username = "admin", password = Players.Password })).Status);
        Assert.Equal(204, (await agent.RawPostAsync("/api/v1/auth/logout", new { reason = "user" })).Status);
        Assert.Equal(401, (await agent.RawPostAsync($"{Route}/{seventh}/consume", new { fingerprint = Fingerprint })).Status);
        using (var afterLogout = await web.SendAsync(Staff.Request(HttpMethod.Get, "/download-requests", webToken)))
        {
            var items = (await Players.ReadAsync(afterLogout, 200)).GetProperty("items");
            Assert.Equal("cancelled", items.EnumerateArray().Single(r => r.GetProperty("id").GetGuid() == seventh).GetProperty("status").GetString());
        }

        Assert.Equal(0, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM download_requests WHERE status='approved'"));
        Assert.Equal(1, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM download_request_events WHERE action='consumed'"));
        Assert.Equal(1, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM download_request_events WHERE action='downloadCompleted'"));
        Assert.Equal(5, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM download_request_events WHERE action IN ('approved','denied') AND actor_kind='admin'"));
        // A real audit trail cannot be discarded by migration rollback; the empty migration fixture can roll back.
        using var migrationScope = server.Services.CreateScope();
        var runner = migrationScope.ServiceProvider.GetRequiredService<IMigrationRunner>();
        var guarded = Assert.ThrowsAny<Exception>(() => runner.MigrateDown(2026122605));
        Assert.Contains("Download result audit history exists", guarded.ToString(), StringComparison.Ordinal);
        Assert.Equal(1, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM download_request_events WHERE action='downloadCompleted'"));
    }
}