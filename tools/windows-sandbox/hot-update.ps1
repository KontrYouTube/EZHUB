# Applies a tested HOME fixture update to the existing disposable Windows Sandbox.
# Never install this on a host or club machine.
param([string]$Build='home37')
$ErrorActionPreference='Stop'
$root='C:\EZHUB-Test'
$payload='C:\EZHUB-Payload'
$progress='C:\EZHUB-Results\hot-update-progress.txt'
function Step([string]$s){Add-Content -LiteralPath $progress -Value ("{0:o} {1}" -f (Get-Date),$s)}
function CopyTree([string]$from,[string]$to){
  & robocopy $from $to /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if($LASTEXITCODE -ge 8){throw "Copy failed: $from"}
}
function MoveWorkerDir([string]$from,[string]$to){
  $expected=(Resolve-Path -LiteralPath $root).ProviderPath.TrimEnd('\')
  $resolved=(Resolve-Path -LiteralPath $from).ProviderPath
  $parent=(Resolve-Path -LiteralPath (Split-Path -Parent $to)).ProviderPath.TrimEnd('\')
  if($expected -ne 'C:\EZHUB-Test' -or (Split-Path -Parent $resolved).TrimEnd('\') -ne $expected -or $parent -ne $expected -or (Test-Path -LiteralPath $to)){throw 'Unsafe worker directory move'}
  Move-Item -LiteralPath $resolved -Destination $to
}
function StopWorker {
  $nodes=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {$_.ExecutablePath -eq "$root\node-v22.19.0-win-x64\node.exe" -and $_.CommandLine -match '(?:^|\s)sandbox-server\.mjs(?:\s|$)'})
  if($nodes.Count -gt 1){throw 'More than one test Worker process detected'}
  foreach($n in $nodes){
    $children=@(Get-CimInstance Win32_Process | Where-Object {$_.ParentProcessId -eq $n.ProcessId -and $_.Name -eq 'workerd.exe' -and $_.ExecutablePath -like "$root\worker\node_modules\*"})
    Stop-Process -Id $n.ProcessId -Force
    foreach($c in $children){Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue}
  }
  Start-Sleep 2
  if(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue){throw 'Unexpected listener on guest API port'}
}
function StartWorker {
  $node="$root\node-v22.19.0-win-x64\node.exe"
  $server=Start-Process $node -ArgumentList 'sandbox-server.mjs' -WorkingDirectory "$root\worker" -WindowStyle Hidden -PassThru -RedirectStandardOutput "$root\server.out.log" -RedirectStandardError "$root\server.err.log"
  for($i=0;$i -lt 90;$i++){
    if($server.HasExited){throw 'Worker exited during startup'}
    try{if((Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 2).status -eq 'ok'){return}}catch{}
    Start-Sleep 2
  }
  throw 'Worker startup timeout'
}
function OpenShell {
  if(!(Get-Process clubshell-shell -ErrorAction SilentlyContinue)){
    Start-Process 'C:\Program Files\ClubShell\Shell\clubshell-shell.exe' -WorkingDirectory 'C:\Program Files\ClubShell\Shell'
  }
}
if($env:USERNAME -ne 'WDAGUtilityAccount' -or $env:COMPUTERNAME -eq 'DESKTOP-GUFFO4D' -or !(Test-Path "$payload\SANDBOX-ONLY.txt")){throw 'Refusing to run outside Sandbox'}
if($Build -notmatch '^home[0-9]+$'){throw 'Invalid HOME build name'}
$config=Get-Content 'C:\ProgramData\ClubShell\agent.json' -Raw | ConvertFrom-Json
if($config.server.baseUrl -ne 'http://127.0.0.1:8787/api/v1'){throw 'Not a local test client'}
$base="$payload\$Build"
$manifest=Get-Content "$base\manifest.json" -Raw|ConvertFrom-Json
$agent='C:\Program Files\ClubShell\Agent\ClubShellAgent.exe'
$sqlite='C:\Program Files\ClubShell\Agent\e_sqlite3.dll'
$shell='C:\Program Files\ClubShell\Shell\clubshell-shell.exe'
foreach($pair in @(@("$base\agent\ClubShellAgent.exe",$manifest.agentSha256),@("$base\agent\e_sqlite3.dll",$manifest.sqliteSha256),@("$base\shell\clubshell-shell.exe",$manifest.shellSha256))){
  if((Get-FileHash -LiteralPath $pair[0] -Algorithm SHA256).Hash -ne $pair[1]){throw 'HOME payload checksum mismatch'}
}
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
$stage="$root\worker-stage-$stamp"
$rollback="$root\worker-rollback-$stamp"
$backup="$root\client-rollback-$stamp"
$failed="$root\worker-failed-$stamp"
foreach($p in @($stage,$rollback,$backup,$failed)){if(Test-Path -LiteralPath $p){throw 'Update directory already exists'}}
New-Item -ItemType Directory -Path $stage,$backup|Out-Null
Step "Preparing $Build from $($manifest.commit)"
CopyTree "$root\worker\node_modules" "$stage\node_modules"
CopyTree "$base\worker\src" "$stage\src"
CopyTree "$base\worker\migrations" "$stage\migrations"
foreach($f in @('package.json','package-lock.json','sandbox-server.mjs','tsconfig.json')){Copy-Item -LiteralPath "$base\worker\$f" -Destination "$stage\$f" -Force}
Copy-Item -LiteralPath $agent,$sqlite,$shell -Destination $backup -Force
Copy-Item -LiteralPath "$root\admin-ui\index.html" -Destination "$backup\index.html" -Force
$workerSwapped=$false
$clientStopped=$false
try {
  Stop-Service ClubShellAgent
  $clientStopped=$true
  Get-CimInstance Win32_Process -Filter "Name='clubshell-shell.exe'" | Where-Object ExecutablePath -eq $shell | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  StopWorker
  Step 'Test client and Worker stopped'
  CopyTree "$root\worker\.sandbox-state" "$stage\.sandbox-state"
  # All checked directories are directly under the fixed Sandbox-only root.
  MoveWorkerDir "$root\worker" $rollback
  MoveWorkerDir $stage "$root\worker"
  $workerSwapped=$true
  Copy-Item -LiteralPath "$base\agent\ClubShellAgent.exe" -Destination $agent -Force
  Copy-Item -LiteralPath "$base\agent\e_sqlite3.dll" -Destination $sqlite -Force
  Copy-Item -LiteralPath "$base\shell\clubshell-shell.exe" -Destination $shell -Force
  CopyTree "$base\admin-ui\assets" "$root\admin-ui\assets"
  Copy-Item -LiteralPath "$base\admin-ui\index.html" -Destination "$root\admin-ui\index.html" -Force
  StartWorker
  Start-Service ClubShellAgent
  OpenShell
  Step "Updated $Build; Worker and Agent healthy"
  [pscustomobject]@{Success=$true;Commit=$manifest.commit;Agent=(Get-Item $agent).VersionInfo.FileVersion;AgentService=(Get-Service ClubShellAgent).Status.ToString();ShellSha256=(Get-FileHash $shell).Hash;DatabasePreserved=$true}|ConvertTo-Json|Set-Content C:\EZHUB-Results\hot-update-result.json
}catch{
  Step "UPDATE ERROR: $($_.Exception.Message)"
  if($workerSwapped){
    Stop-Service ClubShellAgent -ErrorAction SilentlyContinue
    Get-CimInstance Win32_Process -Filter "Name='clubshell-shell.exe'" | Where-Object ExecutablePath -eq $shell | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    StopWorker
    MoveWorkerDir "$root\worker" $failed
    MoveWorkerDir $rollback "$root\worker"
    Copy-Item -LiteralPath "$backup\ClubShellAgent.exe" -Destination $agent -Force
    Copy-Item -LiteralPath "$backup\e_sqlite3.dll" -Destination $sqlite -Force
    Copy-Item -LiteralPath "$backup\clubshell-shell.exe" -Destination $shell -Force
    Copy-Item -LiteralPath "$backup\index.html" -Destination "$root\admin-ui\index.html" -Force
    StartWorker
  }elseif(!(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue)){
    if(!(Test-Path "$root\worker") -and (Test-Path $rollback)){MoveWorkerDir $rollback "$root\worker"}
    StartWorker
  }
  if($clientStopped){Start-Service ClubShellAgent;OpenShell}
  [pscustomobject]@{Success=$false;Error=$_.Exception.Message;Rollback=$true}|ConvertTo-Json|Set-Content C:\EZHUB-Results\hot-update-result.json
  throw
}
