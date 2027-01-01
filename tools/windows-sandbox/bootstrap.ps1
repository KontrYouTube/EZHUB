param([switch]$AllowInternet,[switch]$RestoreHomeState)
$ErrorActionPreference='Stop'
$progress='C:\EZHUB-Results\bootstrap-progress.txt'
function Step([string]$s){Add-Content -LiteralPath $progress -Value ("{0:o} {1}" -f (Get-Date),$s)}
try {
 if($env:USERNAME -ne 'WDAGUtilityAccount' -or $env:COMPUTERNAME -eq 'DESKTOP-GUFFO4D' -or !(Test-Path 'C:\EZHUB-Payload\SANDBOX-ONLY.txt')){throw 'Refusing to run outside Windows Sandbox'}
 $root='C:\EZHUB-Test';New-Item -ItemType Directory -Force $root|Out-Null
 Step 'Sandbox isolation guard passed'
 $langs=New-WinUserLanguageList en-US
 $langs.Add('ru')
 Set-WinUserLanguageList $langs -Force
 Set-WinDefaultInputMethodOverride -InputTip '0409:00000409'
 New-Item -Path 'HKCU:\Keyboard Layout\Preload' -Force | Out-Null
 Set-ItemProperty 'HKCU:\Keyboard Layout\Preload' -Name '1' -Value '00000409' -Type String
 Set-ItemProperty 'HKCU:\Keyboard Layout\Preload' -Name '2' -Value '00000419' -Type String
 Step 'English US and Russian keyboard layouts configured'
 $network=@(Get-NetAdapter -ErrorAction SilentlyContinue|Where-Object Status -eq 'Up')
 if(!$AllowInternet -and $network.Count -gt 0){throw 'Sandbox network interface active; refusing to start test'}
 if($AllowInternet){
   if($network.Count -eq 0){throw 'Internet test requested but guest network adapter is missing'}
   # Outbound Internet only. No guest-to-LAN/Tailscale access; changes are inside the disposable VM.
   foreach($adapter in $network){Set-DnsClientServerAddress -InterfaceIndex $adapter.ifIndex -ServerAddresses @('1.1.1.1','8.8.8.8') -ErrorAction Stop}
   New-NetFirewallRule -DisplayName 'EZHUB HOME Sandbox block private IPv4 LAN' -Direction Outbound -Action Block -RemoteAddress @('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','100.64.0.0/10','169.254.0.0/16') -Profile Any | Out-Null
   New-NetFirewallRule -DisplayName 'EZHUB HOME Sandbox block private IPv6 LAN' -Direction Outbound -Action Block -RemoteAddress @('fc00::/7','fe80::/10') -Profile Any | Out-Null
   Step 'Internet adapter enabled; guest-only private LAN firewall rules applied'
 } else { Step 'Network disabled' }
 foreach($name in @('worker','admin-ui','node-v22.19.0-win-x64')){
  & robocopy "C:\EZHUB-Payload\$name" "$root\$name" /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if($LASTEXITCODE -ge 8){throw "Payload copy failed: $name"}
 }
 Step 'Runtime copied inside sandbox'
 $vc='C:\EZHUB-Payload\vc_redist.x64.exe'
 if(Test-Path $vc){
   $v=Start-Process $vc -ArgumentList '/install /quiet /norestart' -WindowStyle Hidden -Wait -PassThru
   Step "VC runtime installer exit=$($v.ExitCode)"
   if($v.ExitCode -notin 0,3010,1638){throw 'VC runtime setup failed'}
 }
 $node="$root\node-v22.19.0-win-x64\node.exe"
 if($RestoreHomeState){
    if(!$AllowInternet -or !(Test-Path 'C:\EZHUB-StateBackup\identity.json')){throw 'Missing authorized test-state backup'}
    & robocopy 'C:\EZHUB-StateBackup' "$root\worker\.sandbox-state" /E /NFL /NDL /NJH /NJS /NP|Out-Null
    if($LASTEXITCODE -ge 8){throw 'Test-state restore copy failed'}
    & $node --experimental-sqlite 'C:\EZHUB-Payload\restore-network-state.mjs' "$root\worker\.sandbox-state"
    if($LASTEXITCODE){throw 'Test database reset failed'}
    Step 'Existing home accounts and settings preserved; old EZ1 archived'
 }
 $server=Start-Process $node -ArgumentList 'sandbox-server.mjs' -WorkingDirectory "$root\worker" -WindowStyle Hidden -PassThru -RedirectStandardOutput "$root\server.out.log" -RedirectStandardError "$root\server.err.log"
 $ready=$false
 for($i=0;$i -lt 90;$i++){if($server.HasExited){throw 'Worker exited before ready'};if(Test-Path "$root\worker\ready.txt"){try{if((Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 2).status -eq 'ok'){$ready=$true;break}}catch{}};Start-Sleep 2}
 if(!$ready){throw 'Worker did not become ready'}
 if((Invoke-WebRequest 'http://127.0.0.1:8788/' -UseBasicParsing -TimeoutSec 5).StatusCode -ne 200){throw 'Admin UI failed'}
 Step 'Real local Worker, D1, six accounts and admin UI ready'
 $wv='C:\EZHUB-Payload\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
 $webViewExisting=@(Get-ChildItem 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application' -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' }).Count -gt 0
 if($webViewExisting){Step 'WebView2 already installed'} elseif(Test-Path $wv){
   $p=Start-Process $wv -ArgumentList '/silent /install' -WindowStyle Hidden -Wait -PassThru
   Step "WebView2 installer exit=$($p.ExitCode)"
 }
 $chrome='C:\EZHUB-Payload\GoogleChromeEnterprise64.msi'
 if(Test-Path $chrome){$p=Start-Process msiexec.exe -ArgumentList "/i `"$chrome`" /qn /norestart" -WindowStyle Hidden -Wait -PassThru;Step "Chrome installer exit=$($p.ExitCode)"}
 $msi='C:\EZHUB-Payload\ClubShell-1.0.35.msi'
 if((Get-FileHash $msi -Algorithm SHA256).Hash -ne '07919e8727500821d52aba20e54f3ea9435df1185c7695179d0cf2b8054721bb'){throw 'MSI checksum failed'}
 Step 'Installing verified client inside Sandbox only'
 $p=Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart SERVERURL=http://127.0.0.1:8787 CLUBAPIKEY=EZHUB-SANDBOX-ONLY-registration-42 KIOSKUSER=WDAGUtilityAccount INSTALLSHELL=1 /l*v `"$root\client-install.log`"" -WindowStyle Hidden -Wait -PassThru
 Step "Client MSI exit=$($p.ExitCode)"
 if($p.ExitCode -notin 0,3010){throw 'Client MSI setup failed'}
 # Prefer the latest tested HOME fixture when its hash manifest is present; preserve the prior overlay fallback.
 $upgrade='C:\EZHUB-Payload\home36'
 $homeVersion='1.0.36'
 $agentHash='0BC9057E16FD2C26793E73ADC7CA4EFEABDA92AB14BAE612494ABDBCF2F711EE'
 $shellHash='02F36719637B31AB73C02C0A3DA24802B85CED034FD6A734ABD4AE960FA213AD'
 if(Test-Path 'C:\EZHUB-Payload\home38\manifest.json'){
    $upgrade='C:\EZHUB-Payload\home38'
    $homeVersion='1.0.38'
    $manifest=Get-Content "$upgrade\manifest.json" -Raw|ConvertFrom-Json
    $agentHash=$manifest.agentSha256;$shellHash=$manifest.shellSha256
    if((Get-FileHash "$upgrade\agent\e_sqlite3.dll").Hash -ne $manifest.sqliteSha256){throw 'Home sqlite checksum mismatch'}
 } elseif(Test-Path 'C:\EZHUB-Payload\home37\manifest.json'){
   $upgrade='C:\EZHUB-Payload\home37'
   $homeVersion='1.0.37'
   $manifest=Get-Content "$upgrade\manifest.json" -Raw|ConvertFrom-Json
   $agentHash=$manifest.agentSha256;$shellHash=$manifest.shellSha256
   if((Get-FileHash "$upgrade\agent\e_sqlite3.dll").Hash -ne $manifest.sqliteSha256){throw 'Home sqlite checksum mismatch'}
 }
 if(Test-Path "$upgrade\agent\ClubShellAgent.exe"){
    if((Get-FileHash "$upgrade\agent\ClubShellAgent.exe").Hash -ne $agentHash -or (Get-FileHash "$upgrade\shell\clubshell-shell.exe").Hash -ne $shellHash){throw 'Home build checksum mismatch'}
    Stop-Service ClubShellAgent -ErrorAction Stop
    Get-CimInstance Win32_Process -Filter "Name='clubshell-shell.exe'" | Where-Object ExecutablePath -eq 'C:\Program Files\ClubShell\Shell\clubshell-shell.exe' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Copy-Item -LiteralPath "$upgrade\agent\ClubShellAgent.exe" -Destination 'C:\Program Files\ClubShell\Agent\ClubShellAgent.exe' -Force
    Copy-Item -LiteralPath "$upgrade\agent\e_sqlite3.dll" -Destination 'C:\Program Files\ClubShell\Agent\e_sqlite3.dll' -Force
    Copy-Item -LiteralPath "$upgrade\shell\clubshell-shell.exe" -Destination 'C:\Program Files\ClubShell\Shell\clubshell-shell.exe' -Force
    Start-Service ClubShellAgent
    Step "HOME $homeVersion test overlay installed inside Sandbox"
 }
 $agent=Get-Service ClubShellAgent -ErrorAction Stop
 $config=Get-Content 'C:\ProgramData\ClubShell\agent.json' -Raw |ConvertFrom-Json
 if($config.server.baseUrl -ne 'http://127.0.0.1:8787/api/v1'){throw 'Unexpected API endpoint'}
 Step "Agent service $($agent.Status); isolated endpoint verified"
 $login=Invoke-RestMethod 'http://127.0.0.1:8787/api/v1/admin/private-login' -Method Post -ContentType 'application/json' -Body '{"username":"admin","password":"admin"}'
 $headers=@{Authorization="Bearer $($login.token)"}
 $pc=$null
 for($i=0;$i -lt 60;$i++){
    $pcs=(Invoke-RestMethod 'http://127.0.0.1:8787/api/v1/admin/pcs' -Headers $headers).items
    if(@($pcs).Count -eq 1){$pc=@($pcs)[0];break}
    if(@($pcs).Count -gt 1){throw 'Unexpected device count'}
    Start-Sleep 3
 }
 if(!$pc){throw 'Client has not registered'}
 $id=$pc.id
 $null=Invoke-RestMethod "http://127.0.0.1:8787/api/v1/admin/pcs/$id" -Method Patch -Headers $headers -ContentType 'application/json' -Body '{"number":1,"name":"EZ1","maintenance":false}'
 Step 'Synthetic sandbox device explicitly approved as EZ1 through real API'
 if($RestoreHomeState -and (Test-Path "$root\worker\.sandbox-state\restore-policy.json")){
   $prior=Get-Content "$root\worker\.sandbox-state\restore-policy.json" -Raw|ConvertFrom-Json
   $json=@{allowGuestDownloads=[bool]$prior.allowGuestDownloads}|ConvertTo-Json -Compress
   $null=Invoke-RestMethod "http://127.0.0.1:8787/api/v1/admin/pcs/$id/download-policy" -Method Patch -Headers $headers -ContentType 'application/json' -Body $json
   Step 'Per-PC guest download setting restored'
 }
 $connected=$false
 for($i=0;$i -lt 80;$i++){
   $pc=(Invoke-RestMethod 'http://127.0.0.1:8787/api/v1/admin/pcs' -Headers $headers).items|Select-Object -First 1
   if($pc.status -ne 'offline' -and $pc.approved){$connected=$true;break}
   Start-Sleep 3
 }
 Step "Sandbox device status=$($pc.status)"
 # WDAGUtilityAccount is privileged; the real Agent deliberately refuses kiosk provisioning under it.
 # Open the actual installed shell via the existing privileged diagnostics path only inside this disposable VM.
 # Sandbox images can expose newer WebView2 files than their pre-baked registry version.
 # Resolve the verified runtime for this disposable shell launch, without modifying Windows registry.
 $exe='C:\Program Files\ClubShell\Shell\clubshell-shell.exe'
 $runtime=Get-ChildItem -LiteralPath 'C:\Program Files (x86)\Microsoft\EdgeWebView\Application' -Directory -ErrorAction SilentlyContinue | Where-Object {$_.Name -match '^\d+\.\d+\.\d+\.\d+$' -and (Test-Path (Join-Path $_.FullName 'msedgewebview2.exe'))} | Sort-Object {[version]$_.Name} -Descending | Select-Object -First 1
 if(!$runtime){throw 'WebView2 Runtime executable missing'}
 $runtimeSig=Get-AuthenticodeSignature (Join-Path $runtime.FullName 'msedgewebview2.exe')
 if($runtimeSig.Status -ne 'Valid' -or $runtimeSig.SignerCertificate.Subject -notmatch 'Microsoft'){throw 'WebView2 Runtime verification failed'}
 # This is the disposable WDAGUtilityAccount only; the desktop shortcut must inherit the tested runtime.
 [Environment]::SetEnvironmentVariable('WEBVIEW2_BROWSER_EXECUTABLE_FOLDER',$runtime.FullName,'User')
 $previousRuntime=$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER
 try {
   $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=$runtime.FullName
   Get-Process clubshell-shell -ErrorAction SilentlyContinue | Where-Object Path -eq $exe | Stop-Process -Force
   $shellProcess=Start-Process $exe -WorkingDirectory (Split-Path $exe) -PassThru
   Start-Sleep 12
   $shell=(-not $shellProcess.HasExited) -and (@(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object ParentProcessId -eq $shellProcess.Id).Count -gt 0)
   if(!$shell){throw 'ClubShell WebView2 child did not initialize'}
   Step "ClubShell WebView2 $($runtime.Name) initialized"
 } finally {$env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=$previousRuntime}
 [pscustomobject]@{Sandbox=$true;NetworkingDisabled=(-not $AllowInternet);Server='http://127.0.0.1:8787';AdminPanel='http://127.0.0.1:8788';MsiExit=$p.ExitCode;AgentService=(Get-Service ClubShellAgent).Status.ToString();PcRegistered=$true;PcApproved=$true;PcConnected=$connected;ShellProcess=$shell;ChromeInstalled=(Test-Path 'C:\Program Files\Google\Chrome\Application\chrome.exe')}|ConvertTo-Json|Set-Content 'C:\EZHUB-Results\summary.json'
 Step 'Bootstrap finished; closing Sandbox will discard this virtual machine only'
} catch{Copy-Item -LiteralPath 'C:\EZHUB-Test\server.err.log' -Destination 'C:\EZHUB-Results\server.err.log' -ErrorAction SilentlyContinue; Copy-Item -LiteralPath 'C:\EZHUB-Test\server.out.log' -Destination 'C:\EZHUB-Results\server.out.log' -ErrorAction SilentlyContinue; Step ("ERROR: "+$_.Exception.Message);[pscustomobject]@{Success=$false;Error=$_.Exception.Message}|ConvertTo-Json|Set-Content 'C:\EZHUB-Results\error.json'}
