# EZHUB client release installer. Intentionally supports only new, explicitly authorized gaming PCs.
[CmdletBinding()]
param([switch]$ValidateOnly,[switch]$Graphical)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$origin='https://device.example.invalid'
$adminPanel='https://admin.example.invalid/'
$manifestPath=Join-Path $PSScriptRoot 'manifest.json'
$package=Join-Path $PSScriptRoot 'ClubShell.msi'
$serviceName='ClubShellAgent'
$base=Join-Path $env:ProgramData 'ClubShell'
$installRoot=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ClubShell'
$secureStage=Join-Path $env:ProgramData 'EZHUB-Setup'
$stagePath=Join-Path $secureStage 'stage.json'
$enrollmentPath='SOFTWARE\ClubShell\Enrollment'
if($Graphical -and !$ValidateOnly){. (Join-Path $PSScriptRoot 'WizardUI.ps1')}
function Assert-Hash([string]$Path,[string]$Sha) {
  if($Sha -notmatch '^[A-Fa-f0-9]{64}$' -or !(Test-Path -LiteralPath $Path -PathType Leaf) -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha){throw 'Release artifact checksum mismatch.'}
}
function Read-MsiField([string]$Path,[string]$Query) {
  $wi=New-Object -ComObject WindowsInstaller.Installer
  $db=$null;$view=$null;$record=$null
  try {
    $db=$wi.OpenDatabase($Path,0)
    $view=$db.OpenView($Query);[void]$view.Execute();$record=$view.Fetch()
    if($null -eq $record){throw 'Required MSI metadata is missing.'}
    return [string]$record.StringData(1)
  } finally {
    if($view){[void]$view.Close()}
    foreach($obj in @($record,$view,$db,$wi)){if($null -ne $obj){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($obj)}}
  }
}
function Assert-Package {
  if(!(Test-Path -LiteralPath $manifestPath -PathType Leaf)){throw 'Release manifest not found.'}
  $m=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if($m.schema -ne 1 -or $m.version -notmatch '^1\.(?:0|1)\.\d+$' -or ([version]$m.version -lt [version]'1.0.38') -or $m.serverOrigin -cne $origin){throw 'Not a valid EZHUB production release manifest.'}
  Assert-Hash $package $m.msiSha256
  $ver=Read-MsiField $package "SELECT ``Value`` FROM ``Property`` WHERE ``Property``='ProductVersion'"
  if($ver -ne $m.version){throw 'MSI and manifest versions differ.'}
  $start=Read-MsiField $package "SELECT ``Condition`` FROM ``InstallExecuteSequence`` WHERE ``Action``='StartServices'"
  $defer=Read-MsiField $package "SELECT ``Condition`` FROM ``InstallExecuteSequence`` WHERE ``Action``='CA_ServiceDeferStartMode'"
  $props=Read-MsiField $package "SELECT ``Value`` FROM ``Property`` WHERE ``Property``='SecureCustomProperties'"
  if($start -notmatch 'NOT\s*\(EZHUBDEFERSTART\s*=\s*1\)' -or $defer -notmatch 'EZHUBDEFERSTART\s*=\s*1' -or $props -notmatch '(?:^|;)EZHUBDEFERSTART(?:;|$)'){throw 'MSI cannot be safely staged: refusing to install.'}
  if($m.version -eq '1.0.43'){
    Assert-Hash (Join-Path $PSScriptRoot 'baseline-manifest.json') $m.baselineManifestSha256
    Assert-Hash (Join-Path $PSScriptRoot 'baseline-manifest.sig') $m.baselineSignatureSha256
    $seed=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'baseline-manifest.json') -Raw|ConvertFrom-Json
    if($seed.version -cne $m.version -or $seed.sha256 -ine $m.msiSha256 -or $seed.publisherKeyId -cne 'da43905ddf75cf71eef65074fff4e021fa5be7d4acdbf428b33ac98a7ae349d9'){throw 'Baseline metadata differs from the verified local MSI.'}
  }
  foreach($sha in @($m.agentSha256,$m.shellSha256,$m.sqliteSha256)){if($sha -notmatch '^[A-Fa-f0-9]{64}$'){throw 'Invalid component hash.'}}
  return $m
}
function Test-IsAdmin { return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) }
function Assert-PrivateDirectory([string]$Path) {
  $desired=New-Object Security.AccessControl.DirectorySecurity
  $desired.SetSecurityDescriptorSddlForm('D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)',[Security.AccessControl.AccessControlSections]::Access)
  if(!(Test-Path -LiteralPath $Path)){
    $dir=New-Object IO.DirectoryInfo($Path)
    $dir.Create($desired)
  }
  $d=Get-Item -LiteralPath $Path -Force
  if(!$d.PSIsContainer -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Setup directory is not a normal directory.'}
  # Refuse a previously created directory that was writable by an untrusted user.
  $check=Get-Acl -LiteralPath $Path
  if(!$check.AreAccessRulesProtected){throw 'Setup directory is not private. Check its ownership and permissions before retrying.'}
  $owner=$check.GetOwner([Security.Principal.SecurityIdentifier]).Value
  $operator=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if($owner -notin @('S-1-5-18','S-1-5-32-544',$operator)){throw 'Setup directory owner is not SYSTEM/Administrators/current operator.'}
  $rules=@($check.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if($rules.Count -ne 2 -or @($rules|Where-Object { $_.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544') -or $_.AccessControlType -ne 'Allow' -or (($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl)}).Count){throw 'Setup directory ACL is not the expected SYSTEM/Administrators-only ACL.'}
}
function Invoke-SignedDownload([string]$Uri,[string]$File,[string]$Signer) {
  $dst=Join-Path $secureStage $File
  if(Test-Path -LiteralPath $dst){$existing=Get-Item -LiteralPath $dst -Force;if($existing.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected prerequisite link.'}}
  else {
    Write-Host "Downloading $File ..."
    Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $dst -TimeoutSec 300
  }
  $sig=Get-AuthenticodeSignature -LiteralPath $dst
  if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch $Signer){throw "Authenticode verification failed for $File."}
  return $dst
}
function Invoke-SetupProcess([string]$Path,[string]$ProcessArguments,[int[]]$Accepted=@(0,3010,1641)) {
  $p=Start-Process -FilePath $Path -ArgumentList $ProcessArguments -WindowStyle Hidden -Wait -PassThru
  if($p.ExitCode -notin $Accepted){throw "Installer failed (exit $($p.ExitCode)). See Windows Installer logs in %TEMP%."}
  if($p.ExitCode -eq 3010 -or $p.ExitCode -eq 1641){Write-Warning 'A restart may be required; setup will NEVER restart this PC automatically.'}
}
function Test-WebView2 {
  $client='{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  foreach($path in @("HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$client","HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$client")){
    if(!(Test-Path -LiteralPath $path)){continue}
    $v=(Get-Item -LiteralPath $path).GetValue('pv',$null)
    if($v -and $v -match '^\d+\.\d+\.\d+\.\d+$' -and $v -ne '0.0.0.0'){
      $pf86=[Environment]::GetFolderPath('ProgramFilesX86');$pf=[Environment]::GetFolderPath('ProgramFiles');
      foreach($root in @($pf86,$pf)){
        $exe=Join-Path $root "Microsoft\EdgeWebView\Application\$v\msedgewebview2.exe"
        if(Test-Path -LiteralPath $exe -PathType Leaf){$sig=Get-AuthenticodeSignature -LiteralPath $exe;if($sig.Status -eq 'Valid' -and $sig.SignerCertificate.Subject -match 'Microsoft Corporation'){return $true}}
      }
    }
  }
  return $false
}
function Ensure-Prerequisites {
  [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
  $health=Invoke-WebRequest -UseBasicParsing -Uri "$origin/health" -TimeoutSec 20
  if($health.StatusCode -ne 200){throw 'Production server health check failed. No kiosk activation will be attempted.'}
  if(!(Test-Path -LiteralPath "$env:windir\System32\vcruntime140.dll")){
    $vc=Invoke-SignedDownload 'https://aka.ms/vc14/vc_redist.x64.exe' 'vc_redist.x64.exe' 'Microsoft Corporation'
    Invoke-SetupProcess $vc '/install /quiet /norestart' @(0,3010,1638)
  }
  if(!(Test-WebView2)){
    $wv=Invoke-SignedDownload 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' 'MicrosoftEdgeWebView2Setup.exe' 'Microsoft Corporation'
    Invoke-SetupProcess $wv '/silent /install' @(0,3010)
    if(!(Test-WebView2)){throw 'WebView2 machine-wide runtime registration is incomplete. Repair WebView2 and retry before activation.'}
  }
  $pf86=[Environment]::GetFolderPath('ProgramFilesX86');$pf=[Environment]::GetFolderPath('ProgramFiles')
  if(!(Test-Path -LiteralPath "$pf\Google\Chrome\Application\chrome.exe") -and !(Test-Path -LiteralPath "$pf86\Google\Chrome\Application\chrome.exe")){
    $chrome=Invoke-SignedDownload 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi' 'GoogleChromeEnterprise64.msi' 'Google (LLC|Inc)'
    Invoke-SetupProcess "$env:windir\System32\msiexec.exe" "/i `"$chrome`" /qn /norestart"
  }
}
function Save-Stage([string]$Seat,[string]$Guest,[string]$Version,[string]$State){
  # Deliberately contains no password, PIN, device token, or club key.
  [pscustomobject]@{seat=$Seat;guest=$Guest;version=$Version;host=$env:COMPUTERNAME;state=$State}|ConvertTo-Json|Set-Content -LiteralPath $stagePath -Encoding UTF8
}
function Clear-EnrollmentKey {
  $h=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
  try{$k=$h.OpenSubKey($enrollmentPath,$true);if($k){try{$k.DeleteValue('ClubKey',$false)}finally{$k.Dispose()}}}finally{$h.Dispose()}
}
function Write-EnrollmentKey {
  $secret=if($Graphical){Read-SetupField 'Подключение к клубу' 'Вставь одноразовый ключ регистрации из админки (не пароль admin).' -Secret}else{Read-Host 'Ключ регистрации (не пароль admin)' -AsSecureString}
  if($secret.Length -lt 12 -or $secret.Length -gt 4096){$secret.Dispose();throw 'Invalid registration key length.'}
  $h=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
  $k=$null;$ptr=[IntPtr]::Zero;$plain=$null
  try {
    $k=$h.CreateSubKey($enrollmentPath,$true)
    $acl=New-Object Security.AccessControl.RegistrySecurity
    $acl.SetSecurityDescriptorSddlForm('D:P(A;CI;KA;;;SY)(A;CI;KA;;;BA)',[Security.AccessControl.AccessControlSections]::Access)
    $k.SetAccessControl($acl)
    $written=$k.GetAccessControl()
    if(!$written.AreAccessRulesProtected){throw 'Cannot secure enrollment key.'}
    $ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    $plain=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    $k.SetValue('ClubKey',$plain,[Microsoft.Win32.RegistryValueKind]::String)
  } finally {
    $plain=$null;if($ptr -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}
    $secret.Dispose();if($k){$k.Dispose()};$h.Dispose()
  }
}
try {
  if($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitOperatingSystem -or ![Environment]::Is64BitProcess){throw '64-bit Windows PowerShell on Windows 10/11 is required.'}
  $m=Assert-Package
  if($ValidateOnly){Write-Host "Validated production staged MSI $($m.version); no installation or network action performed.";exit 0}
  if(!(Test-IsAdmin)){
    # UAC prompts the local operator. No secret is collected/passed before elevation.
    $ps=Join-Path $PSHOME 'powershell.exe'
    $elevated=Start-Process -FilePath $ps -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy RemoteSigned -File `"$PSCommandPath`"" -Wait -PassThru
    exit $elevated.ExitCode
  }
  if($env:USERNAME -eq 'WDAGUtilityAccount' -or $env:COMPUTERNAME -match '^DESKTOP-GUFFO4D$|^ASUSTUF'){throw 'Refusing known development/Sandbox host. Use an authorized club gaming PC.'}
  $osBuild=[int](Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name CurrentBuildNumber).CurrentBuildNumber
  if($osBuild -lt 17763){throw 'Windows 10 1809 or newer is required.'}
  if((Get-CimInstance Win32_ComputerSystem).PartOfDomain){throw 'Domain-joined devices require administrator-managed separate deployment.'}
  $seat=if($Graphical){Read-SetupField 'Номер компьютера' ('Выбери место в клубе. ПК: '+$env:COMPUTERNAME) -Choices @('EZ1','EZ2','EZ3','EZ4','EZ5') -Default (Get-SuggestedSeat $env:COMPUTERNAME)}else{Read-Host 'Номер игрового ПК (EZ1–EZ5)'}
  $seat=$seat.Trim().ToUpperInvariant();if($seat -notmatch '^EZ[1-5]$'){throw 'Invalid seat.'}
  $guest='EZHUBGuest'+$seat.Substring(2)
  Write-Host "Machine: $env:COMPUTERNAME; selected server seat: $seat; new local Windows guest: $guest"
  if($Graphical){if(!(Show-SetupConfirm "Установить EZHUB на $env:COMPUTERNAME как $seat? Обычный аккаунт администратора Windows останется.")){exit 0};Show-SetupProgress "Устанавливаем компоненты $seat. Не выключай ПК."}else{if((Read-Host "Type INSTALL $seat to confirm this is the authorized club PC") -cne "INSTALL $seat"){throw 'Installation cancelled; nothing changed.'}}
  Assert-PrivateDirectory $secureStage
  $stage=if(Test-Path -LiteralPath $stagePath){Get-Content -LiteralPath $stagePath -Raw|ConvertFrom-Json}else{$null}
  # Recover only a verified interrupted pre-MSI attempt on this exact PC.
  if($stage -and $stage.state -ceq 'installing' -and $stage.seat -ceq $seat -and $stage.guest -ceq $guest -and $stage.host -ceq $env:COMPUTERNAME -and $stage.version -ceq $m.version){
    if((Get-Service -Name $serviceName -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $base) -or (Test-Path -LiteralPath $installRoot) -or (Test-Path 'HKLM:\SOFTWARE\ClubShell') -or (Get-LocalUser -Name $guest -ErrorAction SilentlyContinue)){throw 'Partial installation exists; recovery is required before retry.'}
    Write-Host 'Verified interrupted pre-MSI setup; safely retrying.'
    $stage=$null
  }
  if($stage){
    if($stage.seat -cne $seat -or $stage.guest -cne $guest -or $stage.host -cne $env:COMPUTERNAME -or $stage.version -ne $m.version -or $stage.state -ne 'staged'){throw 'Existing incomplete/active installation or another seat. Use the recovery guide; no modification attempted.'}
  }else{
    if((Get-Service -Name $serviceName -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $base) -or (Test-Path -LiteralPath $installRoot) -or (Test-Path 'HKLM:\SOFTWARE\ClubShell') -or (Get-LocalUser -Name $guest -ErrorAction SilentlyContinue)){throw 'ClubShell or the designated Windows guest already exists. This fresh-install package never modifies existing accounts; use the upgrade/recovery procedure.'}
    $winlogon=Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
    if($null -ne $winlogon.PSObject.Properties['AutoAdminLogon'] -and $winlogon.AutoAdminLogon -eq '1'){throw 'Existing Windows auto-logon is configured; must be cleared by the authorized administrator before fresh install.'}
    Ensure-Prerequisites
    $stagedMsi=Join-Path $secureStage 'ClubShell.msi';Copy-Item -LiteralPath $package -Destination $stagedMsi -Force;Assert-Hash $stagedMsi $m.msiSha256
    Save-Stage $seat $guest $m.version 'installing'
    Write-Host 'Installing service in STOPPED / MANUAL mode. No Windows account is changed yet.'
    Invoke-SetupProcess "$env:windir\System32\msiexec.exe" "/i `"$stagedMsi`" /qn /norestart EZHUBDEFERSTART=1 INSTALLSHELL=1 KIOSKUSER=$guest SERVERURL=$origin"
    $svc=Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
    if(!$svc -or $svc.State -ne 'Stopped' -or $svc.StartMode -ne 'Manual'){throw 'Staging guard failed. Do not reboot. Follow recovery guide.'}
    Save-Stage $seat $guest $m.version 'staged'
  }
  Assert-Hash "$installRoot\Agent\ClubShellAgent.exe" $m.agentSha256
  Assert-Hash "$installRoot\Agent\e_sqlite3.dll" $m.sqliteSha256
  Assert-Hash "$installRoot\Shell\clubshell-shell.exe" $m.shellSha256
  $svc=Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
  if(!$svc -or $svc.State -ne 'Stopped' -or $svc.StartMode -ne 'Manual'){throw 'Expected staged service is not stopped/manual. Refusing to activate.'}
  $cfg=Get-Content -LiteralPath "$base\agent.json" -Raw|ConvertFrom-Json
  if($cfg.server.baseUrl -cne "$origin/api/v1" -or $cfg.server.wsUrl -cne 'wss://device.example.invalid/ws/agent' -or $cfg.shell.kioskUser.name -cne $guest){throw 'Staged machine configuration does not match the selected production seat.'}
  if((Get-LocalUser -Name $guest -ErrorAction SilentlyContinue)){throw 'Guest account unexpectedly exists; will not overwrite or rotate existing Windows credentials.'}
  if($m.version -eq '1.0.43'){
    $baseline=Join-Path (Join-Path $base 'secure') 'ezhub-baseline'
    Assert-PrivateDirectory $baseline
    $acl=Get-Acl -LiteralPath $baseline
    $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))
    Set-Acl -LiteralPath $baseline -AclObject $acl
    foreach($entry in @(@($package,'ClubShell.msi',$m.msiSha256),@((Join-Path $PSScriptRoot 'baseline-manifest.json'),'manifest.json',$m.baselineManifestSha256),@((Join-Path $PSScriptRoot 'baseline-manifest.sig'),'manifest.sig',$m.baselineSignatureSha256))){
      $dest=Join-Path $baseline $entry[1]
      if(Test-Path -LiteralPath $dest){
        if((Get-Item -LiteralPath $dest -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Baseline seed contains a linked file.'}
        Assert-Hash $dest $entry[2]
      }else{Copy-Item -LiteralPath $entry[0] -Destination $dest;Assert-Hash $dest $entry[2]}
      $fileAcl=Get-Acl -LiteralPath $dest;$fileAcl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')));Set-Acl -LiteralPath $dest -AclObject $fileAcl
    }
    Write-Host 'Local signed baseline saved for future independent recovery inspection; auto-install remains disabled.'
  }
  Write-Host 'Stage complete. The local administrator account remains unchanged; no reboot performed.' -ForegroundColor Green
  Write-Host 'Activation creates the dedicated STANDARD local guest, provisions a random Windows password, and may configure kiosk shell + automatic guest logon. It never grants Windows administrator rights to club players.'
  Write-Host 'Keep the independent Windows administrator credentials and recovery PIN. Verify the device in the protected admin panel before rebooting.'
  if($Graphical){Close-SetupProgress;if(!(Show-SetupConfirm "Компоненты установлены. Активировать гостевой режим $seat? Сохрани пароль обычного администратора Windows; сейчас зададим аварийный PIN.")){exit 0}}else{if((Read-Host "Type ACTIVATE $seat to authorize kiosk activation, or anything else to keep it staged") -cne "ACTIVATE $seat"){Write-Host 'Left safely staged; re-run Start.cmd to continue.';exit 0}}
  # Set offline recovery PIN before the guest is provisioned. This interactive helper never logs the plaintext.
  $pinScript="$installRoot\Agent\Install\set-admin-pin.ps1"
  if($Graphical){
    do{
      $wizard=Join-Path $PSScriptRoot 'WizardPin.ps1'
      $pinProcess=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList ('-NoProfile -STA -ExecutionPolicy RemoteSigned -File "'+$wizard+'"') -WindowStyle Hidden -Wait -PassThru
      if($pinProcess.ExitCode -eq 0 -and (Test-Path -LiteralPath "$base\secure\admin-pin" -PathType Leaf)){break}
      if(!(Show-SetupConfirm 'PIN не сохранён. Повтори ввод 6–12 цифр?')){exit 0}
    }while($true)
  }else{
  $pinProcess=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList "-NoProfile -ExecutionPolicy RemoteSigned -File `"$pinScript`"" -Wait -PassThru -NoNewWindow
  if($pinProcess.ExitCode -ne 0 -or !(Test-Path -LiteralPath "$base\secure\admin-pin" -PathType Leaf)){throw 'Offline recovery PIN was not successfully configured. Agent remains stopped.'}
  }
  $attempted=$false
  try {
    Write-EnrollmentKey
    Save-Stage $seat $guest $m.version 'activating'
    $attempted=$true
    Start-Service -Name $serviceName
    if($Graphical){Show-SetupNotice "Открой админку https://admin.example.invalid/#/hall и подтверди ПК под номером $seat. Затем нажми OK здесь.";Show-SetupProgress "Подключаем $seat к серверу. Подожди."}
    Write-Host "Approve this machine ($env:COMPUTERNAME) in $adminPanel and assign $seat. Leave the PC on the current administrator desktop."
    Write-Host 'Waiting for a new enrollment identity and protected agent token (up to 5 minutes)...'
    $deadline=(Get-Date).AddMinutes(5);$registered=$false
    do {
      $s=Get-Service -Name $serviceName
      if($s.Status -ne 'Running'){throw 'Agent is not running.'}
      $local=Get-LocalUser -Name $guest -ErrorAction SilentlyContinue
      $idFile=Join-Path $base 'agent-identity.json';$tokens=Join-Path $base 'secure\agent.tokens'
      if($local -and (Test-Path -LiteralPath $idFile -PathType Leaf) -and (Test-Path -LiteralPath $tokens -PathType Leaf)){
        $id=Get-Content -LiteralPath $idFile -Raw|ConvertFrom-Json
        $deviceGuid=[guid]::Empty
        if([guid]::TryParse([string]$id.pcId,[ref]$deviceGuid) -and $deviceGuid -ne [guid]::Empty){$registered=$true;break}
      }
      if($Graphical){[Windows.Forms.Application]::DoEvents()};Start-Sleep -Seconds 5
    }while((Get-Date)-lt $deadline)
    if(!$registered){throw 'Device enrollment was not verified; no reboot. Check the panel and recovery guide.'}
    $admins=Get-LocalGroup -SID 'S-1-5-32-544'
    if((Get-LocalGroupMember -Group $admins) | Where-Object SID -eq $local.SID){throw 'Dedicated guest unexpectedly has administrator privileges.'}
    Write-Host "Registered device ID: $deviceGuid. Confirm its online name/number is $seat in the web admin before enabling automatic service startup."
    if($Graphical){Close-SetupProgress;if(!(Show-SetupConfirm "В админке $seat онлайн? Ты сохранил пароль обычного Windows-администратора и аварийный PIN? Да = включить автозапуск. Перезагрузка не выполняется.")){throw 'Автозапуск отменён; ПК не перезагружался.'}}else{if((Read-Host "Type ONLINE $seat only after confirming the correct online PC and independent Windows admin access") -cne "ONLINE $seat"){throw 'Operator did not verify assigned online seat. No reboot performed.'}}
    Set-Service -Name $serviceName -StartupType Automatic
    Save-Stage $seat $guest $m.version 'active'
    Write-Host 'EZHUB installed and enrollment verified by operator. Test the administrator/guest transition before first reboot.' -ForegroundColor Green
    Write-Host 'No automatic reboot performed. Do not share the recovery PIN with guests.'
    if($Graphical){Show-SetupNotice 'Готово! EZHUB установлен и зарегистрирован. Проверь гостевой режим. ПК не перезагружался.'}
  }catch {
    if($attempted){
      Stop-Service -Name $serviceName -ErrorAction SilentlyContinue
      Set-Service -Name $serviceName -StartupType Manual -ErrorAction SilentlyContinue
      Save-Stage $seat $guest $m.version 'recovery-required'
      Write-Warning 'Agent stopped/manual. Kiosk settings may already exist; do not reboot or sign out. Follow README recovery to restore Windows before retrying.'
    }
    throw
  }finally{Clear-EnrollmentKey}
}catch {if($Graphical){Close-SetupProgress;Show-SetupNotice ($_.Exception.Message+' Не перезагружай ПК до устранения ошибки.') -ErrorMessage};Write-Host ('ERROR: '+$_.Exception.Message) -ForegroundColor Red;exit 1}
