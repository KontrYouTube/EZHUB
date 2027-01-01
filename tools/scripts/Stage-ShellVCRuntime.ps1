# Microsoft app-local Visual C++ runtime from the installed licensed VS Build Tools.
# Do not download DLLs from arbitrary websites or copy system32 files.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere -PathType Leaf)) { throw 'Visual Studio Installer (vswhere) required.' }
$vs = (& $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1)
if (!$vs) { throw 'Visual Studio C++ Build Tools required.' }
$root = Join-Path $vs 'VC\Redist\MSVC'
$versions = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending)
if ($versions.Count -eq 0) { throw 'Visual C++ redistributable directory unavailable.' }
$crt = @(Get-ChildItem -LiteralPath (Join-Path $versions[0].FullName 'x64') -Directory | Where-Object { $_.Name -match '^Microsoft\.VC\d+\.CRT$' })
if ($crt.Count -ne 1) { throw 'Expected one x64 Visual C++ redistributable CRT directory.' }
$dest = Get-Item -LiteralPath $Destination
if (!$dest.PSIsContainer -or ($dest.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected a non-reparse build staging directory.' }
$names = @('vcruntime140.dll','vcruntime140_1.dll')
$items = @()
foreach ($name in $names) {
    $source = Get-Item -LiteralPath (Join-Path $crt[0].FullName $name)
    if ($source.PSIsContainer -or ($source.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected runtime source.' }
    $sig = Get-AuthenticodeSignature -LiteralPath $source.FullName
    if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(?:^|,\s*)O=Microsoft Corporation(?:,|$)') {
        throw "Invalid Microsoft signature on $name."
    }
    $items += [pscustomobject]@{ Name=$name; Source=$source.FullName; Version=$source.VersionInfo.ProductVersion; Hash=(Get-FileHash -LiteralPath $source.FullName -Algorithm SHA256).Hash }
}
if (@($items.Version | Select-Object -Unique).Count -ne 1) { throw 'The CRT pair must be from the same release.' }
foreach ($item in $items) {
    $target = Join-Path $dest.FullName $item.Name
    if (Test-Path -LiteralPath $target) {
        $existing=Get-Item -LiteralPath $target
        if ($existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected runtime staging path.' }
    }
    Copy-Item -LiteralPath $item.Source -Destination $target -Force
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $item.Hash) { throw "Runtime staging digest mismatch: $($item.Name)" }
    Write-Output "$($item.Name) $($item.Version) SHA256 $($item.Hash)"
}
