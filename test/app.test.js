import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { renderCloze } from '../public/cloze.js';
import { createApp } from '../server/app.js';
import { decodeText } from '../public/decode.js';
import { dailyBackup, openDb, SCHEMA } from '../server/db.js';
import { convert, importApkg, renderTemplate } from '../server/import-apkg.js';
import { importText, parseDelimited } from '../server/import-text.js';
import { bulk, ensureDeck, insertNote, listNotes, renameDeck, updateNote } from '../server/notes.js';
import { answer, buildTree, countsOf, dayStart, nextCard, schedule, stats, undo } from '../server/study.js';

const DAY = 86_400_000;
const NOW = new Date(2027, 0, 11, 10).getTime();
const fixture = (n) => new URL(`./fixtures/${n}`, import.meta.url).pathname;
let dir;
let db;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mk-')); db = openDb(dir); });
const deck = (name = 'Test') => ensureDeck(db, name, NOW);
const note = (deckId, front = 'a', extra = {}) => insertNote(db, { deckId, type: 'basic', front, back: 'b', ...extra }, NOW);
const open = (id, now = NOW) => countsOf(buildTree(db, now).nodes.get(id).open);

describe('Lückentext', () => {
  test('zeigt nur die aktive Lücke verdeckt', () => {
    const t = '{{c1::Lima::Stadt}} liegt in {{c2::Peru}}';
    assert.equal(renderCloze(t, 1, false), '<span class="cloze">[Stadt]</span> liegt in Peru');
    assert.equal(renderCloze(t, 2, true), 'Lima liegt in <span class="cloze">Peru</span>');
  });
  test('kommt mit Formeln und Verschachtelung zurecht', () => {
    assert.equal(renderCloze('\\({{c1::\\frac{a}{b}}}\\)', 1, true), '\\(\\boxed{\\frac{a}{b}}\\)');
    assert.equal(renderCloze('{{c1::A {{c2::B}}}}', 2, false), 'A <span class="cloze">[…]</span>');
  });
});

describe('Lernplanung', () => {
  test('neue Karte durchläuft die Lernschritte und landet bei Tagen', () => {
    const d = deck(); note(d);
    let s = nextCard(db, d, NOW);
    assert.equal(s.card.state, 0);
    assert.ok(s.card.intervals[1] < s.card.intervals[3] && s.card.intervals[3] < s.card.intervals[4]);
    answer(db, s.card.id, 3, 1000, 0, NOW);
    s = nextCard(db, d, NOW + 11 * 60_000);
    assert.equal(s.card.state, 1);
    answer(db, s.card.id, 3, 1000, 1, NOW + 11 * 60_000);
    const c = db.prepare('SELECT * FROM cards').get();
    assert.equal(c.state, 2);
    assert.ok(c.due >= NOW + DAY);
    assert.equal(nextCard(db, d, NOW + 12 * 60_000).card, null);
  });
  test('angezeigter Abstand entspricht dem gespeicherten', () => {
    const d = deck(); note(d);
    const { card } = nextCard(db, d, NOW);
    answer(db, card.id, 4, 0, 0, NOW);
    assert.equal(db.prepare('SELECT due FROM cards').get().due - NOW, card.intervals[4]);
  });
  test('höhere Zielquote ergibt kürzere Abstände', () => {
    const c = { id: 1, state: 2, due: NOW, stability: 50, difficulty: 5, scheduled_days: 50, learning_steps: 0, reps: 5, lapses: 0, last_review: NOW - 50 * DAY };
    assert.ok(schedule(c, 0.95, NOW)[3].due < schedule(c, 0.8, NOW)[3].due);
  });
  test('Doppelklick bewertet nur einmal, Rückgängig stellt alles her', () => {
    const d = deck(); note(d);
    const before = db.prepare('SELECT * FROM cards').get();
    assert.equal(answer(db, before.id, 3, 0, 0, NOW), 'ok');
    assert.equal(answer(db, before.id, 3, 0, 0, NOW), 'stale');
    assert.equal(undo(db, NOW), before.id);
    assert.deepEqual(db.prepare('SELECT * FROM cards').get(), before);
    assert.equal(undo(db, NOW), null);
  });
  test('Tageslimits gelten auch über Unterstapel', () => {
    const parent = deck('A'); const child = deck('A::B');
    for (let i = 0; i < 8; i++) note(child, `k${i}`);
    db.prepare('UPDATE decks SET new_per_day=5 WHERE id=?').run(child);
    db.prepare('UPDATE decks SET new_per_day=3 WHERE id=?').run(parent);
    assert.equal(open(child).new, 5);
    assert.equal(open(parent).new, 3);
    answer(db, nextCard(db, parent, NOW).card.id, 4, 0, 0, NOW);
    assert.equal(open(child).new, 4);
    assert.equal(open(parent).new, 2);
    assert.equal(open(parent, NOW + DAY).new, 3);
  });
  test('Gegenrichtung wartet bis morgen', () => {
    const d = deck(); note(d, 'a', { type: 'reversed' });
    assert.equal(open(d).new, 1);
    answer(db, nextCard(db, d, NOW).card.id, 4, 0, 0, NOW);
    assert.equal(open(d).new, 0);
    assert.equal(open(d, NOW + DAY).new, 1);
  });
  test('Lerntag beginnt um 4 Uhr', () => {
    assert.equal(dayStart(new Date(2027, 0, 11, 2).getTime()), new Date(2027, 0, 10, 4).getTime());
  });
  test('Statistik zählt Serie und Vorschau', () => {
    const d = deck(); note(d); note(d, 'c');
    const ids = db.prepare('SELECT id FROM cards').all();
    answer(db, ids[0].id, 4, 0, 0, NOW - DAY);
    answer(db, ids[1].id, 4, 0, 0, NOW);
    const s = stats(db, NOW);
    assert.equal(s.streak, 2);
    assert.equal(s.reviewsToday, 1);
    assert.equal(s.forecast.reduce((a, b) => a + b), 2);
  });
});

describe('Notizen und Stapel', () => {
  test('Lücken hinzufügen behält den Stand der vorhandenen', () => {
    const d = deck(); const id = note(d, '{{c1::x}}', { type: 'cloze' });
    db.prepare('UPDATE cards SET reps=7').run();
    updateNote(db, id, { deckId: d, type: 'cloze', front: '{{c1::x}} {{c2::y}}' }, NOW);
    assert.deepEqual(db.prepare('SELECT ord, reps FROM cards ORDER BY ord').all().map((r) => [r.ord, r.reps]), [[0, 7], [1, 0]]);
  });
  test('Suche findet Umlaute und behandelt % als Zeichen', () => {
    const d = deck(); note(d, '<b>Ärger</b>'); note(d, '100% sicher');
    assert.equal(listNotes(db, { q: 'ärger' }).total, 1);
    assert.equal(listNotes(db, { q: '0%' }).total, 1);
    assert.equal(listNotes(db, { q: '%x' }).total, 0);
  });
  test('Umbenennen nimmt Unterstapel mit', () => {
    const a = deck('A'); deck('A::B'); deck('AB');
    renameDeck(db, a, 'X::A');
    assert.deepEqual(db.prepare('SELECT name FROM decks ORDER BY name').all().map((r) => r.name), ['AB', 'X', 'X::A', 'X::A::B']);
  });
});

describe('Nummern gelöschter Einträge', () => {
  test('neue Karte und neuer Stapel erben nichts', () => {
    const d = deck(); const old = note(d);
    db.prepare('UPDATE decks SET new_per_day=1').run();
    answer(db, nextCard(db, d, NOW).card.id, 3, 0, 0, NOW);
    bulk(db, { ids: [old], action: 'delete' });
    assert.notEqual(note(d, 'neu'), old);
    assert.equal(undo(db, NOW), null);
    db.prepare('DELETE FROM decks').run();
    const e = deck('Neu'); note(e);
    db.prepare('UPDATE decks SET new_per_day=1').run();
    assert.equal(open(e).new, 1);
  });
  test('Migration behält Daten und überspringt Nummern aus alten Antworten', () => {
    const d = mkdtempSync(join(tmpdir(), 'mk-'));
    openDb(d).close();
    rmSync(join(d, 'merkkasten.db'));
    const v1 = new DatabaseSync(join(d, 'merkkasten.db'));
    v1.exec(`${SCHEMA} PRAGMA user_version=1;`);
    const deckId = ensureDeck(v1, 'A::B', NOW);
    insertNote(v1, { deckId, type: 'reversed', front: 'f', back: 'b' }, NOW);
    v1.prepare('INSERT INTO reviews (card_id,note_id,deck_id,ts,rating,state) VALUES (40,30,20,?,3,0)').run(NOW);
    const dump = (x) => ['decks', 'notes', 'cards', 'reviews'].map((t) => x.prepare(`SELECT * FROM ${t}`).all());
    const before = dump(v1);
    v1.close();
    const v2 = openDb(d);
    assert.deepEqual(dump(v2), before);
    assert.ok(readdirSync(join(d, 'backups')).includes('vor-migration-2.db'));
    assert.equal(v2.prepare(`SELECT count(*) n FROM sqlite_master WHERE name IN ('notes_deck','cards_due')`).get().n, 2);
    assert.equal(ensureDeck(v2, 'C', NOW), 21);
    assert.equal(insertNote(v2, { deckId, type: 'basic', front: 'x', back: 'y' }, NOW), 31);
    assert.equal(v2.prepare('SELECT max(id) n FROM cards').get().n, 41);
    v2.prepare('DELETE FROM decks WHERE id=?').run(deckId);
    assert.equal(v2.prepare('SELECT count(*) n FROM cards').get().n, 0);
    v2.close();
    openDb(d).close();
  });
});

describe('Import', () => {
  test('Text: offenes Anführungszeichen verschluckt nichts', () => {
    assert.deepEqual(parseDelimited('eins;a\n"zwei;b\n"drei";c\r\n"Hallo" sagte er;"d"', ';'), [['eins', 'a'], ['"zwei', 'b'], ['drei', 'c'], ['"Hallo" sagte er', 'd']]);
    assert.deepEqual(parseDelimited('"";"a""b"', ';'), [['', 'a"b']]);
  });
  test('Text: Umlaute aus UTF-8, Windows-1252 und UTF-16', () => {
    const bytes = (b) => new Uint8Array(b).buffer;
    assert.equal(decodeText(new TextEncoder().encode('Käse').buffer), 'Käse');
    assert.equal(decodeText(bytes([0x4b, 0xe4, 0x73, 0x65])), 'Käse');
    assert.equal(decodeText(bytes([0xff, 0xfe, 0xe4, 0])), 'ä');
    assert.equal(decodeText(bytes([])), '');
  });
  test('Lückentext behält die Umgebung aus der Vorlage', () => {
    const type = (q, a) => ({ cloze: true, fields: ['Text', 'Titel', 'Extra'], templates: [{ q, a }] });
    const n = { tags: '', flds: '{{c1::x}} y\x1fGeo\x1fmehr' };
    const run = (q, a) => { const [c] = convert(type(q, a), n, []); return [c.front, c.back]; };
    assert.deepEqual(run('{{cloze:Text}}', '{{cloze:Text}}<br>{{Extra}}'), ['{{c1::x}} y', 'mehr']);
    assert.deepEqual(run('<b>{{Titel}}</b> {{cloze:Text}}', '<b>{{Titel}}</b> {{cloze:Text}}<br>{{Extra}}'), ['<b>Geo</b> {{c1::x}} y', 'mehr']);
    assert.deepEqual(run('{{cloze:Text}}<i>{{Titel}}</i>{{hint:Extra}}', '{{cloze:Text}}<i>{{Titel}}</i>{{Extra}}'), ['{{c1::x}} y<i>Geo</i>', 'mehr']);
    assert.deepEqual(run('{{cloze:Text}}', '{{Extra}}'), ['{{c1::x}} y', 'mehr']);
  });
  test('Stapel löschen und neu importieren verdoppelt die Antworten nicht', async () => {
    await importApkg(db, dir, fixture('anki-new.apkg'));
    db.prepare('DELETE FROM decks').run();
    await importApkg(db, dir, fixture('anki-new.apkg'));
    assert.equal(db.prepare('SELECT count(*) n FROM reviews').get().n, 2);
    assert.equal(db.prepare('SELECT count(*) n FROM reviews r JOIN cards c ON c.id=r.card_id AND c.note_id=r.note_id').get().n, 2);
  });
  test('Text: Trennzeichen, Anführungszeichen, HTML wird maskiert', () => {
    assert.deepEqual(parseDelimited('"a;1";"b\n""x"""\nc;d', ';'), [['a;1', 'b\n"x"'], ['c', 'd']]);
    const r = importText(db, { text: '1 < 2;wahr;mathe logik\n;leer', deckName: 'T' });
    assert.deepEqual(r, { added: 1, updated: 0, skipped: 1 });
    const n = listNotes(db, {}).notes[0];
    assert.equal(n.front, '1 &lt; 2');
    assert.deepEqual(n.tags, ['mathe', 'logik']);
  });
  test('Vorlagen mit Bedingungen und Filtern', () => {
    const v = { A: 'x', B: '' };
    assert.equal(renderTemplate('{{#A}}[{{text:A}}{{^B}}!{{/B}}]{{/A}}{{#B}}nein{{/B}}{{type:A}}', v), '[x!]');
  });
  for (const file of ['anki-new.apkg', 'anki-legacy.apkg']) {
    test(`${file}: Karten, Bild, Formel und Lernstand`, async () => {
      const r = await importApkg(db, dir, fixture(file));
      assert.deepEqual(r, { added: 4, updated: 0, skipped: 0, media: 1, decks: 2 });
      const notes = listNotes(db, {}).notes;
      const by = (t) => notes.find((n) => n.front.includes(t));
      assert.equal(by('Hund').deck, 'Sprachen::Spanisch');
      assert.match(by('Hund').back, /^el perro <img src="\/media\/[0-9a-f]{32}\.png">$/);
      assert.deepEqual(by('Hund').tags, ['tiere']);
      assert.equal(by('Katze').type, 'reversed');
      assert.equal(by('Hauptstadt').cards, 2);
      assert.equal(by('Hauptstadt').back, 'Südamerika');
      assert.equal(by('Formel').back, '\\(\\frac{a}{b}\\)');
      assert.equal(readdirSync(join(dir, 'media')).length, 1);
      assert.equal(readdirSync(join(dir, 'tmp')).length, 0);
      const states = db.prepare('SELECT state FROM cards WHERE state>0 ORDER BY state').all().map((c) => c.state);
      assert.deepEqual(states, [1, 2]);
      assert.equal(db.prepare('SELECT count(*) n FROM reviews').get().n, 2);
      assert.deepEqual(await importApkg(db, dir, fixture(file)), { added: 0, updated: 4, skipped: 0, media: 1, decks: 0 });
      assert.equal(db.prepare('SELECT count(*) n FROM cards WHERE state>0').get().n, 2);
    });
  }
  test('Unsinn wird verständlich abgelehnt', async () => {
    await assert.rejects(importApkg(db, dir, new URL(import.meta.url).pathname), /kein gültiges Anki-Paket/);
  });
});

test('Sicherung läuft einmal pro Tag und behält sieben', () => {
  for (let i = 0; i < 9; i++) dailyBackup(db, dir, new Date(NOW + i * DAY));
  dailyBackup(db, dir, new Date(NOW + 8 * DAY));
  assert.equal(readdirSync(join(dir, 'backups')).length, 7);
});

describe('HTTP', () => {
  let server; let base; let httpDir;
  before(async () => {
    httpDir = mkdtempSync(join(tmpdir(), 'mk-'));
    server = createApp({ db: openDb(httpDir), dataDir: httpDir, password: 'geheim', maxUploadMb: 5 });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server.closeAllConnections(); server.close(); rmSync(httpDir, { recursive: true }); });
  let cookie = '';
  const call = (path, opt = {}) => fetch(base + path, { ...opt, headers: { cookie, ...(typeof opt.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...opt.headers } });

  test('verlangt das Passwort und schützt vor fremden Seiten', async () => {
    assert.equal((await call('/api/decks')).status, 401);
    assert.equal((await call('/media/x.png')).status, 401);
    assert.equal((await call('/api/login', { method: 'POST', body: '{"password":"falsch"}' })).status, 401);
    const ok = await call('/api/login', { method: 'POST', body: '{"password":"geheim"}' });
    cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('/api/decks')).status, 200);
    assert.equal((await call('/api/decks', { method: 'POST', body: '{"name":"X"}', headers: { origin: 'http://boese.example' } })).status, 403);
  });
  test('Ablauf vom Stapel bis zur Antwort', async () => {
    const { id } = await (await call('/api/decks', { method: 'POST', body: '{"name":"Web"}' })).json();
    const bad = await call('/api/notes', { method: 'POST', body: JSON.stringify({ deckId: id, type: 'basic', front: '<br>', back: 'x' }) });
    assert.equal(bad.status, 400);
    await call('/api/notes', { method: 'POST', body: JSON.stringify({ deckId: id, type: 'basic', front: 'F', back: 'B', tags: 'a b' }) });
    const s = await (await call(`/api/study/${id}`)).json();
    const n = await (await call(`/api/cards/${s.card.id}/answer`, { method: 'POST', body: JSON.stringify({ rating: 3, reps: 0, deck: String(id) }) })).json();
    assert.equal(n.counts.learn, 1);
    assert.equal(n.canUndo, true);
    assert.match(await (await call('/api/export/all')).text(), /"Web"\t"F"\t"B"\t"a b"/);
  });
  test('Paket hochladen, Bild ausliefern, Dateien ausserhalb bleiben zu', async () => {
    const r = await (await call('/api/import/apkg', { method: 'POST', body: readFileSync(fixture('anki-new.apkg')) })).json();
    assert.equal(r.added, 4);
    const { notes } = await (await call('/api/notes?q=hund')).json();
    const img = await call(/src="([^"]+)"/.exec(notes[0].back)[1], { headers: { range: 'bytes=0-3' } });
    assert.equal(img.status, 206);
    assert.equal(img.headers.get('content-type'), 'image/png');
    for (const p of ['/..%2fpackage.json', '/media/..%2fmerkkasten.db', '/vendor/katex/..%2f..%2fpackage.json']) assert.equal((await call(p)).status, 404);
    const big = await call('/api/media?name=x.html', { method: 'POST', body: Buffer.from('x') });
    assert.equal(big.status, 400);
  });
  test('Sicherung ist eine lesbare Datenbank', async () => {
    const b = Buffer.from(await (await call('/api/backup')).arrayBuffer());
    assert.equal(b.subarray(0, 15).toString(), 'SQLite format 3');
  });
});
