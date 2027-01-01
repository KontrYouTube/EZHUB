namespace ClubShell.Contracts.Ipc;

/// <summary>Explicit player-supplied public file link. Never log this payload.</summary>
public sealed record DownloadRequest(string Url, string FileName)
{
    /// <inheritdoc />
    public override string ToString() => "[download request redacted]";
}
/// <summary>Identifies a local request.</summary>
public sealed record DownloadIdRequest(Guid Id);
/// <summary>Administrator credentials for one request; never log.</summary>
public sealed record DownloadLocalApproveRequest(Guid Id, string Username, string Password)
{
    /// <inheritdoc />
    public override string ToString() => "[download credentials redacted]";
}
/// <summary>Local status is not assumed from server authorization: completion means the file was written.</summary>
public sealed record DownloadStatus(Guid Id, string Status, DateTimeOffset ExpiresAt, string FileName, string Host,
    string? PcName = null, long? SizeBytes = null, string? Error = null);

/// <summary>Server-bound metadata only; source URL stays local.</summary>
public sealed record DownloadCreateServerRequest(Guid RequestId, Guid SessionId, string Fingerprint, string FileName, long? SizeBytes, string Domain,
    string? LanIpv4 = null, string? TailscaleIpv4 = null);
/// <summary>One-time consumption with exact request fingerprint.</summary>
public sealed record DownloadConsumeServerRequest(string Fingerprint);
/// <summary>Actual final transfer result; no URL or exception text.</summary>
public sealed record DownloadResultServerRequest(string Status, long? Bytes);
/// <summary>Authorization record returned by the server.</summary>
public sealed record DownloadServerRow(Guid Id, Guid PcId, string PcName, Guid UserId, Guid SessionId, string FileName,
    string Domain, string Status, DateTimeOffset ExpiresAt, long? SizeBytes = null);
