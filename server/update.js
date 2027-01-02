import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { snapshot } from './db.js';
import { UserError } from './notes.js';

// Die App hat bewusst keinen Zugriff auf Docker oder den Host. Sie legt nur eine
// Anforderung ab («check» oder «install»), die deploy/update.sh auf dem Host ausführt.

const PICKUP_MS = 2 * 60_000;
const STUCK_MS = 30 * 60_000;
const LOCAL = /\.(ts\.net|local|lan|internal|home\.arpa)$/;

// Gegen DNS-Rebinding: Eine fremde Webseite kann ihren eigenen Namen auf diesen
// Server zeigen lassen. Update-Aufträge gelten darum nur für Adressen im eigenen Netz.
export function trustedOrigin(origin, extraHosts = []) {
  let host;
  try { host = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return false; }
  return isIP(host) > 0 || !host.includes('.') || LOCAL.test(host) || extraHosts.includes(host);
}

export function createUpdater({ db, dataDir, updateDir }) {
  const requestFile = join(updateDir, 'request', 'request');
  const statusFile = join(updateDir, 'status', 'status');

  const pending = () => {
    try {
      return { action: readFileSync(requestFile, 'utf8').trim(), since: statSync(requestFile).mtimeMs };
    } catch { return null; }
  };

  function status(now = Date.now()) {
    let text;
    try { text = readFileSync(statusFile, 'utf8'); } catch { return { configured: false }; }
    const fields = { changes: [] };
    for (const line of text.split('\n')) {
      const at = line.indexOf('=');
      if (at < 0) continue;
      const [key, value] = [line.slice(0, at), line.slice(at + 1)];
      if (key === 'change') fields.changes.push(value); else fields[key] = value;
    }
    const request = pending();
    let { state = 'idle', error = '' } = fields;
    if (state !== 'idle' && state !== 'failed' && now - Number(fields.since) * 1000 > STUCK_MS) {
      [state, error] = ['failed', 'Das Update wurde nicht fertig. Das Protokoll steht auf dem Server: journalctl -u merkkasten-update'];
    } else if (request && now - request.since > PICKUP_MS && (state === 'idle' || state === 'failed')) {
      [state, error] = ['failed', 'Der Updater auf dem Server antwortet nicht. Prüfe: systemctl status merkkasten-update.path'];
    }
    return {
      configured: true, state, error,
      pending: request && state !== 'failed' ? request.action : null,
      installed: fields.installed ?? '', latest: fields.latest ?? '', behind: Number(fields.behind) || 0,
      checkedAt: (Number(fields.checked) || 0) * 1000, changes: fields.changes,
    };
  }

  // Vor jedem Update den Stand sichern, falls die neue Version die Datenbank umbaut.
  function backup(now = new Date()) {
    const dir = join(dataDir, 'backups');
    snapshot(db, join(dir, `vor-update-${now.toISOString().replace(/[:.]/g, '-')}.db`));
    for (const f of readdirSync(dir).filter((n) => n.startsWith('vor-update-')).sort().slice(0, -3)) rmSync(join(dir, f), { force: true });
  }

  function request(action) {
    if (action !== 'check' && action !== 'install') throw new UserError('Ungültige Anfrage.');
    if (!existsSync(statusFile)) throw new UserError('Der Updater ist auf dem Server nicht eingerichtet.', 409);
    const current = status();
    if (current.state === 'installing' || current.pending === 'install') return current;
    if (action === 'install') backup();
    try {
      writeFileSync(`${requestFile}.tmp`, `${action}\n`);
      renameSync(`${requestFile}.tmp`, requestFile);
    } catch (e) {
      console.error('Update-Anforderung fehlgeschlagen:', e.message);
      throw new UserError('Der Update-Ordner ist nicht beschreibbar. Führe deploy/install-updater.sh auf dem Server aus.', 500);
    }
    return status();
  }

  return { status, request };
}
