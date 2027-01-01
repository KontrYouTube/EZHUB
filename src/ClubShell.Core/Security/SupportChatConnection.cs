namespace ClubShell.Core.Security;

/// <summary>Capability of one negotiated, signed physical socket; never serialized or exposed to the Shell.</summary>
public sealed class SupportChatConnection(Guid epoch, AgentTokens credentials, CancellationToken cancellationToken)
{
    /// <summary>Verified server epoch.</summary>
    public Guid Epoch { get; } = epoch;
    /// <summary>Original socket credentials, never refreshed by a chat operation.</summary>
    public AgentTokens Credentials { get; } = credentials;
    /// <summary>Cancelled when the exact socket disconnects.</summary>
    public CancellationToken CancellationToken { get; } = cancellationToken;
}
