using ClubShell.Contracts.Commands;

namespace ClubShell.Agent.Updates;

/// <summary>Consent is scoped to the authenticated release and its current phase; no installer authority.</summary>
public sealed class PrivateReleaseConsent
{
    private readonly object _gate = new();
    private PrivateReleasePrompt? _offer;
    private DateTimeOffset _expiry;
    private DateTimeOffset _deferredUntil;
    private bool _downloadApproved;
    private bool _staged;
    private bool _installConfirmed;
    private long _downloadedBytes;

    /// <summary>Accept fresh metadata only after publisher verification.</summary>
    public void Observe(string id, string version, long size, DateTimeOffset expiresAt, DateTimeOffset now)
    {
        lock (_gate)
        {
            if (expiresAt <= now) { ClearCore(); return; }
            if (_offer?.ReleaseId == id) return;
            ClearCore();
            _offer = new(id, version, size, "download");
            _expiry = expiresAt;
        }
    }

    /// <summary>Invalidate all current release consent.</summary>
    public void Clear() { lock (_gate) ClearCore(); }

    private void ClearCore()
    {
        _offer = null;
        _expiry = _deferredUntil = default;
        _downloadApproved = _staged = _installConfirmed = false;
        _downloadedBytes = 0;
    }

    private bool Current(string id, DateTimeOffset now) => _offer?.ReleaseId == id && now < _expiry;

    /// <summary>Return the currently visible prompt, if any.</summary>
    public PrivateReleasePrompt? Prompt(DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_offer is null || now >= _expiry || now < _deferredUntil) return null;
            if (_installConfirmed) return _offer with { Phase = "waiting", DownloadedBytes = _offer.Size };
            return _staged ? _offer with { Phase = "install", DownloadedBytes = _offer.Size }
                : _downloadApproved ? _offer with { Phase = _downloadedBytes == _offer.Size ? "verifying" : "downloading", DownloadedBytes = _downloadedBytes } : _offer;
        }
    }

    /// <summary>Accept a decision only for the visible current phase.</summary>
    public bool Decide(string id, string action, DateTimeOffset now)
    {
        lock (_gate)
        {
            if (!Current(id, now) || now < _deferredUntil) return false;
            if (_installConfirmed) return action == "install" && _downloadApproved && _staged;
            if (_downloadApproved && !_staged) return false;
            if (action == "defer") { _deferredUntil = now.AddMinutes(30); return true; }
            if (action == "download" && !_downloadApproved && !_staged)
            { _downloadApproved = true; _deferredUntil = default; return true; }
            if (action == "install" && _downloadApproved && _staged)
            { _installConfirmed = true; _deferredUntil = default; return true; }
            return false;
        }
    }

    /// <summary>Determine whether this release received explicit download consent.</summary>
    public bool CanDownload(string id, DateTimeOffset now)
    { lock (_gate) return Current(id, now) && _downloadApproved; }

    /// <summary>Reset the byte counter before a fresh transfer attempt.</summary>
    public void BeginTransfer(string id, DateTimeOffset now)
    { lock (_gate) if (Current(id, now) && _downloadApproved && !_staged) _downloadedBytes = 0; }

    /// <summary>Record only bytes already validated against the signed chunk digest and written.</summary>
    public void MarkDownloadProgress(string id, long bytes, DateTimeOffset now)
    {
        lock (_gate)
            if (Current(id, now) && _downloadApproved && !_staged && bytes >= _downloadedBytes && bytes <= _offer!.Size)
                _downloadedBytes = bytes;
    }
    /// <summary>Mark the previously approved package as fully verified.</summary>
    public void MarkStaged(string id, DateTimeOffset now)
    { lock (_gate) if (Current(id, now) && _downloadApproved) _staged = true; }

    /// <summary>Return whether the guest separately confirmed readiness.</summary>
    public bool InstallConfirmed(string id, DateTimeOffset now)
    { lock (_gate) return Current(id, now) && _downloadApproved && _staged && _installConfirmed; }
}