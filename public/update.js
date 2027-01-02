import { api, h, plural, toast } from './ui.js';

const STALE = 10 * 60_000;
const post = (action) => api('/update', { body: { action }, headers: { 'X-Merkkasten-Update': '1' } });

// Abschnitt «Update» in den Einstellungen.
export function updateSection(version) {
  const box = h('div');
  const section = h('section', h('h2', 'Update'), box);
  let installing = false;
  let timer;

  const button = (label, action, primary) => h(primary ? 'button.primary' : 'button', {
    type: 'button', onclick: async (e) => {
      e.target.disabled = true;
      try { installing = action === 'install'; show(await post(action)); } catch (x) { installing = false; e.target.disabled = false; toast(x.message, true); }
    },
  }, label);

  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!section.isConnected) return;
      try { show(await api('/update')); } catch { later(); } // Während des Neustarts ist der Server kurz weg.
    }, 2000);
  };

  function show(u) {
    if (!u.configured) {
      box.replaceChildren(h('p', `Version ${version}. Damit du hier aktualisieren kannst, führe einmal auf dem Server im Merkkasten-Ordner aus:`), h('p', h('code', 'sudo deploy/install-updater.sh')));
      return;
    }
    const busy = u.pending ?? (u.state === 'checking' ? 'check' : u.state === 'installing' ? 'install' : null);
    if (busy) {
      installing ||= busy === 'install';
      box.replaceChildren(h('p', { role: 'status' }, installing ? 'Update läuft. Die App startet gleich neu, das dauert ein paar Minuten.' : 'Suche nach Updates …'));
      later();
      return;
    }
    if (installing && u.state !== 'failed') { location.reload(); return; }
    installing = false;
    const checked = u.checkedAt ? ` Zuletzt geprüft: ${new Date(u.checkedAt).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' })}.` : '';
    box.replaceChildren(
      u.state === 'failed' ? h('p.form-error', { role: 'alert' }, u.error) : '',
      h('p', `Version ${version} (${u.installed}). ${u.behind ? `${plural(u.behind, 'neue Änderung', 'neue Änderungen')} verfügbar.` : 'Du bist auf dem neusten Stand.'}${checked}`),
      u.behind ? h('ul', u.changes.map((c) => h('li', c))) : '',
      h('div.actions.start', u.behind ? button('Jetzt aktualisieren', 'install', true) : '', button('Nach Updates suchen', 'check')));
  }

  (async () => {
    try {
      const u = await api('/update');
      const idle = u.configured && u.state === 'idle' && !u.pending;
      show(idle && Date.now() - u.checkedAt > STALE ? await post('check') : u);
    } catch (x) { box.replaceChildren(h('p.form-error', x.message)); }
  })();
  return section;
}
