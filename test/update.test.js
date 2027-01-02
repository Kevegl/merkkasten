import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { trustedOrigin } from '../server/update.js';

test('Update-Aufträge nur über Adressen im eigenen Netz', () => {
  for (const ok of ['http://192.168.1.5:8095', 'http://[fd7a::1]:8095', 'http://docker:8095', 'https://docker.beispiel.ts.net', 'http://karten.lan', 'http://localhost']) assert.ok(trustedOrigin(ok), ok);
  for (const no of ['http://boese.example', 'http://192.168.1.5.boese.example', 'null']) assert.ok(!trustedOrigin(no), no);
  assert.ok(trustedOrigin('https://karten.example.org', ['karten.example.org']));
});

// Spielt den ganzen Weg durch: App legt die Anforderung ab, das Skript auf dem Host führt sie aus.
describe('Update', { skip: process.platform !== 'linux' }, () => {
  let root; let server; let base; let host; let origin;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  const commit = (subject) => {
    writeFileSync(join(origin, 'datei'), subject);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', subject);
  };
  const runUpdater = (env = {}) => {
    try {
      execFileSync(join(host, 'deploy/update.sh'), { env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, DOCKER_LOG: join(root, 'docker.log'), ...env }, stdio: 'pipe' });
    } catch (e) { return e.status; }
    return 0;
  };
  const status = async () => (await fetch(`${base}/api/update`)).json();
  const post = (action, headers = {}) => fetch(`${base}/api/update`, {
    method: 'POST', body: JSON.stringify({ action }),
    headers: { 'Content-Type': 'application/json', 'X-Merkkasten-Update': '1', Origin: base, ...headers },
  });

  before(async () => {
    root = mkdtempSync(join(tmpdir(), 'mk-up-'));
    origin = join(root, 'origin'); host = join(root, 'host');
    mkdirSync(join(origin, 'deploy'), { recursive: true });
    mkdirSync(join(root, 'bin'));
    // Falsches Docker: schreibt mit und scheitert auf Wunsch.
    writeFileSync(join(root, 'bin/docker'), '#!/bin/sh\necho "$*" >> "$DOCKER_LOG"\n[ "$FAIL" != "$2" ]\n');
    chmodSync(join(root, 'bin/docker'), 0o755);
    cpSync(new URL('../deploy/update.sh', import.meta.url), join(origin, 'deploy/update.sh'));
    writeFileSync(join(origin, '.gitignore'), '/update/\n');
    git(origin, 'init', '-qb', 'main');
    commit('Erster Stand');
    git(root, 'clone', '-q', origin, host);
    mkdirSync(join(host, 'update/request'), { recursive: true });
    const dataDir = join(root, 'data');
    server = createApp({ db: openDb(dataDir), dataDir, updateDir: join(host, 'update') });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });

  test('meldet, wenn nichts eingerichtet ist', async () => {
    assert.deepEqual(await status(), { configured: false });
    assert.equal((await post('check')).status, 409);
  });
  test('prüfen zeigt neue Änderungen', async () => {
    writeFileSync(join(host, 'update/request/request'), 'check\n');
    assert.equal(runUpdater(), 0);
    commit('Neue Funktion = gut');
    assert.equal((await (await post('check')).json()).pending, 'check');
    assert.equal(runUpdater(), 0);
    const s = await status();
    assert.deepEqual([s.state, s.pending, s.behind, s.changes], ['idle', null, 1, ['Neue Funktion = gut']]);
    assert.ok(!existsSync(join(host, 'update/request/request')));
  });
  test('weist fremde Seiten ab', async () => {
    assert.equal((await post('install', { Origin: 'http://boese.example' })).status, 403);
    assert.equal((await post('install', { 'X-Merkkasten-Update': '' })).status, 403);
    assert.ok(!existsSync(join(host, 'update/request/request')));
  });
  test('ein gescheiterter Bau lässt die Änderung offen', async () => {
    await post('install');
    assert.equal(runUpdater({ FAIL: 'build' }), 1);
    const s = await status();
    assert.equal(s.state, 'failed');
    assert.match(s.error, /bisherige Version läuft weiter/);
    assert.equal(s.behind, 1);
    assert.equal(git(host, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'HEAD~1'));
  });
  test('installiert und sichert vorher die Datenbank', async () => {
    assert.equal((await post('install')).status, 200);
    assert.ok(readdirSync(join(root, 'data/backups')).some((f) => f.startsWith('vor-update-')));
    assert.equal(runUpdater(), 0);
    const s = await status();
    assert.deepEqual([s.state, s.behind, s.installed], ['idle', 0, git(origin, 'rev-parse', 'HEAD').slice(0, 7)]);
    assert.match(readFileSync(join(root, 'docker.log'), 'utf8'), /compose up -d --no-build --wait/);
  });
  test('führt nichts aus der Anforderung aus', () => {
    writeFileSync(join(host, 'update/request/request'), '$(touch /tmp/nein)\n');
    rmSync(join(root, 'docker.log'), { force: true });
    assert.equal(runUpdater(), 0);
    assert.ok(!existsSync(join(root, 'docker.log')));
    assert.ok(!existsSync(join(host, 'update/request/request')));
  });
});
