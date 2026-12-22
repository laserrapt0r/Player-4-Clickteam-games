# Firefox + geckodriver im Container (wird per `source` geladen; braucht
# DOCKER_CMD aus tools/docker.sh). Der Container hat kein Netz
# (`--network none`), kein Tongerät und läuft als Nutzer mit CPU-/
# Speichergrenze; der Node-Treiber hängt sich mit
# `--network container:$FF_NAME` in denselben Netz-Namensraum und erreicht
# geckodriver (und Firefox den Testserver) über 127.0.0.1. Auf dem Host wird
# kein Port geöffnet und kein Firefox-Profil angefasst (Profil in /tmp des
# Containers).
#
#   firefox_start [docker-run-Argumente…]   # setzt FF_NAME
#   firefox_stop
#
# Umgebung: FIREFOX_IMAGE (Standard selenium/standalone-firefox:latest; jedes
# Image mit `firefox` und `geckodriver` im PATH geht), WEBDRIVER_PORT (4444),
# FIREFOX_CPUS (2), FIREFOX_MEMORY (2g), KNP_FONTS (Schriftenordner des
# Hosts, Standard /usr/share/fonts, wird samt /etc/fonts nur lesend
# eingehängt, damit Firefox dieselben Schriften sieht wie der Chrome des
# Hosts; `KNP_FONTS=none`: Schriften des Images).
# shellcheck shell=bash
FIREFOX_IMAGE="${FIREFOX_IMAGE:-selenium/standalone-firefox:latest}"
WEBDRIVER_PORT="${WEBDRIVER_PORT:-4444}"
FF_NAME=""

firefox_start() {
  local fonts=() dir="${KNP_FONTS:-/usr/share/fonts}"
  if [[ "$dir" != none && -d "$dir" ]]; then
    fonts+=(-v "$dir":/usr/share/fonts:ro)
    [[ -d /etc/fonts ]] && fonts+=(-v /etc/fonts:/etc/fonts:ro)
    [[ -d /usr/share/fontconfig ]] && fonts+=(-v /usr/share/fontconfig:/usr/share/fontconfig:ro)
  fi
  FF_NAME="knp-firefox-$$"
  "${DOCKER_CMD[@]}" run -d --name "$FF_NAME" --user "$(id -u):$(id -g)" --network none \
    --cpus "${FIREFOX_CPUS:-2}" --memory "${FIREFOX_MEMORY:-2g}" --memory-swap "${FIREFOX_MEMORY:-2g}" \
    --shm-size 1g --tmpfs /tmp:exec,mode=1777,size=256m \
    -e HOME=/tmp/home -e MOZ_HEADLESS=1 "${fonts[@]}" "$@" \
    --entrypoint sh "$FIREFOX_IMAGE" \
    -c 'mkdir -p "$HOME" && exec geckodriver --host 127.0.0.1 --port "$0" --log warn' "$WEBDRIVER_PORT" >/dev/null
}

firefox_stop() {
  [[ -n "$FF_NAME" ]] || return 0
  "${DOCKER_CMD[@]}" rm -f "$FF_NAME" >/dev/null 2>&1 || true
  FF_NAME=""
}
