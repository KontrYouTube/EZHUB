using System.Net.Http.Json;
using System.Text.Json;
using ClubShell.Server.Sessions;
using Microsoft.Extensions.DependencyInjection;

namespace ClubShell.Server.Tests;

public sealed class PrivateClubFixture : ServerFixture
{
    public PrivateClubFixture() => Settings["Sessions:PrivateClub"] = "true";
}

public sealed class PrivateClubTests(PrivateClubFixture server) : IClassFixture<PrivateClubFixture>
{
    [Fact]
    public async Task Six_accounts_login_without_tariffs_or_balance_and_never_expire()
    {
        using var raw = server.CreateDefaultClient();
        using var bootstrap = await raw.SendAsync(Staff.Request(HttpMethod.Post, "/private-bootstrap", null,
            new { ownerPin = Staff.OwnerPin, password = Players.Password }));
        var adminLogin = await Players.ReadAsync(bootstrap, 200);
        var owner = adminLogin.GetProperty("token").GetString()!;
        using (var rejected = await raw.SendAsync(Staff.Request(HttpMethod.Post, "/private-accounts", null,
                   new { username = "admin", password = Players.Password })))
            Assert.Equal(401, (int)rejected.StatusCode);
        using (var invalid = await raw.SendAsync(Staff.Request(HttpMethod.Post, "/private-accounts", owner,
                   new { username = "stranger", password = Players.Password })))
            Assert.Equal(400, (int)invalid.StatusCode);

        var players = new List<TestPlayer>();
        foreach (var username in new[] { "ez1", "ez2", "ez3", "ez4", "ez5" })
        {
            using var response = await raw.SendAsync(Staff.Request(HttpMethod.Post, "/private-accounts", owner,
                new { username, password = Players.Password, role = "admin" }));
            var result = await Players.ReadAsync(response, 200);
            Assert.Equal(username, result.GetProperty("username").GetString());
            Assert.Equal(username == "admin" ? "admin" : "member", result.GetProperty("role").GetString());
            players.Add(new TestPlayer(result.GetProperty("id").GetGuid(), username));
        }
        players.Add(new TestPlayer(adminLogin.GetProperty("staff").GetProperty("id").GetGuid(), "admin"));
        using (var listed = await raw.SendAsync(Staff.Request(HttpMethod.Get, "/private-accounts", owner)))
            Assert.Equal(6, (await Players.ReadAsync(listed, 200)).GetProperty("items").GetArrayLength());
        await Players.ExecuteAsync(server, "UPDATE tariffs SET deleted_at = now()");
        var agents = new List<TestAgent>();
        foreach (var player in players)
        {
            var a = await TestAgent.CreateAsync(server);
            // Reserve this named seat for the test; existing seed PC numbering is immaterial.
            if (player.Username != "admin")
                await Players.ExecuteAsync(server, "UPDATE pcs SET number = number + 100 WHERE number = @number; UPDATE pcs SET number = @number WHERE id = @PcId",
                    new { number = int.Parse(player.Username[2..]), a.PcId });
            if (player.Username == "ez1")
            {
                // Legacy commercial data remains, even though no financial operations run after the mode switch.
                await Players.ExecuteAsync(server, """
                    INSERT INTO sessions(id,club_id,pc_id,user_id,tariff_id,state,is_prepaid,origin,started_at,running_since,
                    last_transition_at,price_per_hour_snapshot,day_pct,discount_pct,created_at,updated_at)
                    SELECT @id,club_id,id,@userId,@tariff,'active',false,'kiosk',@now,@now,@now,100000,100,0,@now,@now
                    FROM pcs WHERE id = @PcId
                    """, new { id = Guid.NewGuid(), a.PcId, userId = player.Id, tariff = Players.Standard, now = server.Clock.GetUtcNow().AddHours(-1) });
                await server.Services.GetRequiredService<SessionService>().CloseLegacySessionsAsync();
                Assert.Equal(1, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM sessions WHERE user_id = @Id AND state = 'ended' AND NOT private_session AND charged_total=0", new { player.Id }));
                // Authentication is independent even of the old compatibility wallet row.
                await Players.ExecuteAsync(server, "DELETE FROM wallets WHERE user_id = @Id", new { player.Id });
            }
            var login = await a.LoginAsync(player);
            var session = login.GetProperty("session");
            Assert.Equal("active", session.GetProperty("state").GetString());
            Assert.Equal(-1, session.GetProperty("secondsLeft").GetInt32());
            Assert.False(session.GetProperty("isPrepaid").GetBoolean());
            Assert.False(session.TryGetProperty("endsAt", out var end) && end.ValueKind != JsonValueKind.Null);
            Assert.Equal(0, await Players.BalanceAsync(server, player.Id));
            Assert.Equal(1, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM sessions WHERE user_id = @Id AND state <> 'ended' AND private_session AND tariff_id IS NULL", new { player.Id }));
            Assert.Equal(player.Username == "admin" ? "admin" : "member", login.GetProperty("user").GetProperty("role").GetString());
            agents.Add(a);
        }

        var first = agents[0];
        var config = await first.RawGetAsync(first.Path("config"));
        Assert.Equal(200, config.Status);
        Assert.True(config.Body.GetProperty("session").GetProperty("privateClub").GetBoolean());
        Assert.True(config.Body.GetProperty("offline").GetProperty("privateClub").GetBoolean());
        var original = await Players.ScalarAsync<Guid>(server, "SELECT id FROM sessions WHERE pc_id = @PcId AND state <> 'ended'", new { first.PcId });
        Assert.Equal(original, (await first.LoginAsync(players[0])).GetProperty("session").GetProperty("id").GetGuid());
        Assert.Equal(409, (await first.RawPostAsync("/api/v1/auth/login", new { kind = "password", username = "ez2", password = Players.Password, pcId = first.PcId, hwid = first.Hwid })).Status);
        Assert.Equal(403, (await first.RawGetAsync($"/api/v1/wallet/{players[0].Id}/balance")).Status);
        Assert.Equal(403, (await first.RawPostAsync("/api/v1/sessions/quote", new { pcId = first.PcId, userId = players[0].Id, tariffId = Players.Standard })).Status);
        Assert.Equal(0, (await first.RawGetAsync("/api/v1/tariffs")).Body.GetProperty("items").GetArrayLength());
        Assert.Equal(403, (await first.RawPostAsync("/api/v1/auth/admin-verify", new { username = "ez1", password = Players.Password })).Status);
        Assert.Equal(401, (await first.RawPostAsync("/api/v1/auth/admin-verify", new { username = "admin", password = "wrong password" })).Status);
        var admin = await first.RawPostAsync("/api/v1/auth/admin-verify", new { username = "admin", password = Players.Password });
        Assert.Equal(200, admin.Status);
        Assert.True(admin.Body.GetProperty("verified").GetBoolean());
        await Players.ExecuteAsync(server, "UPDATE users SET role = 'member' WHERE id = @id", new { id = players[5].Id });
        Assert.Equal(403, (await first.RawPostAsync("/api/v1/auth/admin-verify", new { username = "admin", password = Players.Password })).Status);
        await Players.ExecuteAsync(server, "UPDATE users SET role = 'admin', banned=true WHERE id = @id", new { id = players[5].Id });
        Assert.Equal(403, (await first.RawPostAsync("/api/v1/auth/admin-verify", new { username = "admin", password = Players.Password })).Status);
        await Players.ExecuteAsync(server, "UPDATE users SET banned=false WHERE id = @id", new { id = players[5].Id });
        Assert.Equal(players[0].Id, await Players.ScalarAsync<Guid>(server, "SELECT user_id FROM sessions WHERE pc_id = @PcId AND state <> 'ended'", new { first.PcId }));
        var call = await Calls.CallAsync(first, Calls.Body(first, server.Clock.GetUtcNow(), "technical"));
        Assert.Equal("ez1", await Players.ScalarAsync<string>(server, "SELECT user_name FROM admin_calls WHERE id = @id AND pc_number = 1", new { id = call.GetProperty("ticketId").GetGuid() }));
        using (var overview = await raw.SendAsync(Staff.Request(HttpMethod.Get, "/overview", owner)))
        {
            var data = await Players.ReadAsync(overview, 200);
            var seat = data.GetProperty("seats").EnumerateArray().Single(s => s.GetProperty("pc").GetProperty("id").GetGuid() == first.PcId);
            Assert.Equal("ez1", seat.GetProperty("user").GetProperty("displayName").GetString());
            Assert.Equal(0, data.GetProperty("tariffs").GetArrayLength());
            Assert.Equal(0, data.GetProperty("guestDebts").GetArrayLength());
        }
        using (var logout = await first.PostAsync("/api/v1/auth/logout", new { reason = "user" }))
            Assert.Equal(204, (int)logout.StatusCode);
        Assert.NotEqual(original, (await first.LoginAsync(players[0])).GetProperty("session").GetProperty("id").GetGuid());
        server.Clock.Advance(TimeSpan.FromDays(7));
        await server.Services.GetRequiredService<SessionTickWorker>().RunOnceAsync();
        Assert.Equal(6, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM sessions WHERE state = 'active'"));
        Assert.Equal(0, await Players.ScalarAsync<int>(server, "SELECT count(*)::int FROM ledger_entries WHERE user_id = ANY(@ids)", new { ids = players.Select(p => p.Id).ToArray() }));
    }
}
