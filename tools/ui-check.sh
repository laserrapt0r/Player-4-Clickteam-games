#!/usr/bin/env bash
# UI-/Eingabe-Check im Headless-Chrome (stumm, 2 GB, eigener systemd-Scope),
# Treiber tools/ui-check.mjs im Node-Container.
#
#   tools/ui-check.sh            # prüft dist/knp-player.html per file://
#   tools/ui-check.sh --dev      # prüft index.html über einen kleinen HTTP-Server
#   tools/ui-check.sh --firefox  # dieselben Prüfungen in Firefox (Container,
#                                # tools/firefox/container.sh), dist per file://
#
# Umgebung: KNP_KORPUS, KNP_UI_OUT (Standard /tmp/knp-ui-check), CHROME_PORT
# (9355), HTTP_PORT (8795, nur --dev), NODE_IMAGE; für --firefox außerdem
# FIREFOX_IMAGE, WEBDRIVER_PORT, KNP_FONTS (siehe tools/firefox/container.sh).
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
KORPUS="${KNP_KORPUS:-$HOME/.cache/knp-testkorpus}"
GAMES="$KORPUS/sp/SPGames_knp"
OUT="${KNP_UI_OUT:-/tmp/knp-ui-check}"
CHROME_PORT="${CHROME_PORT:-9355}"
HTTP_PORT="${HTTP_PORT:-8795}"
NODE_IMAGE="${NODE_IMAGE:-node:22-alpine}"
mkdir -p "$OUT"

# Testzip: zwei Spiele in Unterordnern (+ setup.exe-Attrappe, die ignoriert werden muss)
ZIP="$OUT/zwei-spiele.zip"
rm -f "$ZIP"
TMPD="$(mktemp -d)"
mkdir -p "$TMPD/Sammlung/South Pong" "$TMPD/Sammlung/Tic-Tac-Cartman"
cp "$GAMES/South Pong/pong.exe" "$TMPD/Sammlung/South Pong/"
cp "$GAMES/South Pong/pong.exe" "$TMPD/Sammlung/South Pong/setup.exe"
cp "$GAMES/Tic-Tac-Cartman/cartman.exe" "$TMPD/Sammlung/Tic-Tac-Cartman/"
(cd "$TMPD" && zip -qr "$ZIP" Sammlung)
# Selbstentpacker ohne Spiel: MZ-Stub + Zip mit nur einer Textdatei
SFX="$OUT/ohne-spiel.exe"
rm -f "$SFX"
printf 'nur Text\n' > "$TMPD/liesmich.txt"
(cd "$TMPD" && zip -q ohne.zip liesmich.txt)
{ printf 'MZ'; head -c 126 /dev/zero; cat "$TMPD/ohne.zip"; } > "$SFX"
zip -qA "$SFX" 2>/dev/null || true
rm -rf "$TMPD"

DEV=0
FIREFOX=0
for a in "$@"; do
  case "$a" in
    --dev) DEV=1 ;;
    --firefox) FIREFOX=1 ;;
    *) echo "unbekanntes Argument: $a" >&2; exit 2 ;;
  esac
done

if ((FIREFOX)); then
  # Firefox und Node im Container, gemeinsamer Netz-Namensraum ohne Außennetz;
  # Projekt unter /app, Korpus unter /k, Testdateien unter /out
  ((DEV)) && { echo "--dev gibt es mit --firefox nicht (index.html über HTTP prüft tools/browser-sweep.sh --firefox)" >&2; exit 2; }
  [[ -f "$PROJ/dist/knp-player.html" ]] || "$PROJ/tools/build.sh"
  source "$PROJ/tools/firefox/container.sh"
  trap firefox_stop EXIT INT TERM
  firefox_start -v "$PROJ":/app:ro -v "$KORPUS":/k:ro -v "$OUT":/out:ro
  "${DOCKER_CMD[@]}" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
    --cpus 2 --memory 1g --memory-swap 1g --network "container:$FF_NAME" \
    -v "$PROJ":/app:ro -v "$KORPUS":/k:ro -v "$OUT":/out -w /app "$NODE_IMAGE" \
    node tools/ui-check.mjs --firefox --webdriver-port "$WEBDRIVER_PORT" \
    --url file:///app/dist/knp-player.html --corpus /k/sp/SPGames_knp \
    --zip /out/zwei-spiele.zip --sfx-empty /out/ohne-spiel.exe --out /out
  exit
fi

if ((DEV)); then
  URL="http://127.0.0.1:$HTTP_PORT/index.html"
  python3 -m http.server "$HTTP_PORT" --bind 127.0.0.1 --directory "$PROJ" >/dev/null 2>&1 &
  HTTP_PID=$!
else
  [[ -f "$PROJ/dist/knp-player.html" ]] || "$PROJ/tools/build.sh"
  URL="file://$PROJ/dist/knp-player.html"
fi

PROFILE="$(mktemp -d "${TMPDIR:-/tmp}/knp-chrome.XXXXXX")"
UNIT="knp-ui-chrome-$$"
cleanup() {
  systemctl --user stop "$UNIT.scope" 2>/dev/null || true
  [[ -n "${CHROME_PID:-}" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "${HTTP_PID:-}" ]] && kill "$HTTP_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$PROFILE"
}
trap cleanup EXIT INT TERM

systemd-run --user --scope -q --unit="$UNIT" -p MemoryMax=2G -p MemorySwapMax=0 \
  google-chrome --headless=new --mute-audio --autoplay-policy=no-user-gesture-required \
  --remote-debugging-port="$CHROME_PORT" --user-data-dir="$PROFILE" \
  --no-first-run --no-default-browser-check --disable-extensions --disable-sync \
  --allow-file-access-from-files --window-size=1280,900 \
  about:blank >"$PROFILE/chrome.log" 2>&1 &
CHROME_PID=$!
for _ in $(seq 1 50); do
  (echo >"/dev/tcp/127.0.0.1/$CHROME_PORT") 2>/dev/null && break
  sleep 0.2
done

"${DOCKER_CMD[@]}" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
  --cpus 2 --memory 1g --memory-swap 1g --network host \
  -v "$PROJ":/app:ro -v "$OUT":/out -w /app "$NODE_IMAGE" \
  node tools/ui-check.mjs --chrome-port "$CHROME_PORT" --url "$URL" \
  --corpus "$GAMES" --zip "$ZIP" --sfx-empty "$SFX" --out /out
