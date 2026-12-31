#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node src/cli.js check
echo 'Bridge iniciado em primeiro plano. Ctrl+C encerra.'
exec node src/cli.js start
