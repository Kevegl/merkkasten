import { decodeText } from './decode.js';
import { openEditor } from './editor.js';
import { api, attempt, confirmDialog, deckName, dialog, flatDecks, h, plural, toast } from './ui.js';

const open = (c) => c.new + c.learn + c.review;

export async function decksView(root) {
  const collapsed = new Set(JSON.parse(localStorage.getItem('collapsed') ?? '[]'));
  let decks = [];

  async function load() {
    const data = await attempt(() => api('/decks'));
    if (data) { decks = data.decks; draw(); }
  }

  function row(d, depth) {
    const due = open(d.counts);
    const isClosed = collapsed.has(d.id);
    const count = (k, label) => h(`td.num.${k}`, { 'aria-label': `${d.counts[k]} ${label}` }, d.counts[k] ? String(d.counts[k]) : h('span.zero', '0'));
    const tr = h('tr',
      h('td.name', { style: `--depth:${depth}` },
        d.children.length ? h('button.fold', {
          type: 'button', 'aria-expanded': String(!isClosed), 'aria-label': `Unterstapel von ${d.label}`,
          onclick: () => { if (isClosed) collapsed.delete(d.id); else collapsed.add(d.id); localStorage.setItem('collapsed', JSON.stringify([...collapsed])); draw(); },
        }, isClosed ? '▸' : '▾') : h('span.fold'),
        h('a', { href: `#/lernen/${d.id}` }, d.label), h('span.total', plural(d.total, 'Karte', 'Karten'))),
      count('new', 'neue'), count('learn', 'in Arbeit'), count('review', 'zu wiederholen'),
      h('td.go', h('a.button', { href: `#/lernen/${d.id}`, className: due ? 'button primary' : 'button', 'aria-label': `${d.label} lernen` }, 'Lernen'),
        h('button.icon', { type: 'button', 'aria-label': `${d.label}: Optionen`, title: 'Optionen', onclick: () => deckOptions(d) }, '⋯')));
    return [tr, ...(isClosed ? [] : d.children.flatMap((c) => row(c, depth + 1)))];
  }

  function draw() {
    const total = decks.reduce((s, d) => s + open(d.counts), 0);
    const cards = decks.reduce((s, d) => s + d.total, 0);
    const buttons = h('div.actions.start',
      h('button', { type: 'button', className: decks.length ? '' : 'primary', onclick: newDeck }, 'Neuer Stapel'),
      h('button', { type: 'button', onclick: () => importDialog(decks, load) }, 'Importieren'),
      decks.length ? h('button', { type: 'button', onclick: () => openEditor({ onSaved: load }) }, 'Karten hinzufügen') : null);
    if (!decks.length) {
      root.replaceChildren(h('section.empty', h('h1', 'Noch keine Stapel'),
        h('p', 'Lege einen Stapel an und schreibe deine ersten Karten. Aus Anki kannst du deine Stapel samt Lernstand als .apkg-Datei übernehmen.'), buttons));
      return;
    }
    root.replaceChildren(
      h('section.today',
        h('div', h('h1', total ? `${plural(total, 'Karte', 'Karten')} für heute` : 'Für heute geschafft'),
          h('p', total ? 'Alle Stapel zusammen, neue Karten eingerechnet.' : cards ? 'Morgen liegen wieder Karten bereit.' : 'Deine Stapel sind noch leer. Füge die ersten Karten hinzu.')),
        total ? h('a.button.primary.big', { href: '#/lernen/all' }, 'Alles lernen') : null),
      h('table.decks',
        h('thead', h('tr', h('th', 'Stapel'), h('th.num', 'Neu'), h('th.num', 'Lernen'), h('th.num', h('span.long', 'Wiederholen'), h('span.short', 'Wdh.')), h('th', h('span.sr', 'Aktionen')))),
        h('tbody', decks.flatMap((d) => row(d, 0)))),
      buttons);
  }

  function newDeck() {
    const name = h('input', { type: 'text', required: true, maxLength: 200, placeholder: 'z. B. Spanisch' });
    const error = h('p.form-error', { role: 'alert' });
    const d = dialog('Neuer Stapel', h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        try { await api('/decks', { body: { name: name.value } }); } catch (x) { error.textContent = x.message; return; }
        d.close(); load();
      },
    }, h('label.field', h('span.label', 'Name'), name), h('p.hint', 'Unterstapel trennst du mit zwei Doppelpunkten: Spanisch::Verben'), error,
    h('div.actions', h('button.primary', { type: 'submit' }, 'Anlegen'))));
    name.focus();
  }

  function deckOptions(deck) {
    const name = h('input', { type: 'text', value: deck.name, required: true, maxLength: 200 });
    const fresh = h('input', { type: 'number', min: 0, max: 9999, value: deck.newPerDay, required: true });
    const reviews = h('input', { type: 'number', min: 0, max: 9999, value: deck.reviewsPerDay, required: true });
    const goal = h('input', { type: 'range', min: 70, max: 97, step: 1, value: Math.round(deck.retention * 100) });
    const goalText = h('output', `${goal.value} %`);
    goal.addEventListener('input', () => { goalText.textContent = `${goal.value} %`; });
    const error = h('p.form-error', { role: 'alert' });
    const d = dialog(deckName(deck.name), h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api(`/decks/${deck.id}`, { method: 'PATCH', body: { name: name.value, newPerDay: fresh.value, reviewsPerDay: reviews.value, retention: goal.value / 100 } });
        } catch (x) { error.textContent = x.message; return; }
        d.close(); toast('Stapel gespeichert'); load();
      },
    },
    h('label.field', h('span.label', 'Name'), name),
    h('div.row', h('label.grow', h('span.label', 'Neue Karten pro Tag'), fresh), h('label.grow', h('span.label', 'Wiederholungen pro Tag'), reviews)),
    h('label.field', h('span.label', 'So viel willst du behalten: ', goalText), goal),
    h('p.hint', 'Ein höherer Wert bedeutet kürzere Abstände und mehr Wiederholungen. 90 % passt für die meisten.'), error,
    h('div.actions',
      h('button.danger.left', {
        type: 'button', onclick: async () => {
          const extra = deck.children.length ? ' Unterstapel werden mitgelöscht.' : '';
          if (!await confirmDialog('Stapel löschen?', `«${deckName(deck.name)}» enthält ${plural(deck.total, 'Karte', 'Karten')}.${extra} Das lässt sich nicht rückgängig machen.`, 'Stapel löschen')) return;
          if (await attempt(() => api(`/decks/${deck.id}`, { method: 'DELETE' }))) { d.close(); toast('Stapel gelöscht'); load(); }
        },
      }, 'Löschen'),
      h('a.button', { href: `/api/export/${deck.id}`, download: '' }, 'Exportieren'),
      h('button.primary', { type: 'submit' }, 'Speichern'))));
  }

  await load();
}

export function importDialog(tree, onDone) {
  const decks = flatDecks(tree);
  const file = h('input', { type: 'file', accept: '.apkg,.colpkg,.txt,.csv,.tsv' });
  const text = h('textarea', { rows: 6, placeholder: 'der Hund;el perro\ndie Katze;el gato' });
  const target = h('select', h('option', { value: '' }, 'Neuer Stapel …'), decks.map((d) => h('option', { value: d.id }, deckName(d.name))));
  const name = h('input', { type: 'text', placeholder: 'Name des neuen Stapels', maxLength: 200 });
  const reversed = h('input', { type: 'checkbox' });
  const progress = h('input', { type: 'checkbox', checked: true });
  const error = h('p.form-error', { role: 'alert' });
  const submit = h('button.primary', { type: 'submit' }, 'Importieren');
  const apkgPart = h('div', h('label.check', progress, 'Lernstand aus Anki übernehmen'),
    h('p.hint', 'Stapel, Bilder und Töne kommen mit. Erneutes Importieren aktualisiert vorhandene Karten, ohne den Lernstand zu ändern.'));
  const textPart = h('div', h('div.row', h('label.grow', h('span.label', 'In diesen Stapel'), target), h('label.grow', h('span.label', 'Name'), name)),
    h('label.check', reversed, 'Beidseitig abfragen'));
  const pastePart = h('label.field', h('span.label', 'Oder Karten einfügen, eine pro Zeile'), text,
    h('span.hint', 'Vorderseite, Rückseite, Schlagwörter. Getrennt mit Tabulator, Strichpunkt oder Komma.'));
  const isApkg = () => /\.(apkg|colpkg)$/i.test(file.files[0]?.name ?? '');
  const update = () => {
    apkgPart.hidden = !isApkg();
    textPart.hidden = isApkg() || (!file.files.length && !text.value.trim());
    pastePart.hidden = file.files.length > 0;
    name.parentElement.hidden = target.value !== '';
    if (file.files[0] && !name.value) name.value = file.files[0].name.replace(/\.[^.]+$/, '');
  };
  for (const el of [file, text, target]) el.addEventListener('input', update);
  const d = dialog('Importieren', h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      if (!file.files.length && !text.value.trim()) { error.textContent = 'Wähle eine Datei oder füge Karten ein.'; return; }
      submit.disabled = true;
      submit.textContent = 'Wird importiert …';
      try {
        const r = isApkg()
          ? await api(`/import/apkg?progress=${progress.checked ? 1 : 0}`, { raw: file.files[0] })
          : await api('/import/text', { body: { text: file.files[0] ? decodeText(await file.files[0].arrayBuffer()) : text.value, deckId: Number(target.value) || null, deckName: name.value, reversed: reversed.checked } });
        const parts = [`${r.added} hinzugefügt`, r.updated && `${r.updated} aktualisiert`, r.skipped && `${r.skipped} übersprungen (leer oder nicht unterstützt)`].filter(Boolean);
        d.close(); toast(`Import fertig: ${parts.join(', ')}`); onDone();
      } catch (x) { error.textContent = x.message; } finally { submit.disabled = false; submit.textContent = 'Importieren'; }
    },
  }, h('label.field', h('span.label', 'Anki-Paket (.apkg) oder Textdatei (.csv, .txt)'), file), apkgPart, pastePart, textPart, error, h('div.actions', submit)));
  update();
}
