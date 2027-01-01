# Contract regression: parse source only. Never elevate or run the installer.
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$helper=Join-Path $root 'src\ClubShell.Agent\Install\apply-private-upgrade-visible.ps1'
$rust=[IO.File]::ReadAllText((Join-Path $root 'apps\shell\src-tauri\src\commands\system.rs'))
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($helper,[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'Helper does not parse'}
$confirmed=$ast.ParamBlock.Parameters | Where-Object {$_.Name.VariablePath.UserPath -eq 'InstallConfirmed'}
if(!$confirmed){throw 'Missing explicit in-app confirmation mode'}
$s=[IO.File]::ReadAllText($helper)
if($s -notmatch 'if\(\$InstallConfirmed\s+-and\s+!\$ReleaseId\)'){throw 'Confirmation must be scoped to an exact release'}
if($s -notmatch 'if\(!\$InstallConfirmed\)\s*\{\s*\$answer=\[Windows.Forms.MessageBox\]::Show'){throw 'Manual invocation must preserve the confirmation dialog; in-app mode must skip the duplicate'}
if($s -notmatch '-Verb RunAs[^\r\n]*-Wait[^\r\n]*-PassThru'){throw 'Wait for the elevated helper, preserving Windows approval'}
if($rust -notmatch '\.arg\("-InstallConfirmed"\)' -or $rust -notmatch 'oneshot::channel' -or $rust -notmatch 'AtomicBool'){throw 'Native host must retain one in-flight helper until completion'}
if($s -notmatch 'Protected \$expected \$false;Protected \$inspect \$false' -or $s -notmatch 'Independent preflight changed'){throw 'Independent protection and preflight must remain'}
'PASS: one confirmation mode, exact release, elevation, manual fallback and locked helper lifecycle.'

# Load only the pure exception classifier from its parsed AST, never the installer.
$fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Is-UacCancellation'},$true)
if(!$fn){throw 'Missing native cancellation classifier'}
. ([scriptblock]::Create($fn.Extent.Text))
$cancel=[ComponentModel.Win32Exception]::new(1223)
$denied=[ComponentModel.Win32Exception]::new(5)
if(!(Is-UacCancellation $cancel) -or !(Is-UacCancellation ([InvalidOperationException]::new('wrapped',$cancel)))){throw 'Native cancellation must be recognized'}
if((Is-UacCancellation $denied) -or (Is-UacCancellation ([Exception]::new('1223')))){throw 'Other errors must not be recognized as cancellation'}
if($s -notmatch 'catch\{if\(Is-UacCancellation \$_.Exception\)\{exit 1223\};throw\}'){throw 'RunAs cancellation must be surfaced, not treated as success'}
'PASS: cancellation classification uses native Win32 code only; no elevation executed.'
