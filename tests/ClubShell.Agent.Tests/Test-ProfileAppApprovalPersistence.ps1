param([Parameter(Mandatory=$true)][string]$ApprovalScript)
$ErrorActionPreference = 'Stop'
$line = @(Get-Content -LiteralPath $ApprovalScript | Where-Object { $_.StartsWith('if(Test-Path -LiteralPath $file){[IO.File]::Replace(') })
if ($line.Count -ne 1) { throw 'Missing unique atomic approval persistence command' }
$persist = [scriptblock]::Create($line[0])
$root = Join-Path ([IO.Path]::GetTempPath()) ('clubshell-approval-test-'+[guid]::NewGuid().ToString('N'))
New-Item -Path $root -ItemType Directory | Out-Null
try {
  $file = Join-Path $root 'approvals.tsv'
  $temp = Join-Path $root 'first.tmp'
  $first = ('A'*64)+"`t"+'C:\Fixture\Discord.exe'
  $second = ('B'*64)+"`t"+'C:\Fixture\FACEIT.exe'
  [IO.File]::WriteAllLines($temp,[string[]]@($first))
  & $persist
  $saved = @([IO.File]::ReadAllLines($file))
  if ($saved.Count -ne 1 -or $saved[0] -cne $first -or (Test-Path -LiteralPath $temp)) { throw 'First approval was not moved into place' }
  $temp = Join-Path $root 'second.tmp'
  [IO.File]::WriteAllLines($temp,[string[]]($saved+@($second)))
  & $persist
  $saved = @([IO.File]::ReadAllLines($file))
  if ($saved.Count -ne 2 -or $saved[0] -cne $first -or $saved[1] -cne $second -or (Test-Path -LiteralPath $temp)) { throw 'Second approval did not preserve the first' }
  if (@(Get-ChildItem -LiteralPath $root -Force).Count -ne 1) { throw 'Unexpected backup or temporary file' }
  Write-Output 'First and second approvals persisted without backup'
} finally {
  Remove-Item -LiteralPath $root -Force -Recurse
}
