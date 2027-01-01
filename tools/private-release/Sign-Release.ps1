# Sign only a locally verified combined ClubShell MSI. No uploads or device actions.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Msi,
      [Parameter(Mandatory=$true)][ValidatePattern('^1\.(?:0|1)\.[0-9]+$')][string]$Version,
      [Parameter(Mandatory=$true)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedSha256,
      [Parameter(Mandatory=$true)][string]$OutputDir,
      [ValidateSet('Asus','Owner')][string]$Publisher='Asus',
      [ValidateRange(1,90)][int]$ValidDays=30,
      [switch]$BootstrapBaseline,
      [ValidateLength(0,4096)][string]$ReleaseNotes='')
$ErrorActionPreference='Stop'
$source=(Resolve-Path -LiteralPath $Msi).Path
if([IO.Path]::GetExtension($source) -cne '.msi'){throw 'Only combined ClubShell MSI supported.'}
if($BootstrapBaseline){
  if($Version -cne '1.0.43'){throw 'Only the separately verified initial bootstrap can be signed in baseline mode.'}
}else{
  if([version]$Version -le [version]'1.0.43'){throw 'Publish only releases newer than initial trusted bootstrap.'}
}
if((Get-FileHash -LiteralPath $source).Hash -ine $ExpectedSha256){throw 'MSI does not match independently verified release checksum.'}
$out=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)
if(Test-Path -LiteralPath $out){throw 'Output directory already exists; never overwrite a signed release.'}
$info=Get-Item -LiteralPath $source
if($info.Length -lt 1 -or $info.Length -gt 128MB){throw 'MSI outside allowed artifact size.'}
$installer=New-Object -ComObject WindowsInstaller.Installer
$db=$installer.OpenDatabase($source,0)
$q=[char]96
function Read-Property($name){$v=$db.OpenView(("SELECT {0}Value{0} FROM {0}Property{0} WHERE {0}Property{0}='{1}'" -f $q,$name)); try{[void]$v.Execute();$r=$v.Fetch();if($null -eq $r){return $null};return $r.StringData(1)}finally{$v.Close()}}
if((Read-Property ProductName) -cne 'ClubShell' -or (Read-Property ProductVersion) -cne $Version -or (Read-Property UpgradeCode) -ine '{7E3C9C2A-5B1D-4F6E-9A8B-2C4D6E8F0A1B}'){throw 'Unexpected MSI package identity/version.'}
$view=$db.OpenView(('SELECT {0}File{0}, {0}Version{0} FROM {0}File{0}' -f $q));$required=@{'ClubShellAgent.exe'=$false;'clubshell_shell.exe'=$false;'e_sqlite3.dll'=$false}
try{[void]$view.Execute();while($r=$view.Fetch()){if($required.ContainsKey($r.StringData(1))){if($r.StringData(1) -ne "e_sqlite3.dll" -and $r.StringData(2) -cne "$Version.0"){throw "Combined MSI binary version mismatch."};$required[$r.StringData(1)]=$true}}}finally{$view.Close()}
if($required.Values -contains $false){throw 'Not a combined EZHUB installer.'}
$v=$db.OpenView(('SELECT {0}Action{0} FROM {0}InstallExecuteSequence{0} WHERE {0}Action{0}=''CA_VerifyUpgradeHealth''' -f $q));try{[void]$v.Execute();if($null -eq $v.Fetch()){throw 'Installer is missing the candidate upgrade health gate.'}}finally{$v.Close()}
$keyName='EZHUB-Release-Publisher-v1'
$expectedKeyId='da43905ddf75cf71eef65074fff4e021fa5be7d4acdbf428b33ac98a7ae349d9'
if($Publisher -eq 'Owner'){
  if($BootstrapBaseline -or [version]$Version -le [version]'1.0.49'){throw 'Owner publisher requires old-signed 1.0.49 transition. Sign only 1.0.50 or newer.'}
  $keyName='EZHUB-Release-Publisher-owner-v2'
  $expectedKeyId='6c12d062e1e0fa502d6e3de9f55cc5c94a0bd9315445baab1d8c278f0709b83f'
}
$key=[Security.Cryptography.CngKey]::Open($keyName,[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
try{
 if($key.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None){throw 'Publisher not protected.'}
 $rsa=[Security.Cryptography.RSACng]::new($key)
 try{
   $keyId=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($rsa.ExportSubjectPublicKeyInfo())).ToLowerInvariant()
   if($keyId -cne $expectedKeyId){throw 'Wrong publisher identity.'}
   New-Item -ItemType Directory -Path $out|Out-Null
   $dest=Join-Path $out 'ClubShell.msi';Copy-Item -LiteralPath $source -Destination $dest
   if((Get-FileHash -LiteralPath $dest).Hash -ine $ExpectedSha256){throw 'Copied MSI checksum mismatch.'}
   $h=[Security.Cryptography.HashAlgorithmName]::SHA256;$p=[Security.Cryptography.RSASignaturePadding]::Pss
   $stream=[IO.File]::OpenRead($dest);$sha=[Security.Cryptography.SHA256]::Create()
   try{
     $packageSignature=[Convert]::ToBase64String($rsa.SignData($stream,$h,$p));$stream.Position=0; if(!$rsa.VerifyData($stream,[Convert]::FromBase64String($packageSignature),$h,$p)){throw "Package signature self-check failed."};$stream.Position=0
     $chunkSize=4MB;$buffer=[byte[]]::new($chunkSize);$chunkHashes=[Collections.Generic.List[string]]::new()
     while($stream.Position -lt $stream.Length){
       $count=[int][Math]::Min($chunkSize,$stream.Length-$stream.Position);$stream.ReadExactly($buffer,0,$count)
       $chunkHashes.Add([Convert]::ToHexString($sha.ComputeHash($buffer,0,$count)).ToLowerInvariant())
     }
   }finally{$stream.Dispose();$sha.Dispose()}
   $now=[DateTimeOffset]::UtcNow;$manifest=[ordered]@{schema=1;version=$Version;component='agent';channel='stable';size=$info.Length;sha256=$ExpectedSha256.ToLowerInvariant();packageSignature=$packageSignature;chunkSize=$chunkSize;chunkSha256=$chunkHashes.ToArray();publishedAt=$now.ToString('yyyy-MM-ddTHH:mm:ss.fffZ');expiresAt=$now.AddDays($ValidDays).ToString('yyyy-MM-ddTHH:mm:ss.fffZ');publisherKeyId=$keyId;releaseNotes=$ReleaseNotes}
   $bytes=[Text.Encoding]::UTF8.GetBytes(($manifest|ConvertTo-Json -Depth 5 -Compress));$sig=[Convert]::ToBase64String($rsa.SignData($bytes,$h,$p))
   if(!$rsa.VerifyData($bytes,[Convert]::FromBase64String($sig),$h,$p)){throw 'Manifest self-check failed.'}
   [IO.File]::WriteAllBytes((Join-Path $out 'manifest.json'),$bytes)
   [IO.File]::WriteAllText((Join-Path $out 'manifest.sig'),$sig,[Text.Encoding]::ASCII)
   Write-Host "ReleaseId: $([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant())"
 }finally{$rsa.Dispose()}
}finally{$key.Dispose()}
