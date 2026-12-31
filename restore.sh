#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo 'Restauracao local do bridge Discord-OpenBot.'
echo 'Este script nao inicia os bots e nao altera tokens.'
./setup.sh
# Mesma regra de pasta de dados do setup.sh e de src/paths.js.
if [[ -n "${OPENBOT_DISCORD_DATA:-}" ]]; then
  data_dir="$OPENBOT_DISCORD_DATA"
elif [[ -f bots.json ]]; then
  data_dir="."
else
  data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/openbot-discord-agentes"
fi
if [[ ! -f "$data_dir/bots.json" ]]; then
  echo "bots.json nao foi criado em $data_dir." >&2
  exit 1
fi
echo 'Dependencias prontas. Rode ./config.sh (painel: bots e tokens), depois node src/cli.js check e so entao ./start.sh.'
