$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'open-panel.ps1') @args
exit $LASTEXITCODE
