$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Install.ps1'),[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'Installer parse error'}
$fn=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-SetupProcess'},$true)
if(!$fn){throw 'Expected helper missing'}
. ([scriptblock]::Create($fn.Extent.Text))
Invoke-SetupProcess "$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -Command "exit 73"' @(73)
Write-Host 'PASS: actual PS5 child process received arguments'