$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Output 'Restauracao local do bridge Discord-OpenBot.'
Write-Output 'Este script nao inicia os bots e nao altera tokens.'

& (Join-Path $PSScriptRoot 'setup.ps1')

. (Join-Path $PSScriptRoot 'data-dir.ps1')
$dataDir = Get-OpenBotDiscordDataDir -Root $PSScriptRoot
$config = Join-Path $dataDir 'bots.json'
if (-not (Test-Path $config)) {
  throw 'bots.json nao foi criado. Copie o modelo e configure os caminhos dos tokens.'
}

Write-Output 'Dependencias prontas.'
Write-Output 'Proximos passos:'
Write-Output '1. Abra o OpenBot e ligue Local scripts em cada agente.'
Write-Output '2. Rode .\config.ps1: no painel, confira os bots e cole o token de quem estiver sem token.'
Write-Output '3. Rode node .\src\cli.js check.'
Write-Output '4. Rode .\start.ps1 somente quando puder religar os bots.'
Write-Output '5. Se quiser inicio com o Windows, rode .\install-autostart.ps1.'
