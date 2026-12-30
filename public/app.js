import { cardsView } from './cards.js';
import { decksView } from './decks.js';
import { settingsView } from './settings.js';
import { statsView } from './stats.js';
import { studyView } from './study.js';
import { api, attempt, h, toast } from './ui.js';

const root = document.getElementById('view');
const header = document.querySelector('header.top');
let cleanup;
let session;
let run = 0;

const ROUTES = [
  [/^\/$/, 'decks', 'Stapel', decksView],
  [/^\/lernen\/(all|\d+)$/, 'decks', 'Lernen', studyView],
  [/^\/karten$/, 'cards', 'Karten', cardsView],
  [/^\/statistik$/, 'stats', 'Statistik', statsView],
  [/^\/einstellungen$/, 'settings', 'Einstellungen', settingsView],
];

async function show() {
  const mine = ++run;
  cleanup?.();
  cleanup = undefined;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const [path, query = ''] = (location.hash.slice(1) || '/').split('?');
  const found = ROUTES.map(([re, ...r]) => [re.exec(path), ...r]).find(([m]) => m);
  if (!found) { location.hash = '#/'; return; }
  const [match, nav, title, view] = found;
  header.hidden = false;
  document.body.dataset.view = view === studyView ? 'study' : nav;
  document.title = `${title} · Merkkasten`;
  for (const a of header.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  // Jede Ansicht zeichnet in ein eigenes Element. Kommt eine alte Antwort spät, stört sie nicht.
  const box = h('div.view');
  root.replaceChildren(box);
  window.scrollTo(0, 0);
  const done = await attempt(() => view(box, match[1] ?? new URLSearchParams(query), session));
  if (mine === run) cleanup = done; else done?.();
}

function loginView() {
  cleanup?.();
  cleanup = undefined;
  header.hidden = true;
  document.body.dataset.view = 'login';
  if (document.querySelector('.login')) return;
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const error = h('p.form-error', { role: 'alert' });
  root.replaceChildren(h('form.login', {
    onsubmit: async (e) => {
      e.preventDefault();
      try { await api('/login', { body: { password: password.value } }); start(); } catch (x) { error.textContent = x.message; password.select(); }
    },
  }, h('h1', 'Merkkasten'), h('label.field', h('span.label', 'Passwort'), password), error, h('button.primary', { type: 'submit' }, 'Anmelden')));
  password.focus();
}

async function start() {
  try { session = await api('/session'); } catch (e) {
    root.replaceChildren(h('div.done', h('h1', 'Keine Verbindung'), h('p', e.message), h('button.primary', { onclick: start }, 'Nochmals versuchen')));
    return;
  }
  if (!session.signedIn) return loginView();
  show();
}

window.addEventListener('hashchange', show);
window.addEventListener('signed-out', loginView);
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message ?? 'Unerwarteter Fehler', true));
start();
