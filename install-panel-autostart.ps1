$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$startup = [Environment]::GetFolderPath('Startup')
$lnkPath = Join-Path $startup 'OpenBot-Discord-Panel.lnk'
$script = Join-Path $PSScriptRoot 'open-panel.ps1'
if (-not (Test-Path -LiteralPath $script -PathType Leaf)) {
  throw "Script do painel ausente: $script"
}

$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = 'powershell.exe'
$lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" -Login"
$lnk.WorkingDirectory = $PSScriptRoot
$lnk.WindowStyle = 7
$lnk.Description = 'Abre o painel local do bridge Discord no login, sem iniciar outro processo.'
$lnk.Save()
Write-Output "Painel no login: $lnkPath"
