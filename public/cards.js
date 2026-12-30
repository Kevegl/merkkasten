import { openEditor } from './editor.js';
import { api, attempt, confirmDialog, deckName, flatDecks, h, plainText, plural, toast } from './ui.js';

const STATES = [['', 'Jeder Stand'], ['new', 'Neu'], ['learning', 'In Arbeit'], ['review', 'Wird wiederholt'], ['suspended', 'Ausgesetzt'], ['hard', 'Oft vergessen']];
const dueText = (n) => {
  if (n.suspended) return 'ausgesetzt';
  if (!n.due) return 'neu';
  if (n.due <= Date.now()) return 'fällig';
  return new Date(n.due).toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: n.due - Date.now() > 3e10 ? 'numeric' : undefined });
};
const showCloze = (t) => t.replace(/\{\{c\d+::(.*?)(?:::[^{}]*?)?\}\}/g, '[$1]');

export async function cardsView(root) {
  const [{ decks: tree }, { tags }] = await Promise.all([api('/decks'), api('/tags')]);
  const decks = flatDecks(tree);
  const selected = new Set();
  let notes = [];
  let total = 0;
  let request = 0;

  const search = h('input', { type: 'search', placeholder: 'Karten durchsuchen', 'aria-label': 'Karten durchsuchen' });
  const options = (first, list) => [h('option', { value: '' }, first), ...list.map(([v, l]) => h('option', { value: v }, l))];
  const deck = h('select', { 'aria-label': 'Stapel' }, options('Alle Stapel', decks.map((d) => [d.id, deckName(d.name)])));
  const tag = h('select', { 'aria-label': 'Schlagwort' }, options('Alle Schlagwörter', tags.map((t) => [t, t])));
  const state = h('select', { 'aria-label': 'Stand' }, STATES.map(([v, l]) => h('option', { value: v }, l)));
  const info = h('p.hint', { role: 'status' });
  const list = h('ul.notes');
  const more = h('button', { type: 'button', onclick: () => load(true) }, 'Mehr anzeigen');
  const bar = h('div.bulk', { hidden: true });

  async function load(append = false) {
    const mine = ++request;
    const q = new URLSearchParams({ q: search.value, deck: deck.value, tag: tag.value, state: state.value, offset: append ? notes.length : 0 });
    const data = await attempt(() => api(`/notes?${q}`));
    if (!data || mine !== request) return;
    if (!append) selected.clear();
    notes = append ? [...notes, ...data.notes] : data.notes;
    total = data.total;
    draw();
  }

  function draw() {
    const filtered = search.value || deck.value || tag.value || state.value;
    info.textContent = total ? `${plural(total, 'Eintrag', 'Einträge')}${filtered ? ' gefunden' : ''}` : filtered ? 'Nichts gefunden. Ändere die Suche oder die Filter.' : 'Noch keine Karten.';
    list.replaceChildren(...notes.map((n) => {
      const text = plainText(n.type === 'cloze' ? showCloze(n.front) : n.front);
      const box = h('input', {
        type: 'checkbox', checked: selected.has(n.id), 'aria-label': `Auswählen: ${text.slice(0, 60)}`,
        onchange: () => { if (box.checked) selected.add(n.id); else selected.delete(n.id); drawBar(); },
      });
      return h('li', { className: n.suspended ? 'off' : '' }, box,
        h('button.note', { type: 'button', onclick: () => openEditor({ noteId: n.id, onSaved: () => load() }) },
          h('span.f', text), h('span.b', plainText(n.back)),
          h('span.meta', deckName(n.deck), n.tags.length ? ` · ${n.tags.map((t) => `#${t}`).join(' ')}` : '', n.cards > 1 ? ` · ${n.cards} Karten` : '')),
        h('span.due', dueText(n)));
    }));
    more.hidden = notes.length >= total;
    drawBar();
  }

  const act = async (action, message, extra = {}) => {
    if (await attempt(() => api('/notes/bulk', { body: { ids: [...selected], action, ...extra } }))) { toast(message); load(); }
  };
  function drawBar() {
    bar.hidden = !selected.size;
    if (!selected.size) return;
    const target = h('select', { 'aria-label': 'Verschieben nach', onchange: () => act('move', 'Verschoben', { deckId: Number(target.value) }) },
      options('Verschieben nach …', decks.map((d) => [d.id, deckName(d.name)])));
    bar.replaceChildren(h('b', `${selected.size} ausgewählt`),
      selected.size < notes.length ? h('button.quiet', { type: 'button', onclick: () => { notes.forEach((n) => selected.add(n.id)); draw(); } }, 'Alle geladenen') : null,
      target,
      h('button', { type: 'button', onclick: () => act('suspend', 'Ausgesetzt') }, 'Aussetzen'),
      h('button', { type: 'button', onclick: () => act('unsuspend', 'Wieder aktiv') }, 'Aktivieren'),
      h('button', { type: 'button', onclick: async () => { if (await confirmDialog('Lernstand zurücksetzen?', 'Die ausgewählten Karten gelten danach wieder als neu.', 'Zurücksetzen')) act('reset', 'Lernstand zurückgesetzt'); } }, 'Zurücksetzen'),
      h('button.danger', { type: 'button', onclick: async () => { if (await confirmDialog('Karten löschen?', `${plural(selected.size, 'Eintrag wird', 'Einträge werden')} endgültig gelöscht.`, 'Löschen')) act('delete', 'Gelöscht'); } }, 'Löschen'));
  }

  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 200); });
  for (const s of [deck, tag, state]) s.addEventListener('change', () => load());
  root.replaceChildren(
    h('div.page-head', h('h1', 'Karten'), h('button.primary', { type: 'button', onclick: () => openEditor({ deckId: deck.value || undefined, onSaved: () => load() }) }, 'Karten hinzufügen')),
    h('div.filters', search, deck, tag, state), info, bar, list, more);
  await load();
}
