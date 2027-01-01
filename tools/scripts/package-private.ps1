# Package the local private release. Builds only artifacts, never installs or changes Windows policies.
[CmdletBinding()]
param([string]$Version='1.0.34',[string]$PublishRoot='artifacts\publish',[string]$ReleaseNotes='docs\PRIVATE-RELEASE.md')
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $root
try {
  $sdk=Join-Path $root 'artifacts\sdk\dotnet.exe'
  if(!(Test-Path -LiteralPath $sdk)){ $sdk='dotnet' }
  $publish=Join-Path $root $PublishRoot
  $agent=Join-Path $publish 'agent'
  $shell=Join-Path $root 'target\x86_64-pc-windows-msvc\release'
  $server=Join-Path $publish 'server'
  $admin=Join-Path $publish 'admin'
  $release=Join-Path $root "artifacts\release\$Version-private"
  $shellExe=Join-Path $shell 'clubshell-shell.exe'
  $agentExe=Join-Path $agent 'ClubShellAgent.exe'
  $serverExe=Join-Path $server 'ClubShell.Server.exe'
  foreach($file in @($shellExe,$agentExe,$serverExe,(Join-Path $admin 'index.html'))){
    if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw "Release input missing: $file"}
  }
  New-Item -ItemType Directory -Path $release -Force | Out-Null
  $wix=Join-Path $root 'installer\wix\ClubShell.Installer.wixproj'
  $msiOut=Join-Path $release 'msi-build'
  $bundleOut=Join-Path $release 'bundle-build'
  & $sdk build $wix -c Release -o $msiOut '-p:BuildBundle=false' "-p:AgentPublishDir=$agent" "-p:ShellBundleDir=$shell" "-p:Version=$Version" -nologo
  if($LASTEXITCODE -ne 0){throw 'MSI build failed'}
  $msi=Get-ChildItem -LiteralPath $msiOut -File -Filter 'ClubShell.msi' -Recurse | Select-Object -First 1
  if(!$msi){throw 'MSI not found'}
  Copy-Item -LiteralPath $msi.FullName -Destination (Join-Path $release "ClubShell-$Version.msi") -Force
  # Microsoft changes the Evergreen bootstrapper behind its fwlink; use a current signed payload.
  $webview=Join-Path $root 'artifacts\MicrosoftEdgeWebView2Setup.exe'
  if(!(Test-Path -LiteralPath $webview)){Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $webview}
  $wvSig=Get-AuthenticodeSignature -LiteralPath $webview
  if($wvSig.Status -ne 'Valid' -or $wvSig.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation'){throw 'WebView2 bootstrapper signature is invalid'}
  $wvFile=Get-Item -LiteralPath $webview
  $wvHash=(Get-FileHash -LiteralPath $webview -Algorithm SHA512).Hash.ToLowerInvariant()
  $wvProps=@("-p:WebView2Size=$($wvFile.Length)","-p:WebView2FileVersion=$($wvFile.VersionInfo.FileVersion)","-p:WebView2Sha512=$wvHash")

  & $sdk build $wix -c Bundle -o $bundleOut "-p:MsiPath=$($msi.FullName)" "-p:AgentPublishDir=$agent" "-p:ShellBundleDir=$shell" "-p:Version=$Version" @wvProps -nologo
  if($LASTEXITCODE -ne 0){throw 'Setup bundle build failed'}
  $setup=Get-ChildItem -LiteralPath $bundleOut -File -Filter 'ClubShellSetup.exe' -Recurse | Select-Object -First 1
  if(!$setup){throw 'Setup bundle not found'}
  Copy-Item -LiteralPath $setup.FullName -Destination (Join-Path $release "ClubShellSetup-$Version.exe") -Force
  Copy-Item -LiteralPath $shellExe -Destination (Join-Path $release 'clubshell-shell.exe') -Force
  Copy-Item -LiteralPath (Join-Path $root $ReleaseNotes) -Destination (Join-Path $release 'PRIVATE-RELEASE.md') -Force
  $hashFiles=@((Join-Path $release "ClubShellSetup-$Version.exe"),(Join-Path $release "ClubShell-$Version.msi"),(Join-Path $release 'clubshell-shell.exe'),$agentExe,$serverExe,(Join-Path $server 'ClubShell.Server.dll'))
  $lines=foreach($file in $hashFiles){ $h=Get-FileHash -LiteralPath $file -Algorithm SHA256; "$($h.Hash.ToLowerInvariant())  $($file.Substring($root.Length+1))" }
  $lines | Set-Content -LiteralPath (Join-Path $release 'SHA256SUMS.txt') -Encoding ascii
  Get-ChildItem -LiteralPath $release -File | Select-Object Name,Length
} finally { Pop-Location }
