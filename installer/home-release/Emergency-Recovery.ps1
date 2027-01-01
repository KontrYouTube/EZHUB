# Authenticated, local Windows administrator recovery for an existing ClubShell kiosk.
[CmdletBinding()]
param([ValidateSet('Pause','Restore','Status')][string]$Mode)
if(!$Mode){$Mode=(Read-Host 'Mode: Pause / Restore / Status').Trim();if($Mode -notin @('Pause','Restore','Status')){throw 'Invalid recovery mode.'}}
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$base=Join-Path $env:ProgramData 'ClubShell'
$stateRoot=Join-Path $env:ProgramData 'EZHUB-Recovery'
$statePath=Join-Path $stateRoot 'state.json'
$installRoot=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ClubShell'
$agentExe=Join-Path $installRoot 'Agent\ClubShellAgent.exe'
$shellExe=Join-Path $installRoot 'Shell\clubshell-shell.exe'
$serviceName='ClubShellAgent'
$winlogon='HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$ownedShellKeys=@('SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon','SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System')
function Is-Admin {([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)}
function Assert-NormalPath([string]$Path,[bool]$Container){
  $item=Get-Item -LiteralPath $Path -Force
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -ne $Container){throw 'Unexpected link or file type in ClubShell installation.'}
}
function Assert-AdminWritableOnly([string]$Path){
  $acl=Get-Acl -LiteralPath $Path
  $operator=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $trustedInstaller=(New-Object Security.Principal.NTAccount('NT SERVICE\TrustedInstaller')).Translate([Security.Principal.SecurityIdentifier]).Value
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-18','S-1-5-32-544',$trustedInstaller,$operator)){throw 'Unexpected owner of ClubShell configuration/recovery data.'}
  $danger=[Security.AccessControl.FileSystemRights]::WriteData -bor [Security.AccessControl.FileSystemRights]::AppendData -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles
  foreach($rule in @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))){
    if($rule.AccessControlType -eq 'Allow' -and !($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and ($rule.FileSystemRights -band $danger) -and $rule.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544',$trustedInstaller,$operator)){throw 'Non-administrator can modify protected configuration/recovery data.'}
  }
}
function Ensure-StateDirectory {
  if(!(Test-Path -LiteralPath $stateRoot)){$acl=New-Object Security.AccessControl.DirectorySecurity;$acl.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)',[Security.AccessControl.AccessControlSections]::Access);$dir=New-Object IO.DirectoryInfo($stateRoot);$dir.Create($acl)}
  Assert-NormalPath $stateRoot $true;Assert-AdminWritableOnly $stateRoot
  $check=Get-Acl -LiteralPath $stateRoot
  if(!$check.AreAccessRulesProtected){throw 'Recovery directory ACL is not protected.'}
}
function Read-State {
  if(!(Test-Path -LiteralPath $statePath)){return $null}
  Assert-NormalPath $stateRoot $true;Assert-AdminWritableOnly $stateRoot
  Assert-NormalPath $statePath $false;Assert-AdminWritableOnly $statePath
  Get-Content -LiteralPath $statePath -Raw|ConvertFrom-Json
}
function Save-State($state){
  Ensure-StateDirectory
  if(Test-Path -LiteralPath $statePath){Assert-NormalPath $statePath $false;Assert-AdminWritableOnly $statePath}
  $tmp=Join-Path $stateRoot ('state-'+[guid]::NewGuid().ToString('N')+'.json')
  $state|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $tmp -Encoding UTF8
  Move-Item -LiteralPath $tmp -Destination $statePath -Force
}
function Get-Kiosk {
  foreach($p in @($base,$installRoot,(Join-Path $installRoot 'Agent'),(Join-Path $installRoot 'Shell'))){Assert-NormalPath $p $true;Assert-AdminWritableOnly $p}
  foreach($p in @((Join-Path $base 'agent.json'),$agentExe,$shellExe)){Assert-NormalPath $p $false;Assert-AdminWritableOnly $p}
  $cfg=Get-Content -LiteralPath (Join-Path $base 'agent.json') -Raw|ConvertFrom-Json
  if($cfg.server.baseUrl -cne 'https://device.example.invalid/api/v1' -or $cfg.shell.exePath -ine $shellExe){throw 'Not the expected EZHUB production configuration.'}
  $regKiosk=(Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\ClubShell' -Name KioskUser).KioskUser
  $name=[string]$cfg.shell.kioskUser.name
  if($name -notmatch '^[A-Za-z0-9_.-]{1,20}$' -or $name -ine $regKiosk){throw 'Kiosk identity differs between config and installer registry.'}
  $local=Get-LocalUser -Name $name
  $sid=$local.SID.Value
  if($sid -notmatch '^S-1-5-21-[0-9]+-[0-9]+-[0-9]+-[0-9]+$' -or $sid -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Use a separate, authenticated Windows administrator account, not the kiosk account.'}
  $admins=Get-LocalGroup -SID 'S-1-5-32-544'
  if((Get-LocalGroupMember -Group $admins)|Where-Object SID -eq $local.SID){throw 'Configured kiosk is privileged. Recovery refuses to alter its profile.'}
  $svc=Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
  if(!$svc -or $svc.PathName.Trim('"') -ine $agentExe -or $svc.StartName -notin @('LocalSystem','NT AUTHORITY\SYSTEM') -or $svc.StartMode -notin @('Auto','Manual','Disabled')){throw 'Not the expected installed ClubShell service.'}
  [pscustomobject]@{name=$name;sid=$sid;startMode=$svc.StartMode;running=($svc.State -eq 'Running');delayed=((Get-Item -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\ClubShellAgent').GetValue('DelayedAutoStart',0) -eq 1)}
}
function Invoke-KioskHive([string]$Sid,[scriptblock]$Action){
  $root="Registry::HKEY_USERS\$Sid"
  if(Test-Path -LiteralPath $root){& $Action $root;return}
  # Load only the known kiosk's local profile; never load arbitrary paths or other user hives.
  $profile=Get-CimInstance Win32_UserProfile -Filter "SID='$Sid'"
  if(!$profile -or $profile.Special){throw 'No ordinary kiosk profile found; cannot verify its shell.'}
  $profilePath=[IO.Path]::GetFullPath($profile.LocalPath)
  $profilesBase=[IO.Path]::GetFullPath((New-Object IO.DirectoryInfo([Environment]::GetFolderPath('UserProfile'))).Parent.FullName).TrimEnd('\')+'\'
  if(!$profilePath.StartsWith($profilesBase,[StringComparison]::OrdinalIgnoreCase)){throw 'Kiosk profile is not under the local user profile directory.'}
  $nt=Join-Path $profilePath 'NTUSER.DAT';Assert-NormalPath $profilePath $true;Assert-NormalPath $nt $false
  $mount='EZHUBRecovery_'+[guid]::NewGuid().ToString('N');$key='HKU\'+$mount
  & "$env:windir\System32\reg.exe" load $key $nt | Out-Null
  if($LASTEXITCODE -ne 0){throw 'Kiosk hive could not be opened; use normal administrator sign-in, not an offline credential bypass.'}
  try {& $Action "Registry::HKEY_USERS\$mount"}finally{
    [GC]::Collect();[GC]::WaitForPendingFinalizers()
    & "$env:windir\System32\reg.exe" unload $key | Out-Null
    if($LASTEXITCODE -ne 0){Write-Warning 'Kiosk hive could not be unloaded. Do not reboot before a Windows administrator verifies recovery.'}
  }
}
function Get-ShellOverrides([string]$Hive){
  foreach($relative in $ownedShellKeys){
    $p=Join-Path $Hive $relative
    if(!(Test-Path -LiteralPath $p)){continue}
    $key=Get-Item -LiteralPath $p
    $value=$key.GetValue('Shell',$null)
    if($null -eq $value -or [string]::IsNullOrWhiteSpace([string]$value) -or $value -ieq 'explorer.exe'){continue}
    if($value -ine $shellExe -and $value -ine ('"'+$shellExe+'"')){throw 'The kiosk has a different custom shell. It is not a ClubShell-owned override; refusing to change it.'}
    $relative
  }
}
function Get-OwnAutoLogon([string]$Guest){
  $key=Get-Item -LiteralPath $winlogon
  $a=$key.GetValue('AutoAdminLogon','0');$name=$key.GetValue('DefaultUserName','');$domain=$key.GetValue('DefaultDomainName','')
  $owned=$name -ieq $Guest -and ($domain -ieq $env:COMPUTERNAME -or [string]::IsNullOrEmpty($domain) -or $domain -eq '.')
  # Never read or touch any Windows sign-in password. Clear-text legacy/other mechanisms are not managed here.
  if($owned -and 'DefaultPassword' -in $key.GetValueNames()){throw 'A legacy clear-text auto-logon value exists; use the responsible Windows administrator to resolve it.'}
  [pscustomobject]@{owned=$owned;enabled=($a -eq '1');forced=($key.GetValue('ForceAutoLogon','0') -eq '1');countPresent=('AutoLogonCount' -in $key.GetValueNames())}
}
function Stop-OwnShell([string]$Sid){
  foreach($p in @(Get-CimInstance Win32_Process -Filter "Name='clubshell-shell.exe'")){
    if($p.ExecutablePath -ine $shellExe){continue}
    $owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
    if($owner.ReturnValue -eq 0 -and $owner.Sid -eq $Sid){Stop-Process -Id $p.ProcessId -ErrorAction Stop}
  }
}
try{
  if($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitProcess -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0){throw 'Run interactively on the club PC under its independent Windows administrator account.'}
  if(!(Is-Admin)){
    $pr=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy RemoteSigned -File `"$PSCommandPath`" -Mode $Mode" -Wait -PassThru;exit $pr.ExitCode
  }
  $kiosk=Get-Kiosk
  $state=Read-State
  if($Mode -eq 'Status'){
    Write-Host "Host: $env:COMPUTERNAME; kiosk: $($kiosk.name); Agent startup: $($kiosk.startMode), running: $($kiosk.running)."
    if($state){Write-Host "Last verified recovery action: $($state.state)"}
    exit 0
  }
  if($Mode -eq 'Pause'){
    if($state -and $state.state -in @('pausing','paused')){throw 'A prior recovery pause is still active. Inspect Status or use Restore; do not overwrite the backup.'}
    if((Read-Host "Type PAUSE $env:COMPUTERNAME to stop the guest kiosk and keep the independent administrator account") -cne "PAUSE $env:COMPUTERNAME"){throw 'Cancelled.'}
    $shellOverrides=@(Invoke-KioskHive $kiosk.sid {param($h) Get-ShellOverrides $h})
    $auto=Get-OwnAutoLogon $kiosk.name
    $state=[pscustomobject]@{schema=1;host=$env:COMPUTERNAME;kiosk=$kiosk.name;sid=$kiosk.sid;originalStart=$kiosk.startMode;originalRunning=$kiosk.running;originalDelayed=$kiosk.delayed;ownedShellOverrides=$shellOverrides;autoLogonWasOwned=$auto.owned;autoLogonWasEnabled=$auto.enabled;autoLogonWasForced=$auto.forced;state='pausing';at=(Get-Date).ToUniversalTime().ToString('o')}
    Save-State $state
    # Disable only the validated ClubShell service; stop first before touching its guest shell policy.
    Set-Service -Name $serviceName -StartupType Disabled
    Stop-Service -Name $serviceName -ErrorAction Stop
    (Get-Service -Name $serviceName).WaitForStatus([ServiceProcess.ServiceControllerStatus]::Stopped,[TimeSpan]::FromSeconds(40))
    $autoNow=Get-OwnAutoLogon $kiosk.name
    if($autoNow.owned){
      Set-ItemProperty -LiteralPath $winlogon -Name AutoAdminLogon -Value '0' -Type String
      if($autoNow.forced){Remove-ItemProperty -LiteralPath $winlogon -Name ForceAutoLogon -ErrorAction Stop}
      # Leave the existing LSA secret and account identifiers untouched (the Agent manages them on restoration).
    }
    Invoke-KioskHive $kiosk.sid {param($h)
      $present=@(Get-ShellOverrides $h)
      foreach($relative in $present){
        if($relative -notin $state.ownedShellOverrides){throw 'New shell configuration appeared; refusing to modify it.'}
        Remove-ItemProperty -LiteralPath (Join-Path $h $relative) -Name Shell -ErrorAction Stop
      }
    }
    Stop-OwnShell $kiosk.sid
    $state.state='paused';Save-State $state
    Write-Host 'ClubShell paused. Service disabled, only its guest shell overrides removed, guest auto-logon paused if owned by this kiosk.' -ForegroundColor Green
    Write-Host 'Stay signed into the independent administrator account. Sign out the guest via standard Windows controls when needed; do not start Explorer with guest/admin credentials from this script.'
    exit 0
  }
  if(!$state -or $state.schema -ne 1 -or $state.host -cne $env:COMPUTERNAME -or $state.sid -cne $kiosk.sid -or $state.kiosk -ine $kiosk.name -or $state.state -notin @('paused','pausing') -or $state.originalStart -notin @('Auto','Manual','Disabled') -or $state.originalRunning -isnot [bool] -or $state.originalDelayed -isnot [bool]){throw 'No matching local recovery backup; will not guess service or user settings.'}
  if($kiosk.running -or $kiosk.startMode -ne 'Disabled'){throw 'The service was externally changed after pause. Review it manually before restoring.'}
  if((Read-Host "Type RESTORE $env:COMPUTERNAME to let the same ClubShell Agent resume its normal kiosk policies") -cne "RESTORE $env:COMPUTERNAME"){throw 'Cancelled.'}
  $auto=Get-OwnAutoLogon $kiosk.name
  if($auto.enabled -and !$auto.owned){throw 'A different Windows auto-logon has appeared; not safe to restore the kiosk.'}
  $start=switch($state.originalStart){'Auto'{'Automatic'}'Manual'{'Manual'}'Disabled'{'Disabled'}}
  try {
    Set-Service -Name $serviceName -StartupType $start
    if($state.originalDelayed -and $start -eq 'Automatic'){& "$env:windir\System32\sc.exe" config $serviceName start= delayed-auto | Out-Null;if($LASTEXITCODE -ne 0){throw 'Could not restore the previous delayed-start mode.'}}
    if($state.originalRunning -and $start -ne 'Disabled'){
      Start-Service -Name $serviceName
      (Get-Service -Name $serviceName).WaitForStatus([ServiceProcess.ServiceControllerStatus]::Running,[TimeSpan]::FromSeconds(40))
    }
    # The same trusted Agent re-applies its own per-kiosk shell and autologon from its protected configs/DPAPI store.
    # Do not manually restore arbitrary registry values, secrets, account passwords or policy settings.
    $state.state='restored';Save-State $state
    Write-Host 'Previous Agent startup mode restored. If it was running, it was restarted to reapply normal ClubShell policies.' -ForegroundColor Green
    Write-Host 'Verify the online seat and administrator access before signing out or manually rebooting.'
  }catch {
    Stop-Service -Name $serviceName -ErrorAction SilentlyContinue
    Set-Service -Name $serviceName -StartupType Disabled -ErrorAction SilentlyContinue
    try {
      if((Get-Service -Name $serviceName).Status -eq 'Stopped'){
        $current=Get-OwnAutoLogon $kiosk.name
        if($current.owned){Set-ItemProperty -LiteralPath $winlogon -Name AutoAdminLogon -Value '0' -Type String;if($current.forced){Remove-ItemProperty -LiteralPath $winlogon -Name ForceAutoLogon -ErrorAction Stop}}
        Invoke-KioskHive $kiosk.sid {param($h) foreach($relative in @(Get-ShellOverrides $h)){Remove-ItemProperty -LiteralPath (Join-Path $h $relative) -Name Shell -ErrorAction Stop}}
        Stop-OwnShell $kiosk.sid
      }
    }catch{Write-Warning 'Secondary recovery could not finish. Do not sign out or reboot before checking the kiosk configuration.'}
    Write-Warning 'Restore failed; Agent is left disabled. Stay in the administrator account and check recovery Status.';throw
  }
}catch{Write-Host ('ERROR: '+$_.Exception.Message) -ForegroundColor Red;exit 1}
