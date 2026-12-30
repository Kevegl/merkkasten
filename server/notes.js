import { clozeNumbers } from '../public/cloze.js';
import { tx } from './db.js';

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const cleanTags = (tags) => {
  const list = Array.isArray(tags) ? tags : String(tags ?? '').split(/[\s,]+/);
  const unique = [...new Set(list.map((t) => String(t).trim().replace(/\s+/g, '_')).filter(Boolean))];
  return unique.length ? ` ${unique.join(' ')} ` : '';
};

export const plain = (html) => html
  .replace(/<(br|\/div|\/p|\/li|\/td)[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

const hasContent = (html) => plain(html) !== '' || /<img|\[sound:/i.test(html);

export function normalizeDeckName(name) {
  const parts = String(name ?? '').split('::').map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean);
  if (!parts.length) throw new UserError('Der Stapel braucht einen Namen.');
  const result = parts.join('::');
  if (result.length > 200) throw new UserError('Der Name ist zu lang (höchstens 200 Zeichen).');
  return result;
}

// Legt fehlende Elternstapel mit an.
export function ensureDeck(db, rawName, now = Date.now()) {
  const parts = normalizeDeckName(rawName).split('::');
  let id;
  for (let i = 1; i <= parts.length; i++) {
    const name = parts.slice(0, i).join('::');
    id = db.prepare('SELECT id FROM decks WHERE name=?').get(name)?.id
      ?? Number(db.prepare('INSERT INTO decks (name,created) VALUES (?,?)').run(name, now).lastInsertRowid);
  }
  return id;
}

export function validateNote({ type, front, back }) {
  if (!['basic', 'reversed', 'cloze'].includes(type)) throw new UserError('Unbekannter Kartentyp.');
  if (!hasContent(front ?? '')) throw new UserError('Die Vorderseite ist leer.');
  if (type === 'cloze' && !clozeNumbers(front).length) {
    throw new UserError('Der Lückentext enthält noch keine Lücke. Markiere ein Wort und klicke auf «Lücke».');
  }
  if (type !== 'cloze' && !hasContent(back ?? '')) throw new UserError('Die Rückseite ist leer.');
}

const ordsFor = (type, front) =>
  type === 'basic' ? [0] : type === 'reversed' ? [0, 1] : clozeNumbers(front).map((n) => n - 1);

// Passt die Karten an die Notiz an. Vorhandene Karten behalten ihren Lernstand.
function syncCards(db, noteId, type, front, now) {
  const want = ordsFor(type, front);
  const have = new Set(db.prepare('SELECT ord FROM cards WHERE note_id=?').all(noteId).map((r) => r.ord));
  for (const o of have) if (!want.includes(o)) db.prepare('DELETE FROM cards WHERE note_id=? AND ord=?').run(noteId, o);
  for (const o of want) if (!have.has(o)) db.prepare('INSERT INTO cards (note_id,ord,due) VALUES (?,?,?)').run(noteId, o, now);
}

const searchText = (front, back, tags) => plain(`${front} ${back} ${tags}`).toLowerCase();

export function insertNote(db, { deckId, type, front, back = '', tags = '', guid = null }, now = Date.now()) {
  const t = cleanTags(tags);
  const id = Number(db.prepare(`INSERT INTO notes (deck_id,type,front,back,tags,search,guid,created,updated)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(deckId, type, front, back, t, searchText(front, back, t), guid, now, now).lastInsertRowid);
  syncCards(db, id, type, front, now);
  return id;
}

export function updateNote(db, id, { deckId, type, front, back = '', tags = '' }, now = Date.now()) {
  const t = cleanTags(tags);
  const r = db.prepare('UPDATE notes SET deck_id=?,type=?,front=?,back=?,tags=?,search=?,updated=? WHERE id=?')
    .run(deckId, type, front, back, t, searchText(front, back, t), now, id);
  if (!r.changes) throw new UserError('Diese Karte gibt es nicht mehr.', 404);
  syncCards(db, id, type, front, now);
}

export function listNotes(db, { q = '', deckId = null, tag = '', state = '', limit = 60, offset = 0 }) {
  const where = ['1=1'];
  const args = [];
  const like = (s) => s.replace(/[\\%_]/g, '\\$&');
  for (const word of q.toLowerCase().split(/\s+/).filter(Boolean)) {
    where.push(`n.search LIKE ? ESCAPE '\\'`); args.push(`%${like(word)}%`);
  }
  if (deckId) {
    where.push(`n.deck_id IN (SELECT id FROM decks WHERE id=? OR name LIKE (SELECT replace(replace(replace(name,'\\','\\\\'),'%','\\%'),'_','\\_') FROM decks WHERE id=?) || '::%' ESCAPE '\\')`);
    args.push(deckId, deckId);
  }
  if (tag) { where.push(`n.tags LIKE ? ESCAPE '\\'`); args.push(`% ${like(tag)} %`); }
  const cond = {
    new: 'c.state=0 AND c.suspended=0', learning: 'c.state IN (1,3) AND c.suspended=0',
    review: 'c.state=2 AND c.suspended=0', suspended: 'c.suspended=1', hard: 'c.lapses>=4',
  }[state];
  if (cond) where.push(`EXISTS (SELECT 1 FROM cards c WHERE c.note_id=n.id AND ${cond})`);
  const sql = `FROM notes n JOIN decks d ON d.id=n.deck_id WHERE ${where.join(' AND ')}`;
  const total = db.prepare(`SELECT count(*) n ${sql}`).get(...args).n;
  const rows = db.prepare(`SELECT n.id, n.type, n.front, n.back, n.tags, n.deck_id AS deckId, d.name AS deck,
      (SELECT count(*) FROM cards WHERE note_id=n.id) AS cards,
      (SELECT min(due) FROM cards WHERE note_id=n.id AND state<>0 AND suspended=0) AS due,
      (SELECT min(suspended) FROM cards WHERE note_id=n.id) AS suspended,
      (SELECT sum(lapses) FROM cards WHERE note_id=n.id) AS lapses
    ${sql} ORDER BY n.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { total, notes: rows.map(present) };
}

const present = (n) => ({ ...n, tags: n.tags.trim().split(' ').filter(Boolean) });

export function getNote(db, id) {
  const n = db.prepare('SELECT id,type,front,back,tags,deck_id AS deckId FROM notes WHERE id=?').get(id);
  if (!n) throw new UserError('Diese Karte gibt es nicht mehr.', 404);
  return present(n);
}

export function listTags(db) {
  const all = new Set();
  for (const { tags } of db.prepare(`SELECT DISTINCT tags FROM notes WHERE tags<>''`).all()) {
    for (const t of tags.trim().split(' ')) all.add(t);
  }
  return [...all].sort((a, b) => a.localeCompare(b, 'de'));
}

export function bulk(db, { ids, action, deckId }) {
  const run = {
    delete: (id) => db.prepare('DELETE FROM notes WHERE id=?').run(id),
    suspend: (id) => db.prepare('UPDATE cards SET suspended=1 WHERE note_id=?').run(id),
    unsuspend: (id) => db.prepare('UPDATE cards SET suspended=0 WHERE note_id=?').run(id),
    reset: (id) => db.prepare(`UPDATE cards SET state=0,due=?,stability=0,difficulty=0,scheduled_days=0,
      learning_steps=0,reps=0,lapses=0,last_review=NULL WHERE note_id=?`).run(Date.now(), id),
    move: (id) => db.prepare('UPDATE notes SET deck_id=? WHERE id=?').run(deckId, id),
  }[action];
  if (!run || !Array.isArray(ids)) throw new UserError('Unbekannte Aktion.');
  tx(db, () => ids.forEach((id) => run(Number(id))));
}

export function renameDeck(db, id, rawName) {
  const name = normalizeDeckName(rawName);
  const old = db.prepare('SELECT name FROM decks WHERE id=?').get(id)?.name;
  if (!old) throw new UserError('Diesen Stapel gibt es nicht mehr.', 404);
  if (old === name) return;
  if (name.startsWith(`${old}::`)) throw new UserError('Ein Stapel kann nicht in sich selbst liegen.');
  if (db.prepare('SELECT 1 FROM decks WHERE name=?').get(name)) throw new UserError('Ein Stapel mit diesem Namen existiert bereits.', 409);
  const parent = name.split('::').slice(0, -1).join('::');
  if (parent) ensureDeck(db, parent);
  for (const d of subtree(db, id)) {
    db.prepare('UPDATE decks SET name=? WHERE id=?').run(name + d.name.slice(old.length), d.id);
  }
}

export function subtree(db, id) {
  const root = db.prepare('SELECT name FROM decks WHERE id=?').get(id)?.name;
  return root === undefined ? []
    : db.prepare('SELECT id,name FROM decks').all().filter((d) => d.name === root || d.name.startsWith(`${root}::`));
}
