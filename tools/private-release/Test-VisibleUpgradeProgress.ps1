# Test-only, never starts an MSI.
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Add-Type -AssemblyName System.Windows.Forms;Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $root 'src\ClubShell.Agent\Install\VisibleUpgradeProgress.cs.txt') -Raw -Encoding UTF8) -ReferencedAssemblies System.Windows.Forms,System.Drawing
$c=New-Object EzHubMsiProgressCounter
if($null -ne $c.Percent){throw 'Indeterminate before Reset'}
$c.Progress(0,100,0,0);$c.Progress(2,25,0,0);if($c.Percent -ne 25){throw 'Wrong ticks'}
$c.Progress(1,10,1,0);$c.ActionData();if($c.Percent -ne 35){throw 'Wrong action data'}
$c.Progress(3,100,0,0);if($c.Percent -ne 17){throw 'Wrong expected tick addition'}
$c.Progress(2,200,0,0);if($c.Percent -ne 99){throw 'No false completion'}
$c.Progress(0,100,1,0);if($null -ne $c.Percent -or $c.Phase -ne 'Rollback'){throw 'Rollback is indeterminate'}
'PASS: MSI progress-record computations and rollback state.'
