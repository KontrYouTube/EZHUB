$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'WizardUI.ps1')
foreach($x in @(@('EZ5','EZ5'),@('ez-hub-4','EZ4'),@('EZ25',''),@('ASUSTUF',''))){if((Get-SuggestedSeat $x[0]) -cne $x[1]){throw ('Seat detection failed: '+$x[0])}}
function Invoke-DialogFixture([string]$Mode) {
 $clock=New-Object Windows.Forms.Timer;$clock.Interval=350
 $script:fixtureMode=$Mode
 $clock.Add_Tick({
  $win=[Windows.Forms.Application]::OpenForms|Select-Object -Last 1
  if(!$win){return}
  $senderTimer=$clock
  $button=$win.Controls|Where-Object {$_ -is [Windows.Forms.Button] -and $_.DialogResult -eq [Windows.Forms.DialogResult]::OK}|Select-Object -First 1
  if($script:fixtureMode -eq 'choice'){$combo=$win.Controls|Where-Object {$_ -is [Windows.Forms.ComboBox]}|Select-Object -First 1;$combo.SelectedItem='EZ4'}
  else{$box=$win.Controls|Where-Object {$_ -is [Windows.Forms.TextBox]}|Select-Object -First 1;$box.Text='fixture'}
  $button.PerformClick()
 })
 $clock.Start()
 try{if($Mode -eq 'choice'){return Read-SetupField 'Тест' 'Тест выбора' -Choices @('EZ1','EZ4','EZ5') -Default 'EZ5'}else{return Read-SetupField 'Тест' 'Тест защищённого поля' -Secret}}finally{$clock.Stop();$clock.Dispose()}
}
if((Invoke-DialogFixture 'choice') -cne 'EZ4'){throw 'GUI choice failed'}
$secret=Invoke-DialogFixture 'secret'
if($secret -isnot [Security.SecureString] -or $secret.Length -ne 7){throw 'GUI secure input failed'}
$secret.Dispose()
Write-Host 'PASS: GUI seat selector and masked secure field'
