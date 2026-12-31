function Get-OpenBotDiscordDataDir {
  param([string]$Root = $PSScriptRoot)
  if ($env:OPENBOT_DISCORD_DATA) { return $env:OPENBOT_DISCORD_DATA }
  if (Test-Path -LiteralPath (Join-Path $Root 'bots.json')) { return $Root }
  return (Join-Path $env:APPDATA 'OpenBot\discord-agentes')
}
