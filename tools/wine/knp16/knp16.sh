#!/usr/bin/env bash
# Startet 16-Bit-Originale (Klik & Play, .gam mit KNPG.DLL/knps.dll) unter Wine
# im Container `knp-wine16` – Referenz für den Vergleich mit dem Player.
#
#   tools/wine/knp16/knp16.sh <modus> <ausgabeordner> [VAR=wert …]
#
#   start       GAMES="helico space" [SHOTS="3 8"]       Bilder <spiel>_<t>.png + titel.txt
#   zeitleiste  GAMES=… [N=20] [DT=1] [KEYS=…] [CROP=BxH+X+Y] [RS=40%]
#                                                        <spiel>/NN.png alle DT Sekunden
#   wechsel     GAMES=… [DUR=14] [CROP=400x300+200+150]  Zeitpunkte, an denen sich der
#                                                        Ausschnitt ändert (Standardausgabe)
#   eingabe     SPEC=datei [SHOTS="8 14"] [RS=50%]       je Zeile  spiel|sekunden|tasten
#
# Tasten (KEYS bzw. dritte SPEC-Spalte): "i:befehl+arg,i:befehl+arg" – xdotool-
# Befehle zum Zeitschritt i (Sekunde bzw. Bildnummer), "+" statt Leerzeichen,
# z. B. 3:keydown+space,4:keyup+space,5:mousemove+400+330+click+1.
# Spiele = Dateistämme im Spielordner (KNP16_DIR, Standard
# $KNP_KORPUS/relive/Relive; dort liegen auch KNPG.DLL und knps.dll). Eine
# .gam ohne eigene EXE läuft mit einer Kopie von KNP16_RUNNER (begone.exe).
# Spiele aus Installern/Selbstentpackern legt auspacken.mjs als lose Dateien
# in einen Ordner (dazu KNPG.DLL, knps.dll und begone.exe kopieren), mit
# name=pfad@N auch so, dass das Original direkt in Frame N startet:
#   node tools/wine/knp16/auspacken.mjs <ziel> peng=<korpus>/silkys/…/peng.exe tgodgy=<…>/tgodgy@2
#   KNP16_DIR=<ziel> tools/wine/knp16/knp16.sh zeitleiste <aus> GAMES=peng
# Zeiten zählen ab Erscheinen des Fensters; Bildschirm 800x600 (SCREEN).
# Der Mauszeiger steht nach dem Start unten im Spielfenster (ohne
# Fenstermanager gehen Tasten an das Fenster unter dem Zeiger). Auch
# `wechsel` nimmt KEYS (i = volle Sekunde).
#
# Tickgenaue Messung: mit WINEDEBUG=+timestamp,+bitblt schreibt Wine je Tick
# (20 ms) eine Zeile "x11drv_surface_flush … bounds (x1,y1)-(x2,y2)" nach
# log-<spiel>.txt – das umschließende Rechteck aller neu gezeichneten
# Objekte in Fensterkoordinaten. Bewegt sich nur ein Objekt, ist das seine
# Lage je Tick (so gemessen: Pfadpause und Knotenwechsel in prowler Frame 1):
#   knp16.sh start <aus> GAMES=prowler SHOTS=5 WINEDEBUG=+timestamp,+bitblt
# Bewegen sich mehrere Objekte, hilft eine Variante der .gam, in der die
# übrigen aus dem Feld geschoben oder Aktionen ausgeschaltet sind (variante.mjs).
#
# Einmalig: sudo -n docker build -t knp-wine16 tools/wine/knp16
# Läufe: ohne Netz, als Nutzer, 3 CPUs, 3 GB ohne Swap (KNP16_CPUS/KNP16_MEM), ohne Ton. knps.dll
# wird je Lauf im Container gepatcht (patch_knps.py), nichts davon bleibt liegen.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/../../docker.sh"
MODE="${1:?Modus fehlt (start|zeitleiste|wechsel|eingabe)}"; OUT="${2:?Ausgabeordner fehlt}"; shift 2
DIR="${KNP16_DIR:-${KNP_KORPUS:-$HOME/.cache/knp-testkorpus}/relive/Relive}"
mkdir -p "$OUT"
ENVS=(-e MODE="$MODE"); MOUNTS=()
for kv in "$@"; do
  case "$kv" in
    SPEC=*) MOUNTS+=(-v "$(realpath "${kv#SPEC=}")":/spec.txt:ro) ;;
    *=*) ENVS+=(-e "$kv") ;;
    *) echo "unbekanntes Argument $kv" >&2; exit 2 ;;
  esac
done
# Windows-Kernschriften des Hosts nur lesend einhängen (wie original.sh):
# ohne sie ersetzt Wine z. B. Arial Black und Impact, Umbrüche weichen ab
FONTS="${KNP_MSFONTS:-/usr/share/fonts/truetype/msttcorefonts}"
[[ -d "$FONTS" ]] && MOUNTS+=(-v "$FONTS":/usr/share/fonts/truetype/msttcorefonts:ro)

"${DOCKER_CMD[@]}" run --rm --network none --cpus "${KNP16_CPUS:-3}" \
  --memory "${KNP16_MEM:-3g}" --memory-swap "${KNP16_MEM:-3g}" \
  --user "$(id -u):$(id -g)" \
  -v "$(realpath "$DIR")":/g:ro -v "$(realpath "$OUT")":/out -v "$HERE":/w:ro "${MOUNTS[@]}" \
  "${ENVS[@]}" "${KNP_WINE16_IMAGE:-knp-wine16}" bash /w/im-container.sh
