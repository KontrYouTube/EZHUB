# Explicit local Windows administrator tool. No remote command, automatic apply, arbitrary executable or URL.
[CmdletBinding()]
param([ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseId,[switch]$InstallConfirmed)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$program=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ClubShell'
$data=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ClubShell'
$secure=Join-Path $data 'secure';$stage=Join-Path $secure 'ezhub-releases';$baseline=Join-Path $secure 'ezhub-baseline'
$install=Join-Path $program 'Agent\Install';$expected=Join-Path $install 'apply-private-upgrade-visible.ps1';$inspect=Join-Path $install 'inspect-private-upgrade.ps1'
function Protected([string]$Path,[bool]$Directory,[bool]$New=$false){
 $item=Get-Item -LiteralPath $Path -Force
 if($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected protected path.'}
 $acl=Get-Acl -LiteralPath $Path;$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;$trusted=@('S-1-5-18','S-1-5-32-544')
 $write=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
 foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and $rule.IdentityReference.Value -notin $trusted){throw 'Protected path grants untrusted write rights.'}}
 if($owner -notin $trusted){if(!$New -or $owner -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Untrusted owner.'};$acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')));Set-Acl -LiteralPath $Path -AclObject $acl}
 if((Get-Acl -LiteralPath $Path).GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'Owner verification failed.'}
}
function Move-RecoveryDirectory([string]$Source,[string]$Destination){
 for($attempt=0;$attempt -lt 20;$attempt++){
  try{[IO.Directory]::Move($Source,$Destination);return}catch [IO.IOException]{if($attempt -eq 19){throw};Start-Sleep -Milliseconds 250}
 }
}
# Only recognize the documented native cancellation error. Unrelated failures must not be treated as consent.
function Is-UacCancellation([Exception]$ErrorException){
 for($cause=$ErrorException;$null -ne $cause;$cause=$cause.InnerException){
  if($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223){return $true}
 }
 return $false
}
$localLock=$null;$shellStopLock=$null
try {
 if($InstallConfirmed -and !$ReleaseId){throw 'Explicit confirmation requires an exact release ID.'}
 if([IO.Path]::GetFullPath($PSCommandPath) -ine $expected){throw 'Run only the installed EZHUB update helper.'}
 for($d=Get-Item -LiteralPath $install -Force;$null -ne $d;$d=$d.Parent){if($d.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked installer path.'}}
 Protected $expected $false;Protected $inspect $false
 $identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=[Security.Principal.WindowsPrincipal]$identity
 if($identity.IsSystem -or -not [Environment]::UserInteractive){throw 'Interactive independent Windows administrator required.'}
 if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){
  $args=@('-NoProfile','-ExecutionPolicy','RemoteSigned','-File',('"'+$expected+'"'));if($ReleaseId){$args+=@('-ReleaseId',$ReleaseId)}
  if($InstallConfirmed){$args+='-InstallConfirmed'}
  try{
   $child=Start-Process -FilePath (Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe') -Verb RunAs -ArgumentList $args -WindowStyle Hidden -Wait -PassThru
  }catch{if(Is-UacCancellation $_.Exception){exit 1223};throw}
  exit $child.ExitCode
 }
 Add-Type -AssemblyName System.Windows.Forms
 Add-Type -AssemblyName System.Drawing
 Protected $secure $true;Protected $stage $true;Protected $baseline $true
 $lockPath=Join-Path $secure 'ezhub-visible-upgrade.lock';$exists=Test-Path -LiteralPath $lockPath;if($exists){Protected $lockPath $false}
 try{$localLock=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}catch [IO.IOException]{if($InstallConfirmed){exit 1618};throw}
 Protected $lockPath $false (!$exists)
 $ids=if($ReleaseId){@($ReleaseId)}else{@(Get-ChildItem -LiteralPath $stage -Directory -Force|Where-Object {$_.Name -cmatch '^[a-f0-9]{64}$'}|Select-Object -First 8 -ExpandProperty Name)}
 $candidates=@(foreach($id in $ids){try{$r=(& $inspect -ReleaseId $id)|ConvertFrom-Json;if($r.status -eq 'validatedOnly'){[pscustomobject]@{id=$id;meta=$r}}}catch{}})
 if(!$candidates.Count){throw 'No independently verified new release is staged, or the local recovery copy is invalid.'}
 $candidate=$candidates|Sort-Object {[version]$_.meta.target} -Descending|Select-Object -First 1;$id=$candidate.id
 if(!$InstallConfirmed){
  $answer=[Windows.Forms.MessageBox]::Show(('Установить проверенное обновление EZHUB '+$candidate.meta.target+'? Игры должны быть закрыты; оболочка перезапустится без перезагрузки Windows.'),'EZHUB — обновление',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question)
  if($answer -ne [Windows.Forms.DialogResult]::Yes){return}
 }
 $pre=(& $inspect -ReleaseId $id)|ConvertFrom-Json
 if($pre.status -ne 'validatedOnly' -or $pre.target -ne $candidate.meta.target -or $pre.baseline -ne $candidate.meta.baseline -or $pre.configSha256 -notmatch '^[a-f0-9]{64}$' -or $pre.identitySha256 -notmatch '^[a-f0-9]{64}$'){throw 'Independent preflight changed.'}
 $target=[IO.Path]::GetFullPath((Join-Path $stage $id));if(!$target.StartsWith($stage+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid release path.'};Protected $target $true
 $msi=Join-Path $target 'ClubShell.msi';$manifestPath=Join-Path $target 'manifest.json';$signaturePath=Join-Path $target 'manifest.sig';foreach($f in @($msi,$manifestPath,$signaturePath)){Protected $f $false}
 $digests=@{};foreach($f in @($msi,$manifestPath,$signaturePath)){$digests[(Split-Path $f -Leaf)]=(Get-FileHash -LiteralPath $f).Hash}
 if($digests['manifest.json'] -ine $id){throw 'Manifest identity mismatch.'}
 $progressSource=Join-Path $install 'VisibleUpgradeProgress.cs.txt';Protected $progressSource $false
 Add-Type -TypeDefinition (Get-Content -LiteralPath $progressSource -Raw -Encoding UTF8) -ReferencedAssemblies System.Windows.Forms,System.Drawing
 $properties='REBOOT=ReallySuppress EZHUBSIGNEDUPGRADE=1 EZHUBEXPECTEDCONFIGHASH='+$pre.configSha256+' EZHUBEXPECTEDIDENTITYHASH='+$pre.identitySha256
 # Held exclusively during actual MSI execution so the running Agent stops its tracked Shell on shutdown.
 # Ordinary service restarts and download/preflight retain the previous keep-Shell behavior.
 $shellStopPath=Join-Path $secure 'ezhub-install-shell-stop.lock';$shellStopExists=Test-Path -LiteralPath $shellStopPath
 if($shellStopExists){Protected $shellStopPath $false}
 $shellStopLock=[IO.File]::Open($shellStopPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 Protected $shellStopPath $false (!$shellStopExists)
 try{$result=[EzHubVisibleUpgrade]::Run($msi,$properties,$pre.target)}finally{$shellStopLock.Dispose();$shellStopLock=$null}
 if($result -ne 0){throw ('MSI result '+$result+'; keep previous recovery seed and check rollback independently.')}
 foreach($f in @((Join-Path $program 'Agent\ClubShellAgent.exe'),(Join-Path $program 'Shell\clubshell-shell.exe'))){if((Get-Item -LiteralPath $f).VersionInfo.ProductVersion.Split('+')[0] -notin @($pre.target,($pre.target+'.0'))){throw 'Installed versions did not match signed target.'}}
 if((Get-FileHash -LiteralPath (Join-Path $data 'agent.json')).Hash -ine $pre.configSha256 -or (Get-FileHash -LiteralPath (Join-Path $data 'agent-identity.json')).Hash -ine $pre.identitySha256 -or (Get-Service ClubShellAgent).Status -ne 'Running'){throw 'Preserved state or service failure; keep previous recovery seed.'}
 # Persist an administrator-owned recovery receipt before rotating the baseline. If the rename is interrupted,
 # the new agent verifies the installed bytes and the same signed MSI before finishing it under the same lock.
 $receipt=Join-Path $secure 'ezhub-baseline-receipt.json';$receiptTemp=Join-Path $secure ('ezhub-baseline-receipt-'+[Guid]::NewGuid().ToString('N')+'.tmp')
 $installedAgent=Join-Path $program 'Agent\ClubShellAgent.exe';$installedShell=Join-Path $program 'Shell\clubshell-shell.exe'
 $receiptData=[ordered]@{version=$pre.target;releaseId=$id;agentSha256=(Get-FileHash -LiteralPath $installedAgent).Hash.ToLowerInvariant();shellSha256=(Get-FileHash -LiteralPath $installedShell).Hash.ToLowerInvariant()}
 [IO.File]::WriteAllText($receiptTemp,($receiptData|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false));Protected $receiptTemp $false $true
 if(Test-Path -LiteralPath $receipt){Protected $receipt $false;[IO.File]::Replace($receiptTemp,$receipt,$null)}else{[IO.File]::Move($receiptTemp,$receipt)};Protected $receipt $false
 # Commit a matching independent recovery copy only after the MSI transaction and health checks succeeded.
 $stamp=Get-Date -Format 'yyyyMMddHHmmss';$next=Join-Path $secure ('ezhub-baseline-new-'+$pre.target+'-'+$stamp);$backup=Join-Path $secure ('ezhub-baseline-old-'+$pre.baseline+'-'+$stamp)
 foreach($p in @($next,$backup,$baseline)){if(!([IO.Path]::GetFullPath($p)).StartsWith($secure+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid recovery path.'}}
 if((Test-Path -LiteralPath $next) -or (Test-Path -LiteralPath $backup)){throw 'Recovery destination exists.'};New-Item -ItemType Directory -Path $next|Out-Null;Protected $next $true $true
 foreach($name in @('ClubShell.msi','manifest.json','manifest.sig')){$a=Join-Path $target $name;$b=Join-Path $next $name;Protected $a $false;if((Get-FileHash -LiteralPath $a).Hash -ne $digests[$name]){throw 'Signed source changed.'};[IO.File]::Copy($a,$b,$false);Protected $b $false $true;if((Get-FileHash -LiteralPath $b).Hash -ne $digests[$name]){throw 'Recovery copy mismatch.'}}
 [GC]::Collect();[GC]::WaitForPendingFinalizers()
 Move-RecoveryDirectory $baseline $backup;try{Move-RecoveryDirectory $next $baseline}catch{if(!(Test-Path -LiteralPath $baseline)){Move-RecoveryDirectory $backup $baseline};throw};Protected $baseline $true
 foreach($n in @('ClubShell.msi','manifest.json','manifest.sig')){if((Get-FileHash -LiteralPath (Join-Path $baseline $n)).Hash -ne $digests[$n]){throw 'Committed recovery copy mismatch.'}}
 [IO.File]::Delete($receipt)
 if(!$InstallConfirmed){[void][Windows.Forms.MessageBox]::Show(('EZHUB '+$pre.target+' установлен. Резервная копия сохранена.'),'EZHUB',[Windows.Forms.MessageBoxButtons]::OK,[Windows.Forms.MessageBoxIcon]::Information)}
} catch {if($InstallConfirmed){[Console]::Error.WriteLine($_.Exception.Message);exit 1};try {Add-Type -AssemblyName System.Windows.Forms;[void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'EZHUB — обновление',[Windows.Forms.MessageBoxButtons]::OK,[Windows.Forms.MessageBoxIcon]::Error)}catch{Write-Error $_};exit 1}
finally {if($null -ne $shellStopLock){$shellStopLock.Dispose()};if($null -ne $localLock){$localLock.Dispose()}}
