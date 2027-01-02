import renderMathInElement from '/vendor/katex/contrib/auto-render.mjs';
import DOMPurify from '/vendor/dompurify/purify.es.mjs';
import { renderCloze } from './cloze.js';

/* ---------- DOM ---------- */

// h('button.primary', { onclick }, 'Text', kind) – Text wird nie als HTML gelesen.
export function h(spec, props, ...children) {
  if (props instanceof Node || typeof props !== 'object' || Array.isArray(props)) { children.unshift(props); props = null; }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return el;
}

export const plural = (n, one, many) => `${n.toLocaleString('de-CH')} ${n === 1 ? one : many}`;

let toastTimer;
export function toast(message, isError = false) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.className = isError ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, isError ? 7000 : 3500);
}

/* ---------- Server ---------- */

export async function api(path, { method = 'GET', body, raw, headers = {} } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method: body !== undefined || raw ? (method === 'GET' ? 'POST' : method) : method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', ...headers } : headers,
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new Error('Der Server ist nicht erreichbar. Prüfe die Verbindung und versuche es nochmals.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out'));
  if (!res.ok) throw new Error(data?.error ?? 'Das hat nicht geklappt.');
  return data;
}

// Führt eine Aktion aus und zeigt Fehler an. Gibt undefined zurück, wenn sie scheitert.
export async function attempt(fn) {
  try { return await fn(); } catch (e) { toast(e.message, true); return undefined; }
}

/* ---------- Karteninhalt ---------- */

const KEEP_STYLES = ['text-align', 'font-weight', 'font-style', 'text-decoration', 'vertical-align'];
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.hasAttribute?.('style')) {
    const kept = KEEP_STYLES.map((p) => [p, node.style.getPropertyValue(p)]).filter(([, v]) => v);
    if (kept.length) node.setAttribute('style', kept.map(([p, v]) => `${p}:${v}`).join(';'));
    else node.removeAttribute('style');
  }
  if (node.tagName === 'A') { node.target = '_blank'; node.rel = 'noopener noreferrer'; }
  if (node.tagName === 'IMG') node.loading = 'eager';
});

export const sanitize = (html) => DOMPurify.sanitize(html, {
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'svg', 'math'],
  FORBID_ATTR: ['class', 'id', 'color', 'bgcolor', 'face', 'size', 'width', 'height'],
});

export function content(html, { className = 'content' } = {}) {
  const el = h('div', { className, lang: '' });
  // Lücken-Markierung überlebt das Säubern als eigenes Attribut.
  el.innerHTML = DOMPurify.sanitize(
    html.replace(/<span class="cloze">/g, '<span data-cloze="1">')
      .replace(/\[sound:([^\]<>"]+)\]/g, (_, src) => `<audio controls preload="none" src="${src}"></audio>`),
    { FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'svg', 'math'],
      FORBID_ATTR: ['class', 'id', 'color', 'bgcolor', 'face', 'size', 'width', 'height'], ADD_TAGS: ['audio'], ADD_ATTR: ['controls', 'preload'] },
  );
  renderMathInElement(el, {
    delimiters: [
      { left: '\\(', right: '\\)', display: false },
      { left: '\\[', right: '\\]', display: true },
      { left: '$$', right: '$$', display: true },
    ],
    throwOnError: false,
  });
  return el;
}

// Frage und Antwort einer Karte je nach Typ.
export function faces({ type, front, back, ord }) {
  if (type === 'cloze') {
    return { question: renderCloze(front, ord + 1, false), answer: renderCloze(front, ord + 1, true), extra: back, replaces: true };
  }
  return ord === 1 ? { question: back, answer: front } : { question: front, answer: back };
}

export function plainText(html) {
  const doc = new DOMParser().parseFromString(html.replace(/<(br|\/div|\/p|\/li)[^>]*>/gi, ' $&'), 'text/html');
  const text = doc.body.textContent.replace(/\s+/g, ' ').trim();
  return text || (/<img/i.test(html) ? '[Bild]' : /\[sound:/.test(html) ? '[Ton]' : '');
}

export function interval(ms) {
  const min = ms / 60_000;
  if (min < 1) return '< 1 Min.';
  if (min < 60) return `${Math.round(min)} Min.`;
  if (min < 24 * 60) return `${Math.round(min / 60)} Std.`;
  const days = Math.round(min / 1440);
  if (days < 31) return days === 1 ? '1 Tag' : `${days} Tage`;
  const num = (n) => n.toLocaleString('de-CH', { maximumFractionDigits: 1 });
  if (days < 365) return `${num(days / 30.4)} Mt.`;
  return `${num(days / 365)} J.`;
}

/* ---------- Dialog ---------- */

export function dialog(title, body, { onclose } = {}) {
  const d = h('dialog', { 'aria-label': title },
    h('div.dialog-head', h('h2', title), h('button.icon', { type: 'button', 'aria-label': 'Schliessen', onclick: () => d.close() }, '×')), body);
  d.addEventListener('close', () => { d.remove(); onclose?.(); });
  document.body.append(d);
  d.showModal();
  return d;
}

export function confirmDialog(title, text, action) {
  return new Promise((resolve) => {
    let ok = false;
    const d = dialog(title, h('div', h('p', text), h('div.actions',
      h('button', { type: 'button', onclick: () => d.close() }, 'Abbrechen'),
      h('button.danger', { type: 'button', onclick: () => { ok = true; d.close(); } }, action))), { onclose: () => resolve(ok) });
  });
}

export const flatDecks = (decks) => decks.flatMap((d) => [d, ...flatDecks(d.children)]);
export const deckName = (name) => name.split('::').join(' › ');
