import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Fassung 1. Spätere Änderungen stehen in den Migrationen, auch für neue Datenbanken.
export const SCHEMA = `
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
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version === 0) {
    tx(db, () => db.exec(SCHEMA + 'PRAGMA user_version=1;'));
  } else if (version < 2) {
    snapshot(db, join(dataDir, 'backups', 'vor-migration-2.db'));
  }
  if (version < 2) neverReuseIds(db);
  return db;
}

// Migration 2: Nummern gelöschter Zeilen nicht neu vergeben. Antworten bleiben für die Statistik
// liegen und würden sonst einer neuen Karte mit derselben Nummer zugerechnet.
function neverReuseIds(db) {
  db.exec('PRAGMA foreign_keys=OFF'); // Sonst löscht DROP TABLE die abhängigen Zeilen mit.
  try {
    tx(db, () => {
      for (const [table, column] of [['decks', 'deck_id'], ['notes', 'note_id'], ['cards', 'card_id']]) {
        const { sql } = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name=?`).get(table);
        const indexes = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL`).all(table);
        db.exec(sql.replace(`CREATE TABLE ${table}`, `CREATE TABLE ${table}_neu`).replace('id INTEGER PRIMARY KEY', 'id INTEGER PRIMARY KEY AUTOINCREMENT'));
        db.exec(`INSERT INTO ${table}_neu SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_neu RENAME TO ${table};`);
        for (const i of indexes) db.exec(i.sql);
        // Auch Nummern überspringen, die nur noch in alten Antworten vorkommen.
        db.exec(`DELETE FROM sqlite_sequence WHERE name='${table}';
          INSERT INTO sqlite_sequence (name,seq) SELECT '${table}', max(
            (SELECT coalesce(max(id),0) FROM ${table}), (SELECT coalesce(max(${column}),0) FROM reviews));`);
      }
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Migration 2: Die Datenbank enthält verwaiste Einträge.');
      db.exec('PRAGMA user_version=2;');
    });
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }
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
