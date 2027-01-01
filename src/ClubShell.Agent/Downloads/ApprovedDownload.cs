using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace ClubShell.Agent.Downloads;

/// <summary>Explicit link intent. The hash, name and domain may leave the Agent; the source URL never does.</summary>
public sealed record DownloadIntent(Uri Uri, string FileName, string Fingerprint)
{
    /// <inheritdoc />
    public override string ToString() => "[download intent redacted]";
}

/// <summary>Direct, approved public file links only. No cookies, proxy, redirects, private endpoints or executions.</summary>
public static class ApprovedDownload
{
    /// <summary>Hard byte limit for one approved item.</summary>
    public const long MaxBytes = 100L * 1024 * 1024;
    private static readonly HashSet<string> ReservedNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "COM¹", "COM²", "COM³", "LPT¹", "LPT²", "LPT³", "CONIN$", "CONOUT$",
    };

    /// <summary>Validate an HTTP(S) link and a safe output name without making a network request.</summary>
    public static DownloadIntent Validate(string url, string name)
    {
        if (string.IsNullOrWhiteSpace(url) || url.Length > 2048 ||
            !Uri.TryCreate(url, UriKind.Absolute, out Uri? uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) ||
            !uri.IsDefaultPort || uri.UserInfo.Length != 0 || uri.Fragment.Length != 0 ||
            string.IsNullOrWhiteSpace(uri.IdnHost))
            throw new ArgumentException("A direct public HTTP(S) link is required");

        string host = uri.IdnHost.TrimEnd('.').Trim('[', ']');
        if (IPAddress.TryParse(host, out var ip))
        {
            if (!IsPublic(ip)) throw new ArgumentException("Non-public address");
        }
        else if (!host.Contains('.') || host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase) ||
            host.EndsWith(".local", StringComparison.OrdinalIgnoreCase) || host.EndsWith(".internal", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("A public internet hostname is required");

        if (string.IsNullOrWhiteSpace(name) || name.Length > 120 || name != name.Trim() ||
            name.EndsWith('.') || name.StartsWith('.') || name.IndexOfAny(new[] { '<', '>', ':', '"', '/', '\\', '|', '?', '*' }) >= 0 ||
            name.Any(char.IsControl) || ReservedNames.Contains(name.Split('.')[0].TrimEnd()))
            throw new ArgumentException("Use a single safe Windows file name");

        return new DownloadIntent(uri, name, Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(uri.AbsoluteUri + "\n" + name))));
    }

    /// <summary>Whether the address is an allowed public unicast destination.</summary>
    public static bool IsPublic(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        byte[] a = address.GetAddressBytes();
        if (a.Length == 4)
        {
            return a[0] is > 0 and < 224 and not 10 and not 127 &&
                !(a[0] == 100 && a[1] is >= 64 and <= 127) &&
                !(a[0] == 169 && a[1] == 254) &&
                !(a[0] == 172 && a[1] is >= 16 and <= 31) &&
                !(a[0] == 192 && (a[1] == 168 || a[1] == 0 || (a[1] == 88 && a[2] == 99))) &&
                !(a[0] == 198 && (a[1] is 18 or 19 || (a[1] == 51 && a[2] == 100))) &&
                !(a[0] == 203 && a[1] == 0 && a[2] == 113);
        }
        // IPv6 global unicast, excluding special-purpose and transition blocks.
        return a.Length == 16 && (a[0] & 0xe0) == 0x20 &&
            !(a[0] == 0x20 && a[1] == 0x01 && (a[2] < 0x02 || (a[2] == 0x0d && a[3] == 0xb8))) &&
            !(a[0] == 0x20 && a[1] == 0x02);
    }

    private static async ValueTask<Stream> ConnectPublic(SocketsHttpConnectionContext context, CancellationToken cancellationToken)
    {
        var addresses = await Dns.GetHostAddressesAsync(context.DnsEndPoint.Host, cancellationToken).ConfigureAwait(false);
        if (addresses.Length == 0 || addresses.Any(ip => !IsPublic(ip))) throw new HttpRequestException("Non-public destination");
        foreach (IPAddress ip in addresses)
        {
            var socket = new Socket(ip.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
            try
            {
                await socket.ConnectAsync(new IPEndPoint(ip, context.DnsEndPoint.Port), cancellationToken).ConfigureAwait(false);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (SocketException) { socket.Dispose(); }
            catch { socket.Dispose(); throw; }
        }

        throw new HttpRequestException("Public destination unavailable");
    }

    /// <summary>Copy at most the approved size, returning the exact bytes written.</summary>
    public static async Task<long> CopyBoundedAsync(Stream read, Stream write, long limit, CancellationToken cancellationToken)
    {
        byte[] buffer = new byte[65536];
        long total = 0;
        int n;
        while ((n = await read.ReadAsync(buffer, cancellationToken).ConfigureAwait(false)) != 0)
        {
            if (n > limit - total) throw new InvalidDataException("File exceeds approved download size limit");
            await write.WriteAsync(buffer.AsMemory(0, n), cancellationToken).ConfigureAwait(false);
            total += n;
        }
        return total;
    }

    /// <summary>Run under the standard kiosk user's token. No caller-controlled destination directory.</summary>
    public static async Task<long> FetchAsync(DownloadIntent intent, string profile, CancellationToken cancellationToken)
    {
        using var handler = new SocketsHttpHandler
        {
            ConnectCallback = ConnectPublic,
            UseProxy = false,
            UseCookies = false,
            AllowAutoRedirect = false,
            ConnectTimeout = TimeSpan.FromSeconds(10),
            Credentials = null,
            MaxResponseHeadersLength = 16,
            AutomaticDecompression = DecompressionMethods.None,
        };
        using var client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        using var request = new HttpRequestMessage(HttpMethod.Get, intent.Uri);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.OK) throw new HttpRequestException("Only direct 200 file responses are supported");
        if (response.Content.Headers.ContentLength is > MaxBytes) throw new InvalidDataException("File exceeds size limit");
        string? serverName = response.Content.Headers.ContentDisposition?.FileNameStar ?? response.Content.Headers.ContentDisposition?.FileName;
        if (!string.IsNullOrEmpty(serverName) && !string.Equals(serverName.Trim('"'), intent.FileName, StringComparison.Ordinal))
            throw new InvalidDataException("Filename changed after approval");

        string downloads = Path.Combine(profile, "Downloads");
        string approved = Path.Combine(downloads, "ClubShell-approved");
        foreach (string dir in new[] { downloads, approved })
        {
            Directory.CreateDirectory(dir);
            if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Download folder must not be a reparse point");
        }
        string final = Path.Combine(approved, intent.FileName);
        string temp = Path.Combine(approved, Guid.NewGuid().ToString("N") + ".part");
        if (File.Exists(final) || Directory.Exists(final)) throw new IOException("Destination exists");
        bool published = false;
        try
        {
            long bytes;
            using (Stream read = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false))
            await using (var write = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, FileOptions.Asynchronous))
            {
                bytes = await CopyBoundedAsync(read, write, MaxBytes, cancellationToken).ConfigureAwait(false);
                await write.FlushAsync(cancellationToken).ConfigureAwait(false);
            }
            if (response.Content.Headers.ContentLength is long expected && bytes != expected)
                throw new InvalidDataException("Incomplete download");
            cancellationToken.ThrowIfCancellationRequested();
            // Preserve the Windows internet-zone mark. A guest cannot install or execute files via this broker.
            await File.WriteAllTextAsync(temp + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            File.Move(temp, final, overwrite: false);
            published = true;
            return bytes;
        }
        finally
        {
            if (!published) File.Delete(temp);
        }
    }
}
