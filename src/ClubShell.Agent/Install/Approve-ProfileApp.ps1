<#
.SYNOPSIS
  Approves a single executable from the configured kiosk user's AppData for unelevated EZHUB launch.
  Run in a real elevated Windows administrator PowerShell. Existing global deny rules still apply.
  User-writable dependencies are not a security boundary; only explicitly selected applications are approved.
  -ClubBundle offers the known Discord, FACEIT and TLauncher files in the kiosk profile. It does not
  change club policy, access ACLs on installed apps, or approve unrecognized publishers automatically.
#>
[CmdletBinding()]
param([string]$Path, [switch]$Revoke, [switch]$List, [switch]$ClubBundle, [string]$ExpectedPublisher)
$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if(-not ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Windows administrator required.'}
$known=@('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
function Assert-SecureItem([string]$Item,[bool]$Container,[bool]$Strict=$true){
  $i=Get-Item -LiteralPath $Item -Force
  if($i.PSIsContainer -ne $Container -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected file type or reparse point.'}
  $acl=Get-Acl -LiteralPath $Item
  if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $known){throw 'Unexpected approval store owner.'}
  if(([Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0)).DiscretionaryAcl -eq $null){throw 'Approval store lacks a DACL.'}
  $dangerous=if($Strict){0xD0156}else{0xD0150}
  foreach($r in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
    if($r.AccessControlType -eq 'Allow' -and -not ($r.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and $r.IdentityReference.Value -notin $known -and ($r.FileSystemRights -band $dangerous)){throw 'Approval store is not protected.'}
  }
}
$base=Join-Path $env:ProgramData 'ClubShell'
$secure=Join-Path $base 'secure'
Assert-SecureItem $base $true $false
Assert-SecureItem $secure $true
$file=Join-Path $secure 'profile-app-approvals.txt'
$entries=@()
if(Test-Path -LiteralPath $file){Assert-SecureItem $file $false;if((Get-Item -LiteralPath $file).Length -gt 65536){throw 'Approval file too large.'};$entries=@(Get-Content -LiteralPath $file -Encoding UTF8 | Where-Object {$_})}
if($ClubBundle -and ($Path -or $Revoke -or $List -or $ExpectedPublisher)){throw 'ClubBundle cannot be combined with another approval action.'}
if($List){$entries;return}
$guest=(Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\ClubShell' -Name KioskUser).KioskUser
if(-not $guest -or $guest.Contains('\')){throw 'No configured local kiosk user.'}
$user=Get-LocalUser -Name $guest
$adminMembers=Get-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
if($adminMembers.SID.Value -contains $user.SID.Value){throw 'Kiosk account must be a standard Windows user.'}
$profile=[Environment]::ExpandEnvironmentVariables((Get-ItemProperty -LiteralPath ('HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\'+$user.SID.Value)).ProfileImagePath)
if($ClubBundle){
  function Is-SafeInstalledPath([string]$Candidate,[bool]$Directory=$false){
    try{
      $full=[IO.Path]::GetFullPath($Candidate);$root=[IO.Path]::GetPathRoot($full)
      if([IO.DriveInfo]::new($root).DriveType -ne [IO.DriveType]::Fixed){return $false}
      $current=$root;foreach($part in $full.Substring($root.Length).Split('\')){$current=Join-Path $current $part;$i=Get-Item -LiteralPath $current -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){return $false}}
      return ($i.PSIsContainer -eq $Directory)
    }catch{return $false}
  }
  function Find-FaceitProfileApp([string]$Local){
    $faceitRoot=Join-Path $Local 'FACEIT'
    if(!(Is-SafeInstalledPath $faceitRoot $true)){return}
    # Use the same cap and numeric version ordering as the Agent; never recurse across AppData.
    $entries=@(Get-ChildItem -LiteralPath $faceitRoot -Force -ErrorAction SilentlyContinue | Select-Object -First 65)
    $versions=@()
    if($entries.Count -le 64){
      $versions=@(foreach($entry in $entries){
        if($entry.PSIsContainer -and $entry.Name -match '^app-([0-9.]{1,43})\z'){
          $version=$null
          if([version]::TryParse($Matches[1],[ref]$version) -and (Is-SafeInstalledPath $entry.FullName $true)){
            [pscustomobject]@{Version=$version;Directory=$entry.FullName}
          }
        }
      })
      $versions=@($versions | Sort-Object -Property @{Expression='Version';Descending=$true},Directory)
    }
    foreach($name in @('FACEIT.exe','FACEIT-launcher.exe')){
      $rootCandidate=Join-Path $faceitRoot $name
      if(Is-SafeInstalledPath $rootCandidate){return $rootCandidate}
      foreach($versioned in $versions){
        $candidate=Join-Path $versioned.Directory $name
        if(Is-SafeInstalledPath $candidate){return $candidate}
      }
    }
  }
  $local=Join-Path $profile 'AppData\Local';$roaming=Join-Path $profile 'AppData\Roaming'
  $discordRoot=Join-Path $local 'Discord';$discord=$null
  if(Is-SafeInstalledPath $discordRoot $true){
    $discord=Get-ChildItem -LiteralPath $discordRoot -Directory -Filter 'app-*' -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTimeUtc -Descending | ForEach-Object{Join-Path $_.FullName 'Discord.exe'} |
      Where-Object {Is-SafeInstalledPath $_} | Select-Object -First 1
  }
  $faceit=Find-FaceitProfileApp $local
  $launchers=@(
    @{Title='Discord';Path=$discord;Publisher='^Discord Inc\.?$'},
    @{Title='FACEIT';Path=$faceit;Publisher='\A(?:FACEIT Ltd\.?|ESL FACEIT Group Ltd\.?|ESL Gaming GmbH)\z'},
    @{Title='TLauncher';Path=(Join-Path $roaming '.minecraft\TLauncher.exe');Publisher='^TLauncher Inc\.?$'}
  )
  foreach($app in $launchers){
    if(-not $app.Path -or !(Is-SafeInstalledPath $app.Path)){Write-Host ($app.Title+': no verified local file; skipped.') -ForegroundColor Yellow;continue}
    try{& $PSCommandPath -Path $app.Path -ExpectedPublisher $app.Publisher}catch{Write-Warning ($app.Title+': '+$_.Exception.Message)}
  }
  Write-Host 'Enable the corresponding club presets in the admin panel. Machine-wide applications require a protected install directory; do not weaken Windows ACLs to make them launch.' -ForegroundColor Green
  return
}
if(-not $Path){$Path=Read-Host 'Enter full path of an installed kiosk application EXE'}
$Path=$Path.Trim('"')
if($Path -notmatch '^[A-Za-z]:\\' -or $Path.Substring(2).Contains(':') -or $Path.Contains('/') -or $Path -match '[\x00-\x1f]' -or ($Path.Split('\')|Where-Object {$_ -in @('.','..') -or $_.EndsWith(' ') -or $_.EndsWith('.')})){throw 'Use one literal local executable path.'}
$Path=[IO.Path]::GetFullPath($Path)
$prefixes=@(((Join-Path $profile 'AppData\Local')+'\'),((Join-Path $profile 'AppData\Roaming')+'\'))
$prefix=$prefixes|Where-Object {$Path.StartsWith($_,[StringComparison]::OrdinalIgnoreCase)}|Select-Object -First 1
if(-not $prefix -or [IO.Path]::GetExtension($Path) -ine '.exe'){throw 'Target must be an EXE in this kiosk profile AppData.'}
$relative=$Path.Substring($prefix.Length);$first=$relative.Split('\')[0]
if($relative.IndexOf('\') -lt 1 -or $first -in @('Temp','Microsoft','Packages','Windows','INetCache')){throw 'System or temporary application paths not accepted.'}
$remaining=@($entries|Where-Object {$_ -notmatch '^[0-9A-Fa-f]{64}\t' -or $_.Substring(65) -ine $Path})
$approvalLock=$null
try {
if(-not $Revoke){
  $root=[IO.Path]::GetPathRoot($Path);if([IO.DriveInfo]::new($root).DriveType -ne [IO.DriveType]::Fixed){throw 'Only local fixed drives allowed.'}
  $current=$root;foreach($part in $Path.Substring($root.Length).Split('\')){$current=Join-Path $current $part;$i=Get-Item -LiteralPath $current -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse point rejected.'}}
  if($i.PSIsContainer -or $i.Length -lt 1 -or $i.Length -gt 512MB){throw 'Invalid executable.'}
  # Deny writes/deletes until the exact approved hash is persisted. Signature and hash must refer to the same stable executable.
  $approvalLock=[IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  $hash=(Get-FileHash -InputStream $approvalLock -Algorithm SHA256).Hash
  $sig=Get-AuthenticodeSignature -LiteralPath $Path
  if($ExpectedPublisher){
    if($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate){throw 'Executable signature not valid.'}
    $publisher=$sig.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false)
    if($publisher -notmatch $ExpectedPublisher){throw 'Unexpected publisher; approval not offered.'}
  }
  Write-Host ('PC: '+$env:COMPUTERNAME+' | Kiosk: '+$guest)
  Write-Host ('Exact EXE: '+$Path)
  Write-Host ('SHA256: '+$hash)
  Write-Host ('Signature: '+$sig.Status+' '+$sig.SignerCertificate.Subject)
  Write-Host 'The application will run as the standard kiosk user. Its other user-writable files may change. Global policy still applies.' -ForegroundColor Yellow
  if((Read-Host 'Type APPROVE to authorize this exact executable') -cne 'APPROVE'){throw 'Cancelled; no changes.'}
  $current=$root;foreach($part in $Path.Substring($root.Length).Split('\')){$current=Join-Path $current $part;$i=Get-Item -LiteralPath $current -Force;if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse point rejected.'}}
  $approvalLock.Position=0
  if((Get-FileHash -InputStream $approvalLock -Algorithm SHA256).Hash -ne $hash -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $hash){throw 'Executable changed during approval.'}
  $remaining+=($hash+"`t"+$Path)
}else{if((Read-Host ('Type REVOKE to remove approval for '+$Path)) -cne 'REVOKE'){throw 'Cancelled; no changes.'}}
if($remaining.Count -gt 64){throw 'Too many approvals.'}
$temp=Join-Path $secure ('profile-app-approvals-'+[guid]::NewGuid().ToString('N')+'.tmp')
[IO.File]::WriteAllLines($temp,[string[]]$remaining,[Text.UTF8Encoding]::new($false))
$acl=Get-Acl -LiteralPath $temp;$acl.SetAccessRuleProtection($true,$false);$acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
foreach($sid in @('S-1-5-18','S-1-5-32-544')){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','Allow'))}
Set-Acl -LiteralPath $temp -AclObject $acl
Assert-SecureItem $temp $false
# Windows PowerShell 5.1 binds bare $null as an empty backup path; preserve a true null string.
if(Test-Path -LiteralPath $file){[IO.File]::Replace($temp,$file,[NullString]::Value)}else{[IO.File]::Move($temp,$file)}
Assert-SecureItem $file $false
Write-Host 'Approval updated. Refresh the Games tab. Reapprove when the executable changes.' -ForegroundColor Green

} finally { if($null -ne $approvalLock){$approvalLock.Dispose()} }
