using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.Versioning;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Sessions;
using ClubShell.Core.Abstractions;
using ClubShell.Core.Configuration;
using ClubShell.Core.Http;
using ClubShell.Core.Security;
using ClubShell.Core.Updates;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Updates;

/// <summary>
/// Private club release intake: the server can approve only independently signed artifacts for this device.
/// Deliberately does not invoke an installer until an independent verified rollback helper is delivered.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class PrivateReleaseStager(IServerClient server, IOptionsMonitor<AgentSettings> settings,
    ISessionService sessions, IClock clock, ILogger<PrivateReleaseStager> logger)
{
    private readonly PrivateReleaseConsent _consent = new();
    /// <summary>Read the guest-visible prompt for the verified offer.</summary>
    public PrivateReleasePromptResponse Prompt() => new(_consent.Prompt(clock.UtcNow));
    /// <summary>Record only the current release timing decision.</summary>
    public bool Decide(PrivateReleaseDecisionRequest request) =>
        _consent.Decide(request.ReleaseId, request.Action, clock.UtcNow);

    private string? _lastRelease;
    private string? _lastState;

    /// <summary>Polls and stages an approved combined MSI in the existing administrator/SYSTEM-only secure tree.</summary>
    public async Task PollAsync(CancellationToken ct)
    {
        var config = settings.CurrentValue;
        if (!config.Session.PrivateClub || !config.Updates.PrivateReleaseStagingEnabled ||
            !config.Server.SigningEnabled || config.Server.BaseUrl.TrimEnd('/') != PrivateReleaseTrust.Origin + "/api/v1")
            { _consent.Clear(); return; }
        if (!PrivateReleaseTrust.IsVersion(ClubShellVersion.Current) || Version.Parse(ClubShellVersion.Current) < new Version(1,0,43) ||
            !PrivateReleaseTrust.IsVersion(server.ShellVersion) || Version.Parse(server.ShellVersion) < new Version(1,0,43)) { _consent.Clear(); return; }
        string? releaseId = null;
        try
        {
            var envelope = await server.GetPrivateReleaseAsync(ClubShellVersion.Current, ct).ConfigureAwait(false);
            if (envelope is null) { _lastRelease = _lastState = null; _consent.Clear(); return; }
            if (!PrivateReleaseTrust.IsDigest(envelope.ReleaseId)) throw new InvalidDataException("Malformed release ID.");
            releaseId = envelope.ReleaseId;
            var oldestInstalled = Version.Parse(ClubShellVersion.Current) <= Version.Parse(server.ShellVersion)
                ? ClubShellVersion.Current : server.ShellVersion;
            using RSA publisher = PrivateReleaseTrust.SelectPinnedPublisher(envelope, oldestInstalled);
            var manifest = PrivateReleaseTrust.Verify(envelope, publisher, ClubShellVersion.Current, clock.UtcNow);
            if (Version.Parse(manifest.Version) <= Version.Parse(server.ShellVersion)) throw new InvalidDataException("Combined package would downgrade Shell.");
            _consent.Observe(releaseId, manifest.Version, manifest.Size, manifest.ExpiresAt, clock.UtcNow);
            if (!_consent.CanDownload(releaseId, clock.UtcNow)) return;
            // The interactive installer holds this same protected lock from preflight through recovery rotation.
            // Busy is not a storage failure, and no cache bytes may be mutated while the installer is using them.
            using var stagingLock = TryAcquireStageLock(config.SecureDir);
            if (stagingLock is null) return;
            var directory = await GetSecureStageDirectoryAsync(config.SecureDir, releaseId, ClubShellVersion.Current, server.ShellVersion, clock.UtcNow, ct).ConfigureAwait(false);
            string package = Path.Combine(directory, "ClubShell.msi");
            string temporary = Path.Combine(directory, "ClubShell.tmp");
            RejectReparse(package);
            if (File.Exists(package)) AssertPrivateAcl(new FileInfo(package).GetAccessControl());
            RejectReparse(temporary);
            if (File.Exists(temporary)) AssertPrivateAcl(new FileInfo(temporary).GetAccessControl());
            // Persist the exact authenticated raw bytes, never a reconstructed JSON signature.
            string signedManifest = Path.Combine(directory, "manifest.json");
            string signature = Path.Combine(directory, "manifest.sig");
            RejectReparse(signedManifest); RejectReparse(signature);
            if (File.Exists(signedManifest)) AssertPrivateAcl(new FileInfo(signedManifest).GetAccessControl());
            if (File.Exists(signature)) AssertPrivateAcl(new FileInfo(signature).GetAccessControl());
            byte[] raw = Convert.FromBase64String(envelope.SignedManifest);
            // Repeated polling must not reopen and rewrite the same authenticated release files.
            if (!File.Exists(signedManifest) || new FileInfo(signedManifest).Length != raw.Length ||
                !(await File.ReadAllBytesAsync(signedManifest, ct).ConfigureAwait(false)).AsSpan().SequenceEqual(raw))
                await File.WriteAllBytesAsync(signedManifest, raw, ct).ConfigureAwait(false);
            if (!File.Exists(signature) || new FileInfo(signature).Length > 1024 ||
                await File.ReadAllTextAsync(signature, ct).ConfigureAwait(false) != envelope.ManifestSignature)
                await File.WriteAllTextAsync(signature, envelope.ManifestSignature, ct).ConfigureAwait(false);
            if (!File.Exists(package) || !await PrivateReleaseTrust.VerifyPackageAsync(manifest, package, publisher, ct).ConfigureAwait(false))
            {
                _consent.BeginTransfer(releaseId, clock.UtcNow);
                await ReportAsync(releaseId, "downloading", null, ct).ConfigureAwait(false);
                // Reserve space for a download and the independent recovery copy, not merely a folder count.
                var drive = new DriveInfo(Path.GetPathRoot(directory)!);
                if (drive.AvailableFreeSpace < 2L * manifest.Size + 64L * 1024 * 1024)
                    throw new IOException("Insufficient free space for signed package and recovery copy.");
                await using (var target = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None, 65536, FileOptions.Asynchronous))
                {
                    for (int i = 0; i < manifest.ChunkSha256.Length; i++)
                    {
                        var chunk = await server.GetPrivateReleaseChunkAsync(releaseId, i, PrivateReleaseTrust.ExpectedChunkSize(manifest,i), ct).ConfigureAwait(false);
                        if (!PrivateReleaseTrust.VerifyChunk(manifest, i, chunk)) throw new InvalidDataException("Signed chunk verification failed.");
                        await target.WriteAsync(chunk, ct).ConfigureAwait(false);
                        _consent.MarkDownloadProgress(releaseId, target.Position, clock.UtcNow);
                    }
                    await target.FlushAsync(ct).ConfigureAwait(false);
                }
                if (!await PrivateReleaseTrust.VerifyPackageAsync(manifest, temporary, publisher, ct).ConfigureAwait(false))
                    throw new InvalidDataException("Signed package verification failed.");
                File.Move(temporary, package, overwrite: true);
            }
            // Guest consent is a timing preference, never installer authorization.
            // The independently authenticated administrator/rollback gate remains unchanged.
            _consent.MarkStaged(releaseId, clock.UtcNow);
            bool confirmed = _consent.InstallConfirmed(releaseId, clock.UtcNow);
            await ReportAsync(releaseId, confirmed ? "waiting" : "staged", null, ct).ConfigureAwait(false);
            _ = sessions.State; // Session state is not sufficient to independently authorize MSI execution.
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (Exception ex) when (ex is InvalidDataException or CryptographicException or System.Text.Json.JsonException or FormatException)
        {
            _consent.Clear();
            logger.LogWarning("Private release rejected by signed artifact policy ({Type}).", ex.GetType().Name);
            if (releaseId is not null) await TryReportFailureAsync(releaseId,"manifestInvalid",ct).ConfigureAwait(false);
        }
        catch (IOException ex) when (IsSharingViolation(ex))
        {
            logger.LogInformation("Private release storage is temporarily busy; retrying without changing consent.");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            _consent.Clear();
            logger.LogWarning(ex, "Private release staging unavailable ({Type}, {HResult}).", ex.GetType().Name, ex.HResult);
            if (releaseId is not null) await TryReportFailureAsync(releaseId,"storageUnavailable",ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is ServerApiException or OperationCanceledException or HttpRequestException)
        {
            logger.LogWarning("Private release transport unavailable ({Type}).", ex.GetType().Name);
        }
    }

    private async Task TryReportFailureAsync(string releaseId, string code, CancellationToken ct)
    {
        try { await ReportAsync(releaseId,"failed",code,ct).ConfigureAwait(false); }
        catch (OperationCanceledException) when(ct.IsCancellationRequested) { throw; }
        catch (Exception ex) when (ex is IOException or ServerApiException or OperationCanceledException or HttpRequestException)
        { logger.LogWarning("Private release status unavailable."); }
    }

    private async Task ReportAsync(string releaseId, string state, string? code, CancellationToken ct)
    {
        string key = state + ":" + code;
        if (_lastRelease == releaseId && _lastState == key) return;
        await server.ReportPrivateReleaseAsync(releaseId, new PrivateReleaseStatus(state, ErrorCode: code), ct).ConfigureAwait(false);
        _lastRelease = releaseId;
        _lastState = key;
    }

    private static bool IsSharingViolation(IOException ex) => (ex.HResult & 0xffff) is 32 or 33;

    private static FileStream? TryAcquireStageLock(string secureDir)
    {
        if (!Path.IsPathFullyQualified(secureDir) || !Directory.Exists(secureDir))
            throw new IOException("Private release secure directory has not been provisioned.");
        for (DirectoryInfo? parent = new(secureDir); parent is not null; parent = parent.Parent)
            RejectReparse(parent.FullName);
        AssertPrivateAcl(new DirectoryInfo(secureDir).GetAccessControl());
        var path = Path.Combine(secureDir, "ezhub-visible-upgrade.lock");
        RejectReparse(path);
        if (File.Exists(path)) AssertPrivateAcl(new FileInfo(path).GetAccessControl());
        FileStream stream;
        try { stream = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException ex) when (IsSharingViolation(ex)) { return null; }
        try { AssertPrivateAcl(stream.GetAccessControl()); return stream; }
        catch { stream.Dispose(); throw; }
    }

    private static async Task<string> GetSecureStageDirectoryAsync(string secureDir, string releaseId, string agent, string shell, DateTimeOffset now, CancellationToken ct)
    {
        if (!PrivateReleaseTrust.IsDigest(releaseId) || !Path.IsPathFullyQualified(secureDir) || !Directory.Exists(secureDir))
            throw new IOException("Private release secure directory has not been provisioned.");
        // The existing secure directory has SYSTEM/admin-only ACL from trusted local installation. Never
        // use a mutable game/cache folder. Reject links throughout the parent path and each child.
        for (DirectoryInfo? parent = new(secureDir); parent is not null; parent = parent.Parent)
            RejectReparse(parent.FullName);
        AssertPrivateAcl(new DirectoryInfo(secureDir).GetAccessControl());
        var root = Path.Combine(secureDir,"ezhub-releases");
        RejectReparse(root);
        Directory.CreateDirectory(root);
        AssertPrivateAcl(new DirectoryInfo(root).GetAccessControl());
        var directory = Path.Combine(root,releaseId);
        RejectReparse(directory);
        await RestoreBaselineReceiptAsync(secureDir, root, agent, shell, now, ct).ConfigureAwait(false);
        if (!Directory.Exists(directory))
        {
            await PruneObsoleteAsync(secureDir, root, releaseId, agent, shell, now, ct).ConfigureAwait(false);
            // Unknown/locked folders are deliberately retained, but two failed attempts must not block all future downloads.
            if (Directory.EnumerateDirectories(root).Take(8).Count() >= 8)
                throw new IOException("Eight protected staging directories remain after verified cleanup; administrative inspection required.");
        }
        Directory.CreateDirectory(directory);
        AssertPrivateAcl(new DirectoryInfo(directory).GetAccessControl());
        return directory;
    }

    // Independent rollback storage is never cleaned. Verify its exact currently installed signed package first.
    private static async Task PruneObsoleteAsync(string secureDir, string root, string incoming, string agent, string shell,
        DateTimeOffset now, CancellationToken ct)
    {
        string? baselineId = null;
        if (agent == shell && PrivateReleaseTrust.IsVersion(agent))
        {
            var baseline = Path.Combine(secureDir, "ezhub-baseline");
            try
            {
                var seed = await AuthenticateStoredAsync(baseline, null, agent, now, ct).ConfigureAwait(false);
                if (seed == agent) baselineId = Signing.Sha256Hex(await File.ReadAllBytesAsync(Path.Combine(baseline, "manifest.json"), ct).ConfigureAwait(false));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or CryptographicException or FormatException or System.Text.Json.JsonException or InvalidDataException)
            { /* A stale seed forbids deleting signed packages, not safe cleanup of interrupted temporary transfers. */ }
        }
        // Do not recurse or delete unfamiliar files. All candidates must be under the fixed private stage root.
        string[] allowed = ["ClubShell.msi", "ClubShell.tmp", "manifest.json", "manifest.sig", "upgrade.zip", "upgrade-msi.log", "msi-upgrade.log"];
        foreach (var directory in Directory.EnumerateDirectories(root).Take(32).ToArray())
        {
            ct.ThrowIfCancellationRequested();
            string id = Path.GetFileName(directory);
            if (!PrivateReleaseTrust.IsDigest(id) || id == incoming) continue;
            if (!string.Equals(Path.GetFullPath(directory), Path.Combine(root, id), StringComparison.OrdinalIgnoreCase)) continue;
            try
            {
                RejectReparse(directory); AssertPrivateAcl(new DirectoryInfo(directory).GetAccessControl());
                var files = Directory.EnumerateFileSystemEntries(directory).ToArray();
                if (files.Length > allowed.Length || files.Any(f => !allowed.Contains(Path.GetFileName(f), StringComparer.OrdinalIgnoreCase))) continue;
                foreach (var file in files) { RejectReparse(file); if (!File.Exists(file)) throw new IOException("Unknown release entry."); AssertPrivateAcl(new FileInfo(file).GetAccessControl()); }
                if (!PrivateReleaseRetention.CanPruneIncomplete(files.Select(f => Path.GetFileName(f))))
                {
                    if (baselineId is null) continue;
                    var version = await AuthenticateStoredAsync(directory, id, agent, now, ct).ConfigureAwait(false);
                    if (!PrivateReleaseRetention.CanPrune(version, agent, shell, true, exactBaseline: id == baselineId)) continue;
                }
                // Keep the manifest and signature until the obsolete payload is removed. No recursive delete.
                foreach (var file in files.OrderBy(f => Path.GetFileName(f) is "manifest.json" or "manifest.sig" ? 1 : 0)) File.Delete(file);
                Directory.Delete(directory, recursive: false);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or CryptographicException or FormatException or System.Text.Json.JsonException or InvalidDataException)
            { /* Locked, unknown or unverifiable packages are left for independent administrator inspection. */ }
        }
    }

    // Written only by the independently elevated installer after MSI success and health checks.
    // Recover a failed baseline rename, never install an MSI or accept an unverified package.
    private static async Task RestoreBaselineReceiptAsync(string secureDir, string root, string agent, string shell, DateTimeOffset now, CancellationToken ct)
    {
        var receipt = Path.Combine(secureDir, "ezhub-baseline-receipt.json");
        if (!File.Exists(receipt) || agent != shell || !PrivateReleaseTrust.IsVersion(agent)) return;
        RejectReparse(receipt); AssertPrivateAcl(new FileInfo(receipt).GetAccessControl());
        if (new FileInfo(receipt).Length > 2048) throw new IOException("Recovery receipt exceeds size limit.");
        using var doc = System.Text.Json.JsonDocument.Parse(await File.ReadAllBytesAsync(receipt, ct).ConfigureAwait(false));
        var m = doc.RootElement;
        static string? Field(System.Text.Json.JsonElement o, string name) =>
            o.ValueKind == System.Text.Json.JsonValueKind.Object && o.TryGetProperty(name, out var v) &&
            v.ValueKind == System.Text.Json.JsonValueKind.String ? v.GetString() : null;
        var id = Field(m, "releaseId");
        var version = Field(m, "version");
        var agentHash = Field(m, "agentSha256");
        var shellHash = Field(m, "shellSha256");
        if (!PrivateReleaseTrust.IsDigest(id) || version != agent || !PrivateReleaseTrust.IsDigest(agentHash) || !PrivateReleaseTrust.IsDigest(shellHash))
            throw new InvalidDataException("Recovery receipt identity or installed version differs.");
        var install = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ClubShell");
        var agentPath = Path.Combine(install, "Agent", "ClubShellAgent.exe");
        var shellPath = Path.Combine(install, "Shell", "clubshell-shell.exe");
        foreach (var file in new[] { agentPath, shellPath })
        {
            RejectReparse(file);
            for (DirectoryInfo? p = new FileInfo(file).Directory; p is not null; p = p.Parent) RejectReparse(p.FullName);
        }
        if (await Signing.Sha256FileAsync(agentPath, ct).ConfigureAwait(false) != agentHash ||
            await Signing.Sha256FileAsync(shellPath, ct).ConfigureAwait(false) != shellHash)
            throw new InvalidDataException("Installed component hashes differ from successful MSI receipt.");
        var baseline = Path.Combine(secureDir, "ezhub-baseline");
        if (Directory.Exists(baseline))
        {
            try
            {
                if (await AuthenticateStoredAsync(baseline, null, agent, now, ct).ConfigureAwait(false) == agent &&
                    Signing.Sha256Hex(await File.ReadAllBytesAsync(Path.Combine(baseline, "manifest.json"), ct).ConfigureAwait(false)) == id)
                { File.Delete(receipt); return; }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or CryptographicException or FormatException or System.Text.Json.JsonException or InvalidDataException)
            { /* The independently signed staged source below must authenticate before any rename. */ }
            RejectReparse(baseline); AssertPrivateAcl(new DirectoryInfo(baseline).GetAccessControl());
        }
        var source = Path.Combine(root, id!);
        if (await AuthenticateStoredAsync(source, id, agent, now, ct).ConfigureAwait(false) != agent)
            throw new InvalidDataException("Recovery receipt does not identify the installed signed MSI.");
        var next = Path.Combine(secureDir, "ezhub-baseline-recovered-" + id);
        var backup = Path.Combine(secureDir, "ezhub-baseline-preserved-" + Guid.NewGuid().ToString("N"));
        RejectReparse(next); Directory.CreateDirectory(next); AssertPrivateAcl(new DirectoryInfo(next).GetAccessControl());
        foreach (string name in new[] { "ClubShell.msi", "manifest.json", "manifest.sig" })
        {
            var target = Path.Combine(next, name);
            RejectReparse(target);
            if (File.Exists(target)) AssertPrivateAcl(new FileInfo(target).GetAccessControl());
            File.Copy(Path.Combine(source, name), target, overwrite: true);
            AssertPrivateAcl(new FileInfo(target).GetAccessControl());
        }
        if (await AuthenticateStoredAsync(next, null, agent, now, ct).ConfigureAwait(false) != agent ||
            Signing.Sha256Hex(await File.ReadAllBytesAsync(Path.Combine(next, "manifest.json"), ct).ConfigureAwait(false)) != id)
            throw new InvalidDataException("Recovery copy did not match receipt.");
        bool previous = Directory.Exists(baseline);
        if (previous) Directory.Move(baseline, backup);
        try { Directory.Move(next, baseline); }
        catch { if (previous && !Directory.Exists(baseline)) Directory.Move(backup, baseline); throw; }
        File.Delete(receipt);
    }

    private static async Task<string> AuthenticateStoredAsync(string directory, string? requiredId, string installed, DateTimeOffset now, CancellationToken ct)
    {
        RejectReparse(directory);
        AssertPrivateAcl(new DirectoryInfo(directory).GetAccessControl());
        var manifestFile = new FileInfo(Path.Combine(directory, "manifest.json"));
        var sigFile = new FileInfo(Path.Combine(directory, "manifest.sig"));
        var msi = new FileInfo(Path.Combine(directory, "ClubShell.msi"));
        foreach (var f in new[] { manifestFile, sigFile, msi }) { RejectReparse(f.FullName); AssertPrivateAcl(f.GetAccessControl()); }
        if (manifestFile.Length > PrivateReleaseTrust.MaximumManifestSize || sigFile.Length > 1024 || msi.Length > PrivateReleaseTrust.MaximumSize) throw new IOException("Stored release size limit.");
        var raw = await File.ReadAllBytesAsync(manifestFile.FullName, ct).ConfigureAwait(false);
        string id = Signing.Sha256Hex(raw);
        if (requiredId is not null && id != requiredId) throw new InvalidDataException("Stored release identity mismatch.");
        using var json = System.Text.Json.JsonDocument.Parse(raw, new System.Text.Json.JsonDocumentOptions { MaxDepth = 5 });
        if (json.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object || !json.RootElement.TryGetProperty("version", out var v) || v.ValueKind != System.Text.Json.JsonValueKind.String || !PrivateReleaseTrust.IsVersion(v.GetString())) throw new InvalidDataException("Stored version invalid.");
        string version = v.GetString()!;
        if (requiredId is null && version != installed) throw new InvalidDataException("Recovery seed mismatch.");
        var envelope = new PrivateReleaseEnvelope(id, Convert.ToBase64String(raw), await File.ReadAllTextAsync(sigFile.FullName, ct).ConfigureAwait(false), false);
        using RSA publisher = PrivateReleaseTrust.SelectPinnedPublisher(envelope, installed);
        var verified = PrivateReleaseTrust.VerifyInstalledBaseline(envelope, publisher, version, now);
        if (!await PrivateReleaseTrust.VerifyPackageAsync(verified, msi.FullName, publisher, ct).ConfigureAwait(false)) throw new InvalidDataException("Stored package signature invalid.");
        return verified.Version;
    }
    internal static void AssertPrivateAcl(FileSystemSecurity security)
    {
        var owner = (SecurityIdentifier)security.GetOwner(typeof(SecurityIdentifier))!;
        static bool Trusted(SecurityIdentifier sid) => sid.IsWellKnown(WellKnownSidType.LocalSystemSid) ||
            sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid);
        const FileSystemRights write = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
            FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        if (!Trusted(owner)) throw new IOException("Release directory is not owned by Windows administrators or SYSTEM.");
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true,true,typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & write) != 0 &&
                !Trusted((SecurityIdentifier)rule.IdentityReference))
                throw new IOException("Release directory grants write access outside SYSTEM/Administrators.");
        }
    }

    private static void RejectReparse(string path)
    {
        try
        {
            if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Linked release storage is not accepted.");
        }
        catch (FileNotFoundException) { }
        catch (DirectoryNotFoundException) { }
    }
}