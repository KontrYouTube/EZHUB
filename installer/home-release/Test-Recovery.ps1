# Pure tests: only the two ownership guards are loaded, registry and file lookup are mocked.
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null;$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Emergency-Recovery.ps1'),[ref]$tokens,[ref]$errors)
if($errors){throw 'Recovery script parsing failed.'}
$wanted=@('Get-ShellOverrides','Get-OwnAutoLogon')
$ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $wanted},$true)|ForEach-Object{Invoke-Expression $_.Extent.Text}
$ownedShellKeys=@('Winlogon','PoliciesSystem');$shellExe='C:\Program Files\ClubShell\Shell\clubshell-shell.exe';$winlogon='test-winlogon';$hive='C:\NeverOpenedMockHive'
$script:values=@{};$script:queries=@()
function Test-Path {param([string]$LiteralPath) $script:values.ContainsKey($LiteralPath)}
function Get-Item {param([string]$LiteralPath)
  if(!$script:values.ContainsKey($LiteralPath)){throw 'Mock only; no actual registry or files may be read.'}
  $v=[pscustomobject]@{vals=$script:values[$LiteralPath]}
  $v|Add-Member ScriptMethod GetValue {param($key,$fallback) if($key -eq 'DefaultPassword'){throw 'Forbidden password read'};if($this.vals.ContainsKey($key)){return $this.vals[$key]};return $fallback}
  $v|Add-Member ScriptMethod GetValueNames {@($this.vals.Keys)}
  return $v
}
function Check($condition,[string]$label){if(!$condition){throw "FAIL $label"};Write-Host "PASS $label"}
$script:values=@{(Join-Path $hive 'Winlogon')=@{Shell=$shellExe};(Join-Path $hive 'PoliciesSystem')=@{Shell='explorer.exe'}}
Check (@(Get-ShellOverrides $hive).Count -eq 1) 'select exact ClubShell override, leave Explorer untouched'
$script:values[(Join-Path $hive 'PoliciesSystem')].Shell='C:\Other\other.exe'
$rejected=$false;try{@(Get-ShellOverrides $hive)|Out-Null}catch{$rejected=$true};Check $rejected 'reject foreign custom shell'
$script:values=@{($winlogon)=@{DefaultUserName='EZHUBGuest1';DefaultDomainName=$env:COMPUTERNAME;AutoAdminLogon='1';ForceAutoLogon='1'}}
$a=Get-OwnAutoLogon 'EZHUBGuest1';Check ($a.owned -and $a.enabled -and $a.forced) 'recognize only locally configured kiosk autologon'
$a=Get-OwnAutoLogon 'AnotherAccount';Check (!$a.owned) 'leave unrelated account untouched'
$script:values[$winlogon].DefaultDomainName='DOMAIN';$a=Get-OwnAutoLogon 'EZHUBGuest1';Check (!$a.owned) 'leave same-named domain user untouched'
$script:values[$winlogon].DefaultDomainName=$env:COMPUTERNAME;$script:values[$winlogon].DefaultPassword='MOCK-NOT-READ';$rejected=$false;try{Get-OwnAutoLogon 'EZHUBGuest1'|Out-Null}catch{$rejected=$true};Check $rejected 'legacy credential value is rejected without reading it'
