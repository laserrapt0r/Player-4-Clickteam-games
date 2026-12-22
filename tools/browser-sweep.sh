#!/usr/bin/env bash
# Browser-Sweep über den Testkorpus: startet Headless-Chrome (stumm, 2 GB
# RAM-Grenze, eigener systemd-Scope), führt tools/browser-sweep.mjs in einem
# Node-Container aus und beendet Chrome danach zuverlässig.
#
#   tools/browser-sweep.sh                     # alle Spiele
#   tools/browser-sweep.sh breakout "kenny's"  # Auswahl (Teilstrings der Ordnernamen)
#   tools/browser-sweep.sh --duration 10 --jobs 3 pong
#   tools/browser-sweep.sh --summary-only      # nur summary.txt neu bauen
#   tools/browser-sweep.sh --firefox …         # dasselbe in Firefox (Container,
#                                              # tools/firefox/container.sh)
#
# Umgebung: KNP_KORPUS (Korpus-Wurzel), KNP_SWEEP_OUT (Ausgabe, Standard
# /tmp/knp-sweep), CHROME_PORT (9333), HTTP_PORT (8765), NODE_IMAGE; für
# --firefox außerdem FIREFOX_IMAGE, WEBDRIVER_PORT, KNP_FONTS.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
KORPUS="${KNP_KORPUS:-$HOME/.cache/knp-testkorpus}"
OUT="${KNP_SWEEP_OUT:-/tmp/knp-sweep}"
CHROME_PORT="${CHROME_PORT:-9333}"
HTTP_PORT="${HTTP_PORT:-8765}"
NODE_IMAGE="${NODE_IMAGE:-node:22-alpine}"
mkdir -p "$OUT"

NODE_NET=host
run_node() {
  "${DOCKER_CMD[@]}" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    --cpus 4 --memory 3g --memory-swap 3g --network "$NODE_NET" \
    -v "$PROJ":/app:ro -v "$KORPUS":/k:ro -v "$OUT":/out ${KNP_EXTRA_MOUNT:+-v "$KNP_EXTRA_MOUNT"} -w /app \
    "$NODE_IMAGE" node tools/browser-sweep.mjs \
    --chrome-port "$CHROME_PORT" --http-port "$HTTP_PORT" \
    --corpus /k/sp/SPGames_knp --out /out "$@"
}

for a in "$@"; do
  if [[ "$a" == "--summary-only" || "$a" == "--list" ]]; then run_node "$@"; exit; fi
done

for a in "$@"; do
  if [[ "$a" == "--firefox" ]]; then
    # Firefox im Container ohne Außennetz; Node (Treiber + Testserver) im
    # selben Netz-Namensraum, die Seite kommt von 127.0.0.1:$HTTP_PORT
    source "$PROJ/tools/firefox/container.sh"
    trap firefox_stop EXIT INT TERM
    firefox_start
    NODE_NET="container:$FF_NAME"
    run_node --webdriver-port "$WEBDRIVER_PORT" "$@"
    exit
  fi
done

PROFILE="$(mktemp -d "${TMPDIR:-/tmp}/knp-chrome.XXXXXX")"
UNIT="knp-sweep-chrome-$$"
cleanup() {
  systemctl --user stop "$UNIT.scope" 2>/dev/null || true
  [[ -n "${CHROME_PID:-}" ]] && kill "$CHROME_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$PROFILE"
}
trap cleanup EXIT INT TERM

systemd-run --user --scope -q --unit="$UNIT" -p MemoryMax=2G -p MemorySwapMax=0 \
  google-chrome --headless=new --mute-audio --autoplay-policy=no-user-gesture-required \
  --remote-debugging-port="$CHROME_PORT" --user-data-dir="$PROFILE" \
  --no-first-run --no-default-browser-check --disable-extensions --disable-sync \
  --disable-background-timer-throttling --disable-renderer-backgrounding \
  --disable-backgrounding-occluded-windows --window-size=1280,900 \
  about:blank >"$PROFILE/chrome.log" 2>&1 &
CHROME_PID=$!

for _ in $(seq 1 50); do
  (echo >"/dev/tcp/127.0.0.1/$CHROME_PORT") 2>/dev/null && break
  sleep 0.2
done

run_node "$@"
