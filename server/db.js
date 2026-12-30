import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE decks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,            -- Unterstapel über "Eltern::Kind"
  new_per_day INTEGER NOT NULL DEFAULT 20,
  reviews_per_day INTEGER NOT NULL DEFAULT 200,
  retention REAL NOT NULL DEFAULT 0.9,
  created INTEGER NOT NULL
);
CREATE TABLE notes (
  id INTEGER PRIMARY KEY,
  deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('basic','reversed','cloze')),
  front TEXT NOT NULL,
  back TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',        -- " tag1 tag2 " mit Leerzeichen am Rand
  search TEXT NOT NULL DEFAULT '',
  guid TEXT UNIQUE,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX notes_deck ON notes(deck_id);
CREATE TABLE cards (
  id INTEGER PRIMARY KEY,
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,                 -- 0/1 = Richtung, bei Lücken Nummer - 1
  state INTEGER NOT NULL DEFAULT 0,     -- 0 neu, 1 lernen, 2 wiederholen, 3 erneut lernen
  due INTEGER NOT NULL,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  learning_steps INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  last_review INTEGER,
  suspended INTEGER NOT NULL DEFAULT 0,
  UNIQUE (note_id, ord)
);
CREATE INDEX cards_due ON cards(state, due);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL,
  note_id INTEGER NOT NULL,
  deck_id INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  state INTEGER NOT NULL,               -- Zustand vor der Antwort
  duration INTEGER NOT NULL DEFAULT 0,
  prev TEXT                             -- Karte vor der Antwort, für "Rückgängig"
);
CREATE INDEX reviews_ts ON reviews(ts);
CREATE INDEX reviews_card ON reviews(card_id);
CREATE INDEX reviews_note ON reviews(note_id);
`;

export function openDb(dataDir) {
  for (const d of ['', 'media', 'tmp', 'backups']) mkdirSync(join(dataDir, d), { recursive: true });
  for (const f of readdirSync(join(dataDir, 'tmp'))) rmSync(join(dataDir, 'tmp', f), { force: true });
  const db = new DatabaseSync(join(dataDir, 'merkkasten.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;');
  if (db.prepare('PRAGMA user_version').get().user_version === 0) {
    tx(db, () => db.exec(SCHEMA + 'PRAGMA user_version=1;'));
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function getSetting(db, key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}

export function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value));
}

export function snapshot(db, file) {
  rmSync(file, { force: true });
  db.prepare('VACUUM INTO ?').run(file);
}

// Eine Sicherung pro Tag, die letzten sieben bleiben liegen.
export function dailyBackup(db, dataDir, now = new Date()) {
  const dir = join(dataDir, 'backups');
  const file = join(dir, `merkkasten-${now.toISOString().slice(0, 10)}.db`);
  if (!existsSync(file)) snapshot(db, file);
  const old = readdirSync(dir).filter((f) => /^merkkasten-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -7);
  for (const f of old) rmSync(join(dir, f), { force: true });
}
