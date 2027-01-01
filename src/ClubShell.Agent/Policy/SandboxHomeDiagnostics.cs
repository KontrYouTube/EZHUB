using System.ComponentModel;
using System.Runtime.Versioning;
using System.Security.Principal;
using ClubShell.Core.Configuration;
using ClubShell.Windows.Sessions;

namespace ClubShell.Agent.Policy;

/// <summary>Only the disposable HOME lab uses the built-in WDAG account for diagnostic UI/registry tests.
/// This never provisions or elevates that account, and cannot activate against an online club server.</summary>
[SupportedOSPlatform("windows")]
internal static class SandboxHomeDiagnostics
{
    private const string UserName = "WDAGUtilityAccount";

    internal static bool IsEnabled(AgentSettings settings, string? kioskUser) =>
        string.Equals(settings.Server.BaseUrl.TrimEnd('/'), "http://127.0.0.1:8787/api/v1", StringComparison.OrdinalIgnoreCase) &&
        string.Equals(kioskUser, UserName, StringComparison.OrdinalIgnoreCase) &&
        File.Exists(@"C:\EZHUB-Payload\SANDBOX-ONLY.txt") &&
        File.Exists(@"C:\EZHUB-Test\worker\ready.txt");

    internal static bool IsActiveSession(AgentSettings settings, string? kioskUser, int sessionId)
    {
        if (sessionId <= 0 || !IsEnabled(settings, kioskUser)) return false;
        try { return WtsSessions.Get((uint)sessionId) is { IsActive: true } session &&
            string.Equals(session.UserName, UserName, StringComparison.OrdinalIgnoreCase); }
        catch (Win32Exception) { return false; }
    }

    internal static string? ActiveSid(AgentSettings settings, string? kioskUser)
    {
        if (!IsEnabled(settings, kioskUser)) return null;
        try
        {
            var active = WtsSessions.Enumerate().Where(s => s.IsActive && string.Equals(s.UserName, UserName, StringComparison.OrdinalIgnoreCase)).ToArray();
            if (active.Length != 1) return null;
            return ((SecurityIdentifier)new NTAccount(active[0].QualifiedUser ?? UserName).Translate(typeof(SecurityIdentifier))).Value;
        }
        catch (Exception ex) when (ex is IdentityNotMappedException or Win32Exception) { return null; }
    }
}
