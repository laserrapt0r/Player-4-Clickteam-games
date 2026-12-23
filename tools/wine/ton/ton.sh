#!/usr/bin/env bash
# Tonmessung am Original: startet ein Programm unter Wine im Container, ohne
# Tongerät (PulseAudio-Null-Senke im Container, auf dem Rechner ist nichts zu
# hören), schneidet die Tonausgabe mit und protokolliert die Aufrufe der
# Windows-Tonschnittstellen (winmm/MCI/DirectSound) mit Zeitstempel.
#
#   tools/wine/ton/ton.sh [--dauer 20] [--actions datei] [--client BxH | --offset X,Y]
#                         [--screen 1024x768] <spielordner> <exe relativ> <ausgabeordner>
#   tools/wine/ton/ton.sh --knp16 [...] <ordner mit .gam, KNPG.DLL, knps.dll> <stamm> <ausgabeordner>
#
# Ausgabe: info.txt (Fenster, Zeitleiste mit ist=, "fenster-uhr", "aufnahme-ab"),
# wine-ton.log (gefiltertes Ablaufprotokoll), ton.wav (Mitschnitt 22,05 kHz),
# ereignisse.tsv (tools/wine/ton/auswerten.py: Zeit ab Fenster, Schnittstelle,
# Ereignis, Einzelheiten) und einsaetze.tsv (hörbare Einsätze im Mitschnitt).
# Zeitleiste (--actions): siehe Kopf von im-container.sh.
#
# Einmalig: docker build --build-arg WINE_BASE=knp-wine -t knp-ton tools/wine/ton
#           docker build --build-arg WINE_BASE=knp-wine16 -t knp-ton16 tools/wine/ton
# Das 32-Bit-Präfix ist das von tools/wine/original.sh (KNP_WINE_PREFIX); der
# Tontreiber wird nur in der Kopie des Laufs eingeschaltet. Läufe ohne Netz,
# als Nutzer, 2 CPUs, 2 GB ohne Swap (KNP_TON_CPUS, KNP_TON_MEM; 1g genügt
# den Klik-&-Play-Läufen). KNP_TON_ROH=1 legt zusätzlich das
# ungefilterte Protokoll ab (groß). Immer nur ein Lauf gleichzeitig, sonst
# stimmen die Zeiten nicht. ton.wav wird nach der Auswertung gelöscht
# (KNP_TON_WAV=1 behält den Mitschnitt).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/../../docker.sh"

DAUER=20; ACTIONS_FILE=""; SCREEN=""; CLIENT=""; OFFSET=""; KNP16=""
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --dauer) DAUER="$2"; shift 2 ;;
    --actions) ACTIONS_FILE="$2"; shift 2 ;;
    --screen) SCREEN="$2"; shift 2 ;;
    --client) CLIENT="$2"; shift 2 ;;
    --offset) OFFSET="$2"; shift 2 ;;
    --knp16) KNP16=1; shift ;;
    *) echo "unbekannte Option $1" >&2; exit 2 ;;
  esac
done
GAME="${1:?Spielordner fehlt}"; EXE="${2:?EXE bzw. Stamm fehlt}"; OUT="${3:?Ausgabeordner fehlt}"
mkdir -p "$OUT"
ACTIONS=""
[[ -n "$ACTIONS_FILE" ]] && ACTIONS="$(cat "$ACTIONS_FILE")"
FONTS="${KNP_MSFONTS:-/usr/share/fonts/truetype/msttcorefonts}"
MOUNTS=(-v "$(realpath "$GAME")":/g:ro -v "$(realpath "$OUT")":/out -v "$HERE":/w:ro -v "$HERE/../knp16":/w16:ro)
[[ -d "$FONTS" ]] && MOUNTS+=(-v "$FONTS":/usr/share/fonts/truetype/msttcorefonts:ro)
ENVS=(-e ACTIONS="$ACTIONS" -e DAUER="$DAUER" -e CLIENT="$CLIENT" -e OFFSET="$OFFSET"
      -e WAIT="${KNP_WINE_WAIT:-40}" -e ROH="${KNP_TON_ROH:-}" -e KANAELE="${KNP_TON_KANAELE:-}")
if [[ -n "$KNP16" ]]; then
  IMAGE="${KNP_TON16_IMAGE:-knp-ton16}"
  ENVS+=(-e KNP16="$EXE" -e SCREEN="${SCREEN:-800x600}" -e RUNNER="${KNP16_RUNNER:-begone.exe}")
else
  IMAGE="${KNP_TON_IMAGE:-knp-ton}"
  PREFIX="${KNP_WINE_PREFIX:-$HOME/.cache/knp-wine-prefix}"
  [[ -d "$PREFIX/wp" ]] || { echo "Wine-Präfix fehlt: erst tools/wine/original.sh einmal laufen lassen" >&2; exit 2; }
  MOUNTS+=(-v "$PREFIX":/prefix:ro)
  ENVS+=(-e EXE="$EXE" -e SCREEN="${SCREEN:-1024x768}")
fi
"${DOCKER_CMD[@]}" run --rm --network none --cpus "${KNP_TON_CPUS:-2}" \
  --memory "${KNP_TON_MEM:-2g}" --memory-swap "${KNP_TON_MEM:-2g}" \
  --user "$(id -u):$(id -g)" "${MOUNTS[@]}" "${ENVS[@]}" "$IMAGE" bash /w/im-container.sh
"${DOCKER_CMD[@]}" run --rm --network none --cpus 1 --memory 512m --memory-swap 512m \
  --user "$(id -u):$(id -g)" -e BEHALTEN="${KNP_TON_WAV:-}" -v "$(realpath "$OUT")":/out -v "$HERE":/w:ro "$IMAGE" \
  python3 /w/auswerten.py /out
