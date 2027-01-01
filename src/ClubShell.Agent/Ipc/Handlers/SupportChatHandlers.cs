using ClubShell.Agent.Games;
using ClubShell.Agent.Server;
using ClubShell.Contracts.Errors;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Ipc;
using ClubShell.Contracts.Pcs;
using ClubShell.Contracts.Sessions;
using ClubShell.Contracts.Users;
using ClubShell.Core.Abstractions;
using ClubShell.Core.Configuration;
using ClubShell.Core.Security;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Ipc.Handlers;

/// <summary>Private session-bound support transport. No arbitrary room id, offline queue or message cache.</summary>
public sealed class SupportChatHandlers(IServerClient server, IServerLinkState connection, ISessionService sessions,
    ShellUserContext users, ITokenStore tokens, IKioskSessionLocator kiosk, IOptionsMonitor<AgentSettings> settings) : IIpcHandlerGroup
{
    internal sealed record Binding(Guid UserId, Guid SessionId, int WtsSessionId,
        long UserGeneration, long SessionGeneration, SupportChatConnection Socket, UserTokens Player);

    /// <inheritdoc />
    public void Register(MessageDispatcher dispatcher)
    {
        dispatcher.Register<SupportChatListRequest, SupportChatHistory>(SupportChatProtocol.List,
            (context, request, ct) => ExchangeAsync(context, request.SessionId, null, ct), IpcAuthLevel.Session);
        dispatcher.Register<SupportChatSendRequest, SupportChatHistory>(SupportChatProtocol.Send,
            (context, request, ct) => ExchangeAsync(context, request.SessionId, new(request.Id, request.Text), ct), IpcAuthLevel.Session);
    }

    internal Binding? TryCapture(IpcContext context)
    {
        try { return Capture(context); }
        catch (IpcException) { return null; }
    }

    private Binding Capture(IpcContext context)
    {
        if (!settings.CurrentValue.Session.PrivateClub || !settings.CurrentValue.Server.SigningEnabled)
            throw IpcError.Forbidden("Support chat is unavailable").ToException();
        if (connection.Connectivity != ConnectivityState.Online || connection.SupportChat is not { } socket ||
            socket.CancellationToken.IsCancellationRequested || socket.Credentials != tokens.Agent)
            throw IpcError.AgentOffline().ToException();

        long userGeneration = users.DiagnosticGeneration, sessionGeneration = sessions.DiagnosticGeneration;
        var user = context.RequireUser();
        var session = context.RequireSession();
        if (user.Role != UserRole.Member || tokens.User is not { } player || player.UserId != user.Id ||
            session.UserId != user.Id || session.PcId != socket.Credentials.PcId || connection.PcId != session.PcId)
            throw IpcError.SessionNotActive().ToException();
        var binding = new Binding(user.Id, session.Id, context.WtsSessionId, userGeneration, sessionGeneration, socket, player);
        if (!Current(binding)) throw IpcError.SessionNotActive().ToException();
        return binding;
    }

    internal bool Current(Binding binding)
    {
        if (binding.UserGeneration != users.DiagnosticGeneration ||
            binding.SessionGeneration != sessions.DiagnosticGeneration || (binding.SessionGeneration & 1) != 0)
            return false;
        var session = sessions.Current;
        return settings.CurrentValue.Session.PrivateClub && settings.CurrentValue.Server.SigningEnabled &&
            !users.IsSigningOut && users.User is { Role: UserRole.Member } user && user.Id == binding.UserId &&
            sessions.State == SessionState.Active && session is not null && session.Id == binding.SessionId &&
            session.UserId == binding.UserId && session.PcId == binding.Socket.Credentials.PcId &&
            binding.WtsSessionId > 0 && kiosk.ActiveSessionId == binding.WtsSessionId &&
            connection.Connectivity == ConnectivityState.Online && connection.PcId == session.PcId &&
            ReferenceEquals(connection.SupportChat, binding.Socket) && !binding.Socket.CancellationToken.IsCancellationRequested &&
            tokens.Agent == binding.Socket.Credentials && tokens.User is { } heldPlayer &&
            binding.Player.HasSameCredentials(heldPlayer) && !heldPlayer.IsExpired(server.ServerNow) &&
            binding.UserGeneration == users.DiagnosticGeneration && binding.SessionGeneration == sessions.DiagnosticGeneration;
    }

    private async Task<SupportChatHistory> ExchangeAsync(IpcContext context, Guid expectedSessionId, SupportChatSend? message, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var binding = Capture(context);
        if (expectedSessionId == Guid.Empty || expectedSessionId != binding.SessionId)
            throw IpcError.SessionNotActive().ToException();
        if (message is not null)
        {
            string text = message.Text?.Trim() ?? string.Empty;
            if (message.Id == Guid.Empty) throw IpcError.Validation("id", "required").ToException();
            if (text.Length == 0 || text.Length > SupportChatProtocol.MaxTextLength)
                throw IpcError.Validation("text", "range").ToException();
            message = message with { Text = text };
        }

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token, binding.Socket.CancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            if (!Current(binding)) throw IpcError.SessionNotActive().ToException();
            var result = await server.SupportChatAsync(binding.Socket.Credentials, binding.Player, binding.Socket.Epoch,
                message, timeout.Token).ConfigureAwait(false);
            if (timeout.IsCancellationRequested || !Current(binding) || result.SessionId != binding.SessionId)
                throw IpcError.SessionNotActive().ToException();
            return result;
        }
        catch (ServerApiException ex)
        {
            // The UI receives stable errors only, never upstream contents, player tokens or guest text.
            throw (ex.Code switch
            {
                ErrorCode.RateLimited => IpcError.RateLimited(2),
                ErrorCode.Unauthorized or ErrorCode.Forbidden or ErrorCode.Conflict => IpcError.SessionNotActive(),
                ErrorCode.Validation => IpcError.Validation("text", "format"),
                _ => IpcError.ServerUnavailable(),
            }).ToException();
        }
        catch (NotSupportedException) { throw IpcError.ServerUnavailable().ToException(); }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw (Current(binding) ? IpcError.Timeout() : IpcError.SessionNotActive()).ToException();
        }
    }
}
