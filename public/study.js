import { openEditor } from './editor.js';
import { api, attempt, content, deckName, faces, h, interval, toast } from './ui.js';

const GRADES = [[1, 'Nochmal'], [2, 'Schwer'], [3, 'Gut'], [4, 'Einfach']];
const KIND = { 0: 'new', 1: 'learn', 2: 'review', 3: 'learn' };

export async function studyView(root, deck) {
  let state;
  let revealed = false;
  let shownAt = 0;
  let busy = false;
  let timer;

  const run = async (fn) => {
    if (busy) return;
    busy = true;
    const next = await attempt(fn);
    busy = false;
    if (next) { state = next; revealed = false; draw(); }
  };
  const load = () => run(() => api(`/study/${deck}`));
  const grade = (rating) => run(() => api(`/cards/${state.card.id}/answer`, {
    body: { rating, deck, reps: state.card.reps, duration: Math.round(performance.now() - shownAt) },
  }));
  const undo = () => run(async () => { const s = await api('/undo', { body: { deck } }); toast('Letzte Antwort zurückgenommen'); return s; });
  const suspend = () => run(async () => {
    const s = await api(`/cards/${state.card.id}/suspend`, { body: { deck } });
    toast('Karte ausgesetzt. Unter «Karten» kannst du sie wieder aktivieren.');
    return s;
  });
  const edit = () => openEditor({
    noteId: state.card.noteId,
    onSaved: async () => {
      const card = await api(`/cards/${state.card.id}`).catch(() => null);
      if (card) { state.card = card; draw(); } else load();
    },
  });
  const reveal = () => { revealed = true; draw(); };

  function countLine() {
    const kind = state.card ? KIND[state.card.state] : '';
    return h('p.counts', { 'aria-label': 'Noch offen' }, [['new', 'neu'], ['learn', 'lernen'], ['review', 'wiederholen']].map(([k, label]) =>
      h(`span.${k}`, { 'aria-current': k === kind ? 'true' : null }, h('b', String(state.counts[k])), ` ${label}`)));
  }

  function draw() {
    clearTimeout(timer);
    if (!state.card) return drawDone();
    const { card } = state;
    const f = faces(card);
    if (!revealed) shownAt = performance.now();
    const sheet = h('article.sheet',
      h('header', h('span', deckName(card.deck)), h('span', card.tags.map((t) => `#${t}`).join(' '))),
      h('div.sheet-body',
        revealed && f.replaces ? null : h('section', { 'aria-label': 'Frage' }, content(f.question)),
        revealed ? h('section.answer', { 'aria-label': 'Antwort' }, content(f.answer), f.extra ? content(f.extra, { className: 'content extra' }) : null) : null));
    const main = revealed
      ? h('div.grades', GRADES.map(([n, label]) => h(`button.g${n}`, { type: 'button', onclick: () => grade(n) },
        h('b', label), h('span', interval(card.intervals[n])), h('kbd', String(n)))))
      : h('button.primary.reveal', { type: 'button', onclick: reveal }, 'Antwort zeigen', h('kbd', 'Leertaste'));
    root.replaceChildren(h('div.study',
      h('div.study-head', h('a', { href: '#/' }, '‹ Stapel'), countLine()),
      sheet,
      h('div.study-foot', main, h('div.tools',
        h('button.quiet', { type: 'button', disabled: !state.canUndo, onclick: undo, title: 'Taste Z' }, 'Rückgängig'),
        h('button.quiet', { type: 'button', onclick: edit, title: 'Taste E' }, 'Bearbeiten'),
        h('button.quiet', { type: 'button', onclick: suspend, title: 'Taste A' }, 'Aussetzen')))));
    // Ton der gerade sichtbaren Seite abspielen; Browser dürfen das ablehnen.
    root.querySelector(revealed ? '.answer audio' : 'audio')?.play().catch(() => {});
    if (revealed) root.querySelector('.answer').scrollIntoView({ block: 'nearest' });
  }

  function drawDone() {
    const wait = state.waitUntil ? state.waitUntil - Date.now() : null;
    root.replaceChildren(h('div.study', h('div.study-head', h('a', { href: '#/' }, '‹ Stapel')),
      h('div.done', h('h1', wait === null ? 'Für heute geschafft' : 'Kurze Pause'),
        h('p', wait === null
          ? 'Alle fälligen Karten sind wiederholt. Morgen geht es weiter.'
          : `Die nächste Karte kommt in ${interval(Math.max(60_000, wait))} wieder.`),
        h('div.actions', state.canUndo ? h('button', { type: 'button', onclick: undo }, 'Letzte Antwort zurücknehmen') : null,
          h('a.button.primary', { href: '#/' }, 'Zu den Stapeln')))));
    if (wait !== null) timer = setTimeout(load, Math.min(2 ** 31 - 1, Math.max(5000, wait - 20 * 60_000 + 1000)));
  }

  function keys(e) {
    if (!state || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (/^(INPUT|TEXTAREA|SELECT|AUDIO)$/.test(e.target.tagName)) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && state.canUndo) return void undo();
    if (!state.card) return;
    if (key === ' ' || key === 'enter') {
      if (e.target.closest?.(key === 'enter' ? 'a,button' : 'button')) return; // Der gewählte Knopf reagiert selbst.
      e.preventDefault();
      if (revealed) grade(3); else reveal();
    } else if (revealed && '1234'.includes(key)) grade(Number(key));
    else if (key === 'e') { e.preventDefault(); edit(); } else if (key === 'a') suspend();
  }
  document.addEventListener('keydown', keys);
  await load();
  if (!state) root.replaceChildren(h('div.done', h('h1', 'Dieser Stapel lässt sich nicht laden'), h('a.button', { href: '#/' }, 'Zu den Stapeln')));
  return () => { document.removeEventListener('keydown', keys); clearTimeout(timer); };
}
