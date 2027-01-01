namespace ClubShell.Contracts.Ipc;

/// <summary>Private session-bound support chat, not the public/generic room API.</summary>
public static class SupportChatProtocol
{
    /// <summary>Reads current guest history.</summary>
    public const string List = "chat.supportList";
    /// <summary>Sends one message in the current guest history.</summary>
    public const string Send = "chat.supportSend";
    /// <summary>Maximum UTF-16 text length.</summary>
    public const int MaxTextLength = 500;
    /// <summary>Maximum messages in a single history.</summary>
    public const int MaxMessages = 50;
}

/// <summary>Expected local session as a precondition, never a target selector.</summary>
public sealed record SupportChatListRequest(Guid SessionId);

/// <summary>Expected local session and client message id; a queued send cannot inherit the next guest.</summary>
public sealed record SupportChatSendRequest(Guid SessionId, Guid Id, string Text);

/// <summary>The sender may choose only an idempotency id and plain text, never a target PC or thread.</summary>
public sealed record SupportChatSend(Guid Id, string Text);

/// <summary>One text-only message in the current guest session.</summary>
public sealed record SupportChatMessage(Guid Id, string Direction, string Text, DateTimeOffset At);

/// <summary>A bounded history for exactly the server-authorized active session.</summary>
public sealed record SupportChatHistory(Guid SessionId, IReadOnlyList<SupportChatMessage> Messages);
