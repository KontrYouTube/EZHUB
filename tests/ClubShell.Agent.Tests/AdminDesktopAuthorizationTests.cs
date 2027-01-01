using ClubShell.Agent.Ipc.Handlers;
using ClubShell.Agent.Watchdog;
using ClubShell.Contracts.Errors;
using ClubShell.Contracts.Ipc;
using ClubShell.Core.Abstractions;
using Microsoft.Extensions.Logging.Abstractions;

namespace ClubShell.Agent.Tests;

public sealed class AdminDesktopAuthorizationTests
{
    [Theory]
    [InlineData(true, false, true)]
    [InlineData(false, false, false)]
    [InlineData(true, true, false)]
    public async Task Existing_admin_session_requires_fresh_server_role_and_same_session(bool serverAdmin, bool switched, bool permitted)
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        Guid user = Guid.NewGuid(), club = Guid.NewGuid();
        var original = new AdminDesktopAuthorization.CurrentAdmin(user, club, 5);
        AdminDesktopAuthorization.CurrentAdmin? now = original;
        server.GetUserAsync(user, Arg.Any<CancellationToken>()).Returns(_ => {
            if (switched) now = new AdminDesktopAuthorization.CurrentAdmin(user,Guid.NewGuid(),5);
            return new ClubShell.Contracts.Users.User(user,"admin","Admin",null,serverAdmin?ClubShell.Contracts.Users.UserRole.Admin:ClubShell.Contracts.Users.UserRole.Member,ClubShell.Contracts.Wallet.Money.Uzs(0),0,0,DateTimeOffset.UtcNow,null,ClubShell.Contracts.Users.Locale.Ru,[]);
        });
        Func<Task> call=()=>AdminDesktopAuthorization.OpenCurrentAsync(()=>now,server,window,CancellationToken.None);
        if(permitted) await call(); else await call.Should().ThrowAsync<IpcException>();
        window.PrivateDesktop.Should().Be(permitted);
    }
    [Theory]
    [InlineData(false, "admin", true, ErrorCode.AgentOffline)]
    [InlineData(true, "ez5", false, ErrorCode.Unauthorized)]
    [InlineData(true, "cashier1", false, ErrorCode.Unauthorized)]
    [InlineData(true, "admin", false, ErrorCode.Unauthorized)]
    public async Task Refuses_unverified_or_offline_requests(bool online, string user, bool verified, ErrorCode expected)
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        server.VerifyClubAdminAsync(Arg.Any<SysAdminDesktopRequest>(), Arg.Any<CancellationToken>())
            .Returns(new ClubAdminVerification(verified));

        Func<Task> call = () => AdminDesktopAuthorization.OpenAsync(new SysAdminDesktopRequest(user, "test-secret"),
            online, () => 5, server, window, CancellationToken.None);
        (await call.Should().ThrowAsync<IpcException>()).Which.Error.Code.Should().Be(expected);
        window.IsActive.Should().BeFalse();
    }

    [Theory]
    [InlineData("", "test-secret")]
    [InlineData("   ", "test-secret")]
    [InlineData("012345678901234567890123456789012", "test-secret")]
    [InlineData("second-admin", "")]
    public async Task Invalid_credential_shape_never_reaches_the_server(string username, string password)
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        Func<Task> call = () => AdminDesktopAuthorization.OpenAsync(new SysAdminDesktopRequest(username, password),
            true, () => 5, server, window, CancellationToken.None);
        (await call.Should().ThrowAsync<IpcException>()).Which.Error.Code.Should().Be(ErrorCode.Unauthorized);
        await server.DidNotReceive().VerifyClubAdminAsync(Arg.Any<SysAdminDesktopRequest>(), Arg.Any<CancellationToken>());
        window.IsActive.Should().BeFalse();
    }

    [Fact]
    public async Task Session_switch_during_verification_cannot_authorize_the_new_session()
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        int session = 5;
        server.VerifyClubAdminAsync(Arg.Any<SysAdminDesktopRequest>(), Arg.Any<CancellationToken>())
            .Returns(_ => { session = 7; return new ClubAdminVerification(true); });

        Func<Task> call = () => AdminDesktopAuthorization.OpenAsync(new SysAdminDesktopRequest("admin", "test-secret"),
            true, () => session, server, window, CancellationToken.None);
        (await call.Should().ThrowAsync<IpcException>()).Which.Error.Code.Should().Be(ErrorCode.Conflict);
        window.IsActive.Should().BeFalse();
    }

    [Theory]
    [InlineData("admin", "admin")]
    [InlineData("  second-admin  ", "second-admin")]
    public async Task Opens_only_the_current_windows_session_after_fresh_verification(string inputName, string expectedName)
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        server.VerifyClubAdminAsync(Arg.Any<SysAdminDesktopRequest>(), Arg.Any<CancellationToken>())
            .Returns(new ClubAdminVerification(true));
        var result = await AdminDesktopAuthorization.OpenAsync(new SysAdminDesktopRequest(inputName, "test-secret"),
            true, () => 5, server, window, CancellationToken.None);
        await server.Received(1).VerifyClubAdminAsync(Arg.Is<SysAdminDesktopRequest>(r => r.Username == expectedName && r.Password == "test-secret"), Arg.Any<CancellationToken>());
        window.IsActive.Should().BeTrue();
        window.Session.Should().Be(5u);
        result.Ok.Should().BeTrue();
        window.Until.Should().BeNull("successful private reauthorization has no time limit");
        window.OnSessionEnded(5);
        window.IsActive.Should().BeFalse();
    }

    [Theory]
    [InlineData("1234")]
    [InlineData("123456")]
    [InlineData("12a45")]
    [InlineData("１２３４５")]
    public async Task Invalid_exit_pin_shape_never_reaches_server(string pin)
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        Func<Task> call = () => AdminDesktopAuthorization.OpenPinAsync(new("", "", pin), () => 5, () => Guid.NewGuid(), server, window, CancellationToken.None);
        (await call.Should().ThrowAsync<IpcException>()).Which.Error.Code.Should().Be(ErrorCode.Unauthorized);
        await server.DidNotReceive().VerifyDesktopExitAsync(Arg.Any<DesktopExitVerification>(), Arg.Any<CancellationToken>());
        window.IsActive.Should().BeFalse();
    }

    [Theory]
    [InlineData(false, false, false, false)]
    [InlineData(true, true, false, false)]
    [InlineData(true, false, true, false)]
    [InlineData(true, false, false, true)]
    [InlineData(true, false, false, false)]
    public async Task Pin_only_grants_original_signed_in_session(bool verified, bool switchWindows, bool revokeClub, bool cancelled)
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        Guid initial = Guid.NewGuid();
        Guid? club = initial;
        int? windows = 5;
        using var cancel = new CancellationTokenSource();
        server.VerifyDesktopExitAsync(Arg.Any<DesktopExitVerification>(), Arg.Any<CancellationToken>())
            .Returns(_ => { if (switchWindows) windows = 7; if (revokeClub) club = null; if (cancelled) cancel.Cancel(); return new ClubAdminVerification(verified); });
        Func<Task> call = () => AdminDesktopAuthorization.OpenPinAsync(new("", "", "01234"), () => windows, () => club, server, window, cancel.Token);
        if (cancelled) await call.Should().ThrowAsync<OperationCanceledException>();
        else if (!verified || switchWindows || revokeClub) await call.Should().ThrowAsync<IpcException>();
        else await call();
        window.IsActive.Should().Be(verified && !switchWindows && !revokeClub && !cancelled);
        await server.Received(1).VerifyDesktopExitAsync(Arg.Is<DesktopExitVerification>(r => r.Pin == "01234" && r.SessionId == initial && r.Purpose == "desktop-exit"), Arg.Any<CancellationToken>());
        await server.DidNotReceive().VerifyClubAdminAsync(Arg.Any<SysAdminDesktopRequest>(), Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Missing_active_club_session_cannot_authorize_pin()
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        Func<Task> call = () => AdminDesktopAuthorization.OpenPinAsync(new("", "", "01234"), () => 5, () => null, server, window, CancellationToken.None);
        await call.Should().ThrowAsync<IpcException>();
        await server.DidNotReceive().VerifyDesktopExitAsync(Arg.Any<DesktopExitVerification>(), Arg.Any<CancellationToken>());
        window.IsActive.Should().BeFalse();
    }

    [Fact]
    public async Task Unresponsive_pin_verification_fails_closed_at_deadline()
    {
        using var window = new AdminMaintenance(new SystemClock(new FakeTimeProvider(DateTimeOffset.UnixEpoch)), NullLogger<AdminMaintenance>.Instance);
        var server = Substitute.For<IServerClient>();
        Guid session = Guid.NewGuid();
        server.VerifyDesktopExitAsync(Arg.Any<DesktopExitVerification>(), Arg.Any<CancellationToken>())
            .Returns(async info => { await Task.Delay(Timeout.Infinite, info.Arg<CancellationToken>()); return new ClubAdminVerification(true); });
        Func<Task> call = () => AdminDesktopAuthorization.OpenPinAsync(new("", "", "01234"), () => 5, () => session, server, window, CancellationToken.None);
        await call.Should().ThrowAsync<OperationCanceledException>();
        window.IsActive.Should().BeFalse();
    }
}