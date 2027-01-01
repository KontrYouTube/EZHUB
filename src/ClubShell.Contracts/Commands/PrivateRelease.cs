namespace ClubShell.Contracts.Commands;

/// <summary>Immutable signed release envelope, separate from existing generic update manifests.</summary>
public sealed record PrivateReleaseEnvelope(string ReleaseId, string SignedManifest, string ManifestSignature, bool ApplyAuthorized);
/// <summary>Authenticated publisher manifest; signature covers the exact UTF-8 JSON bytes.</summary>
public sealed record PrivateReleaseManifest(int Schema, string Version, string Component, string Channel, long Size,
    string Sha256, string PackageSignature, int ChunkSize, string[] ChunkSha256, DateTimeOffset PublishedAt,
    DateTimeOffset ExpiresAt, string PublisherKeyId, string ReleaseNotes);
/// <summary>Per-device update progress. Verified means both components actually observed running the target version.</summary>
public sealed record PrivateReleaseStatus(string State, string? InstalledAgentVersion = null,
    string? InstalledShellVersion = null, string? ErrorCode = null);

/// <summary>Only verified release metadata is exposed to the local kiosk.</summary>
public sealed record PrivateReleasePrompt(string ReleaseId, string Version, long Size, string Phase, long DownloadedBytes = 0);
/// <summary>Current eligible local prompt, if any.</summary>
public sealed record PrivateReleasePromptResponse(PrivateReleasePrompt? Offer = null);
/// <summary>Release-bound timing decision from the local kiosk.</summary>
public sealed record PrivateReleaseDecisionRequest(string ReleaseId, string Action);