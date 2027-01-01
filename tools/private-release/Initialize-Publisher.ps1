# Local publisher key. Only its public SPKI is exported. Run as the authorized publisher account.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$PublicPem,
      [switch]$Initialize)
$ErrorActionPreference='Stop'
$name='EZHUB-Release-Publisher-v1'
$provider=[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
if(![Security.Cryptography.CngKey]::Exists($name,$provider)){
  if(!$Initialize){throw 'Publisher identity is absent; do not generate a replacement automatically.'}
  $parameters=[Security.Cryptography.CngKeyCreationParameters]::new()
  $parameters.Provider=$provider
  $parameters.ExportPolicy=[Security.Cryptography.CngExportPolicies]::None
  $parameters.KeyUsage=[Security.Cryptography.CngKeyUsages]::Signing
  $parameters.Parameters.Add([Security.Cryptography.CngProperty]::new('Length',[BitConverter]::GetBytes(3072),[Security.Cryptography.CngPropertyOptions]::None))
  $key=[Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,$name,$parameters)
} else {$key=[Security.Cryptography.CngKey]::Open($name,$provider)}
try{
  if($key.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None){throw 'Publisher key must be non-exportable.'}
  $rsa=[Security.Cryptography.RSACng]::new($key)
  try{
    $pem=$rsa.ExportSubjectPublicKeyInfoPem()
    $id=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($rsa.ExportSubjectPublicKeyInfo())).ToLowerInvariant()
    if(Test-Path -LiteralPath $PublicPem){if([IO.File]::ReadAllText((Resolve-Path $PublicPem).Path).Trim() -cne $pem.Trim()){throw 'Existing trust anchor mismatch; do not replace it.'}}
    else{[IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PublicPem),$pem+"`n")}
    Write-Output $id
  }finally{$rsa.Dispose()}
}finally{$key.Dispose()}
