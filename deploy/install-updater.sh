#!/usr/bin/env bash
# Richtet den Update-Knopf ein. Einmal als root auf dem Docker-Host ausführen.
set -euo pipefail

[[ $(id -u) == 0 ]] || { echo 'Bitte als root ausführen (sudo deploy/install-updater.sh).' >&2; exit 1; }
cd "$(dirname "$(readlink -f "$0")")/.."
repo=$PWD
for cmd in git docker flock systemctl; do
  command -v "$cmd" >/dev/null || { echo "Es fehlt: $cmd" >&2; exit 1; }
done
git rev-parse '@{upstream}' >/dev/null || { echo 'Der Ordner muss ein git-Klon mit Upstream-Branch sein.' >&2; exit 1; }

mkdir -p update/request update/status
chown 1000:1000 update/request # Benutzer «node» im Container

cat > /etc/systemd/system/merkkasten-update.service <<UNIT
[Unit]
Description=Merkkasten aktualisieren
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
WorkingDirectory=$repo
ExecStart="$repo/deploy/update.sh"
UNIT

cat > /etc/systemd/system/merkkasten-update.path <<UNIT
[Unit]
Description=Auf Update-Anforderungen von Merkkasten warten

[Path]
PathExists=$repo/update/request/request

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now merkkasten-update.path
"$repo/deploy/update.sh" install
echo 'Fertig. Updates lassen sich jetzt in den Einstellungen starten.'
