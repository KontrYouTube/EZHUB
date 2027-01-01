# Independent read-only preflight. This script never runs MSI, modifies accounts, changes policy or claims rollback.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ReleaseId)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$principal=[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and ![Security.Principal.WindowsIdentity]::GetCurrent().IsSystem){throw 'Independent local Windows administrator required.'}
$base=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ClubShell'
$install=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ClubShell'
$secure=Join-Path $base 'secure'
$baseline=Join-Path $secure 'ezhub-baseline'
$target=Join-Path (Join-Path $secure 'ezhub-releases') $ReleaseId
$keyId='da43905ddf75cf71eef65074fff4e021fa5be7d4acdbf428b33ac98a7ae349d9'
$pub=New-Object Security.Cryptography.RSAParameters
$pub.Modulus=[Convert]::FromBase64String('mueSW/Hduv8rXaYLUfH5kGkfBYYXUhqc5Ugl8oRPHSbq4DvWVwsRR8WSCGCqrJWvJv1Wq+/TsT+lOYI35iyfpxx1rhossbLrkPVODWgPfCbfAOurooZn3ePiV6HkEet0jgdXHiIqu6PyhmE3eCd3+/mrn++Jf2NMp63FvNp3PuM6sS3+PPnsIULSupaS2m1ZFneTmIsXnCms2a01fXVkACSaThK8AuvD6onILo92Yvc5bYivydY9uELKxJKrV0Utd8CeMzMD9qsnXy1Isa3dDnjRwn+s3155lBtiSGMY3AvMwMu6tiwXeSQuKqgwey/b7pF3OKdu7o/QMG4SX4pQDRziax80NWtRaZ74q5sHnB3kbWjRFt9/zRTzD90AElKNTHxS7ib/DRFHaWd1/T9Ym32XiQWaqGGi27fsTQVTLTiLSRTrTVBHoErBb8aA2WzLeD1hGKyS/fMfrsK1MfV6xhpA/aSuxHBV/i21hhx9cwZoJlAJTLPR2+2/l2wzBkcB')
$pub.Exponent=[Convert]::FromBase64String('AQAB')
$secondaryId='6c12d062e1e0fa502d6e3de9f55cc5c94a0bd9315445baab1d8c278f0709b83f'
$secondaryPub=New-Object Security.Cryptography.RSAParameters
$secondaryPub.Modulus=[Convert]::FromBase64String('rzi8jS+8ct+paVs+2ClPiJrUhF6yZmO2F1dSdlBRlx3UJ9Ho6ijZC53749O1CWJmNHrP8v5xuqG+ZnkNl9fwmuiT6ziYcpTqjDnGQP4mQy5qUARdroTc1qo5oJECixhKabozOX4EYlOj0WRBGl03bUgKr7WhvzJEq7w76y0ihkPPqkdyXO5Za7RB3Avgcf3B12I3gDrxdSdUSsuaNH/Ur2aG+hO0tUzOav41Xhzm5xbhN0H+7cqpcetCR6o8Ufp0Z68ZxP7WV+pFQX0GFLiAjT+CMpYMAmmgJFMkFF4SO+rzIGJa3cDmZI3Ox8aayAXMclHNEWPuUHdTeBbGWFIGLCQT/z9DFbrZvRdUPJaZEwBFyKI7AVIRUtZlyR+phNTYuYOloy+Jx8reKEeu9eRAoRJMCZMfpguH5IHT4DzUBys9lLkLARBn/MdBr7THWAl2vzOJ161d3V3XIlGyAi7M2p+JwL378TZTlGtnh8evYr18NtPUhyRuZKkLPHrnaKQR')
$secondaryPub.Exponent=[Convert]::FromBase64String('AQAB')
$rsa=New-Object Security.Cryptography.RSACng
$rsa.ImportParameters($pub)
$h=[Security.Cryptography.HashAlgorithmName]::SHA256
$p=[Security.Cryptography.RSASignaturePadding]::Pss
function Assert-Protected([string]$Path,[bool]$Directory){
  $f=Get-Item -LiteralPath $Path -Force
  if($f.PSIsContainer -ne $Directory -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected recovery storage path.'}
  $acl=Get-Acl -LiteralPath $Path
  $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if($owner -notin @('S-1-5-18','S-1-5-32-544')){throw 'Recovery storage must be owned by SYSTEM or Administrators.'}
  $write=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
  foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
    if($rule.AccessControlType -eq 'Allow' -and (($rule.FileSystemRights -band $write) -ne 0) -and $rule.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544')){throw 'Recovery storage grants write access outside SYSTEM/Administrators.'}
  }
}
function Assert-ExactVersion($File){
  $v=(Get-Item -LiteralPath $File).VersionInfo.ProductVersion.Split('+')[0]
  if($v -notmatch '^\d+\.\d+\.\d+(?:\.0)?$'){throw 'Unknown installed component version.'}
  return ([version]$v).ToString(3)
}
function Verify-Seed([string]$Dir,[string]$Current,[bool]$IsBaseline){
  Assert-Protected $Dir $true
  $rawPath=Join-Path $Dir 'manifest.json';$sigPath=Join-Path $Dir 'manifest.sig';$msi=Join-Path $Dir 'ClubShell.msi'
  foreach($f in @($rawPath,$sigPath,$msi)){Assert-Protected $f $false}
  if((Get-Item -LiteralPath $rawPath).Length -gt 16384 -or (Get-Item -LiteralPath $sigPath).Length -gt 1024 -or (Get-Item -LiteralPath $msi).Length -gt 128MB){throw 'Recovery package outside signed size limits.'}
  if(!$IsBaseline -and (Get-FileHash -LiteralPath $rawPath).Hash -ine $ReleaseId){throw 'Target release ID mismatch.'}
  $raw=[IO.File]::ReadAllBytes($rawPath);$sig=[Convert]::FromBase64String([IO.File]::ReadAllText($sigPath))
  # The bounded untrusted manifest only selects an embedded key. Verify exact bytes before accepting metadata.
  $m=[Text.Encoding]::UTF8.GetString($raw)|ConvertFrom-Json
  if($m.publisherKeyId -ceq $keyId){$rsa.ImportParameters($pub);$selectedId=$keyId}
  elseif($m.publisherKeyId -ceq $secondaryId -and [version]$Current -ge [version]'1.0.49' -and $m.version -match '^\d+\.\d+\.\d+$' -and [version]$m.version -gt [version]'1.0.49'){$rsa.ImportParameters($secondaryPub);$selectedId=$secondaryId}
  else{throw 'Untrusted publisher or transition not installed.'}
  if(!$rsa.VerifyData($raw,$sig,$h,$p)){throw 'Release manifest signature invalid.'}
  $now=[DateTimeOffset]::UtcNow;$published=[DateTimeOffset]::Parse($m.publishedAt);$expires=[DateTimeOffset]::Parse($m.expiresAt)
  if($m.schema -ne 1 -or $m.component -cne 'agent' -or $m.channel -cne 'stable' -or $m.publisherKeyId -cne $selectedId -or $m.version -notmatch '^\d+\.\d+\.\d+$' -or ([version]$m.version).ToString(3) -cne $m.version -or $m.size -le 0 -or $m.size -gt 128MB -or $m.chunkSize -ne 4MB -or $m.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $published -gt $now.AddMinutes(5) -or $expires -le $published -or ($expires-$published).TotalDays -gt 90){throw 'Manifest fields invalid.'}
  if($IsBaseline){
    if($m.version -cne $Current){throw 'Local baseline does not match actual installed pair.'}
  }else{if([version]$m.version -le [version]$Current -or $expires -le $now){throw 'Target version or expiry invalid.'}}
  if((Get-Item -LiteralPath $msi).Length -ne $m.size -or (Get-FileHash -LiteralPath $msi).Hash -ine $m.sha256){throw 'MSI digest mismatch.'}
  $stream=[IO.File]::OpenRead($msi);$sha=[Security.Cryptography.SHA256]::Create()
  try{
    if(!$rsa.VerifyData($stream,[Convert]::FromBase64String($m.packageSignature),$h,$p)){throw 'MSI package signature invalid.'}
    $stream.Position=0
    if(@($m.chunkSha256).Count -ne [Math]::Ceiling($m.size/4MB)){throw 'Invalid chunk count.'}
    $buffer=New-Object byte[] (4MB)
    for($i=0;$i -lt @($m.chunkSha256).Count;$i++){
      $remaining=[int][Math]::Min(4MB,$stream.Length-$stream.Position);$read=0
      while($read -lt $remaining){$n=$stream.Read($buffer,$read,$remaining-$read);if($n -le 0){throw 'Unexpected package EOF'};$read+=$n}
      $digest=([BitConverter]::ToString($sha.ComputeHash($buffer,0,$remaining))).Replace('-','').ToLowerInvariant()
      if($digest -cne $m.chunkSha256[$i]){throw 'Chunk hash mismatch.'}
    }
  }finally{$stream.Dispose();$sha.Dispose()}
  # COM database/view/record objects hold file handles until explicitly released. Do not rely on GC at rename time.
  $wi=$db=$view=$row=$null;$q=[char]96
  try{
    $wi=New-Object -ComObject WindowsInstaller.Installer;$db=$wi.OpenDatabase($msi,0)
    $view=$db.OpenView(('SELECT {0}Value{0} FROM {0}Property{0} WHERE {0}Property{0}=''ProductVersion''' -f $q));[void]$view.Execute();$row=$view.Fetch();$productVersion=$row.StringData(1)
    if($productVersion -cne $m.version){throw 'MSI version differs from signed manifest.'}
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($row);$row=$null;[void]$view.Close();[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view);$view=$null
    $view=$db.OpenView(('SELECT {0}File{0},{0}Version{0} FROM {0}File{0}' -f $q));[void]$view.Execute();$found=@{}
    while($row=$view.Fetch()){try{if($row.StringData(1) -in @('ClubShellAgent.exe','clubshell_shell.exe')){$found[$row.StringData(1)]=$row.StringData(2)}}finally{[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($row);$row=$null}}
    if($found['ClubShellAgent.exe'] -cne "$($m.version).0" -or $found['clubshell_shell.exe'] -cne "$($m.version).0"){throw 'Paired MSI file version metadata mismatch.'}
  }finally{
    if($null -ne $row){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($row)}
    if($null -ne $view){try{[void]$view.Close()}finally{[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view)}}
    if($null -ne $db){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($db)}
    if($null -ne $wi){[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($wi)}
  }
  return $m.version
}
try{
  foreach($root in @($secure,$install)){
    for($d=Get-Item -LiteralPath $root -Force;$null -ne $d;$d=$d.Parent){
      if($d.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked installation/recovery parent is not accepted.'}
    }
  }
  foreach($d in @($secure,$baseline,(Join-Path $secure 'ezhub-releases'),$target)){Assert-Protected $d $true}
  $agentVersion=Assert-ExactVersion (Join-Path $install 'Agent\ClubShellAgent.exe')
  $shellVersion=Assert-ExactVersion (Join-Path $install 'Shell\clubshell-shell.exe')
  if($agentVersion -cne $shellVersion){throw 'Installed component versions differ.'}
  $old=Verify-Seed $baseline $agentVersion $true
  $next=Verify-Seed $target $agentVersion $false
  $config=Join-Path $base 'agent.json';$identity=Join-Path $base 'agent-identity.json'
  foreach($f in @($config,$identity)){if(!(Test-Path -LiteralPath $f -PathType Leaf) -or ((Get-Item -LiteralPath $f -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Existing identity/config missing.'}}
  [pscustomobject]@{baseline=$old;target=$next;configSha256=(Get-FileHash -LiteralPath $config).Hash.ToLowerInvariant();identitySha256=(Get-FileHash -LiteralPath $identity).Hash.ToLowerInvariant();applyEnabled=$false;status='validatedOnly'}|ConvertTo-Json -Compress
}finally{$rsa.Dispose()}
