using System.Diagnostics;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using ClubShell.Windows.Native;
using Microsoft.Win32.SafeHandles;

namespace ClubShell.Agent.Updates;

/// <summary>Upgrade-specific Shell shutdown, without weakening the IPC executable identity check.</summary>
[SupportedOSPlatform("windows")]
public static class UpgradeShellLifecycle
{
    public const string InstallLockName = "ezhub-install-shell-stop.lock";
    public const string LegacyVisibleLockName = "ezhub-visible-upgrade.lock";
    // Exact Shell payload digests independently extracted from the locally verified signed releases.
    // This is a one-time compatibility bridge for releases that predate the dedicated install lock.
    private static readonly HashSet<string> PriorShellDigests = new(StringComparer.OrdinalIgnoreCase)
    {
        "F05534AB809A36423032C4DF86BD3614762D2348E0446CD4A7B74F60A8040C81",
        "48C4F964B69F6D8B602482391CCE4D4114AEBE54FAD6873BF1AA264E5A078EA2",
        "54E1A25689E808C5ED606188258D84292D5848E6508706D5FAF343DF2C5882C0",
        "18B50F5418994E36A083D01E9836A4678E43EF709F0D0B2A53BA475C1BE98AD7",
        "1F0D1D83E8E940D2BCAA0D046E95179221F85498AA3EA95293C9E89572F83C16",
        "C6E46604D0B1F7DD05C03075AC4F1EE09CE8DC9AD26F70CBA19A4FC4C24EEFF8",
    };

    public static bool ShouldStopShell(bool keepOnOrdinaryExit, bool installLockHeld)
        => !keepOnOrdinaryExit || installLockHeld;

    /// <summary>A protected exclusive lock is meaningful only while a real local upgrader holds it.</summary>
    public static bool IsProtectedLockHeld(string secureDir, string lockName)
    {
        if (lockName is not (InstallLockName or LegacyVisibleLockName) || !Path.IsPathFullyQualified(secureDir))
            return false;
        try
        {
            for (DirectoryInfo? parent = new(secureDir); parent is not null; parent = parent.Parent)
            {
                if (!parent.Exists || (parent.Attributes & FileAttributes.ReparsePoint) != 0) return false;
            }
            PrivateReleaseStager.AssertPrivateAcl(new DirectoryInfo(secureDir).GetAccessControl());
            string path = Path.Combine(secureDir, lockName);
            var info = new FileInfo(path);
            if (!info.Exists || (info.Attributes & FileAttributes.ReparsePoint) != 0) return false;
            PrivateReleaseStager.AssertPrivateAcl(info.GetAccessControl());
            try
            {
                using var probe = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None);
                return false;
            }
            catch (IOException ex) when ((ex.HResult & 0xffff) is 32 or 33) { return true; }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or System.Security.SecurityException)
        { return false; }
    }

    private static bool IsBackupPath(string image, string systemRoot)
    {
        if (!Path.IsPathFullyQualified(image) || !Path.IsPathFullyQualified(systemRoot)) return false;
        string root = Path.Combine(systemRoot, "Config.Msi");
        return string.Equals(Path.GetFullPath(image), image, StringComparison.OrdinalIgnoreCase)
            && string.Equals(Path.GetDirectoryName(image), root, StringComparison.OrdinalIgnoreCase)
            && Regex.IsMatch(Path.GetFileName(image), @"\A[0-9a-f]{1,16}\.rbf\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }

    public static bool IsKnownDisplacedShell(string image, string systemRoot, string sha256, string expectedExe,
        string installedExe, bool kioskSidMatches, bool sessionMatches, bool updateLockHeld)
        => updateLockHeld && kioskSidMatches && sessionMatches
            && string.Equals(expectedExe, installedExe, StringComparison.OrdinalIgnoreCase)
            && IsBackupPath(image, systemRoot) && PriorShellDigests.Contains(sha256);

    /// <summary>
    /// First upgrade from an older helper: MSI can move its still-running Shell into Config.Msi.
    /// Never attach to it or accept its pipe. Close only a held kernel process handle whose exact
    /// protected backup file has a previously verified Shell digest and whose token is the active kiosk user's.
    /// </summary>
    public static void RecoverDisplacedShell(string secureDir, string expectedExe, uint sessionId, string? kioskSid, ILogger logger)
    {
        if (sessionId == 0 || string.IsNullOrWhiteSpace(kioskSid) || !IsProtectedLockHeld(secureDir, LegacyVisibleLockName)) return;
        string installedExe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ClubShell", "Shell", "clubshell-shell.exe");
        if (!string.Equals(expectedExe, installedExe, StringComparison.OrdinalIgnoreCase)) return;
        string? systemRoot = Path.GetPathRoot(Environment.SystemDirectory);
        if (systemRoot is null) return;
        var backupRoot = new DirectoryInfo(Path.Combine(systemRoot, "Config.Msi"));
        try
        {
            if (!backupRoot.Exists || (backupRoot.Attributes & FileAttributes.ReparsePoint) != 0) return;
            PrivateReleaseStager.AssertPrivateAcl(backupRoot.GetAccessControl());
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        { return; }

        foreach (var candidate in Process.GetProcesses())
        {
            using (candidate)
            {
                try
                {
                    if (candidate.SessionId != sessionId || !(candidate.ProcessName.Equals("clubshell-shell", StringComparison.OrdinalIgnoreCase)
                        || candidate.ProcessName.EndsWith(".rbf", StringComparison.OrdinalIgnoreCase))) continue;
                    uint pid = (uint)candidate.Id;
                    using SafeProcessHandle process = Kernel32.OpenProcess(NativeConst.SYNCHRONIZE | NativeConst.PROCESS_QUERY_LIMITED_INFORMATION | NativeConst.PROCESS_TERMINATE, false, pid);
                    if (process.IsInvalid || Kernel32.QueryFullProcessImageName(process) is not { } image || !IsBackupPath(image, systemRoot)
                        || !Kernel32.GetExitCodeProcess(process, out uint exit) || exit != NativeConst.STILL_ACTIVE) continue;
                    if (!Advapi32.OpenProcessToken(process, NativeConst.TOKEN_QUERY, out SafeTokenHandle token)) continue;
                    bool sidMatches, sessionMatches;
                    using (token)
                    {
                        sidMatches = string.Equals(Advapi32.GetTokenUserSid(token), kioskSid, StringComparison.OrdinalIgnoreCase);
                        sessionMatches = Advapi32.TryGetTokenDword(token, TOKEN_INFORMATION_CLASS.TokenSessionId, out uint tokenSession) && tokenSession == sessionId;
                    }
                    if (!sidMatches || !sessionMatches) continue;
                    var backup = new FileInfo(image);
                    if (!backup.Exists || (backup.Attributes & FileAttributes.ReparsePoint) != 0 || backup.Length > 128 * 1024 * 1024) continue;
                    PrivateReleaseStager.AssertPrivateAcl(backup.GetAccessControl());
                    using var file = new FileStream(image, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
                    PrivateReleaseStager.AssertPrivateAcl(file.GetAccessControl());
                    string digest = Convert.ToHexString(SHA256.HashData(file));
                    if (!IsKnownDisplacedShell(image, systemRoot, digest, expectedExe, installedExe, sidMatches, sessionMatches,
                        IsProtectedLockHeld(secureDir, LegacyVisibleLockName))
                        || !string.Equals(Kernel32.QueryFullProcessImageName(process), image, StringComparison.OrdinalIgnoreCase)) continue;
                    if (Kernel32.TerminateProcess(process, 0) && Kernel32.WaitForSingleObject(process, 5000) == 0)
                        logger.LogInformation("Closed verified MSI-displaced previous Shell pid {Pid}; launching current Shell", pid);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidOperationException or System.ComponentModel.Win32Exception or System.Security.SecurityException)
                { logger.LogDebug(ex, "Skipping unverified MSI-displaced process"); }
            }
        }
    }
}
