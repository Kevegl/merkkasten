import { api, h, plural } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
};
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const date = (d, o = { weekday: 'short', day: 'numeric', month: 'long' }) => d.toLocaleDateString('de-CH', o);

// Ein Tooltip pro Diagramm, für Maus, Finger und Tastatur.
function withTip(svg, label) {
  const tip = h('div.tip', { hidden: true });
  const box = h('div.chart', { tabIndex: 0, role: 'group', 'aria-label': label }, svg, tip);
  const marks = [...svg.querySelectorAll('[data-tip]')];
  let at = -1;
  const show = (el) => {
    marks.forEach((m) => m.classList.toggle('hot', m === el));
    tip.hidden = !el;
    if (!el) return;
    at = marks.indexOf(el);
    tip.textContent = el.dataset.tip;
    const [a, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
    const x = a.left - b.left + a.width / 2;
    tip.style.left = `${Math.max(tip.offsetWidth / 2, Math.min(b.width - tip.offsetWidth / 2, x))}px`;
    tip.style.top = `${a.top - b.top}px`;
  };
  box.addEventListener('pointermove', (e) => show(e.target.closest('[data-tip]')));
  box.addEventListener('pointerdown', (e) => show(e.target.closest('[data-tip]')));
  box.addEventListener('pointerleave', () => show(null));
  box.addEventListener('blur', () => show(null));
  box.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) { e.preventDefault(); show(marks[Math.max(0, Math.min(marks.length - 1, at + step))]); }
  });
  return box;
}

function heatmap(data) {
  const weeks = 53; const cell = 12; const gap = 2; const left = 26; const top = 18;
  const today = new Date(`${data.today}T12:00`);
  const start = new Date(today);
  start.setDate(start.getDate() - ((today.getDay() + 6) % 7) - (weeks - 1) * 7);
  const values = Object.values(data.days).sort((a, b) => a - b);
  const cuts = [0.25, 0.5, 0.75].map((q) => values[Math.floor(values.length * q)] ?? 0);
  const svg = s('svg', { viewBox: `0 0 ${left + weeks * (cell + gap)} ${top + 7 * (cell + gap)}`, width: left + weeks * (cell + gap) });
  let month = -1; let labelAt = -9;
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const day = new Date(start);
      day.setDate(day.getDate() + w * 7 + d);
      if (day > today) break;
      const x = left + w * (cell + gap);
      if (d === 0 && day.getMonth() !== month) {
        month = day.getMonth();
        if (w - labelAt > 2 && (w || day.getDate() < 15)) { svg.append(s('text', { x, y: 11 }, date(day, { month: 'short' }))); labelAt = w; }
      }
      const n = data.days[iso(day)] ?? 0;
      const level = n ? 1 + cuts.filter((c) => n > c).length : 0;
      svg.append(s('rect', { x, y: top + d * (cell + gap), width: cell, height: cell, rx: 2, class: `h${level}`, 'data-tip': `${date(day)}: ${plural(n, 'Antwort', 'Antworten')}` }));
    }
  }
  ['Mo', 'Mi', 'Fr'].forEach((t, i) => svg.append(s('text', { x: 0, y: top + i * 2 * (cell + gap) + 10 }, t)));
  return withTip(svg, 'Antworten pro Tag im letzten Jahr, mit Pfeiltasten durchgehen');
}

function bars(data) {
  const W = window.innerWidth < 700 ? 340 : 720; const H = 170; const left = 34; const bottom = 22; const top = 14;
  const peak = Math.max(...data.forecast);
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, peak)));
  const step = Math.max(1, [0.5, 1, 2, 5].map((m) => m * unit).find((v) => peak / v <= 3) ?? unit * 5);
  const max = Math.max(1, Math.ceil(peak / step)) * step;
  const y = (v) => top + (H - top - bottom) * (1 - v / max);
  const slot = (W - left) / data.forecast.length;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}` });
  for (let v = 0; v <= max; v += step) {
    svg.append(s('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }), s('text', { x: left - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v)));
  }
  data.forecast.forEach((n, i) => {
    const day = new Date(`${data.today}T12:00`);
    day.setDate(day.getDate() + i);
    const x = left + i * slot + 1; const w = slot - 2; const r = Math.min(4, y(0) - y(n));
    const name = i === 0 ? 'Heute' : i === 1 ? 'Morgen' : date(day);
    const g = s('g', { 'data-tip': `${name}: ${plural(n, 'Karte', 'Karten')}` }, s('rect', { x: x - 1, y: top, width: slot, height: H - top - bottom, class: 'hit' }));
    if (n) g.append(s('path', { class: 'bar', d: `M${x} ${y(0)}V${y(n) + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z` }));
    svg.append(g);
    if (i % 7 === 0) svg.append(s('text', { x: x + w / 2, y: H - 5, 'text-anchor': i ? 'middle' : 'start' }, i ? date(day, { day: 'numeric', month: 'short' }) : 'Heute'));
  });
  return withTip(svg, 'Fällige Karten in den nächsten 30 Tagen, mit Pfeiltasten durchgehen');
}

const table = (summary, head, rows) => h('details', h('summary', summary), h('div.scroll', h('table.plain',
  h('thead', h('tr', head.map((t) => h('th', t)))), h('tbody', rows.map((r) => h('tr', r.map((c) => h('td', c))))))));

export async function statsView(root) {
  const data = await api('/stats');
  const st = data.states;
  const totalCards = Object.values(st).reduce((a, b) => a + b, 0);
  const figure = (value, label) => h('div', h('dt', label), h('dd', value));
  const share = (label, n, note) => h('tr', h('td', label, h('span.hint', ` ${note}`)), h('td.num', n.toLocaleString('de-CH')),
    h('td.meter', h('span', { style: `width:${totalCards ? (n / totalCards) * 100 : 0}%` })));
  const heat = heatmap(data);
  const yearTotal = Object.values(data.days).reduce((a, b) => a + b, 0);
  const forecastDay = (i) => { const d = new Date(`${data.today}T12:00`); d.setDate(d.getDate() + i); return date(d); };
  root.replaceChildren(
    h('h1', 'Statistik'),
    h('dl.figures',
      figure(data.streak.toLocaleString('de-CH'), data.streak === 1 ? 'Tag in Folge gelernt' : 'Tage in Folge gelernt'),
      figure(data.reviewsToday.toLocaleString('de-CH'), `Antworten heute${data.minutesToday ? `, ${data.minutesToday} Min.` : ''}`),
      figure(data.retention === null ? '–' : `${Math.round(data.retention * 100)} %`, data.retention === null ? 'behalten (noch keine Wiederholungen)' : 'behalten in den letzten 30 Tagen')),
    h('section', h('h2', 'Letztes Jahr'), h('p.hint', plural(yearTotal, 'Antwort', 'Antworten')), h('div.scroll.heat', heat),
      h('p.scale', 'weniger', ...[0, 1, 2, 3, 4].map((n) => h(`i.h${n}`)), 'mehr'),
      table('Als Tabelle', ['Tag', 'Antworten'], Object.entries(data.days).sort().reverse().map(([d, n]) => [date(new Date(`${d}T12:00`)), String(n)]))),
    h('section', h('h2', 'Nächste 30 Tage'), h('p.hint', 'So viele Karten werden fällig. Überfällige zählen zu heute, neue Karten sind nicht enthalten.'), bars(data),
      table('Als Tabelle', ['Tag', 'Karten'], data.forecast.map((n, i) => [forecastDay(i), String(n)]))),
    h('section', h('h2', 'Kartenbestand'), h('table.plain.stock', h('tbody',
      share('Neu', st.new, 'noch nie gesehen'), share('In Arbeit', st.learning, 'im ersten Lernschritt'), share('Jung', st.young, 'Abstand unter 21 Tagen'),
      share('Gefestigt', st.mature, 'Abstand ab 21 Tagen'), share('Ausgesetzt', st.suspended, 'wird nicht abgefragt')))));
  const scroller = heat.parentElement;
  scroller.scrollLeft = scroller.scrollWidth;
}
