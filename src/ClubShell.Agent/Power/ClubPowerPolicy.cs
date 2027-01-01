using System.Diagnostics;
using System.Runtime.Versioning;
using System.Security.Principal;
using ClubShell.Agent.Server;
using ClubShell.Core.Configuration;
using Microsoft.Extensions.Options;

namespace ClubShell.Agent.Power;

/// <summary>Keep enrolled private-club PCs awake on mains power; do not alter display or battery timeouts.</summary>
[SupportedOSPlatform("windows")]
public sealed class ClubPowerPolicy(ServerConnection connection, IOptionsMonitor<AgentSettings> settings, ILogger<ClubPowerPolicy> logger) : BackgroundService
{
    private string? _status;
    /// <summary>Result of the latest policy application (or null if not applicable).</summary>
    public string? Status => Volatile.Read(ref _status);

    /// <summary>Restriction to a private club Agent running as SYSTEM with an enrolled PC identity.</summary>
    public static bool Applies(bool privateClub, bool enrolled, bool system) => privateClub && enrolled && system;

    /// <inheritdoc />
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            using var identity = WindowsIdentity.GetCurrent();
            if (Applies(settings.CurrentValue.Session.PrivateClub, connection.PcId.HasValue, identity.IsSystem))
            {
                try
                {
                    bool sleep = await SetTimeoutAsync("standby-timeout-ac", stoppingToken).ConfigureAwait(false);
                    bool hibernate = await SetTimeoutAsync("hibernate-timeout-ac", stoppingToken).ConfigureAwait(false);
                    Volatile.Write(ref _status, sleep && hibernate ? "applied" : "failed");
                    if (!sleep || !hibernate) logger.LogWarning("Club AC idle policy could not be fully applied");
                }
                catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException or InvalidOperationException)
                {
                    Volatile.Write(ref _status, "failed");
                    logger.LogWarning("Club AC idle policy unavailable");
                }
            }
            else { Volatile.Write(ref _status, null); }
            await Task.Delay(TimeSpan.FromMinutes(Status is null ? 1 : 15), stoppingToken).ConfigureAwait(false);
        }
    }

    private static async Task<bool> SetTimeoutAsync(string setting, CancellationToken cancellationToken)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "powercfg.exe"))
        {
            UseShellExecute = false,
            CreateNoWindow = true
        };
        start.ArgumentList.Add("/change");
        start.ArgumentList.Add(setting);
        start.ArgumentList.Add("0");
        using var process = Process.Start(start);
        if (process is null) return false;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        try { await process.WaitForExitAsync(timeout.Token).ConfigureAwait(false); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return false; }
        return process.ExitCode == 0;
    }
}
