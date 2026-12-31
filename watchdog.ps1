$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction SilentlyContinue) { exit 0 }
$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction Stop).Source }

$mutex = New-Object System.Threading.Mutex($false, "Global\OpenBotDiscordBotsWatchdog")
if (-not $mutex.WaitOne(0)) {
  exit 0
}

function Get-BridgeProcess {
  Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -and
    (
      $_.CommandLine -match 'src\\cli\.js start' -or
      $_.CommandLine -match 'src/cli\.js start'
    ) -and
    $_.CommandLine -notmatch 'cli\.js check'
  }
}

try {
  while ($true) {
    $bridge = @(Get-BridgeProcess)
    if ($bridge.Count -eq 0) {
      & $node .\src\cli.js check | Out-Null
      if ($LASTEXITCODE -eq 0) {
        Start-Process -FilePath $node -ArgumentList ".\src\cli.js", "start" -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $PSScriptRoot "bridge.out.log") -RedirectStandardError (Join-Path $PSScriptRoot "bridge.err.log")
      }
    }
    Start-Sleep -Seconds 15
  }
}
finally {
  $mutex.ReleaseMutex() | Out-Null
  $mutex.Dispose()
}
