#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo 'Instale Node.js 22.13+.' >&2; exit 1; }
command -v npm >/dev/null || { echo 'npm nao encontrado.' >&2; exit 1; }
npm install
if [[ -n "${OPENBOT_DISCORD_DATA:-}" ]]; then
  data_dir="$OPENBOT_DISCORD_DATA"
elif [[ -f bots.json ]]; then
  data_dir="."
else
  data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/openbot-discord-agentes"
fi
mkdir -p "$data_dir"
if [[ ! -f "$data_dir/bots.json" ]]; then
  cp bots.example.json "$data_dir/bots.json"
  chmod 600 "$data_dir/bots.json"
fi
echo "Pronto. Dados em $data_dir. Proximo passo: ./config.sh abre o painel (http://127.0.0.1:8787) com o roteiro de primeiro uso; depois ./start.sh."
