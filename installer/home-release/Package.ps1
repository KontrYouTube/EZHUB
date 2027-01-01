[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Msi,[Parameter(Mandatory=$true)][string]$Agent,[Parameter(Mandatory=$true)][string]$Shell,[Parameter(Mandatory=$true)][string]$Sqlite,[string]$Version='1.0.38',[string]$BaselineManifest,[string]$BaselineSignature)
$ErrorActionPreference='Stop'
if($Version -notmatch '^1\.(?:0|1)\.\d+$' -or [version]$Version -lt [version]'1.0.38'){throw 'Invalid release version.'}
foreach($p in @($Msi,$Agent,$Shell,$Sqlite)){if(!(Test-Path -LiteralPath $p -PathType Leaf)){throw "Missing build artifact: $p"}}
$repo=Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$parent=Join-Path $repo 'artifacts\installer-home-release'
if(!(Test-Path -LiteralPath $parent)){New-Item -ItemType Directory -Path $parent|Out-Null}
$staging=Join-Path $parent ('staged-'+[guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Path $staging|Out-Null
Copy-Item -LiteralPath $Msi -Destination (Join-Path $staging 'ClubShell.msi')
foreach($f in @('Start.cmd','Install.ps1','Recovery.cmd','Emergency-Recovery.ps1','README-RU.md')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination $staging}
$baselineManifestHash=$null;$baselineSignatureHash=$null
if($Version -eq '1.0.43'){
 if(!$BaselineManifest -or !$BaselineSignature){throw 'Candidate bootstrap requires independent signed baseline metadata.'}
 foreach($file in @($BaselineManifest,$BaselineSignature)){if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw 'Baseline metadata missing.'}}
 Copy-Item -LiteralPath $BaselineManifest -Destination (Join-Path $staging 'baseline-manifest.json')
 Copy-Item -LiteralPath $BaselineSignature -Destination (Join-Path $staging 'baseline-manifest.sig')
 $baselineManifestHash=(Get-FileHash -LiteralPath $BaselineManifest).Hash
 $baselineSignatureHash=(Get-FileHash -LiteralPath $BaselineSignature).Hash
}
[pscustomobject]@{schema=1;baselineManifestSha256=$baselineManifestHash;baselineSignatureSha256=$baselineSignatureHash;version=$Version;serverOrigin='https://device.example.invalid';msiSha256=(Get-FileHash -LiteralPath $Msi -Algorithm SHA256).Hash;agentSha256=(Get-FileHash -LiteralPath $Agent -Algorithm SHA256).Hash;shellSha256=(Get-FileHash -LiteralPath $Shell -Algorithm SHA256).Hash;sqliteSha256=(Get-FileHash -LiteralPath $Sqlite -Algorithm SHA256).Hash}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $staging 'manifest.json') -Encoding UTF8
& "$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File (Join-Path $staging 'Install.ps1') -ValidateOnly
if($LASTEXITCODE -ne 0){throw 'Package validation failed; no ZIP produced.'}
$zip=Join-Path $parent "EZHUB-Client-$Version.zip";if(Test-Path -LiteralPath $zip){throw 'Release archive already exists; refusing to overwrite.'}
Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $zip -CompressionLevel Optimal
$sha=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
"$sha  $(Split-Path -Leaf $zip)"|Set-Content -LiteralPath "$zip.sha256" -Encoding ASCII
Write-Host "Release ZIP: $zip`nSHA-256: $sha"
