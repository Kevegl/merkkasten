import { importDialog } from './decks.js';
import { api, attempt, h } from './ui.js';
import { updateSection } from './update.js';

const KEYS = [['Leertaste', 'Antwort zeigen, danach «Gut»'], ['1 – 4', 'Nochmal, Schwer, Gut, Einfach'], ['Z', 'Letzte Antwort zurücknehmen'], ['E', 'Karte bearbeiten'], ['A', 'Karte aussetzen'], ['Strg + Enter', 'Karte im Editor speichern']];

export async function settingsView(root, _query, session) {
  const theme = localStorage.getItem('theme') ?? 'auto';
  const pick = ([value, label]) => h('button', {
    type: 'button', 'aria-pressed': String(value === theme), onclick: () => {
      if (value === 'auto') { localStorage.removeItem('theme'); delete document.documentElement.dataset.theme; } else { localStorage.setItem('theme', value); document.documentElement.dataset.theme = value; }
      settingsView(root, _query, session);
    },
  }, label);
  root.replaceChildren(
    h('h1', 'Einstellungen'),
    h('section', h('h2', 'Darstellung'), h('div.segmented', [['auto', 'Wie System'], ['light', 'Hell'], ['dark', 'Dunkel']].map(pick))),
    h('section', h('h2', 'Daten'),
      h('p', 'Die Sicherung enthält alle Karten und den ganzen Lernstand, aber keine Bilder und Töne. Der Server legt ausserdem jeden Tag eine Sicherung an und behält die letzten sieben.'),
      h('div.actions.start', h('a.button', { href: '/api/backup', download: '' }, 'Sicherung herunterladen'), h('a.button', { href: '/api/export/all', download: '' }, 'Karten als Text exportieren'),
        h('button', { type: 'button', onclick: async () => { const r = await attempt(() => api('/decks')); if (r) importDialog(r.decks, () => { location.hash = '#/'; }); } }, 'Importieren'))),
    h('section', h('h2', 'Tasten'), h('dl.keys', KEYS.map(([k, t]) => h('div', h('dt', h('kbd', k)), h('dd', t))))),
    updateSection(session.version),
    session.protected ? h('section', h('h2', 'Anmeldung'), h('button', { type: 'button', onclick: async () => { await attempt(() => api('/logout', { method: 'POST' })); location.reload(); } }, 'Abmelden')) : '',
    h('p.hint', `Merkkasten ${session.version}. Unabhängiges Projekt, nicht mit Anki verbunden. Lernplanung mit FSRS.`));
}
