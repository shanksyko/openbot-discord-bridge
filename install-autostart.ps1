$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction SilentlyContinue) {
  & (Join-Path $PSScriptRoot 'install-panel-autostart.ps1')
  Write-Output 'O servico OpenBotDiscordBridge continua responsavel pelos bots. No login, so o painel local e aberto.'
  exit 0
}

$watchdog = Join-Path $PSScriptRoot "watchdog.ps1"
$startup = [Environment]::GetFolderPath("Startup")
$lnkPath = Join-Path $startup "OpenBot-Discord-Bots.lnk"
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = "powershell.exe"
$lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watchdog`""
$lnk.WorkingDirectory = $PSScriptRoot
$lnk.WindowStyle = 7
$lnk.Save()
Write-Output "Inicio automatico ligado: $lnkPath"
