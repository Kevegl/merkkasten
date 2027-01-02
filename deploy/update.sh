#!/usr/bin/env bash
# Läuft als root auf dem Docker-Host, gestartet von merkkasten-update.path.
#   deploy/update.sh            führt die Anforderung der App aus
#   deploy/update.sh check      prüft auf neue Versionen
#   deploy/update.sh install    aktualisiert sofort
set -uo pipefail

IMAGE=merkkasten:local

write_status() { # Zustand, Fehlertext
  local installed latest tmp="$private/status.tmp"
  installed=$(cat "$private/installed")
  latest=$(git rev-parse '@{upstream}' 2>/dev/null) || latest=$installed
  {
    echo "state=$1"
    echo "error=${2-}"
    echo "since=$(date +%s)"
    echo "checked=$(cat "$private/checked" 2>/dev/null || echo 0)"
    echo "installed=${installed:0:7}"
    echo "latest=${latest:0:7}"
    echo "behind=$(git rev-list --count "$installed..$latest")"
    git log -n 10 --format='change=%s' "$installed..$latest"
  } > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" update/status/status
}

fail() {
  echo "$1" >&2
  write_status failed "$1"
  exit 1
}

check() {
  timeout 120 git fetch --quiet || fail 'Die Prüfung ist fehlgeschlagen: Das Repository ist nicht erreichbar.'
  date +%s > "$private/checked"
}

# Nach einem Fehlschlag den Code zurücksetzen, damit ein späteres «docker compose up --build» nicht den kaputten Stand baut.
abort() {
  git reset --quiet --keep "$before"
  fail "$1"
}

install_update() {
  before=$(git rev-parse HEAD)
  git merge --quiet --ff-only '@{upstream}' || fail 'Auf dem Server gibt es eigene Änderungen am Code. Bitte von Hand aktualisieren.'
  docker image tag "$IMAGE" merkkasten:previous 2>/dev/null
  docker compose build || abort 'Das neue Image liess sich nicht bauen. Die bisherige Version läuft weiter.'
  if ! docker compose up -d --no-build --wait --wait-timeout 120; then
    docker image tag merkkasten:previous "$IMAGE" && docker compose up -d --no-build --wait --wait-timeout 120 \
      && abort 'Die neue Version ist nicht gestartet. Die bisherige läuft wieder.'
    abort 'Die neue Version ist nicht gestartet. Das Protokoll steht in: docker compose logs'
  fi
  git rev-parse HEAD > "$private/installed"
  docker image prune -f >/dev/null 2>&1
}

main() {
  cd "$(dirname "$(readlink -f "$0")")/.." || exit 1
  private=.git/merkkasten-update # Nur für root, der Container sieht diesen Ordner nicht.
  local request=update/request/request action=${1-}
  mkdir -p "$private" update/status
  exec 9> "$private/lock"
  flock 9

  # Der Ordner mit der Anforderung ist für den Container beschreibbar: nichts daraus ausführen.
  if [[ -z $action && -f $request && ! -L $request ]]; then action=$(head -c 16 "$request" | tr -d '[:space:]'); fi
  [[ -s $private/installed ]] || git rev-parse HEAD > "$private/installed"

  case $action in
    check) write_status checking ;;
    install) write_status installing ;;
    *) rm -rf -- "$request"; exit 0 ;;
  esac
  rm -rf -- "$request" # Erst nach dem Status, damit die App keine Lücke sieht.

  check
  if [[ $action == install ]]; then install_update; fi
  write_status idle
}

# In einer Zeile, weil das Update diese Datei selbst ersetzen kann.
main "$@"; exit
