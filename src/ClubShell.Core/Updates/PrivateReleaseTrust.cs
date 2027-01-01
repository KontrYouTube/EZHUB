using System.Security.Cryptography;
using System.Text.Json;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Serialization;
using ClubShell.Core.Security;

namespace ClubShell.Core.Updates;

/// <summary>Only an independent, pinned publisher may authorize bytes for a private-club update.</summary>
public static class PrivateReleaseTrust
{
    /// <summary>Example origin for the source preview. A self-hosted release must use a reviewed deployment-specific origin and independently provisioned signing keys.</summary>
    public const string Origin = "https://device.example.invalid";
    /// <summary>Fixed artifact chunk size (4 MiB).</summary>
    public const int ChunkSize = 4 * 1024 * 1024;
    /// <summary>Absolute maximum MSI size (128 MiB).</summary>
    public const int MaximumSize = 32 * ChunkSize;
    /// <summary>Maximum raw signed manifest size.</summary>
    public const int MaximumManifestSize = 16 * 1024;
    /// <summary>SHA256 of the sample publisher DER SPKI; no sample private key is retained.</summary>
    public const string PublisherKeyId = "da43905ddf75cf71eef65074fff4e021fa5be7d4acdbf428b33ac98a7ae349d9";
    /// <summary>Embedded public trust anchor. It is not read from server settings or metadata.</summary>
    public const string PublicKeyPem = """
-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAsvUjP8ZY8OgJYd2q9hO6
bive0zlNCOwehwMg/QGsMxNt5MOL0MSrdOFnB4y87IDCdOaxL4bzpU+dFLe8sSRh
+vLxGcKIeNrZTXQF4SZ0VStJcyrOM8ul9CtOAE8x2whPRAgX3Iuvi9UzeBFgAXq4
qA7qiJC3L40WSLaCzVo6zwqIumQpeBny7SD9zmpCw6KPve2rUsT/rmFbKQ7L63M+
galxhyhlcT7TlLsk0N4LhcIpSUurxDTB0+dG2/fRnSWSqfRo02J5YkzfdeEn9GsQ
U1cKFmysJHq7DSBnMLEz9FWysmGlFG7P6tsLhLeGMWVxD8nzG7Sh/nYjD3ftZY1W
T5dbr7xmfgszvp2A9iGGW3cRAY4GkkR2CdwGmu/6BdwSNIuftQc+i59JbbmQHzny
155bSohJHDomaIxwQhkrXx8S1WO4OE6taSirpEokCvbzIbNHaVes0vvvXh8zLNMb
BGyUPeZvxO4ca76Iy13rNqF1QT6d5rW92ufamHt0UAIFAgMBAAE=
-----END PUBLIC KEY-----
""";

    /// <summary>Second sample publisher public key fingerprint.</summary>
    public const string SecondaryPublisherKeyId = "6c12d062e1e0fa502d6e3de9f55cc5c94a0bd9315445baab1d8c278f0709b83f";
    /// <summary>Old-signed client transition required before accepting the second publisher.</summary>
    public const string SecondaryTrustMinVersion = "1.0.49";
    /// <summary>Second independently pinned public trust anchor.</summary>
    public const string SecondaryPublicKeyPem = """
-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA6Xwru7/IHsnPT5HadNwK
ygcu9QIBBxjj+5xcBv277WDHhd4TwvaBlp9t/zHiQVLtzPZ4dbmSdUJ1FpDPcWpv
Ude1doGt+ghg8LYJU6PrqsgGamyEIBM8Uk7278RuXf5coANXLorfuTJrIk/jJJpO
BzdM4cfymdgHOL4wXr+Pjy+KPNTvn1vUvXsTbrdMAfDB2Ca4DQXHPGJdjCg5JTw/
sHT13KJg5ZMKmlnH3FfVmijMTfLy7oRigOZAWRl41PO9376wyZiDdgztcyKbLWn2
rB5wVfkTRLSdgeeyuo99khY2XvM4zWTajxVWxvFZpA+vW4ood7+saZxmEKTmJXs1
tku/2MWTvyddCADK/dXEdKQ+mF0SwKWQVjsF9zFyZzRnyuPTFxJRtQM29FZwl7Ec
e1DNF50ehFEnqB577dKy7IvkOPuko4KUWaCO83b+Z0kEGiUxXTc9+g7e7XUEcX06
1IvV4j/RKXGmNOl3kHomku1hEdX4rkD3rCsCtNOTCXZXAgMBAAE=
-----END PUBLIC KEY-----
""";

    /// <summary>Select only a pinned publisher, based on the installed version; this does not authenticate a manifest.</summary>
    public static RSA OpenPinnedPublisher(string publisherKeyId, string installedVersion)
    {
        if (!IsVersion(installedVersion)) throw new InvalidDataException("Invalid installed version.");
        string pem = publisherKeyId == PublisherKeyId ? PublicKeyPem :
            publisherKeyId == SecondaryPublisherKeyId && Version.Parse(installedVersion) >= Version.Parse(SecondaryTrustMinVersion)
                ? SecondaryPublicKeyPem : throw new InvalidDataException("Untrusted publisher or transition not installed.");
        RSA key = Signing.LoadRsaPublicKey(pem);
        if (Signing.Sha256Hex(key.ExportSubjectPublicKeyInfo()) != publisherKeyId)
        { key.Dispose(); throw new CryptographicException("Embedded publisher pin mismatch."); }
        return key;
    }

    /// <summary>Read the bounded untrusted selector, then choose a fixed public key; caller must verify the complete signed envelope.</summary>
    public static RSA SelectPinnedPublisher(PrivateReleaseEnvelope envelope, string installedVersion)
    {
        if (envelope.SignedManifest is not { Length: > 0 and <= 24576 }) throw new InvalidDataException("Invalid manifest size.");
        byte[] raw = Convert.FromBase64String(envelope.SignedManifest);
        if (raw.Length > MaximumManifestSize || Signing.Sha256Hex(raw) != envelope.ReleaseId)
            throw new InvalidDataException("Invalid manifest digest.");
        using var doc = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = 5 });
        if (doc.RootElement.ValueKind != JsonValueKind.Object ||
            !doc.RootElement.TryGetProperty("publisherKeyId", out var id) || id.ValueKind != JsonValueKind.String)
            throw new InvalidDataException("Missing publisher selector.");
        return OpenPinnedPublisher(id.GetString()!, installedVersion);
    }

    /// <summary>Strict lowercase hexadecimal SHA256, also bounds release path segments.</summary>
    public static bool IsDigest(string? value) => value is { Length: 64 } && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    /// <summary>Strict canonical three-part stable numeric version.</summary>
    public static bool IsVersion(string? text) => text is { Length: > 0 and <= 32 } &&
        Version.TryParse(text, out var value) && value.Build >= 0 && value.Revision == -1 && value.ToString(3) == text;

    /// <summary>Verify signed envelope using explicit publisher key (production always uses the embedded key).</summary>
    public static PrivateReleaseManifest Verify(PrivateReleaseEnvelope envelope, RSA publisher, string installedVersion, DateTimeOffset now) =>
        VerifyCore(envelope,publisher,installedVersion,now,false);

    /// <summary>Authenticate only a local recovery seed matching the exact already installed version; never authorizes a remote downgrade.</summary>
    public static PrivateReleaseManifest VerifyInstalledBaseline(PrivateReleaseEnvelope envelope, RSA publisher, string installedVersion, DateTimeOffset now) =>
        VerifyCore(envelope,publisher,installedVersion,now,true);

    private static PrivateReleaseManifest VerifyCore(PrivateReleaseEnvelope envelope, RSA publisher, string installedVersion, DateTimeOffset now, bool baseline)
    {
        ArgumentNullException.ThrowIfNull(envelope);
        ArgumentNullException.ThrowIfNull(publisher);
        if (!IsDigest(envelope.ReleaseId) || !IsVersion(installedVersion) ||
            envelope.SignedManifest is not { Length: > 0 and <= 24576 } || envelope.ManifestSignature is not { Length: > 0 and <= 1024 })
            throw new InvalidDataException("Malformed release envelope.");
        byte[] raw;
        try { raw = Convert.FromBase64String(envelope.SignedManifest); }
        catch (FormatException) { throw new InvalidDataException("Malformed release manifest encoding."); }
        if (raw.Length > MaximumManifestSize || Signing.Sha256Hex(raw) != envelope.ReleaseId ||
            !Signing.VerifySignature(raw, envelope.ManifestSignature, publisher))
            throw new InvalidDataException("Invalid signed release manifest.");
        // Reject duplicate and unknown properties, including casing ambiguity, before typed deserialization.
        using var document = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = 5 });
        string[] allowed = ["schema","version","component","channel","size","sha256","packageSignature","chunkSize","chunkSha256","publishedAt","expiresAt","publisherKeyId","releaseNotes"];
        if (document.RootElement.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException("Manifest must be an object.");
        var properties = new HashSet<string>(StringComparer.Ordinal);
        foreach (var prop in document.RootElement.EnumerateObject())
            if (!allowed.Contains(prop.Name, StringComparer.Ordinal) || !properties.Add(prop.Name)) throw new InvalidDataException("Invalid manifest property.");
        if (properties.Count != allowed.Length) throw new InvalidDataException("Incomplete release manifest.");
        var m = JsonDefaults.Deserialize<PrivateReleaseManifest>(raw) ?? throw new InvalidDataException("Malformed manifest.");
        if (m.Schema != 1 || !IsVersion(m.Version) || (baseline ? m.Version != installedVersion : Version.Parse(m.Version) <= Version.Parse(installedVersion)) ||
            m.Component != "agent" || m.Channel != "stable" ||
            m.Size <= 0 || m.Size > MaximumSize || m.ChunkSize != ChunkSize || !IsDigest(m.Sha256) ||
            m.ChunkSha256 is null || m.ChunkSha256.Length != (m.Size + ChunkSize - 1) / ChunkSize || m.ChunkSha256.Any(x => !IsDigest(x)) ||
            m.PublisherKeyId != Signing.Sha256Hex(publisher.ExportSubjectPublicKeyInfo()) ||
            m.PublishedAt > now.AddMinutes(5) || (!baseline && m.ExpiresAt <= now) || m.ExpiresAt <= m.PublishedAt || m.ExpiresAt - m.PublishedAt > TimeSpan.FromDays(90) ||
            m.ReleaseNotes is null || m.ReleaseNotes.Length > 4096 ||
            m.PackageSignature is not { Length: > 0 and <= 1024 })
            throw new InvalidDataException("Release does not meet trusted update policy.");
        try
        {
            if (Convert.FromBase64String(m.PackageSignature).Length != publisher.KeySize / 8)
                throw new InvalidDataException("Invalid package signature length.");
        }
        catch (FormatException) { throw new InvalidDataException("Invalid package signature encoding."); }
        return m;
    }

    /// <summary>Expected exact byte count for the signed chunk index.</summary>
    public static int ExpectedChunkSize(PrivateReleaseManifest m, int index)
    {
        if (index < 0 || index >= m.ChunkSha256.Length) throw new ArgumentOutOfRangeException(nameof(index));
        return checked((int)Math.Min(ChunkSize, m.Size - ((long)index * ChunkSize)));
    }

    /// <summary>Reject extra or substituted chunk bytes before they enter local staging.</summary>
    public static bool VerifyChunk(PrivateReleaseManifest m, int index, ReadOnlySpan<byte> bytes) =>
        bytes.Length == ExpectedChunkSize(m, index) && Signing.Sha256Hex(bytes) == m.ChunkSha256[index];

    /// <summary>Recheck complete signed package byte count, hash and raw RSA-PSS signature.</summary>
    public static async Task<bool> VerifyPackageAsync(PrivateReleaseManifest m, string file, RSA publisher, CancellationToken cancellationToken) =>
        new FileInfo(file).Length == m.Size &&
        string.Equals(await Signing.Sha256FileAsync(file, cancellationToken).ConfigureAwait(false), m.Sha256, StringComparison.OrdinalIgnoreCase) &&
        await Signing.VerifyFileSignatureAsync(file, m.PackageSignature, publisher, cancellationToken).ConfigureAwait(false);
}
