$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
$removed = $false
foreach ($name in @('OpenBot-Discord-Bots.lnk', 'OpenBot-Discord-Panel.lnk')) {
  $link = Join-Path $startup $name
  if (Test-Path -LiteralPath $link) {
    Remove-Item -LiteralPath $link
    Write-Output "Atalho removido: $name"
    $removed = $true
  }
}
if (-not $removed) {
  Write-Output 'Nenhum atalho de inicializacao encontrado.'
}
