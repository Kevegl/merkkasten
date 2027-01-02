// Liest Ankis Paketformate (.apkg/.colpkg): die alte SQLite-Fassung mit JSON
// und die neue, zstd-komprimierte Fassung mit Protobuf-Feldern.
// Eigenständig geschrieben, enthält keinen Code aus Anki.
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress, zstdDecompressSync } from 'node:zlib';
import yauzl from 'yauzl';
import { clozeNumbers } from '../public/cloze.js';
import { tx } from './db.js';
import { adoptMedia, isMedia } from './media.js';
import { ensureDeck, insertNote, updateNote, UserError } from './notes.js';

const DAY = 86_400_000;
const MAX_COLLECTION = 2 * 1024 ** 3;
const MAX_MEDIA_FILE = 200 * 1024 ** 2;
const MAX_MEDIA_TOTAL = 5 * 1024 ** 3;

/* ---------- Zip ---------- */

const openZip = (file) => new Promise((resolve, reject) => {
  yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => {
    if (err) return reject(new UserError('Die Datei ist kein gültiges Anki-Paket.'));
    const entries = new Map();
    zip.on('entry', (e) => { entries.set(e.fileName, e); zip.readEntry(); });
    zip.on('end', () => resolve({ zip, entries }));
    zip.on('error', () => reject(new UserError('Das Anki-Paket ist beschädigt.')));
    zip.readEntry();
  });
});

const entryStream = (pkg, name) => new Promise((resolve, reject) => {
  pkg.zip.openReadStream(pkg.entries.get(name), (err, s) => (err ? reject(err) : resolve(s)));
});

async function extract(pkg, name, target, { zstd, limit }) {
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      if (size > limit) return done(new UserError('Eine Datei im Paket ist zu gross.'));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline([await entryStream(pkg, name), ...(zstd ? [createZstdDecompress()] : []), meter, createWriteStream(target)]);
  return { hash: hash.digest('hex'), size };
}

async function readAll(pkg, name, limit = 64 * 1024 ** 2) {
  const chunks = [];
  let size = 0;
  for await (const c of await entryStream(pkg, name)) {
    size += c.length;
    if (size > limit) throw new UserError('Das Anki-Paket ist beschädigt.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/* ---------- Protobuf, nur so viel wie nötig ---------- */

export function readProto(buf) {
  const fields = {};
  let i = 0;
  const varint = () => {
    let value = 0; let factor = 1; let b;
    do { b = buf[i++]; value += (b & 127) * factor; factor *= 128; } while (b & 128);
    return value;
  };
  while (i < buf.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    let value;
    switch (tag & 7) {
      case 0: value = varint(); break;
      case 1: value = buf.subarray(i, i + 8); i += 8; break;
      case 2: { const n = varint(); value = buf.subarray(i, i + n); i += n; break; }
      case 5: value = buf.subarray(i, i + 4); i += 4; break;
      default: throw new UserError('Das Anki-Paket ist beschädigt.');
    }
    (fields[field] ??= []).push(value);
  }
  return fields;
}
const str = (v) => (v?.[0] ? Buffer.from(v[0]).toString('utf8') : '');

/* ---------- Notiztypen und Stapel ---------- */

// Neue Sammlungen sortieren Namen mit Ankis eigener Sortierung "unicase", die SQLite hier nicht kennt.
// In der temporären Kopie wird sie durch eine eingebaute ersetzt; zum Lesen reicht das.
function openCollection(file) {
  let db = new DatabaseSync(file, { defensive: false });
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE sql LIKE '%unicase%'`).get()) return db;
  db.exec(`PRAGMA writable_schema=ON;
    UPDATE sqlite_master SET sql=replace(sql,'unicase','nocase') WHERE sql LIKE '%unicase%';
    PRAGMA writable_schema=OFF;`);
  db.close();
  db = new DatabaseSync(file, { readOnly: true });
  return db;
}

function readModel(col) {
  const modern = col.prepare(`SELECT 1 FROM sqlite_master WHERE name='notetypes'`).get();
  const types = new Map();
  const decks = new Map();
  if (modern) {
    for (const n of col.prepare('SELECT id, config FROM notetypes').all()) {
      types.set(n.id, { cloze: (readProto(n.config)[1]?.[0] ?? 0) === 1, fields: [], templates: [] });
    }
    for (const f of col.prepare('SELECT ntid, ord, name FROM fields').all()) {
      const t = types.get(f.ntid); // Anki exportiert auch Felder von Notiztypen, die nicht dabei sind.
      if (t) t.fields[f.ord] = f.name;
    }
    for (const t of col.prepare('SELECT ntid, ord, config FROM templates').all()) {
      if (!types.has(t.ntid)) continue;
      const c = readProto(t.config);
      types.get(t.ntid).templates[t.ord] = { q: str(c[1]), a: str(c[2]) };
    }
    for (const d of col.prepare('SELECT id, name FROM decks').all()) decks.set(d.id, d.name.replaceAll('\x1f', '::'));
  } else {
    const row = col.prepare('SELECT models, decks FROM col').get();
    for (const m of Object.values(JSON.parse(row.models))) {
      const t = { cloze: m.type === 1, fields: [], templates: [] };
      for (const f of m.flds) t.fields[f.ord] = f.name;
      for (const x of m.tmpls) t.templates[x.ord] = { q: x.qfmt, a: x.afmt };
      types.set(Number(m.id), t);
    }
    for (const d of Object.values(JSON.parse(row.decks))) decks.set(Number(d.id), d.name.replaceAll('\x1f', '::'));
  }
  return { types, decks };
}

const isEmpty = (html) => !/<img|\[sound:/i.test(html) && html.replace(/<[^>]*>|&nbsp;/g, '').trim() === '';

export function renderTemplate(tpl, values) {
  let out = tpl.replace(/<!--[\s\S]*?-->/g, '');
  const block = /\{\{([#^])\s*([^}]+?)\s*\}\}((?:(?!\{\{[#^])[\s\S])*?)\{\{\/\s*\2\s*\}\}/;
  for (let m; (m = block.exec(out));) {
    const filled = /^c\d+$/.test(m[2]) || !isEmpty(values[m[2]] ?? '');
    out = out.slice(0, m.index) + (filled === (m[1] === '#') ? m[3] : '') + out.slice(m.index + m[0].length);
  }
  return out.replace(/\{\{([^{}]+)\}\}/g, (_, expr) => {
    const parts = expr.split(':').map((p) => p.trim());
    const name = parts.pop();
    if (parts.includes('type') || parts.some((p) => p.startsWith('tts'))) return '';
    return values[name] ?? '';
  });
}

const tidy = (html) => html
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
  .replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, '\\[$1\\]')
  .replace(/\[\$\]([\s\S]*?)\[\/\$\]/g, '\\($1\\)')
  .replace(/\[latex\]([\s\S]*?)\[\/latex\]/g, '$1')
  .replace(/^(\s|<br\s*\/?>|<hr[^>]*>)+|(\s|<br\s*\/?>|<hr[^>]*>)+$/gi, '');

// Die Antwort zeigt den ganzen Lückentext samt Umgebung schon selbst.
// Von der Rückseite bleibt darum nur, was nicht auch auf der Vorderseite steht.
function clozeExtra(question, answer, values, field) {
  const MARK = '\x1e';
  const split = (tpl) => {
    const [before, ...rest] = renderTemplate(tpl, { ...values, [field]: MARK }).split(MARK);
    return rest.length ? [before, rest.join('')] : ['', before];
  };
  const [qBefore, qAfter] = split(question);
  const [aBefore, aAfter] = split(answer);
  return (aBefore === qBefore ? '' : aBefore) + (aAfter.startsWith(qAfter) ? aAfter.slice(qAfter.length) : aAfter);
}

// Zerlegt eine Anki-Notiz in Vorder-/Rückseiten.
export function convert(type, note, cards) {
  const values = { Tags: note.tags.trim(), FrontSide: '' };
  note.flds.split('\x1f').forEach((v, i) => { values[type.fields[i]] = v; });
  if (type.cloze) {
    const t = type.templates[0];
    const field = /\{\{[^{}]*cloze:([^{}:]+)\}\}/.exec(t?.q ?? '')?.[1].trim();
    if (!field || /\{\{c\d+::image-occlusion:/.test(values[field] ?? '')) return [];
    // Ankis «hint» ist auf der Vorderseite zugeklappt und darf dort nicht offen stehen.
    const question = t.q.replace(/\{\{hint:[^{}]*\}\}/g, '');
    const front = tidy(renderTemplate(question, values));
    if (!clozeNumbers(front).length) return [];
    const back = tidy(clozeExtra(question, t.a, values, field));
    return [{ type: 'cloze', front, back, cards: new Map(cards.map((c) => [c.ord, c])), key: '' }];
  }
  const sides = cards.map((c) => {
    const t = type.templates[c.ord];
    return t && { card: c, front: tidy(renderTemplate(t.q, values)), back: tidy(renderTemplate(t.a, values)) };
  }).filter((s) => s && !isEmpty(s.front)).sort((a, b) => a.card.ord - b.card.ord);
  if (sides.length === 2 && sides[0].front === sides[1].back && sides[0].back === sides[1].front) {
    return [{ type: 'reversed', front: sides[0].front, back: sides[0].back, key: '', cards: new Map([[0, sides[0].card], [1, sides[1].card]]) }];
  }
  return sides.map((s) => ({ type: 'basic', front: s.front, back: s.back, key: s.card.ord ? `:${s.card.ord}` : '', cards: new Map([[0, s.card]]) }));
}

/* ---------- Medien ---------- */

const decodeName = (s) => {
  const t = s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  try { return decodeURIComponent(t); } catch { return t; }
};
const SRC = /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s">]+))/gi;
const SOUND = /\[sound:([^\]]+)\]/g;

function collectRefs(html, refs) {
  for (const m of html.matchAll(SRC)) refs.add(decodeName(m[2] ?? m[3] ?? m[4]).normalize('NFC'));
  for (const m of html.matchAll(SOUND)) refs.add(decodeName(m[1]).normalize('NFC'));
}

function rewriteRefs(html, media) {
  const to = (n) => media.get(decodeName(n).normalize('NFC'));
  return html
    .replace(SRC, (all, pre, a, b, c) => (to(a ?? b ?? c) ? `${pre}"/media/${to(a ?? b ?? c)}"` : all))
    .replace(SOUND, (all, n) => (to(n) ? `[sound:/media/${to(n)}]` : all));
}

async function readMediaIndex(pkg) {
  const index = new Map(); // Originalname -> Name im Zip
  if (!pkg.entries.has('media')) return { index, zstd: false };
  let raw = await readAll(pkg, 'media');
  const zstd = raw.length > 4 && raw.readUInt32LE(0) === 0xfd2fb528;
  if (!zstd) {
    for (const [zipName, name] of Object.entries(JSON.parse(raw.toString('utf8') || '{}'))) index.set(name.normalize('NFC'), zipName);
    return { index, zstd };
  }
  raw = zstdDecompressSync(raw, { maxOutputLength: 256 * 1024 ** 2 });
  (readProto(raw)[1] ?? []).forEach((e, i) => index.set(str(readProto(e)[1]).normalize('NFC'), String(i)));
  return { index, zstd };
}

/* ---------- Lernstand ---------- */

function progress(card, crt, now) {
  if (card.type === 0 || card.reps === 0) return null;
  let memory = {};
  try { memory = JSON.parse(card.data || '{}'); } catch { /* ohne FSRS-Daten */ }
  const days = Math.max(1, card.ivl < 0 ? 1 : card.ivl);
  const rawDue = card.odid ? card.odue : card.due;
  const isReview = card.type === 2;
  const due = isReview ? crt * 1000 + rawDue * DAY : now;
  const ease = (card.factor || 2500) / 1000;
  return {
    state: isReview ? 2 : 1, due,
    stability: memory.s > 0 ? memory.s : days,
    // Ohne FSRS-Daten wird die Schwierigkeit aus Ankis Leichtigkeitsfaktor geschätzt.
    difficulty: Math.min(10, Math.max(1, memory.d > 0 ? memory.d : 5 + ((2.5 - ease) / 1.2) * 4)),
    scheduled_days: days, reps: card.reps, lapses: card.lapses,
    last_review: Math.min(now, isReview ? due - days * DAY : now - DAY),
  };
}

/* ---------- Ablauf ---------- */

export async function importApkg(db, dataDir, file, { withProgress = true, now = Date.now() } = {}) {
  const pkg = await openZip(file);
  const tmp = (n) => join(dataDir, 'tmp', `${n}-${randomUUID()}`);
  const colFile = tmp('collection');
  let col;
  try {
    const name = ['collection.anki21b', 'collection.anki21', 'collection.anki2'].find((n) => pkg.entries.has(n));
    if (!name) throw new UserError('Die Datei ist kein gültiges Anki-Paket.');
    await extract(pkg, name, colFile, { zstd: name.endsWith('b'), limit: MAX_COLLECTION });
    col = openCollection(colFile);
    const { types, decks } = readModel(col);
    const crt = col.prepare('SELECT crt FROM col').get().crt;
    const cardsByNote = new Map();
    for (const c of col.prepare('SELECT id,nid,did,ord,type,queue,due,ivl,factor,reps,lapses,odue,odid,data FROM cards ORDER BY due').all()) {
      if (!cardsByNote.has(c.nid)) cardsByNote.set(c.nid, []);
      cardsByNote.get(c.nid).push(c);
    }

    const items = [];
    const refs = new Set();
    const result = { added: 0, updated: 0, skipped: 0, media: 0, decks: 0 };
    const order = (n) => Math.min(...(cardsByNote.get(n.id) ?? []).map((c) => (c.type === 0 ? c.due : 0)));
    const notes = col.prepare('SELECT id,guid,mid,tags,flds FROM notes ORDER BY id').all().sort((a, b) => order(a) - order(b));
    for (const n of notes) {
      const type = types.get(n.mid);
      const converted = type ? convert(type, n, cardsByNote.get(n.id) ?? []) : [];
      if (!converted.length) result.skipped++;
      for (const c of converted) {
        collectRefs(c.front, refs);
        collectRefs(c.back, refs);
        items.push({ ...c, guid: `anki:${n.guid}${c.key}`, tags: n.tags });
      }
    }

    const { index, zstd } = await readMediaIndex(pkg);
    const media = new Map();
    let total = 0;
    for (const ref of refs) {
      const entry = index.get(ref);
      if (entry === undefined || !pkg.entries.has(entry) || !isMedia(ref)) continue;
      const t = tmp('media');
      const { hash, size } = await extract(pkg, entry, t, { zstd, limit: MAX_MEDIA_FILE });
      if ((total += size) > MAX_MEDIA_TOTAL) throw new UserError('Das Paket enthält zu viele Medien.');
      media.set(ref, adoptMedia(dataDir, t, hash, ref));
    }
    result.media = media.size;

    tx(db, () => {
      const before = db.prepare('SELECT count(*) n FROM decks').get().n;
      const deckIds = new Map();
      const deckFor = (did) => {
        if (!deckIds.has(did)) deckIds.set(did, ensureDeck(db, decks.get(did) || 'Import', now));
        return deckIds.get(did);
      };
      const setCard = db.prepare(`UPDATE cards SET state=?,due=?,stability=?,difficulty=?,scheduled_days=?,reps=?,lapses=?,last_review=? WHERE note_id=? AND ord=?`);
      const suspend = db.prepare('UPDATE cards SET suspended=1 WHERE note_id=? AND ord=?');
      const cardId = db.prepare('SELECT id FROM cards WHERE note_id=? AND ord=?');
      const addReview = db.prepare('INSERT INTO reviews (card_id,note_id,deck_id,ts,rating,state,duration) VALUES (?,?,?,?,?,?,?)');
      // Nach dem Löschen eines Stapels liegen seine importierten Antworten noch da. Sie werden wieder zugeordnet statt verdoppelt.
      const adoptReview = db.prepare(`UPDATE reviews SET card_id=?,note_id=?,deck_id=? WHERE id=(SELECT id FROM reviews r
        WHERE ts=? AND prev IS NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE id=r.card_id) LIMIT 1)`);
      const revlog = col.prepare('SELECT id,ease,time,type FROM revlog WHERE cid=? AND ease>0 ORDER BY id');
      for (const it of items) {
        const first = it.cards.values().next().value;
        const data = {
          deckId: deckFor(first.odid || first.did), type: it.type, tags: it.tags, guid: it.guid,
          front: rewriteRefs(it.front, media), back: rewriteRefs(it.back, media),
        };
        const existing = db.prepare('SELECT id, deck_id FROM notes WHERE guid=?').get(it.guid);
        if (existing) { // Erneuter Import: Inhalt auffrischen, Stapel und Lernstand behalten.
          updateNote(db, existing.id, { ...data, deckId: existing.deck_id }, now);
          result.updated++;
          continue;
        }
        const id = insertNote(db, data, now);
        result.added++;
        if (!withProgress) continue;
        for (const [ord, c] of it.cards) {
          if (c.queue === -1) suspend.run(id, ord);
          const p = progress(c, crt, now);
          if (!p) continue;
          setCard.run(p.state, Math.round(p.due), p.stability, p.difficulty, p.scheduled_days, p.reps, p.lapses, Math.round(p.last_review), id, ord);
          const own = cardId.get(id, ord)?.id;
          if (!own) continue;
          revlog.all(c.id).forEach((r, i) => {
            if (adoptReview.run(own, id, data.deckId, r.id).changes) return;
            addReview.run(own, id, data.deckId, r.id, Math.min(4, r.ease), i === 0 ? 0 : { 1: 2, 2: 3 }[r.type] ?? 1, Math.min(60_000, Math.max(0, r.time)));
          });
        }
      }
      result.decks = db.prepare('SELECT count(*) n FROM decks').get().n - before;
    });
    return result;
  } catch (e) {
    if (e instanceof UserError) throw e;
    console.error('Import fehlgeschlagen:', e);
    throw new UserError('Das Anki-Paket konnte nicht gelesen werden. Möglicherweise ist es beschädigt oder in einem unbekannten Format.');
  } finally {
    col?.close();
    pkg.zip.close();
    for (const s of ['', '-wal', '-shm', '-journal']) rmSync(colFile + s, { force: true });
  }
}
