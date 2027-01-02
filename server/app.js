import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { snapshot, tx } from './db.js';
import { importApkg } from './import-apkg.js';
import { exportText, importText } from './import-text.js';
import { isMedia, MEDIA_TYPES, saveMedia } from './media.js';
import {
  bulk, ensureDeck, getNote, insertNote, listNotes, listTags, renameDeck, subtree, updateNote, UserError, validateNote,
} from './notes.js';
import { answer, buildTree, cardById, countsOf, nextCard, stats, undo } from './study.js';
import { createUpdater, trustedOrigin } from './update.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = join(ROOT, 'node_modules');
const STATIC = {
  '/vendor/font/': join(MODULES, '@fontsource-variable/atkinson-hyperlegible-next'),
  '/vendor/katex/': join(MODULES, 'katex/dist'),
  '/vendor/dompurify/': join(MODULES, 'dompurify/dist'),
  '/': join(ROOT, 'public'),
};
const TYPES = {
  ...MEDIA_TYPES, '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
  + "font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

export function createApp({ db, dataDir, password = '', maxUploadMb = 1024, version = '', updateDir = join(dataDir, 'update'), updateHosts = [] }) {
  const auth = createAuth(db, password);
  const updater = createUpdater({ db, dataDir, updateDir });
  const routes = [];
  const route = (method, path, handler) => {
    const names = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, names, handler });
  };

  const deckId = (v) => {
    const id = Number(v);
    if (!db.prepare('SELECT 1 FROM decks WHERE id=?').get(id)) throw new UserError('Diesen Stapel gibt es nicht mehr.', 404);
    return id;
  };
  const scope = (v) => (v === 'all' || v === undefined || v === null ? null : deckId(v));
  const noteInput = (b) => {
    const note = { type: b.type, front: String(b.front ?? ''), back: String(b.back ?? ''), tags: b.tags ?? '', deckId: deckId(b.deckId) };
    validateNote(note);
    return note;
  };

  /* ---------- Stapel ---------- */

  const deckView = (n) => ({
    id: n.id, name: n.name, label: n.name.split('::').at(-1), total: n.totalAll, counts: countsOf(n.open),
    newPerDay: n.new_per_day, reviewsPerDay: n.reviews_per_day, retention: n.retention, children: n.children.map(deckView),
  });
  route('GET', '/api/decks', () => ({ decks: buildTree(db).roots.map(deckView) }));
  route('POST', '/api/decks', ({ body }) => tx(db, () => ({ id: ensureDeck(db, body.name) })));
  route('PATCH', '/api/decks/:id', ({ params, body }) => tx(db, () => {
    const id = deckId(params.id);
    if (body.name !== undefined) renameDeck(db, id, body.name);
    const num = (v, min, max, label) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) throw new UserError(`${label}: erlaubt sind Werte von ${min} bis ${max}.`);
      return n;
    };
    if (body.newPerDay !== undefined) db.prepare('UPDATE decks SET new_per_day=? WHERE id=?').run(Math.round(num(body.newPerDay, 0, 9999, 'Neue Karten')), id);
    if (body.reviewsPerDay !== undefined) db.prepare('UPDATE decks SET reviews_per_day=? WHERE id=?').run(Math.round(num(body.reviewsPerDay, 0, 9999, 'Wiederholungen')), id);
    if (body.retention !== undefined) db.prepare('UPDATE decks SET retention=? WHERE id=?').run(num(body.retention, 0.7, 0.97, 'Zielquote'), id);
    return { ok: true };
  }));
  route('DELETE', '/api/decks/:id', ({ params }) => tx(db, () => {
    for (const d of subtree(db, deckId(params.id))) db.prepare('DELETE FROM decks WHERE id=?').run(d.id);
    return { ok: true };
  }));

  /* ---------- Lernen ---------- */

  route('GET', '/api/study/:deck', ({ params }) => nextCard(db, scope(params.deck)));
  route('POST', '/api/cards/:id/answer', ({ params, body }) => {
    if (![1, 2, 3, 4].includes(body.rating)) throw new UserError('Ungültige Bewertung.');
    const scopeId = scope(body.deck);
    answer(db, Number(params.id), body.rating, Math.max(0, Number(body.duration) || 0), body.reps);
    return nextCard(db, scopeId);
  });
  route('POST', '/api/undo', ({ body }) => {
    const id = undo(db);
    const next = nextCard(db, scope(body.deck));
    if (id) next.card = cardById(db, id); // Genau die zurückgenommene Karte wieder zeigen.
    return next;
  });
  route('POST', '/api/cards/:id/suspend', ({ params, body }) => {
    db.prepare('UPDATE cards SET suspended=1 WHERE id=?').run(Number(params.id));
    return nextCard(db, scope(body.deck));
  });
  route('GET', '/api/cards/:id', ({ params }) => {
    if (!db.prepare('SELECT 1 FROM cards WHERE id=?').get(Number(params.id))) throw new UserError('Diese Karte gibt es nicht mehr.', 404);
    return cardById(db, Number(params.id));
  });

  /* ---------- Karten ---------- */

  route('GET', '/api/notes', ({ query }) => listNotes(db, {
    q: query.get('q') ?? '', tag: query.get('tag') ?? '', state: query.get('state') ?? '',
    deckId: Number(query.get('deck')) || null, offset: Math.max(0, Number(query.get('offset')) || 0),
  }));
  route('GET', '/api/notes/:id', ({ params }) => getNote(db, Number(params.id)));
  route('POST', '/api/notes', ({ body }) => tx(db, () => ({ id: insertNote(db, noteInput(body)) })));
  route('PATCH', '/api/notes/:id', ({ params, body }) => tx(db, () => { updateNote(db, Number(params.id), noteInput(body)); return { ok: true }; }));
  route('POST', '/api/notes/bulk', ({ body }) => {
    if (body.action === 'move') deckId(body.deckId);
    bulk(db, body);
    return { ok: true };
  });
  route('GET', '/api/tags', () => ({ tags: listTags(db) }));
  route('GET', '/api/stats', () => stats(db));

  /* ---------- Dateien ---------- */

  const receive = async (req, target) => {
    let size = 0;
    const limit = maxUploadMb * 1024 ** 2;
    const meter = new Transform({
      transform(c, _e, done) { size += c.length; done(size > limit ? new UserError(`Die Datei ist grösser als ${maxUploadMb} MB.`, 413) : null, c); },
    });
    await pipeline(req, meter, createWriteStream(target));
  };
  route('POST', '/api/media', async ({ req, query }) => {
    const name = query.get('name') ?? '';
    if (!isMedia(name)) throw new UserError('Dieses Dateiformat wird nicht unterstützt.');
    return { url: `/media/${saveMedia(dataDir, await readBody(req, 50 * 1024 ** 2), name)}` };
  });
  route('POST', '/api/import/apkg', async ({ req, query }) => {
    const file = join(dataDir, 'tmp', `upload-${randomUUID()}`);
    try {
      await receive(req, file);
      return await importApkg(db, dataDir, file, { withProgress: query.get('progress') !== '0' });
    } finally {
      rmSync(file, { force: true });
    }
  });
  route('POST', '/api/import/text', ({ body }) => importText(db, { ...body, deckId: body.deckId ? deckId(body.deckId) : null }));
  route('GET', '/api/export/:deck', ({ params, res }) => {
    const id = scope(params.deck);
    const decks = id === null ? db.prepare('SELECT id FROM decks ORDER BY name').all() : subtree(db, id);
    const text = exportText(db, decks.map((d) => d.id));
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="karten.txt"' });
    res.end(text);
  });
  route('GET', '/api/backup', async ({ res }) => {
    const file = join(dataDir, 'tmp', `backup-${randomUUID()}.db`);
    try {
      snapshot(db, file);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.sqlite3', 'Content-Length': statSync(file).size,
        'Content-Disposition': `attachment; filename="merkkasten-${new Date().toISOString().slice(0, 10)}.db"`,
      });
      await pipeline(createReadStream(file), res);
    } finally {
      rmSync(file, { force: true });
    }
  });

  /* ---------- Update ---------- */

  route('GET', '/api/update', () => updater.status());
  route('POST', '/api/update', ({ req, body }) => {
    // Der eigene Header erzwingt bei fremden Seiten eine Vorabfrage, die hier scheitert.
    if (req.headers['x-merkkasten-update'] !== '1' || !req.headers.origin) throw new UserError('Anfrage von einer fremden Seite abgelehnt.', 403);
    if (!trustedOrigin(req.headers.origin, updateHosts)) {
      throw new UserError('Updates gehen nur über eine Adresse im eigenen Netz. Weitere Namen kannst du mit UPDATE_HOSTS erlauben.', 403);
    }
    return updater.request(body.action);
  });

  /* ---------- HTTP ---------- */

  async function readBody(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      if ((size += c.length) > limit) throw new UserError('Die Datei ist zu gross.', 413);
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  function json(res, status, data, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(data));
  }

  function sendFile(req, res, base, path, headers) {
    const file = normalize(join(base, path));
    if (!file.startsWith(base + sep)) return json(res, 404, { error: 'Nicht gefunden' });
    let info;
    try { info = statSync(file); } catch { /* unten behandelt */ }
    if (!info?.isFile()) return json(res, 404, { error: 'Nicht gefunden' });
    const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
    const common = { ETag: etag, 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', ...headers };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, common); return res.end(); }
    let start = 0; let end = info.size - 1; let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2])) { // Safari spielt Audio nur mit Range-Antworten ab.
      if (range[1]) { start = +range[1]; if (range[2]) end = Math.min(end, +range[2]); } else start = Math.max(0, info.size - +range[2]);
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); return res.end(); }
      status = 206;
      common['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
    }
    res.writeHead(status, { ...common, 'Content-Length': Math.max(0, end - start + 1) });
    if (req.method === 'HEAD' || !info.size) return res.end();
    pipeline(createReadStream(file, { start, end }), res).catch(() => {});
  }

  // Schreibzugriffe von fremden Webseiten abweisen, auch wenn kein Passwort gesetzt ist.
  function foreignOrigin(req) {
    const { origin } = req.headers;
    if (!origin) return false;
    let host;
    try { host = new URL(origin).host; } catch { return true; }
    return host !== req.headers.host && host !== req.headers['x-forwarded-host'];
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = decodeURIComponent(url.pathname);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');

    if (path === '/api/health') return json(res, 200, { ok: true });
    if (path.startsWith('/api/')) {
      if (req.method !== 'GET' && foreignOrigin(req)) throw new UserError('Anfrage von einer fremden Seite abgelehnt.', 403);
      if (path === '/api/session' && req.method === 'GET') return json(res, 200, { signedIn: auth.check(req), protected: auth.enabled, version });
      if (path === '/api/login' && req.method === 'POST') {
        const { password: attempt = '' } = JSON.parse((await readBody(req, 10_000)).toString() || '{}');
        const cookie = auth.login(req.socket.remoteAddress, attempt);
        if (cookie === 'locked') throw new UserError('Zu viele Versuche. Warte 15 Minuten und probiere es dann nochmals.', 429);
        if (!cookie) throw new UserError('Das Passwort stimmt nicht.', 401);
        return json(res, 200, { ok: true }, { 'Set-Cookie': cookie });
      }
      if (!auth.check(req)) throw new UserError('Bitte melde dich an.', 401);
      if (path === '/api/logout' && req.method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': auth.logout });

      for (const r of routes) {
        const m = r.method === req.method && r.pattern.exec(path);
        if (!m) continue;
        const params = Object.fromEntries(r.names.map((n, i) => [n, m[i + 1]]));
        const isJson = (req.headers['content-type'] ?? '').startsWith('application/json');
        const body = isJson ? JSON.parse((await readBody(req, 60 * 1024 ** 2)).toString() || '{}') : {};
        const result = await r.handler({ req, res, params, body, query: url.searchParams });
        if (!res.headersSent) json(res, 200, result ?? null);
        return;
      }
      throw new UserError('Nicht gefunden', 404);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new UserError('Nicht erlaubt', 405);
    if (path.startsWith('/media/')) {
      if (!auth.check(req)) throw new UserError('Bitte melde dich an.', 401);
      return sendFile(req, res, join(dataDir, 'media'), path.slice(7), {
        'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      });
    }
    const prefix = Object.keys(STATIC).find((p) => path.startsWith(p));
    const file = path === '/' ? 'index.html' : path.slice(prefix.length);
    return sendFile(req, res, STATIC[prefix], file, { 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP });
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      const known = e instanceof UserError;
      const bad = e instanceof SyntaxError || e instanceof URIError;
      if (!known && !bad && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(e);
      if (res.headersSent) return res.destroy();
      json(res, known ? e.status : bad ? 400 : 500, { error: known ? e.message : bad ? 'Ungültige Anfrage' : 'Auf dem Server ist ein Fehler aufgetreten.' });
    });
  });
}
