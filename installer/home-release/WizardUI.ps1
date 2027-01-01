# Russian setup dialogs, used only by the graphical bootstrapper.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
function Show-SetupConfirm([string]$Text){
 return [Windows.Forms.MessageBox]::Show($Text,'EZHUB — установка',[Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question,[Windows.Forms.MessageBoxDefaultButton]::Button2) -eq [Windows.Forms.DialogResult]::Yes
}
function Show-SetupNotice([string]$Text,[switch]$ErrorMessage){
 $icon=if($ErrorMessage){[Windows.Forms.MessageBoxIcon]::Error}else{[Windows.Forms.MessageBoxIcon]::Information}
 [void][Windows.Forms.MessageBox]::Show($Text,'EZHUB — установка',[Windows.Forms.MessageBoxButtons]::OK,$icon)
}
function Get-SuggestedSeat([string]$Machine){
 if($Machine -match '^EZ(?:[-_ ]?HUB)?[-_ ]?([1-5])$'){return 'EZ'+$Matches[1]}
 return ''
}
function Read-SetupField([string]$Title,[string]$Text,[switch]$Secret,[string[]]$Choices,[string]$Default=''){
 $form=New-Object Windows.Forms.Form
 $form.Text='EZHUB — '+$Title;$form.StartPosition='CenterScreen';$form.FormBorderStyle='FixedDialog';$form.MaximizeBox=$false;$form.MinimizeBox=$false;$form.ClientSize=New-Object Drawing.Size(520,190);$form.Font=New-Object Drawing.Font('Segoe UI',10)
 $label=New-Object Windows.Forms.Label;$label.SetBounds(20,18,480,70);$label.Text=$Text;$form.Controls.Add($label)
 if($Choices){
  $field=New-Object Windows.Forms.ComboBox;$field.DropDownStyle='DropDownList';[void]$field.Items.AddRange($Choices)
  if($Default -and $Choices -contains $Default){$field.SelectedItem=$Default}
 }else{
  $field=New-Object Windows.Forms.TextBox;$field.UseSystemPasswordChar=[bool]$Secret;$field.Text=$Default
 }
 $field.SetBounds(20,94,480,32);$form.Controls.Add($field)
 $next=New-Object Windows.Forms.Button;$next.SetBounds(390,143,110,32);$next.Text='Далее';$next.DialogResult=[Windows.Forms.DialogResult]::OK
 $next.Enabled=(!$Choices -or $field.SelectedIndex -ge 0)
 if($Choices){$field.Add_SelectedIndexChanged({$next.Enabled=$field.SelectedIndex -ge 0})}
 $cancel=New-Object Windows.Forms.Button;$cancel.SetBounds(270,143,110,32);$cancel.Text='Отмена';$cancel.DialogResult=[Windows.Forms.DialogResult]::Cancel
 $form.Controls.Add($next);$form.Controls.Add($cancel);$form.AcceptButton=$next;$form.CancelButton=$cancel
 try{
  if($form.ShowDialog() -ne [Windows.Forms.DialogResult]::OK){throw 'Установка отменена пользователем.'}
  if($Secret){return ConvertTo-SecureString -String $field.Text -AsPlainText -Force}
  return [string]$field.Text
 }finally{if(!$Choices){$field.Clear()};$form.Dispose()}
}
function Show-SetupProgress([string]$Text){
 if($script:setupProgress){$script:setupProgress.Close();$script:setupProgress.Dispose()}
 $f=New-Object Windows.Forms.Form;$f.Text='EZHUB — установка';$f.StartPosition='CenterScreen';$f.FormBorderStyle='FixedDialog';$f.ControlBox=$false;$f.ClientSize=New-Object Drawing.Size(500,120)
 $label=New-Object Windows.Forms.Label;$label.SetBounds(20,20,460,55);$label.Text=$Text;$label.Font=New-Object Drawing.Font('Segoe UI',11);$f.Controls.Add($label)
 $bar=New-Object Windows.Forms.ProgressBar;$bar.SetBounds(20,84,460,15);$bar.Style='Marquee';$f.Controls.Add($bar)
 $script:setupProgress=$f;$f.Show();$f.Refresh();[Windows.Forms.Application]::DoEvents()
}
function Close-SetupProgress {if($script:setupProgress){$script:setupProgress.Close();$script:setupProgress.Dispose();$script:setupProgress=$null}}
$script:setupProgress=$null
