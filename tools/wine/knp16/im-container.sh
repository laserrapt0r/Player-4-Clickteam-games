#!/bin/bash
# Läuft IM Container (knp-wine16), gestartet von tools/wine/knp16/knp16.sh
# (Modi und Variablen siehe dort). /g = Spielordner (nur lesen), /out = Ausgabe.
set -u
export HOME=/tmp/h
mkdir -p $HOME
SCREEN=${SCREEN:-800x600}
Xvfb :99 -screen 0 "${SCREEN}x24" -nolisten tcp >/dev/null 2>&1 &
sleep 1
export DISPLAY=:99 WINEDEBUG=${WINEDEBUG:--all} WINEPREFIX=$HOME/wp WINEARCH=win32 WINEDLLOVERRIDES="mscoree,mshtml=" FREETYPE_PROPERTIES=truetype:interpreter-version=35
cp -a /opt/tpl/wp $HOME/wp
datei() { ls /g | grep -ixF "$1" | head -1; }   # Dateiname ohne Rücksicht auf Groß/Klein
python3 /w/patch_knps.py "/g/$(datei knps.dll)" $HOME/knps.dll >/dev/null || { echo "knps.dll nicht patchbar" >&2; exit 2; }
now() { echo "$EPOCHREALTIME" | tr , .; }
# bis zum Zeitpunkt T0 + $1 schlafen
bis() { sleep "$(awk -v a="$T0" -v b="$1" -v c="$(now)" 'BEGIN { d = a + b - c; printf "%.3f", (d > 0 ? d : 0) }')"; }
# Tasten/Klicks zum Zeitschritt $1 aus der Liste $2 ("i:befehl+arg,…")
tasten() {
  local kv c
  for kv in ${2//,/ }; do
    c=${kv#*:}
    [ "${kv%%:*}" = "$1" ] && xdotool ${c//+/ } 2>>/out/xdotool.log
  done
}
# Spiel $1 in einen frischen Ordner legen und starten (höchstens $2 Sekunden);
# setzt EXE und T0 (= Fenster da), TICKS = Wartezeit in 1/10 s
starte() {
  local G=$1 f s
  rm -rf $HOME/game; mkdir -p $HOME/game
  for f in /g/*; do s=$(basename "${f%.*}"); [ "${s,,}" = "${G,,}" ] && cp "$f" $HOME/game/; done
  cp "/g/$(datei KNPG.DLL)" $HOME/game/KNPG.DLL; cp $HOME/knps.dll $HOME/game/knps.dll
  cd $HOME/game
  EXE=$(ls | grep -ixF "$G.exe" | head -1); FREMD=
  [ -z "$EXE" ] && { cp "/g/$(datei "${KNP16_RUNNER:-begone.exe}")" "$G.exe"; EXE="$G.exe"; FREMD=1; }
  (timeout "$2" wine explorer "/desktop=k,$SCREEN" "$EXE" >"/out/log-$G.txt" 2>&1 &)
  TICKS=0
  while [ $TICKS -lt 250 ]; do xwininfo -root -tree 2>/dev/null | grep -qiF "\"$EXE\"" && break; sleep 0.1; TICKS=$((TICKS+1)); done
  T0=$(now)
  xset r off 2>/dev/null
  # Ohne Fenstermanager gehen Tasten an das Fenster unter dem Mauszeiger:
  # den Zeiger unten in das Spielfenster stellen (K&PTRIS ist nur 116 px
  # breit; lag der Zeiger daneben, kam die Leertaste nicht an)
  local g
  g=$(titel | head -1 | grep -oE '[0-9]+x[0-9]+\+-?[0-9]+\+-?[0-9]+' | head -1)
  if [ -n "$g" ]; then
    IFS='x+' read -r WW WH WX WY <<< "${g//+-/+-}"
    local mx=$((WX + WW / 2)) my=$((WY + WH - 12))
    [ "$my" -gt $(( ${SCREEN#*x} - 8 )) ] && my=$(( ${SCREEN#*x} - 40 ))
    xdotool mousemove "$mx" "$my" 2>/dev/null
  fi
}
beende() { wineserver -k; sleep 1.5; [ -s "/out/log-$1.txt" ] || rm -f "/out/log-$1.txt"; }
titel() { xwininfo -root -tree | grep -iF "\"$EXE\"" | grep -v IME | head -2; }
bild() { import -window root ${CROP:+-crop $CROP +repage} ${RS:+-resize $RS} "$1" 2>/dev/null; }

case "$MODE" in
  start)
    : > /out/titel.txt
    for G in $GAMES; do
      last=0; for t in ${SHOTS:-3 8}; do last=$t; done
      starte "$G" $((last + 30))
      echo "$G: Fenster nach $TICKS/10 s${FREMD:+ (fremde Laufzeit)}" >> /out/titel.txt
      for t in ${SHOTS:-3 8}; do
        bis "$t"; titel | sed "s/^/$G t$t: /" >> /out/titel.txt; bild "/out/${G}_$t.png"
      done
      beende "$G"
    done ;;
  zeitleiste)
    RS=${RS:-40%}
    for G in $GAMES; do
      mkdir -p "/out/$G"
      starte "$G" $(awk -v n="${N:-20}" -v dt="${DT:-1}" 'BEGIN { printf "%d", n * dt + 30 }')
      for i in $(seq 1 "${N:-20}"); do
        bis "$(awk -v i="$i" -v dt="${DT:-1}" 'BEGIN { print i * dt }')"
        tasten "$i" "${KEYS:-}"
        bild "/out/$G/$(printf %02d "$i").png"
      done
      beende "$G"
    done ;;
  wechsel)
    for G in $GAMES; do
      starte "$G" $(( ${DUR:-14} + 20 ))
      last=; n=0; out="$G:"
      while :; do
        el=$(awk -v a="$(now)" -v b="$T0" 'BEGIN { printf "%.2f", a - b }')
        [ "$(awk -v e="$el" -v d="${DUR:-14}" 'BEGIN { print (e > d) ? 1 : 0 }')" = 1 ] && break
        tasten "${el%.*}" "${KEYS:-}"; KEYS=$(echo "${KEYS:-}" | tr ',' '\n' | grep -v "^${el%.*}:" | paste -sd, -)
        h=$(import -window root -crop "${CROP:-400x300+200+150}" -depth 8 rgb:- 2>/dev/null | md5sum | cut -c1-6)
        n=$((n+1)); [ "$h" != "$last" ] && out="$out $el"; last=$h
      done
      echo "$out (Proben=$n)"
      beende "$G"
    done ;;
  eingabe)
    RS=${RS:-50%}
    while IFS='|' read -r G N K; do
      [ -z "$G" ] && continue
      mkdir -p "/out/$G"
      starte "$G" $((N + 30))
      for i in $(seq 1 "$N"); do
        bis "$i"; tasten "$i" "$K"
        case " ${SHOTS:-8 14} " in *" $i "*) bild "/out/$G/$(printf %02d "$i").png" ;; esac
      done
      beende "$G"
    done < /spec.txt ;;
  *) echo "unbekannter Modus $MODE" >&2; exit 2 ;;
esac
