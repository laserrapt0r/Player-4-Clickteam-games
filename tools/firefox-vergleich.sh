#!/usr/bin/env bash
# Chrome gegen Firefox: Bildvergleich zweier Sweep-Ausgaben, die mit
# gleichem --seed und --freeze entstanden sind (tools/firefox-vergleich.mjs
# im Node-Container, ohne Netz).
#
#   KNP_SWEEP_OUT=/tmp/knp-cr tools/browser-sweep.sh --seed 1 --freeze 100,250
#   KNP_SWEEP_OUT=/tmp/knp-ff tools/browser-sweep.sh --firefox --seed 1 --freeze 100,250
#   tools/firefox-vergleich.sh /tmp/knp-cr /tmp/knp-ff /tmp/knp-vergleich [--schwelle 32] [--nachbar 1] [--paare 60] [--muster canvas]
#
# Umgebung: NODE_IMAGE.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"
PROJ="$(cd "$(dirname "$0")/.." && pwd)"
A="${1:?Ausgabe A fehlt}"; B="${2:?Ausgabe B fehlt}"; OUT="${3:?Zielordner fehlt}"
shift 3
mkdir -p "$OUT"
"${DOCKER_CMD[@]}" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
  --cpus 2 --memory 2g --memory-swap 2g --network none \
  -v "$PROJ":/app:ro -v "$(cd "$A" && pwd)":/a:ro -v "$(cd "$B" && pwd)":/b:ro -v "$(cd "$OUT" && pwd)":/out -w /app \
  "${NODE_IMAGE:-node:22-alpine}" node tools/firefox-vergleich.mjs /a /b /out "$@"
