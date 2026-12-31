$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$service = Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction SilentlyContinue
if ($service) {
  if ($service.Status -ne 'Running') { Start-Service -InputObject $service }
  Write-Output 'Servico do bridge solicitado. O painel sobe junto em http://127.0.0.1:8787.'
  exit 0
}
$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction Stop).Source }

& $node .\src\cli.js check
if ($LASTEXITCODE -ne 0) {
  Write-Output "Ainda falta token, Local scripts ou dependencia Node. Corrija e rode de novo."
  exit $LASTEXITCODE
}

$watchdog = @(Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -and $_.CommandLine -match 'watchdog\.ps1'
})
if ($watchdog.Count -eq 0) {
  Start-Process -FilePath "powershell.exe" -ArgumentList "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSScriptRoot\watchdog.ps1`"" -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
  Write-Output "Vigia ligado. Os bots sobem e voltam sozinhos se o script cair."
  exit 0
}

$bridge = @(Get-CimInstance Win32_Process | Where-Object {
  $_.CommandLine -and (
    $_.CommandLine -match 'src\\cli\.js start' -or
    $_.CommandLine -match 'src/cli\.js start'
  )
})
if ($bridge.Count -eq 0) {
  & $node .\src\cli.js start
}
