import { clozeNumbers } from './cloze.js';
import { api, attempt, content, deckName, dialog, faces, flatDecks, h, sanitize, toast } from './ui.js';

const TYPES = [['basic', 'Einfach'], ['reversed', 'Beidseitig'], ['cloze', 'Lückentext']];
const HELP = {
  basic: 'Eine Karte: Vorderseite fragt, Rückseite antwortet.',
  reversed: 'Zwei Karten: Es wird in beide Richtungen abgefragt.',
  cloze: 'Wort markieren und «Lücke» klicken. Jede Nummer wird eine eigene Karte.',
};

const clean = (html) => {
  const s = sanitize(html).trim();
  return /^(<(div|p)>)?(<br\s*\/?>|&nbsp;|\s)*(<\/(div|p)>)?$/i.test(s) ? '' : s;
};

function richField(label, value) {
  const area = h('div.rich', { contentEditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label });
  area.innerHTML = sanitize(value);
  const upload = async (file) => {
    const ext = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }[file.type] ?? '';
    const name = file.name && file.name.includes('.') ? file.name : `bild${ext}`;
    const { url } = await api(`/media?name=${encodeURIComponent(name)}`, { raw: file });
    area.focus();
    document.execCommand('insertHTML', false, file.type.startsWith('image/') ? `<img src="${url}" alt="">` : `[sound:${url}]`);
  };
  const files = (list) => attempt(async () => { for (const f of list) await upload(f); });
  area.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    e.preventDefault();
    if (data.files.length) return files([...data.files]);
    const html = data.getData('text/html');
    if (html) document.execCommand('insertHTML', false, sanitize(html));
    else document.execCommand('insertText', false, data.getData('text/plain'));
  });
  area.addEventListener('drop', (e) => {
    if (e.dataTransfer.files.length) { e.preventDefault(); files([...e.dataTransfer.files]); }
  });
  return { area, files, get: () => clean(area.innerHTML), set: (v) => { area.innerHTML = sanitize(v); } };
}

export async function openEditor({ noteId, deckId, onSaved } = {}) {
  const loaded = await attempt(() => Promise.all([api('/decks'), noteId ? api(`/notes/${noteId}`) : null, api('/tags')]));
  if (!loaded) return;
  const decks = flatDecks(loaded[0].decks);
  const note = loaded[1];
  if (!decks.length) { toast('Lege zuerst einen Stapel an.', true); return; }

  let type = note?.type ?? localStorage.getItem('lastType') ?? 'basic';
  const deck = h('select', decks.map((d) => h('option', { value: d.id }, deckName(d.name))));
  deck.value = note?.deckId ?? deckId ?? localStorage.getItem('lastDeck') ?? decks[0].id;
  if (!deck.value) deck.value = decks[0].id;
  const front = richField('Vorderseite', note?.front ?? '');
  const back = richField('Rückseite', note?.back ?? '');
  const tags = h('input', { type: 'text', value: note?.tags.join(' ') ?? '', placeholder: 'z. B. Kapitel1 Prüfung' });
  tags.setAttribute('list', 'tag-list');
  const frontLabel = h('span.label');
  const backLabel = h('span.label');
  const help = h('p.hint');
  const preview = h('div.preview');
  const error = h('p.form-error', { role: 'alert' });
  let active = front;
  for (const f of [front, back]) f.area.addEventListener('focus', () => { active = f; });

  const cmd = (name) => () => { active.area.focus(); document.execCommand(name); refresh(); };
  const wrap = (before, after, placeholder) => {
    active.area.focus();
    const selected = String(getSelection()) || placeholder;
    document.execCommand('insertText', false, before + selected + after);
    refresh();
  };
  const cloze = (same) => {
    const used = clozeNumbers(front.area.textContent);
    active = front;
    const n = same && used.length ? used.at(-1) : (used.at(-1) ?? 0) + 1;
    wrap(`{{c${n}::`, '}}', 'Lösung');
  };
  const picker = h('input', { type: 'file', hidden: true, accept: 'image/*,audio/*', multiple: true, onchange: () => { active.files([...picker.files]); picker.value = ''; } });
  const tool = (label, title, onclick) => h('button', { type: 'button', title, 'aria-label': title, onmousedown: (e) => e.preventDefault(), onclick }, label);
  const clozeTool = tool('Lücke', 'Lücke einfügen (Strg+Umschalt+C)', (e) => cloze(e.altKey));
  const toolbar = h('div.toolbar', { role: 'toolbar', 'aria-label': 'Formatierung' },
    tool(h('b', 'F'), 'Fett (Strg+B)', cmd('bold')), tool(h('i', 'K'), 'Kursiv (Strg+I)', cmd('italic')),
    tool(h('u', 'U'), 'Unterstrichen (Strg+U)', cmd('underline')), tool('• Liste', 'Liste', cmd('insertUnorderedList')),
    tool('∑ Formel', 'Formel in LaTeX einfügen', () => wrap('\\(', '\\)', 'x^2')), tool('Bild / Ton', 'Bild oder Tondatei einfügen', () => picker.click()), clozeTool, picker);

  const typeButtons = TYPES.map(([id, label]) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { type = id; refresh(); } }, label));

  function refresh() {
    typeButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(TYPES[i][0] === type)));
    help.textContent = HELP[type];
    frontLabel.textContent = type === 'cloze' ? 'Text mit Lücken' : 'Vorderseite';
    backLabel.textContent = type === 'cloze' ? 'Zusatz auf der Rückseite (freiwillig)' : 'Rückseite';
    clozeTool.hidden = type !== 'cloze';
    const value = { type, front: front.get(), back: back.get() };
    const ords = type === 'cloze' ? clozeNumbers(value.front).map((n) => n - 1) : type === 'reversed' ? [0, 1] : [0];
    const math = /\\\(|\\\[|\$\$/.test(value.front + value.back);
    preview.replaceChildren(...(type !== 'basic' || math ? ords.slice(0, 6).map((ord) => {
      const f = faces({ ...value, ord });
      return h('div.mini', content(f.question), h('hr'), content(f.answer));
    }) : []));
    preview.hidden = !preview.childElementCount || !value.front;
  }

  async function save(again) {
    error.textContent = '';
    const body = { type, front: front.get(), back: back.get(), tags: tags.value, deckId: Number(deck.value) };
    try {
      await (noteId ? api(`/notes/${noteId}`, { method: 'PATCH', body }) : api('/notes', { body }));
    } catch (e) { error.textContent = e.message; return; }
    localStorage.setItem('lastType', type);
    localStorage.setItem('lastDeck', deck.value);
    toast(noteId ? 'Änderungen gespeichert' : 'Karte hinzugefügt');
    changed = true;
    if (!again) { saved = true; d.close(); return; }
    front.set(''); back.set(''); refresh(); front.area.focus();
  }

  let changed = false;
  let saved = false;
  const form = h('form.editor', { onsubmit: (e) => { e.preventDefault(); save(!noteId); } },
    h('div.row', h('label.grow', h('span.label', 'Stapel'), deck), h('div', h('span.label', 'Kartentyp'), h('div.segmented', typeButtons))),
    help, toolbar,
    h('div.field', frontLabel, front.area), h('div.field', backLabel, back.area),
    h('label.field', h('span.label', 'Schlagwörter (mit Leerzeichen trennen)'), tags),
    h('datalist', { id: 'tag-list' }, loaded[2].tags.map((t) => h('option', { value: t }))),
    preview, error,
    h('div.actions', noteId
      ? h('button.primary', { type: 'submit' }, 'Speichern')
      : [h('button', { type: 'button', onclick: () => save(false) }, 'Hinzufügen und schliessen'), h('button.primary', { type: 'submit' }, 'Hinzufügen')]));
  form.addEventListener('input', refresh);
  form.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save(!noteId); }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); if (type === 'cloze') cloze(e.altKey); }
  });
  const initial = JSON.stringify([note?.front ?? '', note?.back ?? '']);
  const d = dialog(noteId ? 'Karte bearbeiten' : 'Neue Karten', form, { onclose: () => { if (changed) onSaved?.(); } });
  // Esc soll einen angefangenen Text nicht ohne Rückfrage verwerfen.
  d.addEventListener('cancel', (e) => {
    const now = JSON.stringify([front.get(), back.get()]);
    if (!saved && now !== initial && now !== '["",""]') { e.preventDefault(); toast('Noch nicht gespeichert. Mit × schliesst du ohne Speichern.', true); }
  });
  refresh();
  front.area.focus();
}
