$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$outDir = Join-Path $PSScriptRoot 'dist'
$stage = Join-Path $outDir "openbot-discord-agentes-$stamp"
$zip = "$stage.zip"

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

$include = @(
  'src',
  'public',
  'docs',
  'deploy',
  'test',
  'bots.example.json',
  'package.json',
  'package-lock.json',
  'README.md',
  'LICENSE',
  'transcribe.py',
  'requirements-voice.txt',
  'setup.ps1',
  'setup.sh',
  'restore.ps1',
  'restore.sh',
  'start.ps1',
  'start.sh',
  'config.ps1',
  'config.sh',
  'open-panel.ps1',
  'data-dir.ps1',
  'watchdog.ps1',
  'install-autostart.ps1',
  'install-panel-autostart.ps1',
  'uninstall-autostart.ps1',
  'pack.ps1'
)

foreach ($name in $include) {
  $source = Join-Path $PSScriptRoot $name
  if (-not (Test-Path -LiteralPath $source)) { continue }
  Copy-Item -LiteralPath $source -Destination (Join-Path $stage $name) -Recurse -Force
}

$blocked = @(
  (Join-Path $stage 'bots.json'),
  (Join-Path $stage 'bots.previous.json'),
  (Join-Path $stage 'handled.json'),
  (Join-Path $stage 'requests.jsonl'),
  (Join-Path $stage 'bridge.lock'),
  (Join-Path $stage 'bridge-status.json')
)
foreach ($file in $blocked) {
  if (Test-Path -LiteralPath $file) { throw "O pacote nao pode levar $file" }
}

if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
Write-Output "Pacote: $zip"
Write-Output 'Sem bots.json, tokens, logs nem estado local.'
