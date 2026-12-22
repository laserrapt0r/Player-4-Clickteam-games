#!/usr/bin/env bash
# Startet ein Original (32-Bit-Windows-Programm) unter Wine im Container
# `knp-wine` und sichert den Fensterinhalt zu festen Zeiten als PNG – als
# Referenz für den Vergleich mit dem Player (tools/wine/vergleich.py).
#
#   tools/wine/original.sh [--shots "1 8"] [--actions datei] [--screen 1024x768]
#                          [--client BxH | --offset X,Y] <spielordner> <exe relativ> <ausgabeordner>
#
# Ausgabe: <ausgabe>/t01.png, t08.png (ganzes Fenster mit Titelzeile, Rahmen und Menüleiste; die
# Zahl ist die Zeit in Sekunden ab Erscheinen des Fensters), info.txt
# (Fenstertitel, Lage/Größe, weitere sichtbare Fenster je Aufnahme).
# --actions: Zeitleiste mit Tasten/Klicks, Format siehe im-container.sh;
# --client/--offset: Lage des Spielfelds im Fenster für Klicks.
# KNP_WINEDEBUG=+timestamp,+bitblt: Wines Ablaufprotokoll nach
# <ausgabe>/wine-debug.log (z. B. Bildaufbau je Sekunde = Tickrate zählen).
#
# Einmalig: Image bauen (sudo -n docker build -t knp-wine tools/wine); das
# Wine-Präfix legt dieses Skript beim ersten Aufruf unter KNP_WINE_PREFIX an
# (Standard ~/.cache/knp-wine-prefix, ~450 MB) und kopiert es je Lauf.
# Laufzeit: ohne Netz, als Nutzer, 3 CPUs, 3 GB ohne Swap (KNP_WINE_CPUS,
# KNP_WINE_MEM, z. B. 2 und 2g), ohne Ton
# (Audiotreiber im Präfix abgeschaltet). Die Windows-Kernschriften des Hosts
# (KNP_MSFONTS, Standard /usr/share/fonts/truetype/msttcorefonts) werden nur
# lesend eingehängt, damit Arial/Times/Comic Sans/Impact wie unter Windows
# gesetzt werden.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/../docker.sh"

SHOTS="1 8"; ACTIONS_FILE=""; SCREEN="1024x768"; CLIENT=""; OFFSET=""
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --shots) SHOTS="$2"; shift 2 ;;
    --actions) ACTIONS_FILE="$2"; shift 2 ;;
    --screen) SCREEN="$2"; shift 2 ;;
    --client) CLIENT="$2"; shift 2 ;;
    --offset) OFFSET="$2"; shift 2 ;;
    *) echo "unbekannte Option $1" >&2; exit 2 ;;
  esac
done
GAME="${1:?Spielordner fehlt}"; EXE="${2:?EXE fehlt}"; OUT="${3:?Ausgabeordner fehlt}"
PREFIX="${KNP_WINE_PREFIX:-$HOME/.cache/knp-wine-prefix}"
FONTS="${KNP_MSFONTS:-/usr/share/fonts/truetype/msttcorefonts}"
IMAGE="${KNP_WINE_IMAGE:-knp-wine}"
mkdir -p "$OUT" "$PREFIX"

CPUS="${KNP_WINE_CPUS:-3}"; MEM="${KNP_WINE_MEM:-3g}"
LIMITS=(--rm --network none --cpus "$CPUS" --memory "$MEM" --memory-swap "$MEM" --user "$(id -u):$(id -g)")
FONTMOUNT=()
[[ -d "$FONTS" ]] && FONTMOUNT=(-v "$FONTS":/usr/share/fonts/truetype/msttcorefonts:ro)

if [[ ! -d "$PREFIX/wp" ]]; then
  "${DOCKER_CMD[@]}" run "${LIMITS[@]}" "${FONTMOUNT[@]}" -v "$PREFIX":/prefix "$IMAGE" sh -c '
    export HOME=/tmp/h; mkdir -p $HOME
    Xvfb :99 -screen 0 1024x768x24 >/dev/null 2>&1 & sleep 1
    export DISPLAY=:99 WINEDEBUG=-all WINEARCH=win32 WINEPREFIX=/prefix/wp WINEDLLOVERRIDES="mscoree,mshtml=" FREETYPE_PROPERTIES=truetype:interpreter-version=35
    wineboot -i >/dev/null 2>&1
    wine reg add "HKCU\\Software\\Wine\\Drivers" /v Audio /d "" /f >/dev/null
    wineserver -w'
fi

ACTIONS=""
for s in $SHOTS; do ACTIONS+="$s shot t$(printf '%02d' "$s")"$'\n'; done
[[ -n "$ACTIONS_FILE" ]] && ACTIONS+="$(cat "$ACTIONS_FILE")"$'\n'

"${DOCKER_CMD[@]}" run "${LIMITS[@]}" "${FONTMOUNT[@]}" \
  -v "$PREFIX":/prefix:ro -v "$(realpath "$GAME")":/g:ro -v "$(realpath "$OUT")":/out \
  -v "$HERE/im-container.sh":/im-container.sh:ro \
  -e EXE="$EXE" -e ACTIONS="$ACTIONS" -e SCREEN="$SCREEN" -e CLIENT="$CLIENT" -e OFFSET="$OFFSET" -e WAIT="${KNP_WINE_WAIT:-40}" -e WINEDEBUG="${KNP_WINEDEBUG:--all}" \
  "$IMAGE" bash /im-container.sh
