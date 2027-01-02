import { clozeNumbers } from '../public/cloze.js';
import { tx } from './db.js';
import { ensureDeck, insertNote, UserError } from './notes.js';

const NAMED = { comma: ',', semicolon: ';', tab: '\t', space: ' ', pipe: '|', colon: ':' };
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');

// Ein Anführungszeichen am Feldanfang gilt nur, wenn das schliessende direkt vor dem Feldende steht.
// Sonst ist es ein normales Zeichen, damit ein vergessenes nicht den Rest der Datei verschluckt.
function closesProperly(text, from, sep) {
  for (let i = from; (i = text.indexOf('"', i)) >= 0; i += 2) {
    if (text[i + 1] !== '"') return i + 1 === text.length || [sep, '\n', '\r'].includes(text[i + 1]);
  }
  return false;
}

export function parseDelimited(text, sep) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '' && closesProperly(text, i + 1, sep)) quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function guessSeparator(body) {
  const lines = body.split('\n').filter((l) => l.trim()).slice(0, 20);
  for (const sep of ['\t', ';', '|', ',']) {
    if (lines.filter((l) => l.includes(sep)).length >= Math.max(1, lines.length * 0.8)) return sep;
  }
  return '\t';
}

// Versteht CSV/TSV und die Kopfzeilen aus Ankis Textexport (#separator, #html, #deck, ...).
export function importText(db, { text, deckId, deckName, reversed = false }) {
  const head = {};
  let body = String(text ?? '').replace(/^\uFEFF/, '');
  for (let m; (m = /^#([a-z ]+):(.*)(?:\r?\n|$)/i.exec(body)); body = body.slice(m[0].length)) {
    head[m[1].trim().toLowerCase()] = m[2].trim();
  }
  const sep = head.separator ? NAMED[head.separator.toLowerCase()] ?? head.separator[0] : guessSeparator(body);
  const html = head.html ? head.html.toLowerCase() === 'true' : false;
  const col = (name) => (head[name] ? Number(head[name]) - 1 : -1);
  const special = { tags: col('tags column'), deck: col('deck column'), guid: col('guid column'), type: col('notetype column') };
  const rows = parseDelimited(body, sep);
  if (!rows.length) throw new UserError('Darin sind keine Zeilen zum Importieren.');

  return tx(db, () => {
    const target = deckId ?? ensureDeck(db, deckName || head.deck || 'Import');
    const decks = new Map();
    const result = { added: 0, updated: 0, skipped: 0 };
    for (const row of rows) {
      const fields = row.filter((_, i) => !Object.values(special).includes(i)).map((c) => (html ? c : escapeHtml(c.trim())));
      const cloze = clozeNumbers(fields[0] ?? '').length > 0;
      if (!fields[0]?.trim() || (!cloze && !fields[1]?.trim())) { result.skipped++; continue; }
      // Ohne eigene Schlagwortspalte gilt die dritte Spalte als Schlagwörter.
      const tags = special.tags >= 0 ? row[special.tags] : head.separator ? '' : row[2];
      let id = target;
      const own = special.deck >= 0 ? row[special.deck]?.trim() : '';
      if (own) {
        if (!decks.has(own)) decks.set(own, ensureDeck(db, own));
        id = decks.get(own);
      }
      insertNote(db, { deckId: id, type: cloze ? 'cloze' : reversed ? 'reversed' : 'basic', front: fields[0], back: fields[1] ?? '', tags });
      result.added++;
    }
    return result;
  });
}

export function exportText(db, deckIds) {
  const quote = (s) => `"${s.replace(/"/g, '""')}"`;
  const lines = ['#separator:tab', '#html:true', '#deck column:1', '#tags column:4'];
  const stmt = db.prepare(`SELECT d.name, n.front, n.back, n.tags FROM notes n JOIN decks d ON d.id=n.deck_id WHERE d.id=? ORDER BY n.id`);
  for (const id of deckIds) {
    for (const r of stmt.all(id)) lines.push([r.name, r.front, r.back, r.tags.trim()].map(quote).join('\t'));
  }
  return `${lines.join('\n')}\n`;
}
