# Merkkasten

[Deutsch](README.de.md)

Self-hosted flashcards with spaced repetition. Runs as a single Docker container, keeps everything in one SQLite file and imports your existing Anki decks. The interface is in German.

![Deck overview](docs/stapel.png)

| Study | Statistics |
|---|---|
| ![Study view](docs/lernen.png) | ![Statistics](docs/statistik.png) |

## Features

- **FSRS scheduling** with adjustable target retention, daily limits per deck, subdecks
- **Three card types:** basic, reversed, cloze
- **Editor** with images, audio and LaTeX
- **Import** of Anki packages (`.apkg`, `.colpkg`) including media and progress, plus CSV and text files
- **Export** to a text file that Anki can read
- Search, tags, bulk actions, undo, keyboard shortcuts
- Statistics with a year overview and a forecast
- Light and dark, works on phones
- Daily database backup

## Install

```sh
git clone https://github.com/Kevegl/merkkasten.git
cd merkkasten
cp .env.example .env   # set port and password
docker compose up -d --build
```

The app is then available at `http://<server>:8095`.

| Variable | Default | Meaning |
|---|---|---|
| `HOST_PORT` | `8095` | Port on the host |
| `APP_PASSWORD` | empty | Sign-in password. Empty means anyone on the network has access. |
| `TZ` | `Europe/Zurich` | Time zone. The study day starts at 4 am. |
| `MAX_UPLOAD_MB` | `1024` | Largest import file |
| `UPDATE_HOSTS` | empty | Extra host names from which the update button works. IP addresses and names ending in `.ts.net`, `.local` or `.lan` always work. |

Merkkasten is meant for one person on their own network. To reach it from the internet, set a password and use a reverse proxy with HTTPS, or a VPN.

**Proxmox:** Docker inside an LXC container needs `nesting=1`. Merkkasten runs within 512 MB of memory.

## Updating

Set up once on the server (Linux with systemd):

```sh
cd merkkasten
git pull
sudo deploy/install-updater.sh
```

From then on *Einstellungen → Update* shows whether there are new changes and installs them with one button. The database is backed up first. If the new version fails to build or start, the previous one keeps running.

The app itself has no access to Docker or the server. It only drops a request file into `update/request/`, which a systemd service picks up. The service pulls the branch you cloned and builds it as root, so whoever can push to that repository decides what runs on your server.

Without the button: `sudo deploy/update.sh install`, or, if the service is not set up, `git pull && docker compose up -d --build`.

## Moving from Anki

In Anki choose *File → Export*, format "Anki Deck Package", and tick "Include scheduling information" and "Include media". Then upload the file under *Importieren*.

The import turns card templates into fixed front and back sides, so custom styling (CSS, JavaScript) is lost. Image occlusion notes are skipped and counted in the result.

## Data and backups

Everything lives in the volume at `/data`: `merkkasten.db`, `media/`, and `backups/` with the last seven daily backups. Backups contain the database only, so back up `media/` separately.

To restore, stop the container, replace `merkkasten.db` with the backup, delete `merkkasten.db-wal` and `merkkasten.db-shm`, and start the container.

## Development

Node 22.15 or newer, no build step.

```sh
npm install
npm run dev   # http://localhost:8080
npm test
```

## License

[MIT](LICENSE). Merkkasten is written from scratch and contains no code from Anki. It is not affiliated with or endorsed by Anki or its developers. Anki is a trademark of its respective owners.

Uses [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs), [KaTeX](https://katex.org), [DOMPurify](https://github.com/cure53/DOMPurify), [yauzl](https://github.com/thejoshwolfe/yauzl) and the Atkinson Hyperlegible Next typeface (OFL).
