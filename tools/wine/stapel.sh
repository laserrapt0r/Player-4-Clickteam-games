#!/usr/bin/env bash
# Originale im Stapel aufnehmen (höchstens zwei Wine-Container gleichzeitig).
#
#   tools/wine/stapel.sh [original.sh-Optionen …] <jobs.tsv> <ausgabeordner>
#
# jobs.tsv: je Zeile  <slug> TAB <ordnername im Sweep-Korpus> TAB <spielordner> TAB <exe relativ>
# Ausgabe: <ausgabe>/<slug>/t01.png … (siehe original.sh). Vorhandene
# Ergebnisse (info.txt) werden übersprungen.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPTS=()
while [[ "${1:-}" == --* ]]; do OPTS+=("$1" "$2"); shift 2; done
JOBS="${1:?jobs.tsv fehlt}"; OUT="${2:?Ausgabeordner fehlt}"
mkdir -p "$OUT"
one() {
  local slug="$1" folder="$3" exe="$4"
  [[ -f "$OUT/$slug/info.txt" ]] && return 0
  "$HERE/original.sh" "${OPTS[@]}" "$folder" "$exe" "$OUT/$slug" >"$OUT/$slug.log" 2>&1 || true
  echo "$slug: $(ls "$OUT/$slug" 2>/dev/null | tr '\n' ' ')"
}
while IFS=$'\t' read -r slug dir folder exe; do
  [[ -n "$slug" ]] || continue
  while (( $(jobs -rp | wc -l) >= ${KNP_WINE_JOBS:-2} )); do wait -n || true; done
  one "$slug" "$dir" "$folder" "$exe" &
done < "$JOBS"
wait
