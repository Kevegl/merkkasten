# Merkkasten

[English](README.md)

Karteikarten mit verteilter Wiederholung, für den eigenen Server. Läuft als einzelner Docker-Container, speichert alles in einer SQLite-Datei und übernimmt bestehende Stapel aus Anki.

![Stapelübersicht](docs/stapel.png)

| Lernen | Statistik |
|---|---|
| ![Lernansicht](docs/lernen.png) | ![Statistik](docs/statistik.png) |

## Funktionen

- **Lernplanung mit FSRS**, einstellbare Zielquote, Tageslimits pro Stapel, Unterstapel
- **Drei Kartentypen:** einfach, beidseitig, Lückentext
- **Editor** mit Bildern, Ton und LaTeX-Formeln
- **Import** von Anki-Paketen (`.apkg`, `.colpkg`) samt Bildern, Tönen und Lernstand sowie von CSV- und Textdateien
- **Export** als Textdatei, die auch Anki lesen kann
- Suche, Schlagwörter, Sammelaktionen, Rückgängig, Tastenkürzel
- Statistik mit Jahresübersicht und Vorschau
- Hell und dunkel, auch fürs Handy
- Tägliche Sicherung der Datenbank

## Installation

```sh
git clone https://github.com/Kevegl/merkkasten.git
cd merkkasten
cp .env.example .env   # Port und Passwort eintragen
docker compose up -d --build
```

Danach läuft die App auf `http://<server>:8095`.

| Variable | Standard | Bedeutung |
|---|---|---|
| `HOST_PORT` | `8095` | Port auf dem Host |
| `APP_PASSWORD` | leer | Passwort für die Anmeldung. Leer heisst: Jeder im Netzwerk hat Zugriff. |
| `TZ` | `Europe/Zurich` | Zeitzone. Der Lerntag beginnt um 4 Uhr. |
| `MAX_UPLOAD_MB` | `1024` | Grösste erlaubte Importdatei |
| `UPDATE_HOSTS` | leer | Weitere Namen, unter denen der Update-Knopf funktioniert. IP-Adressen und Namen auf `.ts.net`, `.local` oder `.lan` gehen immer. |

Merkkasten ist für eine Person im eigenen Netz gedacht. Für den Zugriff aus dem Internet brauchst du ein Passwort und einen Reverse Proxy mit HTTPS oder ein VPN.

**Proxmox:** Docker in einem LXC-Container braucht die Option `nesting=1`. Merkkasten kommt mit 512 MB Arbeitsspeicher aus.

## Aktualisieren

Einmal auf dem Server einrichten (Linux mit systemd):

```sh
cd merkkasten
git pull
sudo deploy/install-updater.sh
```

Danach zeigt *Einstellungen → Update*, ob es Änderungen gibt, und installiert sie per Knopf. Vorher wird die Datenbank gesichert. Lässt sich die neue Version nicht bauen oder nicht starten, läuft die bisherige weiter.

Die App selbst hat keinen Zugriff auf Docker oder den Server. Sie legt nur eine Anforderung in `update/request/` ab, die ein systemd-Dienst ausführt. Er holt den Stand des Branches, den du geklont hast, und baut ihn als root. Wer in dieses Repository schreiben darf, bestimmt also, was auf deinem Server läuft.

Ohne Knopf geht es auch: `sudo deploy/update.sh install`, oder ohne eingerichteten Dienst `git pull && docker compose up -d --build`.

## Aus Anki übernehmen

In Anki *Datei → Exportieren* wählen, Format «Anki-Stapelpaket», «Lernplanung einbeziehen» und «Medien einbeziehen» ankreuzen. Die Datei dann in Merkkasten unter *Importieren* hochladen.

Beim Import werden Kartenvorlagen in feste Vorder- und Rückseiten umgewandelt. Eigene Gestaltung (CSS, JavaScript) geht dabei verloren. Bildabdeckungen (Image Occlusion) werden übersprungen, das Ergebnis nennt die Anzahl.

## Daten und Sicherung

Alles liegt im Volume unter `/data`: `merkkasten.db`, `media/` und `backups/` mit den letzten sieben Tagessicherungen. Die Sicherungen enthalten nur die Datenbank, `media/` solltest du separat sichern.

Zum Wiederherstellen den Container stoppen, `merkkasten.db` durch die Sicherung ersetzen, `merkkasten.db-wal` und `merkkasten.db-shm` löschen und den Container starten.

## Entwicklung

Node 22.15 oder neuer, kein Build-Schritt.

```sh
npm install
npm run dev   # http://localhost:8080
npm test
```

## Lizenz

[MIT](LICENSE). Merkkasten ist eigenständig geschrieben und enthält keinen Code aus Anki. Das Projekt steht in keiner Verbindung zu Anki oder dessen Entwicklern. Anki ist eine Marke der jeweiligen Inhaber.

Benutzt [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs), [KaTeX](https://katex.org), [DOMPurify](https://github.com/cure53/DOMPurify), [yauzl](https://github.com/thejoshwolfe/yauzl) und die Schrift Atkinson Hyperlegible Next (OFL).
