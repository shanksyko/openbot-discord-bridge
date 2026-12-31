$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path $node)) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) { throw 'Node.js nao encontrado. Instale Node.js 22.13+ e execute setup.ps1 novamente.' }
  $node = $nodeCmd.Source
}
$npm = Join-Path (Split-Path $node) 'npm.cmd'
if (-not (Test-Path $npm)) {
  $npmCmd = Get-Command npm -ErrorAction SilentlyContinue
  if (-not $npmCmd) { throw 'npm nao encontrado. Reinstale o Node.js e execute setup.ps1 novamente.' }
  $npm = $npmCmd.Source
}

& $npm install
if ($LASTEXITCODE -ne 0) { throw 'Falha ao instalar dependencias Node.' }

. (Join-Path $PSScriptRoot 'data-dir.ps1')
$dataDir = Get-OpenBotDiscordDataDir -Root $PSScriptRoot
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
$config = Join-Path $dataDir 'bots.json'
if (-not (Test-Path $config)) {
  Copy-Item (Join-Path $PSScriptRoot 'bots.example.json') $config
  Write-Output "Criado bots.json em $config."
}

Write-Output "Dependencias instaladas. Dados em $dataDir."
Write-Output 'Proximo passo: rode .\config.ps1 para abrir o painel e seguir o roteiro de primeiro uso. Depois rode .\start.ps1.'
