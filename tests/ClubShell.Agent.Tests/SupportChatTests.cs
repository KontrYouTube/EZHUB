using System.Net;
using System.Text;
using ClubShell.Agent.Games;
using ClubShell.Agent.Ipc;
using ClubShell.Agent.Ipc.Handlers;
using ClubShell.Agent.Server;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Errors;
using ClubShell.Contracts.Ipc;
using ClubShell.Contracts.Pcs;
using ClubShell.Contracts.Serialization;
using ClubShell.Contracts.Sessions;
using PlaySession = ClubShell.Contracts.Sessions.Session;
using ClubShell.Contracts.Users;
using ClubShell.Contracts.Wallet;
using ClubShell.Core.Abstractions;
using ClubShell.Core.Configuration;
using ClubShell.Core.Http;
using ClubShell.Core.Realtime;
using ClubShell.Core.Security;
using Microsoft.Extensions.Logging.Abstractions;

namespace ClubShell.Agent.Tests;

public sealed class SupportChatTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 30, 10, 0, 0, TimeSpan.Zero);

    [Fact]
    public void ExactOptInIsSignedAndCapabilityFrameIsNotGeneric()
    {
        var secret = new byte[32];
        var endpoint = new Uri("wss://device.example.invalid/ws/agent");
        var proof = RealtimeClient.CreateHandshakeProof(endpoint, secret, Now, supportChat: true);
        Assert.Matches(@"^\?nonce=[a-f0-9]{32}&supportChat=1$", proof.Uri.Query);
        Assert.Equal(Signing.Sign(secret, Now.ToUnixTimeSeconds(), "GET", proof.Uri.PathAndQuery, Signing.EmptyBodySha256), proof.Signature);
        var original = RealtimeClient.CreateHandshakeProof(endpoint, secret, Now);
        Assert.DoesNotContain("supportChat", original.Uri.Query);

        var epoch = Guid.NewGuid();
        string good = $$"""{"type":"supportChatReady","epoch":"{{epoch}}"}""";
        Assert.True(RealtimeClient.TryParseSupportChatReadyFrame(Encoding.UTF8.GetBytes(good), out var actual));
        Assert.Equal(epoch, actual);
        Assert.True(RealtimeClient.TryParseSupportChatReadyFrame(Encoding.UTF8.GetBytes(good.Replace("}", ""","name":"message"}""")), out actual));
        Assert.Null(actual);
        Assert.False(RealtimeClient.TryParseSupportChatReadyFrame("""{"type":"command","name":"supportChatReady"}"""u8.ToArray(), out actual));
    }


    [Fact]
    public void RollbackRetriesOnlyOptionalSigned401WithSameCredentialsAndFreshNonce()
    {
        var endpoint = new Uri("wss://device.example.invalid/ws/agent");
        Assert.True(RealtimeClient.AllowsSignedSupportFallback(endpoint, true, HttpStatusCode.Unauthorized, true, false));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(endpoint, false, HttpStatusCode.Unauthorized, true, false));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(endpoint, true, HttpStatusCode.Forbidden, true, false));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(endpoint, true, HttpStatusCode.BadGateway, true, false));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(endpoint, true, HttpStatusCode.Unauthorized, false, false));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(endpoint, true, HttpStatusCode.Unauthorized, true, true));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(new Uri("ws://device.example.invalid/ws/agent"), true, HttpStatusCode.Unauthorized, true, false));
        Assert.False(RealtimeClient.AllowsSignedSupportFallback(new Uri("wss://device.example.invalid/ws/other"), true, HttpStatusCode.Unauthorized, true, false));
        var secret = new byte[32];
        var attempted = RealtimeClient.CreateHandshakeProof(endpoint, secret, Now, supportChat: true);
        var retry = RealtimeClient.CreateHandshakeProof(endpoint, secret, Now, supportChat: false);
        Assert.Matches(@"^\?nonce=[a-f0-9]{32}$", retry.Uri.Query);
        Assert.NotEqual(attempted.Uri.Query.Split('&')[0], retry.Uri.Query);
        Assert.Equal(Signing.Sign(secret, Now.ToUnixTimeSeconds(), "GET", retry.Uri.PathAndQuery, Signing.EmptyBodySha256), retry.Signature);
    }

    [Fact]
    public async Task SignedTransportUsesExactSocketAndUserNoRetriesOrTarget()
    {
        var agent = new AgentTokens(Guid.NewGuid(), "agent-fixture", "refresh-fixture", Convert.ToBase64String(new byte[32]), Now.AddHours(1));
        var user = new UserTokens(Guid.NewGuid(), "guest-token-fixture", "user-refresh", Now.AddHours(1));
        UserTokens activeUser = user;
        var store = Substitute.For<ITokenStore>();
        store.Agent.Returns(agent);
        store.User.Returns(_ => activeUser);
        var settings = new AgentSettings();
        settings.Server.BaseUrl = "https://device.example.invalid/api/v1";
        settings.Session.PrivateClub = true;
        var sid = Guid.NewGuid();
        var epoch = Guid.NewGuid();
        var handler = new FixtureHttp(agent, user, epoch, sid);
        using var http = new HttpClient(handler);
        var factory = Substitute.For<IHttpClientFactory>();
        factory.CreateClient(Arg.Any<string>()).Returns(http);
        using var server = new ServerClient(factory, store,
            new ClubKeyStore("unused-fixture", Substitute.For<ITokenProtector>(), NullLogger<ClubKeyStore>.Instance),
            new Hwid(Substitute.For<IHardwareIdSource>(), "unused-fixture"), new SystemClock(new FakeTimeProvider(Now)),
            TestSupport.Monitor(settings), NullLogger<ServerClient>.Instance);

        Assert.Equal(sid, (await server.SupportChatAsync(agent, user, epoch, null, default)).SessionId);
        var message = new SupportChatSend(Guid.NewGuid(), "synthetic fixture <literal>");
        Assert.Equal(sid, (await server.SupportChatAsync(agent, user, epoch, message, default)).SessionId);
        Assert.Equal(new[] { "", JsonDefaults.Serialize(message) }, handler.Bodies);
        // Heartbeat can slide expiry during a read without changing either credential.
        handler.AfterSend = () => activeUser = user with { ExpiresAt = Now.AddHours(2) };
        Assert.Equal(sid, (await server.SupportChatAsync(agent, user, epoch, null, default)).SessionId);
        handler.AfterSend = null;
        Assert.Equal(sid, (await server.SupportChatAsync(agent, user with { ExpiresAt = Now.AddSeconds(-1) }, epoch, null, default)).SessionId);
        activeUser = user with { ExpiresAt = Now.AddSeconds(-1) };
        await Assert.ThrowsAsync<ServerApiException>(() => server.SupportChatAsync(agent, user, epoch, message, default));
        activeUser = user with { AccessToken = "another-token" };
        await Assert.ThrowsAsync<ServerApiException>(() => server.SupportChatAsync(agent, user, epoch, message, default));
        Assert.Equal(4, handler.Bodies.Count);
        activeUser = user;
        handler.AfterSend = () => activeUser = user with { AccessToken = "rotated-during-read" };
        await Assert.ThrowsAsync<ServerApiException>(() => server.SupportChatAsync(agent, user, epoch, null, default));
        Assert.Equal(5, handler.Bodies.Count);
        activeUser = user;
        handler.AfterSend = () => activeUser = user with { RefreshToken = "rotated-refresh-during-read" };
        await Assert.ThrowsAsync<ServerApiException>(() => server.SupportChatAsync(agent, user, epoch, null, default));
        Assert.Equal(6, handler.Bodies.Count);
        activeUser = user;
        handler.AfterSend = null;
        handler.Status = HttpStatusCode.Unauthorized;
        await Assert.ThrowsAsync<ServerApiException>(() => server.SupportChatAsync(agent, user, epoch, message, default));
        Assert.Equal(7, handler.Bodies.Count);
        settings.Server.SigningEnabled = false;
        await Assert.ThrowsAsync<ServerApiException>(() => server.SupportChatAsync(agent, user, epoch, message, default));
        Assert.Equal(7, handler.Bodies.Count);
    }

    [Fact]
    public async Task DispatcherRejectsStaleQueuedGuestAndForeignHistory()
    {
        var fixture = new ChatFixture();
        Assert.Equal(IpcAuthLevel.Session, fixture.Dispatcher.RequiredAuth(SupportChatProtocol.List));
        Assert.Equal(IpcAuthLevel.Session, fixture.Dispatcher.RequiredAuth(SupportChatProtocol.Send));
        var current = fixture.Context();
        var ok = await fixture.Dispatcher.DispatchAsync(current,
            IpcEnvelope.Request(SupportChatProtocol.List, new SupportChatListRequest(fixture.Session.Id)), default);
        Assert.False(ok.IsError);
        Assert.Equal(fixture.Session.Id, ok.PayloadAs<SupportChatHistory>()!.SessionId);
        Assert.Equal("fixture-message", ok.PayloadAs<SupportChatHistory>()!.Messages.Single().Text);
        fixture.Server.ClearReceivedCalls();
        var stale = await fixture.Dispatcher.DispatchAsync(current,
            IpcEnvelope.Request(SupportChatProtocol.Send, new SupportChatSendRequest(Guid.NewGuid(), Guid.NewGuid(), "stale")), default);
        Assert.Equal(ErrorCode.SessionNotActive, stale.Error?.Code);
        await fixture.Server.DidNotReceive().SupportChatAsync(Arg.Any<AgentTokens>(), Arg.Any<UserTokens>(), Arg.Any<Guid>(),
            Arg.Any<SupportChatSend?>(), Arg.Any<CancellationToken>());

        fixture.Response = new SupportChatHistory(Guid.NewGuid(), fixture.Response.Messages);
        var mismatch = await fixture.Dispatcher.DispatchAsync(current,
            IpcEnvelope.Request(SupportChatProtocol.List, new SupportChatListRequest(fixture.Session.Id)), default);
        Assert.Equal(ErrorCode.SessionNotActive, mismatch.Error?.Code);
        Assert.Null(mismatch.Payload);
    }

    [Fact]
    public async Task DispatcherDiscardsHistoryAfterTransientLogoutOrSocketReplacement()
    {
        var fixture = new ChatFixture();
        var current = fixture.Context();
        var list = IpcEnvelope.Request(SupportChatProtocol.List, new SupportChatListRequest(fixture.Session.Id));
        fixture.DuringCall = () =>
        {
            fixture.Users.Clear();
            fixture.Users.Set(fixture.User, Now.AddHours(1), ConnectivityState.Online);
        };
        var stale = await fixture.Dispatcher.DispatchAsync(current, list, default);
        Assert.Equal(ErrorCode.SessionNotActive, stale.Error?.Code);
        Assert.Null(stale.Payload);

        fixture.DuringCall = () => fixture.Socket = new SupportChatConnection(fixture.Socket.Epoch, fixture.Socket.Credentials, CancellationToken.None);
        var swapped = await fixture.Dispatcher.DispatchAsync(fixture.Context(), list, default);
        Assert.Equal(ErrorCode.SessionNotActive, swapped.Error?.Code);
        Assert.Null(swapped.Payload);
        fixture.DuringCall = null;

        fixture.SessionService.State.Returns(SessionState.Locked);
        var locked = await fixture.Dispatcher.DispatchAsync(fixture.Context(), list, default);
        Assert.Equal(ErrorCode.SessionNotActive, locked.Error?.Code);
    }

    [Fact]
    public async Task DispatcherAcceptsHeartbeatExpirySlideButRejectsActualCredentialRotation()
    {
        var fixture = new ChatFixture();
        var list = IpcEnvelope.Request(SupportChatProtocol.List, new SupportChatListRequest(fixture.Session.Id));
        fixture.DuringCall = () =>
        {
            fixture.Player = fixture.Player with { ExpiresAt = Now.AddHours(2) };
            fixture.Users.ExtendTo(fixture.User.Id, Now.AddHours(2));
        };
        var renewed = await fixture.Dispatcher.DispatchAsync(fixture.Context(), list, default);
        Assert.False(renewed.IsError);
        Assert.Equal(fixture.Session.Id, renewed.PayloadAs<SupportChatHistory>()!.SessionId);
        fixture.DuringCall = () => fixture.Player = fixture.Player with { RefreshToken = "rotated" };
        var denied = await fixture.Dispatcher.DispatchAsync(fixture.Context(), list, default);
        Assert.Equal(ErrorCode.SessionNotActive, denied.Error?.Code);
        Assert.Null(denied.Payload);
    }
    private sealed class ChatFixture
    {
        public readonly IServerClient Server = Substitute.For<IServerClient>();
        public readonly ISessionService SessionService = Substitute.For<ISessionService>();
        public readonly ShellUserContext Users = new();
        public readonly User User = new(Guid.NewGuid(), "fixture", "fixture", null, UserRole.Member,
            Money.Uzs(0), 0, 0, Now, null, Locale.Ru, []);
        public readonly PlaySession Session;
        public readonly MessageDispatcher Dispatcher;
        public SupportChatConnection Socket;
        public UserTokens Player;
        public SupportChatHistory Response;
        public Action? DuringCall;
        public ChatFixture()
        {
            var agent = new AgentTokens(Guid.NewGuid(), "agent-fixture", "refresh", Convert.ToBase64String(new byte[32]), Now.AddHours(1));
            Player = new UserTokens(User.Id, "user-fixture", "refresh", Now.AddHours(1));
            Socket = new SupportChatConnection(Guid.NewGuid(), agent, default);
            Session = new PlaySession(Guid.NewGuid(), User.Id, agent.PcId, SessionState.Active, Now, Now.AddHours(1), null,
                Guid.NewGuid(), 3600, 0, Money.Uzs(0), true, []);
            Response = new SupportChatHistory(Session.Id, [new(Guid.NewGuid(), "staff", "fixture-message", Now)]);
            Users.Set(User, Now.AddHours(1), ConnectivityState.Online);
            var tokens = Substitute.For<ITokenStore>();
            tokens.Agent.Returns(agent);
            tokens.User.Returns(_ => Player);
            SessionService.Current.Returns(Session);
            SessionService.State.Returns(SessionState.Active);
            SessionService.DiagnosticGeneration.Returns(2L);
            var link = Substitute.For<IServerLinkState>();
            link.PcId.Returns(agent.PcId);
            link.Connectivity.Returns(ConnectivityState.Online);
            link.SupportChat.Returns(_ => Socket);
            var kiosk = Substitute.For<IKioskSessionLocator>();
            kiosk.ActiveSessionId.Returns(1);
            var settings = new AgentSettings();
            settings.Session.PrivateClub = true;
            Server.ServerNow.Returns(Now);
            Server.SupportChatAsync(Arg.Any<AgentTokens>(), Arg.Any<UserTokens>(), Arg.Any<Guid>(), Arg.Any<SupportChatSend?>(), Arg.Any<CancellationToken>())
                .Returns(_ => { DuringCall?.Invoke(); return Task.FromResult(Response); });
            var handlers = new SupportChatHandlers(Server, link, SessionService, Users, tokens, kiosk, TestSupport.Monitor(settings));
            Dispatcher = new MessageDispatcher([handlers], new SystemClock(new FakeTimeProvider(Now)), NullLogger<MessageDispatcher>.Instance);
        }
        public IpcContext Context() => new(Guid.NewGuid(), IpcAuthLevel.Session, User, Session, 1, 1, static (_, _, _) => { });
    }

    private sealed class FixtureHttp(AgentTokens agent, UserTokens user, Guid epoch, Guid sessionId) : HttpMessageHandler
    {
        public List<string> Bodies { get; } = new();
        public HttpStatusCode Status { get; set; } = HttpStatusCode.OK;
        public Action? AfterSend { get; set; }
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            byte[] body = request.Content is null ? [] : await request.Content.ReadAsByteArrayAsync(cancellationToken);
            Assert.Equal($"/api/v1/agents/{agent.PcId:D}/support-chat/{epoch:D}", request.RequestUri!.PathAndQuery);
            Assert.Equal(agent.AccessToken, request.Headers.Authorization?.Parameter);
            Assert.Equal(user.AccessToken, request.Headers.GetValues("X-User-Token").Single());
            var timestamp = long.Parse(request.Headers.GetValues(Signing.TimestampHeader).Single(), System.Globalization.CultureInfo.InvariantCulture);
            Assert.Equal(Signing.Sign(agent.DecodeSigningSecret(), timestamp, request.Method.Method,
                request.RequestUri.PathAndQuery, Signing.Sha256Hex(body)), request.Headers.GetValues(Signing.SignatureHeader).Single());
            Bodies.Add(Encoding.UTF8.GetString(body));
            AfterSend?.Invoke();
            var history = new SupportChatHistory(sessionId, [new(Guid.NewGuid(), "staff", "fixture-message", Now)]);
            return new HttpResponseMessage(Status) { Content = new StringContent(JsonDefaults.Serialize(history), Encoding.UTF8, "application/json") };
        }
    }
}
