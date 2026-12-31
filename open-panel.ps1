[CmdletBinding()]
param(
  [switch]$Login,
  [switch]$NoOpen,
  [int]$WaitSeconds = 0
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$url = 'http://127.0.0.1:8787'
$logPath = Join-Path $PSScriptRoot 'logs\panel-open.log'
if ($WaitSeconds -le 0) { $WaitSeconds = $(if ($Login) { 90 } else { 25 }) }

function Write-PanelLog([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  $dir = Split-Path -Parent $logPath
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
  Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
  if (-not $Login) { Write-Output $Message }
}

function Test-Panel {
  try {
    $response = Invoke-WebRequest -Uri "$url/api/bridge" -UseBasicParsing -TimeoutSec 2
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Wait-Panel([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Panel) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return Test-Panel
}

function Open-PanelPage {
  if ($NoOpen) {
    Write-PanelLog "Painel local pronto: $url (abertura omitida)."
    return
  }
  Start-Process $url
  Write-PanelLog "Painel local: $url"
}

$mutex = $null
$ownsMutex = $false
if ($Login) {
  $mutex = New-Object System.Threading.Mutex($false, 'Local\OpenBotDiscordPanelLogin')
  $ownsMutex = $mutex.WaitOne(0)
  if (-not $ownsMutex) { exit 0 }
}

try {
  if (Test-Panel) {
    Open-PanelPage
    exit 0
  }

  $service = Get-Service -Name 'OpenBotDiscordBridge' -ErrorAction SilentlyContinue
  if ($service) {
    if ($service.Status -ne 'Running') {
      try { Start-Service -InputObject $service } catch {
        Write-PanelLog ("Nao foi possivel iniciar o servico: " + $_.Exception.Message)
      }
    }
    if (Wait-Panel $WaitSeconds) {
      Open-PanelPage
      exit 0
    }
    throw 'O servico esta instalado, mas o painel local ainda nao respondeu em http://127.0.0.1:8787. Nenhum segundo processo foi iniciado.'
  }

  if ($Login) {
    if (Wait-Panel $WaitSeconds) {
      Open-PanelPage
      exit 0
    }
    throw 'O painel local nao respondeu no login. Nenhum segundo processo foi iniciado.'
  }

  if ($NoOpen) {
    throw 'O painel local nao esta no ar e a abertura foi omitida.'
  }
  $node = 'C:\Program Files\nodejs\node.exe'
  if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction Stop).Source }
  & $node .\src\cli.js ui
} catch {
  Write-PanelLog $_.Exception.Message
  throw
} finally {
  if ($mutex) {
    if ($ownsMutex) { $mutex.ReleaseMutex() | Out-Null }
    $mutex.Dispose()
  }
}
