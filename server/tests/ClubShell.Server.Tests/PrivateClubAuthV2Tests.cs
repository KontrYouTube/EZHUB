using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using ClubShell.Contracts.Pcs;
using ClubShell.Contracts.Serialization;
using ClubShell.Server.Auth;
using ClubShell.Server.Infrastructure;
using Microsoft.Extensions.DependencyInjection;

namespace ClubShell.Server.Tests;

public sealed class PrivateClubAuthV2Tests(PrivateClubFixture server) : IClassFixture<PrivateClubFixture>
{
    [Fact]
    public async Task Same_admin_password_for_web_and_many_pcs_without_revoking_other_sessions()
    {
        using var raw = server.CreateDefaultClient();
        async Task<JsonElement> Post(string path, object body, int status, string? token = null)
        {
            using var response = await raw.SendAsync(Staff.Request(HttpMethod.Post, path, token, body));
            return await Players.ReadAsync(response, status);
        }
        async Task<JsonElement> Get(string path, int status, string? token = null)
        {
            using var response = await raw.SendAsync(Staff.Request(HttpMethod.Get, path, token));
            return await Players.ReadAsync(response, status);
        }
        Assert.True((await Get("/private-bootstrap", 200)).GetProperty("required").GetBoolean());
        await Post("/private-login", new { username = "ez1", password = Players.Password }, 403);
        await Post("/private-bootstrap", new { ownerPin = Staff.CashierPin, password = Players.Password }, 403);
        var boot = await Post("/private-bootstrap", new { ownerPin = Staff.OwnerPin, password = Players.Password }, 200);
        var web1 = boot.GetProperty("token").GetString()!;
        Assert.Equal("admin", boot.GetProperty("staff").GetProperty("role").GetString());
        Assert.False((await Get("/private-bootstrap", 200)).GetProperty("required").GetBoolean());
        await Post("/private-bootstrap", new { ownerPin = Staff.OwnerPin, password = "new password" }, 403);
        await Post("/login", new { pin = Staff.OwnerPin }, 403);
        await Get("/staff", 403, web1);
        await Get("/network", 403, web1);
        await Get("/control", 403, web1);
        await Post("/staff", new { name = "another", role = "owner", pin = "1234" }, 403, web1);
        await Post("/club/api-key", new { }, 403, web1);
        await Post("/clients", new { username = "extra", role = "admin" }, 403, web1);
        using (var platform = await raw.GetAsync("/api/v1/platform/clubs"))
            Assert.Equal(403, (int)platform.StatusCode);
        var web2 = (await Post("/private-login", new { username = "admin", password = Players.Password }, 200)).GetProperty("token").GetString()!;
        await Post("/private-login", new { username = "admin", password = "wrong password" }, 401);
        var player = await Post("/private-accounts", new { username = "ez1", password = Players.Password }, 200, web1);
        var account = new TestPlayer(player.GetProperty("id").GetGuid(), "ez1");
        var a = await TestAgent.CreateAsync(server);
        var b = await TestAgent.CreateAsync(server);
        var c = await TestAgent.CreateAsync(server);
        Assert.Equal(403, (await c.RawPostAsync("/api/v1/auth/register", new { pcId=c.PcId, hwid=c.Hwid })).Status);
        Assert.Equal(403, (await c.RawPostAsync("/api/v1/auth/guest", new { pcId=c.PcId, hwid=c.Hwid })).Status);
        await Players.ExecuteAsync(server, "UPDATE pcs SET number=500 WHERE id = @PcId", new { c.PcId });
        var playerLogin = await c.LoginAsync(account);
        Assert.Equal("member", playerLogin.GetProperty("user").GetProperty("role").GetString());
        var network = new NetworkSnapshot("192.168.20.9", "100.64.1.9", [
            new NetworkAdapterSnapshot("Ethernet", "ethernet", "up", ["192.168.20.9"]),
            new NetworkAdapterSnapshot("Tailscale", "tailscale", "up", ["100.64.1.9"])
        ]);
        var heartbeat = JsonNode.Parse(TestAgent.Heartbeat(currentSessionId: playerLogin.GetProperty("session").GetProperty("id").GetGuid()))!.AsObject();
        heartbeat["network"] = JsonSerializer.SerializeToNode(network, JsonDefaults.Options);
        using (var beat = await c.SendAsync(HttpMethod.Post, c.Path("heartbeat"), heartbeat.ToJsonString()))
            Assert.Equal(200, (int)beat.StatusCode);
        var pcs = await Get("/pcs", 200, web1);
        var loggedPc = pcs.GetProperty("items").EnumerateArray().Single(x => x.GetProperty("id").GetGuid() == c.PcId);
        Assert.Equal("192.168.20.9", loggedPc.GetProperty("network").GetProperty("lanIpv4").GetString());
        Assert.Equal("100.64.1.9", loggedPc.GetProperty("network").GetProperty("tailscaleIpv4").GetString());
        Assert.Equal(2, loggedPc.GetProperty("network").GetProperty("adapters").GetArrayLength());
        var events = await Get("/private-events", 200, web1);
        Assert.Contains(events.GetProperty("items").EnumerateArray(), x => x.GetProperty("action").GetString()=="sessionOpen" && x.GetProperty("username").GetString()=="ez1");
        Assert.Contains(events.GetProperty("items").EnumerateArray(), x => x.GetProperty("action").GetString()=="privateAdminLogin" && x.GetProperty("username").GetString()=="admin");
        await Get("/private-events", 401, c.UserToken);
        var adminAccount = new TestPlayer(boot.GetProperty("staff").GetProperty("id").GetGuid(), "admin");
        var first = await a.LoginAsync(adminAccount);
        var second = await b.LoginAsync(adminAccount);
        Assert.NotEqual(first.GetProperty("session").GetProperty("id").GetGuid(), second.GetProperty("session").GetProperty("id").GetGuid());
        Assert.Equal(2, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM sessions WHERE user_id=@Id AND state <> 'ended'", new { adminAccount.Id }));
        Assert.Equal(2, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM user_tokens WHERE user_id=@Id", new { adminAccount.Id }));
        Assert.Equal("admin", (await Get("/me", 200, web1)).GetProperty("staff").GetProperty("role").GetString());
        Assert.Equal("admin", (await Get("/me", 200, web2)).GetProperty("staff").GetProperty("role").GetString());
        await Get("/overview", 401, c.UserToken);
        await Post("/logout", new { }, 200, web1);
        await Get("/me", 401, web1);
        await Get("/me", 200, web2);
        using (var logout = await a.PostAsync("/api/v1/auth/logout", new { reason = "user" }))
            Assert.Equal(204, (int)logout.StatusCode);
        Assert.Equal(1, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM sessions WHERE user_id=@Id AND state <> 'ended'", new { adminAccount.Id }));
        await Get("/me", 200, web2);

        var originalPlayerToken = c.UserToken!;
        await Post("/private-accounts", new { username = "ez1", password = Players.Password }, 200, web2);
        var userTokens = server.Services.GetRequiredService<UserTokens>();
        Assert.Null((await userTokens.ValidateAsync(originalPlayerToken, c.PcId)).User);
        Assert.Equal(403, (await c.RawPostAsync(c.Path($"players/{account.Id}/token"), new { })).Status);
        await c.LoginAsync(account);
        server.Clock.Advance(TimeSpan.FromDays(2));
        await server.Services.GetRequiredService<MaintenanceWorker>().RunOnceAsync();
        Assert.Equal(adminAccount.Id, (await userTokens.ValidateAsync(b.UserToken!, b.PcId)).User?.UserId);
        Assert.Equal(account.Id, (await userTokens.ValidateAsync(c.UserToken!, c.PcId)).User?.UserId);
        Assert.Null((await userTokens.ValidateAsync(a.UserToken!, a.PcId)).User);
        await userTokens.SlideAsync(b.PcId);
        Assert.True((await userTokens.LiveOfPcAsync(b.PcId))?.ExpiresAt > server.Clock.GetUtcNow());
    }
}


public sealed class ExistingPrivateAdminTests(PrivateClubFixture server) : IClassFixture<PrivateClubFixture>
{
    [Fact]
    public async Task Existing_password_hash_and_player_data_are_preserved_and_legacy_staff_token_is_not_admin()
    {
        var admin = await Players.CreateAsync(server, 0, role: "admin");
        var player = await Players.CreateAsync(server, 0, role: "vip");
        await Players.ExecuteAsync(server, "UPDATE users SET username='admin' WHERE id=@Id", new { admin.Id });
        await Players.ExecuteAsync(server, "UPDATE users SET username='ez5' WHERE id=@Id", new { player.Id });
        // Compare only inside the isolated fixture; no credential hashes are output.
        var oldHash = await Players.ScalarAsync<string>(server, "SELECT password_hash FROM users WHERE id=@Id", new { player.Id });
        await PrivateClubAccounts.NormalizePlayersAsync(server.Services.GetRequiredService<Npgsql.NpgsqlDataSource>(), server.Services.GetRequiredService<ClubShell.Server.Agents.SessionsOptions>());
        Assert.Equal("member", await Players.ScalarAsync<string>(server, "SELECT role FROM users WHERE id=@Id", new { player.Id }));
        using var raw = server.CreateDefaultClient();
        using (var status = await raw.SendAsync(Staff.Request(HttpMethod.Get, "/private-bootstrap", null)))
            Assert.False((await Players.ReadAsync(status, 200)).GetProperty("required").GetBoolean());
        using (var denied = await raw.SendAsync(Staff.Request(HttpMethod.Post, "/private-bootstrap", null,
                   new { ownerPin=Staff.OwnerPin, password="not the existing password" })))
            Assert.Equal(403, (int)denied.StatusCode);
        using var login = await raw.SendAsync(Staff.Request(HttpMethod.Post, "/private-login", null,
            new { username="admin", password=Players.Password }));
        var web = (await Players.ReadAsync(login, 200)).GetProperty("token").GetString()!;
        using (var accounts = await raw.SendAsync(Staff.Request(HttpMethod.Get, "/private-accounts", web)))
        {
            var ez5 = (await Players.ReadAsync(accounts, 200)).GetProperty("items").EnumerateArray().Single(x => x.GetProperty("username").GetString()=="ez5");
            Assert.Equal(player.Id, ez5.GetProperty("id").GetGuid());
            Assert.True(ez5.GetProperty("passwordSet").GetBoolean());
        }
        Assert.Equal(oldHash, await Players.ScalarAsync<string>(server, "SELECT password_hash FROM users WHERE id=@Id", new { player.Id }));
        var legacyStaff = server.Services.GetRequiredService<StaffTokens>();
        var legacy = (await legacyStaff.LoginAsync(Staff.OwnerPin, null, null, null))!.Value;
        using (var rejected = await raw.SendAsync(Staff.Request(HttpMethod.Get, "/overview", legacy.Token)))
            Assert.Equal(401, (int)rejected.StatusCode);
        await legacyStaff.RevokeAsync(legacy.Token);
    }
}
