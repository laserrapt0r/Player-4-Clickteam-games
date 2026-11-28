# Gemeinsamer Docker-Aufruf für die Werkzeug-Skripte (wird per `source` geladen).
# Standard: `docker`, falls der Nutzer direkt darf, sonst `sudo -n docker`.
# Überschreibbar, z. B. DOCKER=podman oder DOCKER="sudo docker".
# shellcheck shell=bash
if [[ -n "${DOCKER:-}" ]]; then
  read -r -a DOCKER_CMD <<< "$DOCKER"
elif docker info >/dev/null 2>&1; then
  DOCKER_CMD=(docker)
else
  DOCKER_CMD=(sudo -n docker)
fi
