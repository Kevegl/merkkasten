import { readFileSync } from 'node:fs';
import { createApp } from './app.js';
import { dailyBackup, openDb } from './db.js';

const { PORT = '8080', DATA_DIR = './data', APP_PASSWORD = '', MAX_UPLOAD_MB = '1024', UPDATE_DIR, UPDATE_HOSTS = '' } = process.env;
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const db = openDb(DATA_DIR);
const backup = () => {
  try { dailyBackup(db, DATA_DIR); } catch (e) { console.error('Sicherung fehlgeschlagen:', e.message); }
};
backup();
setInterval(backup, 3_600_000).unref();

const server = createApp({
  db, dataDir: DATA_DIR, password: APP_PASSWORD, maxUploadMb: Number(MAX_UPLOAD_MB), version,
  updateDir: UPDATE_DIR, updateHosts: UPDATE_HOSTS.toLowerCase().split(',').map((h) => h.trim()).filter(Boolean),
});
server.requestTimeout = 30 * 60_000; // Grosse Pakete über langsames WLAN
server.listen(Number(PORT), () => {
  console.log(`Merkkasten ${version} läuft auf Port ${PORT}${APP_PASSWORD ? '' : ' (ohne Passwort)'}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
