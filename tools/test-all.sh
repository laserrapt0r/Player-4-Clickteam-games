#!/usr/bin/env bash
# Führt alle test/*.test.mjs (oder eine Auswahl per Teilstring) nacheinander
# in einem Node-Container aus; eine Ergebniszeile pro Test plus Gesamtstatus.
# Exitcode 0 nur, wenn alle Tests bestehen.
#
#   tools/test-all.sh                 # alle Tests
#   tools/test-all.sh movements audio # Auswahl
#
# Umgebung: KNP_KORPUS (Korpus-Wurzel auf dem Host, wie browser-sweep.sh;
# Standard ~/.cache/knp-testkorpus, im Container /k), KNP_TEST_OUT
# (Logs, Standard /tmp/knp-tests), KNP_TEST_TIMEOUT (Sekunden pro Test,
# Standard 900), NODE_IMAGE.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/docker.sh"

PROJ="$(cd "$(dirname "$0")/.." && pwd)"
KORPUS="${KNP_KORPUS:-$HOME/.cache/knp-testkorpus}"
OUT="${KNP_TEST_OUT:-/tmp/knp-tests}"
TIMEOUT="${KNP_TEST_TIMEOUT:-900}"
NODE_IMAGE="${NODE_IMAGE:-node:22-alpine}"
mkdir -p "$OUT"

tests=()
for f in "$PROJ"/test/*.test.mjs; do
  name="$(basename "$f")"
  if (($#)); then
    keep=0
    for pat in "$@"; do [[ "$name" == *"$pat"* ]] && keep=1; done
    ((keep)) || continue
  fi
  tests+=("$name")
done
((${#tests[@]})) || { echo "keine Tests ausgewählt" >&2; exit 2; }

# ein Container für alle Tests; jede Zeile: STATUS name sekunden exitcode
"${DOCKER_CMD[@]}" run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp \
  --cpus 3 --memory 3g --memory-swap 3g --network none \
  -v "$PROJ":/app:ro -v "$KORPUS":/k:ro -v "$OUT":/out -w /app \
  "$NODE_IMAGE" sh -c '
    timeout="$1"; shift
    for t in "$@"; do
      start=$(date +%s)
      if timeout "$timeout" node "test/$t" > "/out/$t.log" 2>&1; then rc=0; else rc=$?; fi
      end=$(date +%s)
      if [ "$rc" = 0 ]; then s=PASS; else s=FAIL; fi
      echo "$s $t $((end - start)) $rc"
    done' sh "$TIMEOUT" "${tests[@]}" > "$OUT/results.txt" || true

failed=0
passed=0
while read -r status name secs rc; do
  if [[ "$status" == PASS ]]; then
    passed=$((passed + 1))
    printf 'PASS  %-24s %4ss\n' "$name" "$secs"
  else
    failed=$((failed + 1))
    [[ "$rc" == 143 || "$rc" == 124 ]] && rc="$rc, Zeitlimit"
    printf 'FAIL  %-24s %4ss  (Exit %s, Log %s)\n' "$name" "$secs" "$rc" "$OUT/$name.log"
    tail -n 5 "$OUT/$name.log" | sed 's/^/      | /'
  fi
done < "$OUT/results.txt"

ran=$((passed + failed))
if ((ran != ${#tests[@]})); then
  echo "FEHLER: nur $ran von ${#tests[@]} Tests gelaufen (Container abgebrochen?)"
  exit 1
fi
if ((failed)); then
  echo "GESAMT: FEHLGESCHLAGEN ($failed von $ran Tests)"
  exit 1
fi
echo "GESAMT: OK ($passed Tests)"
