[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$BaseArchive,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
if((Get-FileHash -LiteralPath $BaseArchive).Hash -ne 'CCB684748C7CC5EF74CB59798FCDFA62410CA3302D40F4F8D7D52473A96BD841'){throw 'Wrong base 1.0.43 package'}
if(Test-Path -LiteralPath $Output){throw 'Output exists; use another filename'}
$parent=Split-Path -Parent $Output;$work=Join-Path $parent ('wizard-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work|Out-Null
$staging=Join-Path $work 'payload';Expand-Archive -LiteralPath $BaseArchive -DestinationPath $staging
foreach($f in @('Install.ps1','WizardUI.ps1','WizardPin.ps1')){Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination (Join-Path $staging $f) -Force}
& powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File (Join-Path $staging 'Install.ps1') -Graphical -ValidateOnly
if($LASTEXITCODE){throw 'Invalid installer payload'}
$t=$null;$e=$null;foreach($f in @('Install.ps1','WizardUI.ps1','WizardPin.ps1')){[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $staging $f),[ref]$t,[ref]$e)|Out-Null;if($e.Count){throw "Parse failure $f"}}
$zip=Join-Path $work 'wizard-payload.zip';Compress-Archive -Path (Join-Path $staging '*') -DestinationPath $zip -CompressionLevel Optimal
$hash=(Get-FileHash -LiteralPath $zip).Hash;$src=Join-Path $work 'SetupBootstrap.cs'
[IO.File]::WriteAllText($src,([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'SetupBootstrap.cs')).Replace('PAYLOAD_SHA256',$hash)),[Text.UTF8Encoding]::new($true))
$csc=Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $csc /nologo /target:winexe /platform:x64 /optimize+ "/out:$Output" "/resource:$zip,ezhub.payload" /reference:System.Windows.Forms.dll /reference:System.IO.Compression.dll /reference:System.Core.dll $src
if($LASTEXITCODE){throw 'EXE compilation failed'}
$v=Start-Process -FilePath $Output -ArgumentList '--verify' -Wait -PassThru -WindowStyle Hidden
if($v.ExitCode){throw 'EXE verification failed'}
(Get-FileHash -LiteralPath $Output).Hash
