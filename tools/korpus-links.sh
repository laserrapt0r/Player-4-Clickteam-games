#!/usr/bin/env bash
# Baut einen Sweep-Korpus aus Symlinks: ein Ordner pro Spiel über alle
# Teile des Testkorpus (Fusion sp/, TGF tgf/, Klik & Play knp/ relive/
# kgames/ silkys/). Lose Spieldateien (relive/: viele .gam mit
# ihren Bänken in einem Ordner, silkys/: Selbstentpacker) bekommen je einen
# Ordner mit Datei-Symlinks. Die Links zeigen auf den Korpuspfad im
# Container (/k), wie ihn tools/browser-sweep.sh einhängt.
#
#   tools/korpus-links.sh ZIEL
#   KNP_EXTRA_MOUNT=ZIEL:/c tools/browser-sweep.sh --corpus /c [--scenario /app/tools/scenarios]
#
# Umgebung: KNP_KORPUS (Korpus-Wurzel auf dem Host, Standard
# ~/.cache/knp-testkorpus).
set -euo pipefail
shopt -s nullglob

KORPUS="${KNP_KORPUS:-$HOME/.cache/knp-testkorpus}"
DEST="${1:?Zielordner fehlt}"
mkdir -p "$DEST"
n=0

# ganze Spieleordner: <präfix>-<name> (ohne Präfix: <name>) -> /k/<pfad>
link_dirs() {
  local prefix="$1" rel="$2" d
  [[ -d "$KORPUS/$rel" ]] || return 0
  for d in "$KORPUS/$rel"/*/; do
    d="${d%/}"
    ln -sfn "/k/$rel/$(basename "$d")" "$DEST/${prefix:+$prefix-}$(basename "$d")"
    n=$((n + 1))
  done
}

# lose Dateien: ein Ordner pro Dateistamm (Groß-/Kleinschreibung egal),
# nur Stämme mit einer Spieldatei (Muster)
link_stems() {
  local prefix="$1" rel="$2" pattern="$3" f stem s
  [[ -d "$KORPUS/$rel" ]] || return 0
  for f in "$KORPUS/$rel"/*; do
    [[ -f "$f" ]] || continue
    [[ "$(basename "$f")" =~ $pattern ]] || continue
    stem="$(basename "${f%.*}")"
    mkdir -p "$DEST/$prefix-$stem"
    for s in "$KORPUS/$rel"/*; do
      [[ -f "$s" ]] || continue
      local b; b="$(basename "$s")"
      [[ "${b%.*}" == "$stem" || "${b,,}" == "${stem,,}".* ]] || continue
      ln -sfn "/k/$rel/$b" "$DEST/$prefix-$stem/$b"
    done
    n=$((n + 1))
  done
}

link_dirs '' sp/SPGames_knp   # Fusion-Spiele unter ihrem Namen (Szenarien mit "dir")
link_dirs tgf tgf/tgfcnc
link_stems tgf tgf/tgfcnc '\.[eE][xX][eE]$'
link_dirs knp knp/knp
link_dirs kgames kgames
link_stems relive relive/Relive '\.[gG][aA][mM]$'
# school/ enthält nur den Installer der Entwicklungsumgebung (kein Spiel)
if [[ -d "$KORPUS/silkys/silkys" ]]; then
  for cat in "$KORPUS"/silkys/silkys/*/; do
    cat="$(basename "${cat%/}")"
    link_dirs "silkys-$cat" "silkys/silkys/$cat"
    link_stems "silkys-$cat" "silkys/silkys/$cat" '\.[eE][xX][eE]$'
  done
fi
echo "$n Spiele in $DEST"
