$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'WizardUI.ps1')
function Read-Host {param([string]$Prompt,[switch]$AsSecureString)
 if(!$AsSecureString){throw 'Unexpected non-secret PIN prompt'}
 return Read-SetupField 'Аварийный PIN' $Prompt -Secret
}
& 'C:\Program Files\ClubShell\Agent\Install\set-admin-pin.ps1'
exit $LASTEXITCODE
