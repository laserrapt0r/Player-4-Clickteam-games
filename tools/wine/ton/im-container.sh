#!/bin/bash
# Läuft IM Container (knp-ton bzw. knp-ton16), gestartet von
# tools/wine/ton/ton.sh. Wie tools/wine/im-container.sh (Zeitleiste, info.txt),
# aber mit Ton: ein PulseAudio-Dienst mit einer Null-Senke (kein Tongerät,
# nichts zu hören, läuft in Echtzeit) nimmt Wines Tonausgabe an; die Senke
# wird nach /out/ton.wav mitgeschnitten, Wines Ablaufprotokoll der
# Tonschnittstellen (gefiltert) landet in /out/wine-ton.log.
#
# Zeitleiste (Sekunden ab Erscheinen des Fensters):
#   <t> key <keysym> | keydown <keysym> | keyup <keysym>
#   <t> click <x> <y> | move <x> <y>      Spielfeldkoordinaten (CLIENT/OFFSET)
#   <t> wclick <x> <y>                    Fensterkoordinaten
#   <t> shot <name>                       Fensterbild /out/<name>.png
#   <t> fokusweg | fokushin               Eingabefokus vom Spielfenster nehmen/zurückgeben
#   <t> ende                              Lauf beenden (sonst DAUER Sekunden)
#
# Umgebung: EXE (relativ zu /g) oder KNP16=<stamm> (Klik & Play, 16 Bit:
# Dateien <stamm>.* aus /g, KNPG.DLL, gepatchte knps.dll, ggf. RUNNER als
# Laufzeit), ACTIONS, DAUER, SCREEN, CLIENT/OFFSET, WAIT, KANAELE
# (WINEDEBUG-Kanäle), ROH=1 (ungefiltertes Protokoll nach /out/wine-roh.log).
set -u
export HOME=/tmp/h
mkdir -p "$HOME/run"
export XDG_RUNTIME_DIR="$HOME/run"
SCREEN=${SCREEN:-1024x768}
usec() { US=${EPOCHREALTIME/[.,]/}; }

# --- Ton: PulseAudio nur mit Null-Senke
pulseaudio -n --daemonize=no --exit-idle-time=-1 --disallow-exit --log-target=file:/tmp/h/pulse.log \
  --load="module-native-protocol-unix" \
  --load="module-null-sink sink_name=stumm rate=44100 channels=2 format=s16le" \
  --load="module-always-sink" >/dev/null 2>&1 &
for _ in $(seq 1 50); do pactl info >/dev/null 2>&1 && break; sleep 0.1; done
pactl set-default-sink stumm >/dev/null 2>&1 || { echo "PulseAudio startet nicht" > /out/info.txt; cat /tmp/h/pulse.log >> /out/info.txt; exit 4; }

Xvfb :99 -screen 0 "${SCREEN}x24" -nolisten tcp >/dev/null 2>&1 &
export DISPLAY=:99 WINEARCH=win32 WINEPREFIX="$HOME/wp" WINEDLLOVERRIDES="mscoree,mshtml=" FREETYPE_PROPERTIES=truetype:interpreter-version=35
for _ in $(seq 1 50); do xdotool getdisplaygeometry >/dev/null 2>&1 && break; sleep 0.1; done

# --- Präfix: Kopie mit eingeschaltetem Tontreiber (die Vorlagen sind stumm)
if [ -d /prefix/wp ]; then cp -r /prefix/wp "$HOME/wp"; else cp -a /opt/tpl/wp "$HOME/wp"; fi
WINEDEBUG=-all wine reg add 'HKCU\Software\Wine\Drivers' /v Audio /d pulse /f >/dev/null 2>&1
WINEDEBUG=-all wineserver -w

# --- Spiel bereitlegen
if [ -n "${KNP16:-}" ]; then
  datei() { ls /g | grep -ixF "$1" | head -1; }
  python3 /w16/patch_knps.py "/g/$(datei knps.dll)" "$HOME/knps.dll" >/dev/null || { echo "knps.dll nicht patchbar" > /out/info.txt; exit 2; }
  mkdir -p "$HOME/game"
  for f in /g/*; do s=$(basename "${f%.*}"); [ "${s,,}" = "${KNP16,,}" ] && cp "$f" "$HOME/game/"; done
  cp "/g/$(datei KNPG.DLL)" "$HOME/game/KNPG.DLL"; cp "$HOME/knps.dll" "$HOME/game/knps.dll"
  cd "$HOME/game" || exit 2
  EXE=$(ls | grep -ixF "$KNP16.exe" | head -1)
  [ -z "$EXE" ] && { cp "/g/$(datei "${RUNNER:-begone.exe}")" "$KNP16.exe"; EXE="$KNP16.exe"; }
else
  cp -rL /g "$HOME/game" 2>/dev/null
  chmod -R u+w "$HOME/game"
  cd "$HOME/game/$(dirname "$EXE")" || exit 2
fi

# --- Mitschnitt und Protokoll
parec -d stumm.monitor --file-format=wav --rate=22050 --channels=2 --format=s16le --latency-msec=20 /out/ton.wav 2>/dev/null &
PAREC=$!
usec; TREC=$US
export WINEDEBUG="${KANAELE:-+timestamp,+winmm,+mmsys,+mci,+mciwave,+mcimidi,+mciseq,+midi,+dsound,+wave}"
# Der DirectSound-Mischer und die Zeitgeber schreiben tausende Zeilen je
# Sekunde; behalten wird, was ein Programm an den Tonschnittstellen aufruft.
filter() {
  if [ -n "${ROH:-}" ]; then tee /out/wine-roh.log; else cat; fi \
  | grep --line-buffered -a -E 'trace:(winmm|mmsys|mci|mciwave|mcimidi|mciseq|midi|wave):|:dsound:(IDirectSoundBufferImpl_(Play|Stop|SetVolume|SetPan|SetFrequency|SetCurrentPosition|Release|SetFormat|Lock|Restore)|IDirectSoundImpl_|DirectSoundDevice_(CreateSoundBuffer|DuplicateSoundBuffer|SetCooperativeLevel)|IDirectSoundBufferImpl_Duplicate|secondarybuffer_(create|destroy)|DSOUND_ChangeListenerVolume|IDirectSound8?_)|err:|fixme:(winmm|mci|dsound|midi|mmsys)' \
  | grep --line-buffered -a -v -E 'MMSYSTEM_GetMMThread|TIME_|timeGetTime|WINMM_(Callback|Pump|Device)|mmioSeek|mmioRead|MMIO_|DRIVER_|MMSYSTDRV_|MMDRV_|:winmm:waveOut(GetPosition|Unprepare|Prepare)|:mmsys:waveOut(Write|Prepare|Unprepare)|WOD_PushData|WID_PullData|GetDevCaps|MIDI_mciReadMT|IDirectSoundBufferImpl_(GetStatus|GetCurrentPosition|Unlock)|IDirectSoundBufferImpl_Lock (Locked|->)' \
  > /out/wine-ton.log
}
wine explorer "/desktop=knp,$SCREEN" "$(basename "$EXE")" 2>&1 >/dev/null | filter &

tusec() {
  local s=${1%%.*} f=
  [[ $1 == *.* ]] && f=${1#*.}
  f=${f}000000
  TUS=$(( 10#${s:-0} * 1000000 + 10#${f:0:6} ))
}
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
if [ -z "$WIN" ]; then echo "kein Fenster" > /out/info.txt; wineserver -k; kill $PAREC 2>/dev/null; exit 3; fi
usec; T0=$US
xset r off 2>/dev/null
geom() {
  xwininfo -id "$1" 2>/dev/null | awk '/Absolute upper-left X/ {x=$NF} /Absolute upper-left Y/ {y=$NF} /Width:/ {w=$NF} /Height:/ {h=$NF} END {print x, y, w, h}'
}
{
  echo "exe: $EXE"
  echo "bildschirm: $SCREEN"
  echo "fenster-zuerst: $(xdotool getwindowname "$WIN") | $(geom "$WIN")"
  # Uhr wie Wines +timestamp (CLOCK_MONOTONIC_RAW) beim Erscheinen des Fensters
  U=$(python3 -c 'import sys, time; print("%.3f" % (time.clock_gettime(time.CLOCK_MONOTONIC_RAW) - (time.time() - int(sys.argv[1]) / 1e6)))' "$T0" 2>/dev/null)
  [ -n "$U" ] && echo "fenster-uhr: $U"
  # Beginn des Mitschnitts relativ zum Fenster (negativ = davor)
  awk -v a="$TREC" -v b="$T0" 'BEGIN { printf "aufnahme-ab: %.3f\n", (a - b) / 1e6 }'
} > /out/info.txt
ist() { usec; IUS=$((US - T0)); printf -v I '%d.%03d' $((IUS / 1000000)) $((IUS % 1000000 / 1000)); }
xdotool windowfocus "$WIN" 2>/dev/null

BUCH=-10000000; TITLE=; wx=0; wy=0; ww=0; wh=0
buch() {
  usec; (( US - T0 - BUCH >= 500000 )) || return 0
  local W
  W=$(mainwin); [ -n "$W" ] && WIN=$W
  read -r wx wy ww wh <<< "$(geom "$WIN")"
  TITLE=$(xdotool getwindowname "$WIN" 2>/dev/null)
  ox=0; oy=0
  if [ -n "${OFFSET:-}" ]; then ox=${OFFSET%,*}; oy=${OFFSET#*,}
  elif [ -n "${CLIENT:-}" ]; then
    cw=${CLIENT%x*}; ch=${CLIENT#*x}; ox=$(( (ww - cw) / 2 ))
    if [ "${ww}x${wh}" = "$SCREEN" ]; then oy=$(( (wh - ch) / 2 )); else oy=$(( wh - ch - ox )); fi
  fi
  usec; BUCH=$((US - T0))
}
buch
# Tasten gehen (ohne Fenstermanager) an das Fenster unter dem Mauszeiger:
# den Zeiger unten ins Spielfenster stellen
my=$((wy + wh - 12)); [ "$my" -gt $(( ${SCREEN#*x} - 8 )) ] && my=$(( ${SCREEN#*x} - 40 ))
xdotool mousemove $((wx + ww / 2)) "$my" 2>/dev/null

ACTIONS="${ACTIONS:-}"$'\n'"${DAUER:-20} ende"
echo "$ACTIONS" | grep -v '^ *#' | grep . | sort -n -s | while read -r t cmd a b; do
  tusec "$t"; usec; d=$((T0 + TUS - US))
  if (( d > 0 )); then printf -v d '%d.%06d' $((d / 1000000)) $((d % 1000000)); sleep "$d"; fi
  case "$cmd" in click|wclick|move) buch ;; esac
  ist
  case "$cmd" in
    shot) xwd -root -silent -out "/tmp/h/$a.xwd"; buch; echo "$a $wx $wy $ww $wh" >> /tmp/h/shots.txt; TITEL=" | $TITLE" ;;
    key) xdotool key "$a" ;;
    keydown) xdotool keydown "$a" ;;
    keyup) xdotool keyup "$a" ;;
    click) xdotool mousemove $((wx + ox + a)) $((wy + oy + b)); sleep 0.05; xdotool mousedown 1; sleep 0.08; xdotool mouseup 1 ;;
    wclick) xdotool mousemove $((wx + a)) $((wy + b)); sleep 0.05; xdotool mousedown 1; sleep 0.08; xdotool mouseup 1 ;;
    move) xdotool mousemove $((wx + ox + a)) $((wy + oy + b)) ;;
    # Fokus weg: ein eigenes Fenster (xmessage) nach vorn holen; hin: schließen
    fokusweg) (xmessage -geometry 200x80+0+0 fokus >/dev/null 2>&1 &); sleep 0.3
              xdotool search --name '^xmessage$' 2>/dev/null | head -1 | xargs -r xdotool windowfocus 2>/dev/null ;;
    fokushin) pkill xmessage 2>/dev/null; sleep 0.1; xdotool windowfocus "$WIN" 2>/dev/null ;;
    ende) echo "ende t=$t ist=$I" >> /out/info.txt; break ;;
  esac
  echo "aktion $cmd ${a:-}${b:+ $b} t=$t ist=$I${TITEL:-}" >> /out/info.txt; TITEL=
done
wineserver -k 2>/dev/null
sleep 0.3
kill -INT $PAREC 2>/dev/null; wait $PAREC 2>/dev/null
if [ -f /tmp/h/shots.txt ]; then
  while read -r name x y w h; do
    [ "$x" -lt 0 ] && { w=$((w + x)); x=0; }
    [ "$y" -lt 0 ] && { h=$((h + y)); y=0; }
    convert "xwd:/tmp/h/$name.xwd" -crop "${w}x${h}+${x}+${y}" +repage -strip "/out/$name.png" 2>/dev/null
  done < /tmp/h/shots.txt
fi
exit 0
