#!/usr/bin/env bash
# Baut dist/knp-player.html: eine einzige HTML-Datei mit allem JavaScript
# inline (klassisches Script/IIFE, keine ES-Module, keine nachgeladenen
# Dateien) – startet per Doppelklick (file://) ohne Server.
#
#   tools/build.sh             # gebündelt + minifiziert
#   tools/build.sh --debug     # ohne Minifizierung (lesbare Fehler-Stacks)
#
# Standard: esbuild läuft im Node-Container (npx, Cache nur in /tmp des
# Containers); im Projekt entsteht kein node_modules.
# KNP_BUILD_LOCAL=1 baut stattdessen mit dem lokal vorhandenen Node/npx
# (z. B. in GitHub Actions).
# Umgebung: NODE_IMAGE (node:22-alpine), ESBUILD_VERSION (0.24.2),
# KNP_BUILD_OUT (dist/knp-player.html).
set -euo pipefail

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
NODE_IMAGE="${NODE_IMAGE:-node:22-alpine}"
ESBUILD_VERSION="${ESBUILD_VERSION:-0.24.2}"
OUT="${KNP_BUILD_OUT:-dist/knp-player.html}"
MINIFY="--minify"
[[ "${1:-}" == "--debug" ]] && MINIFY=""
mkdir -p "$PROJ/$(dirname "$OUT")"

BUILD="
  npx --yes --cache /tmp/npm-cache esbuild@$ESBUILD_VERSION src/app.js \
    --bundle --format=iife --platform=browser --target=chrome90,firefox90,safari15 \
    --charset=utf8 --legal-comments=none $MINIFY --outfile=/tmp/knp-bundle.js --log-level=warning
  node tools/build-inline.mjs index.html /tmp/knp-bundle.js '$OUT'
"

if [[ "${KNP_BUILD_LOCAL:-}" == "1" ]]; then
  cd "$PROJ" && sh -euc "$BUILD"
else
  source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
  "${DOCKER_CMD[@]}" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -e NPM_CONFIG_UPDATE_NOTIFIER=false -e NPM_CONFIG_FUND=false \
    --cpus 3 --memory 2g --memory-swap 2g \
    -v "$PROJ":/app -w /app "$NODE_IMAGE" sh -euc "$BUILD"
fi
