#!/bin/bash
# Läuft IM Container (knp-wine), gestartet von tools/wine/original.sh.
# Startet das Original unter Wine in einem Xvfb (virtueller Wine-Desktop in
# Bildschirmgröße: Wine zeichnet Titelzeile, Rahmen und Menüleiste selbst;
# ohne ihn liegen Spielfelder von Vollbild-Spielen versetzt im Fenster),
# wartet auf das Spielfenster und arbeitet dann eine Zeitleiste ab (Sekunden
# ab Erscheinen des Fensters):
#
#   <t> shot <name>          Fenster (mit Titelzeile, Rahmen, Menüleiste) -> /out/<name>.png
#   <t> key <keysym>         Taste kurz drücken (xdotool-Name: Return, space, Left, F2 …)
#   <t> keydown <keysym>     Taste halten … <t> keyup <keysym>
#   <t> click <x> <y>        Linksklick, Koordinaten im Spielfeld (siehe CLIENT/OFFSET)
#   <t> wclick <x> <y>       Linksklick, Koordinaten im Fenster (z. B. Menüleiste)
#   <t> move <x> <y>         Maus bewegen (Spielfeld)
#
# info.txt nennt je Aufnahme/Aktion den Sollzeitpunkt (t=) und die echte Zeit
# seit Erscheinen des Fensters unmittelbar vor der Ausführung (ist=). Bei
# dichten Zeitleisten kann die Ausführung hinterherhinken (eine Aufnahme
# dauert einige 10 ms, die Fensterabfrage ~0,1 s): Geschwindigkeiten immer
# mit ist= rechnen, nie mit t=. Lage und Titel des Fensters werden höchstens
# alle 0,5 s neu bestimmt.
#
# Umgebung: EXE (Programm relativ zu /g), ACTIONS (Zeitleiste als Text),
# SCREEN (z. B. 1024x768), WAIT (höchstens so lange aufs Fenster warten,
# Standard 40 s), WINEDEBUG (Standard -all; z. B. +timestamp,+bitblt schreibt
# Wines Ablaufprotokoll nach /out/wine-debug.log; die Zeile "fenster-uhr" in
# info.txt ordnet dessen Zeitstempel der Zeitleiste zu). Lage des Spielfelds
# im Fenster für click/move: OFFSET="x,y" oder CLIENT="BxH" (Spielfeldgröße;
# Fenster mit Rahmen: unten bündig mit gleichem Rand links/rechts/unten;
# bildschirmfüllendes Fenster: zentriert).
set -u
export HOME=/tmp/h
mkdir -p "$HOME"
cp -r /prefix/wp "$HOME/wp"
cp -rL /g "$HOME/game" 2>/dev/null
chmod -R u+w "$HOME/game"
Xvfb :99 -screen 0 "${SCREEN:-1024x768}x24" -nolisten tcp >/dev/null 2>&1 &
export DISPLAY=:99 WINEDEBUG="${WINEDEBUG:--all}" WINEARCH=win32 WINEPREFIX="$HOME/wp" WINEDLLOVERRIDES="mscoree,mshtml=" FREETYPE_PROPERTIES=truetype:interpreter-version=35
for _ in $(seq 1 50); do xdotool getdisplaygeometry >/dev/null 2>&1 && break; sleep 0.1; done

cd "$HOME/game/$(dirname "$EXE")" || exit 2
DEBUGLOG=/dev/null
[ "$WINEDEBUG" = "-all" ] || DEBUGLOG=/out/wine-debug.log
wine explorer "/desktop=knp,${SCREEN:-1024x768}" "$(basename "$EXE")" >/dev/null 2>"$DEBUGLOG" &

# Zeitrechnung ohne Unterprozesse (jeder kostet unter Last einige 10 ms):
# Mikrosekunden als Ganzzahl aus EPOCHREALTIME
usec() { US=${EPOCHREALTIME/[.,]/}; }
# Sekundenangabe der Zeitleiste ("5", "5.3", ".25") -> Mikrosekunden in TUS
tusec() {
  local s=${1%%.*} f=
  [[ $1 == *.* ]] && f=${1#*.}
  f=${f}000000
  TUS=$(( 10#${s:-0} * 1000000 + 10#${f:0:6} ))
}
# Hauptfenster: das größte sichtbare, benannte Fenster
mainwin() {
  local best= area=0 w g a
  for w in $(xdotool search --onlyvisible --name '.' 2>/dev/null); do
    case "$(xdotool getwindowname "$w" 2>/dev/null)" in *"Wine desktop") continue ;; esac
    g=$(xdotool getwindowgeometry "$w" 2>/dev/null | sed -n 's/.*Geometry: \([0-9]*\)x\([0-9]*\).*/\1 \2/p')
    [ -n "$g" ] || continue
    a=$(( ${g% *} * ${g#* } ))
    [ "$a" -gt "$area" ] && [ "$a" -gt 400 ] && { area=$a; best=$w; }
  done
  echo "$best"
}
WIN=
for _ in $(seq 1 $(( ${WAIT:-40} * 5 ))); do
  WIN=$(mainwin)
  [ -n "$WIN" ] && break
  sleep 0.2
done
if [ -z "$WIN" ]; then echo "kein Fenster" > /out/info.txt; wineserver -k; exit 3; fi
usec; T0=$US
geom() { # absolute Lage und Größe (xdotool rechnet bei Kindfenstern des Wine-Desktops falsch)
  xwininfo -id "$1" 2>/dev/null | awk '/Absolute upper-left X/ {x=$NF} /Absolute upper-left Y/ {y=$NF} /Width:/ {w=$NF} /Height:/ {h=$NF} END {print x, y, w, h}'
}
{
  echo "exe: $EXE"
  echo "bildschirm: ${SCREEN:-1024x768}"
  echo "fenster-zuerst: $(xdotool getwindowname "$WIN") | $(geom "$WIN")"
  # Uhr wie Wines +timestamp (CLOCK_MONOTONIC_RAW) beim Erscheinen des Fensters, falls python3 da ist
  U=$(python3 -c 'import sys, time; print("%.3f" % (time.clock_gettime(time.CLOCK_MONOTONIC_RAW) - (time.time() - int(sys.argv[1]) / 1e6)))' "$T0" 2>/dev/null)
  [ -n "$U" ] && echo "fenster-uhr: $U"
} > /out/info.txt
# echte Zeit seit Erscheinen des Fensters -> I (Sekunden), IUS (Mikrosekunden)
ist() { usec; IUS=$((US - T0)); printf -v I '%d.%03d' $((IUS / 1000000)) $((IUS % 1000000 / 1000)); }
xdotool windowfocus "$WIN" 2>/dev/null

# Fenster, Lage und Nebenfenster bestimmen. Das kostet ~0,1 s (mehrere
# xdotool-Aufrufe) und läuft deshalb höchstens alle 0,5 s und – bei Aufnahmen
# und Tasten – erst NACH der Aktion; das Hauptfenster kann wechseln
# (Vorspann-Dialog -> Spielfenster).
BUCH=-10000000; TITLE=; OTHERS=; wx=0; wy=0; ww=0; wh=0
buch() {
  usec; (( US - T0 - BUCH >= 500000 )) || return 0
  local W w
  W=$(mainwin); [ -n "$W" ] && WIN=$W
  read -r wx wy ww wh <<< "$(geom "$WIN")"
  TITLE=$(xdotool getwindowname "$WIN" 2>/dev/null)
  OTHERS=$(for w in $(xdotool search --onlyvisible --name '.' 2>/dev/null); do
    case "$(xdotool getwindowname "$w")" in *"Wine desktop") continue ;; esac
    [ "$w" = "$WIN" ] || echo "  weiteres Fenster: $(xdotool getwindowname "$w") | $(geom "$w")"
  done)
  ox=0; oy=0
  if [ -n "${OFFSET:-}" ]; then ox=${OFFSET%,*}; oy=${OFFSET#*,}
  elif [ -n "${CLIENT:-}" ]; then
    cw=${CLIENT%x*}; ch=${CLIENT#*x}; ox=$(( (ww - cw) / 2 ))
    if [ "${ww}x${wh}" = "${SCREEN:-1024x768}" ]; then oy=$(( (wh - ch) / 2 )); else oy=$(( wh - ch - ox )); fi
  fi
  usec; BUCH=$((US - T0))
}
buch
echo "$ACTIONS" | grep -v '^ *#' | grep . | sort -n | while read -r t cmd a b; do
  tusec "$t"; usec; d=$((T0 + TUS - US))
  if (( d > 0 )); then printf -v d '%d.%06d' $((d / 1000000)) $((d % 1000000)); sleep "$d"; fi
  case "$cmd" in click|wclick|move) buch ;; esac
  ist
  case "$cmd" in
    shot)
      xwd -root -silent -out "/tmp/h/$a.xwd"
      buch
      echo "$a $wx $wy $ww $wh" >> /tmp/h/shots.txt
      {
        echo "shot $a t=$t ist=$I: $TITLE | $wx $wy $ww $wh"
        [ -n "$OTHERS" ] && echo "$OTHERS"
      } >> /out/info.txt ;;
    key) xdotool key "$a" ;;
    keydown) xdotool keydown "$a" ;;
    keyup) xdotool keyup "$a" ;;
    click) xdotool mousemove $((wx + ox + a)) $((wy + oy + b)); sleep 0.05; xdotool mousedown 1; sleep 0.08; xdotool mouseup 1 ;;
    wclick) xdotool mousemove $((wx + a)) $((wy + b)); sleep 0.05; xdotool mousedown 1; sleep 0.08; xdotool mouseup 1 ;;
    move) xdotool mousemove $((wx + ox + a)) $((wy + oy + b)) ;;
  esac
  [ "$cmd" = shot ] || echo "aktion $cmd $a${b:+ $b} t=$t ist=$I" >> /out/info.txt
done
wineserver -k 2>/dev/null
# Bildschirmabzüge auf das Fenster zuschneiden (auf den Bildschirm begrenzt)
if [ -f /tmp/h/shots.txt ]; then
  while read -r name x y w h; do
    [ "$x" -lt 0 ] && { w=$((w + x)); x=0; }
    [ "$y" -lt 0 ] && { h=$((h + y)); y=0; }
    convert "xwd:/tmp/h/$name.xwd" -crop "${w}x${h}+${x}+${y}" +repage -strip "/out/$name.png" 2>/dev/null
  done < /tmp/h/shots.txt
fi
exit 0
