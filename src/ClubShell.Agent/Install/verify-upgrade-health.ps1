# Opt-in, deferred Windows Installer health gate; no device action beyond read-only verification.
# A nonzero result before InstallFinalize requests Windows Installer transactional rollback.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][ValidatePattern('^1\.(?:0|1)\.[0-9]+$')][string]$ExpectedVersion,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedConfigHash,
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedIdentityHash
)
$ErrorActionPreference='Stop'
if(![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem){throw 'MSI health gate must execute as SYSTEM.'}
$program=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ClubShell'
$data=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ClubShell'
$agent=Join-Path $program 'Agent\ClubShellAgent.exe'
$shell=Join-Path $program 'Shell\clubshell-shell.exe'
$config=Join-Path $data 'agent.json'
$identity=Join-Path $data 'agent-identity.json'
function Assert-File($path){
  if(!(Test-Path -LiteralPath $path -PathType Leaf) -or (Get-Item -LiteralPath $path).Length -eq 0 -or ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Required upgrade file missing or linked.'}
}
function Assert-Version($file,$ver){
  Assert-File $file
  $actual=(Get-Item -LiteralPath $file).VersionInfo.ProductVersion
  if(($actual -split '\+')[0] -cne $ver -and ($actual -split '\+')[0] -cne "$ver.0"){throw 'Installed component version is not the signed target.'}
}
Assert-Version $agent $ExpectedVersion
Assert-Version $shell $ExpectedVersion
foreach($f in @($config,$identity,(Join-Path $data 'secure\agent.tokens'),(Join-Path $data 'secure\club.key'))){Assert-File $f}
if((Get-FileHash -LiteralPath $config).Hash -ine $ExpectedConfigHash -or (Get-FileHash -LiteralPath $identity).Hash -ine $ExpectedIdentityHash){throw 'Existing device configuration or identity changed unexpectedly.'}
$previousPid=0
$deadline=[DateTime]::UtcNow.AddSeconds(40)
do{
  $svc=Get-CimInstance Win32_Service -Filter "Name='ClubShellAgent'"
  if($svc -and $svc.State -eq 'Running' -and $svc.StartName -eq 'LocalSystem' -and $svc.ProcessId -gt 0 -and $svc.PathName.Trim('"') -ieq $agent){
    $process=Get-Process -Id $svc.ProcessId -ErrorAction SilentlyContinue
    if($process -and $process.Path -ieq $agent){
      if($previousPid -eq $svc.ProcessId){
        if((Get-FileHash -LiteralPath $config).Hash -ine $ExpectedConfigHash -or (Get-FileHash -LiteralPath $identity).Hash -ine $ExpectedIdentityHash){throw 'Agent changed preserved state during startup.'}
        Write-Output 'Installed pair, running service and preserved device state verified. Remote acceptance is separate.'
        exit 0
      };$previousPid=$svc.ProcessId
    }else{$previousPid=0}
  }else{$previousPid=0}
  Start-Sleep -Seconds 2
}while([DateTime]::UtcNow -lt $deadline)
throw 'New service did not reach stable local running state; request transactional rollback.'
