import { fsrs } from 'ts-fsrs';
import { tx } from './db.js';

const ROLLOVER_HOUR = 4; // Der Lerntag beginnt um 4 Uhr, damit Lernen nach Mitternacht noch zu gestern zählt.
const LEARN_AHEAD_MS = 20 * 60_000;
const DAY = 86_400_000;

export function dayStart(now) {
  const d = new Date(now);
  if (d.getHours() < ROLLOVER_HOUR) d.setDate(d.getDate() - 1);
  d.setHours(ROLLOVER_HOUR, 0, 0, 0);
  return d.getTime();
}

export function dayEnd(now) {
  const d = new Date(dayStart(now));
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/* ---------- Planung ---------- */

const schedulers = new Map();
function scheduler(retention) {
  if (!schedulers.has(retention)) {
    schedulers.set(retention, fsrs({
      request_retention: retention,
      enable_fuzz: false,
      enable_short_term: true,
      learning_steps: ['1m', '10m'],
      relearning_steps: ['10m'],
    }));
  }
  return schedulers.get(retention);
}

// Streut lange Intervalle leicht. Fest pro Karte und Wiederholung,
// damit der angezeigte Abstand genau dem gespeicherten entspricht.
function fuzz(card, days) {
  if (days < 3) return days;
  let h = Math.imul(card.id ^ 0x9e3779b9, 2654435761) ^ Math.imul(card.reps + 1, 1597334677);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  const r = ((h >>> 0) / 0xffffffff) * 2 - 1;
  return Math.max(2, Math.round(days + r * Math.max(1, days * 0.05)));
}

export function schedule(card, retention, now) {
  const input = {
    due: new Date(card.due), stability: card.stability, difficulty: card.difficulty,
    scheduled_days: card.scheduled_days, learning_steps: card.learning_steps,
    reps: card.reps, lapses: card.lapses, state: card.state,
    last_review: card.last_review ? new Date(card.last_review) : undefined,
  };
  const preview = scheduler(retention).repeat(input, new Date(now));
  const result = {};
  for (const rating of [1, 2, 3, 4]) {
    const c = preview[rating].card;
    let due = c.due.getTime();
    let days = c.scheduled_days;
    if (c.state === 2) {
      days = fuzz(card, Math.max(1, days));
      due = now + days * DAY;
    }
    result[rating] = {
      state: c.state, due, stability: c.stability, difficulty: c.difficulty, scheduled_days: days,
      learning_steps: c.learning_steps, reps: c.reps, lapses: c.lapses, last_review: now,
    };
  }
  return result;
}

/* ---------- Tagespensum ---------- */

// Baut den Stapelbaum mit den heute offenen Karten. Limits gelten pro Stapel und
// ein Elternstapel deckelt zusätzlich die Summe seiner Unterstapel.
export function buildTree(db, now = Date.now()) {
  const start = dayStart(now);
  const end = dayEnd(now);
  const decks = db.prepare('SELECT * FROM decks ORDER BY name').all();
  const nodes = new Map(decks.map((d) => [d.id, {
    ...d, children: [], own: { new: [], review: [], learn: [] }, done: { new: 0, review: 0 }, total: 0,
  }]));
  const byName = new Map(decks.map((d) => [d.name, nodes.get(d.id)]));
  const roots = [];
  for (const n of nodes.values()) {
    let parent = null;
    for (let i = n.name.lastIndexOf('::'); i > 0 && !parent; i = n.name.lastIndexOf('::', i - 1)) {
      parent = byName.get(n.name.slice(0, i)) ?? null;
    }
    (parent ? parent.children : roots).push(n);
  }
  for (const r of db.prepare('SELECT deck_id, count(*) n FROM notes JOIN cards ON note_id=notes.id GROUP BY deck_id').all()) {
    nodes.get(r.deck_id).total = r.n;
  }
  for (const r of db.prepare(`SELECT deck_id, sum(state=0) n, sum(state=2) r FROM reviews WHERE ts>=? GROUP BY deck_id`).all(start)) {
    const n = nodes.get(r.deck_id);
    if (n) n.done = { new: r.n, review: r.r };
  }
  // Geschwisterkarten (Rückrichtung, andere Lücken) warten bis morgen.
  const seen = new Set(db.prepare('SELECT DISTINCT note_id FROM reviews WHERE ts>=?').all(start).map((r) => r.note_id));
  const picked = new Set();
  const add = (kind, rows) => {
    for (const c of rows) {
      if (kind !== 'learn' && (seen.has(c.note_id) || picked.has(c.note_id))) continue;
      picked.add(c.note_id);
      nodes.get(c.deck_id).own[kind].push(c);
    }
  };
  const select = `SELECT c.id, c.note_id, c.due, n.deck_id FROM cards c JOIN notes n ON n.id=c.note_id WHERE c.suspended=0 AND `;
  add('learn', db.prepare(select + 'c.state IN (1,3) AND c.due<? ORDER BY c.due').all(end));
  add('review', db.prepare(select + 'c.state=2 AND c.due<? ORDER BY c.due').all(end));
  add('new', db.prepare(select + 'c.state=0 ORDER BY c.due, c.id').all());

  const collect = (n) => {
    const kids = n.children.map(collect);
    const merge = (kind) => [...n.own[kind], ...kids.flatMap((k) => k.open[kind])];
    n.doneAll = {
      new: n.done.new + kids.reduce((s, k) => s + k.doneAll.new, 0),
      review: n.done.review + kids.reduce((s, k) => s + k.doneAll.review, 0),
    };
    n.totalAll = n.total + kids.reduce((s, k) => s + k.totalAll, 0);
    n.open = {
      learn: merge('learn'),
      review: merge('review').slice(0, Math.max(0, n.reviews_per_day - n.doneAll.review)),
      new: merge('new').slice(0, Math.max(0, n.new_per_day - n.doneAll.new)),
    };
    return n;
  };
  roots.forEach(collect);
  return { roots, nodes };
}

export const countsOf = (open) => ({ new: open.new.length, learn: open.learn.length, review: open.review.length });

function openFor(tree, deckId) {
  if (deckId !== null) return tree.nodes.get(deckId)?.open;
  const all = { new: [], learn: [], review: [] };
  for (const r of tree.roots) for (const k of Object.keys(all)) all[k].push(...r.open[k]);
  return all;
}

export function nextCard(db, deckId, now = Date.now()) {
  const open = openFor(buildTree(db, now), deckId);
  if (!open) return null;
  const counts = countsOf(open);
  const byDue = (a, b) => a.due - b.due;
  const learn = open.learn.sort(byDue);
  const review = open.review.sort(byDue);
  let pick = learn.find((c) => c.due <= now);
  if (!pick && review.length && open.new.length) {
    // Neue Karten gleichmässig unter die Wiederholungen mischen.
    const every = Math.max(2, Math.round((review.length + open.new.length) / open.new.length));
    const done = db.prepare('SELECT count(*) n FROM reviews WHERE ts>=? AND state IN (0,2)').get(dayStart(now)).n;
    pick = done % every === every - 1 ? open.new[0] : review[0];
  }
  pick ??= review[0] ?? open.new[0];
  if (!pick && learn[0]?.due <= now + LEARN_AHEAD_MS) pick = learn[0];
  const result = {
    counts, card: null,
    waitUntil: pick ? null : learn[0]?.due ?? null,
    canUndo: !!lastReview(db, now),
  };
  if (pick) result.card = cardPayload(db, pick.id, now);
  return result;
}

const CARD_SQL = `SELECT c.*, n.type, n.front, n.back, n.tags, n.deck_id, d.name AS deck, d.retention
  FROM cards c JOIN notes n ON n.id=c.note_id JOIN decks d ON d.id=n.deck_id WHERE c.id=?`;

function cardPayload(db, id, now) {
  const c = db.prepare(CARD_SQL).get(id);
  const plan = schedule(c, c.retention, now);
  return {
    id: c.id, noteId: c.note_id, ord: c.ord, type: c.type, front: c.front, back: c.back,
    tags: c.tags.trim().split(' ').filter(Boolean), deck: c.deck, state: c.state, reps: c.reps, lapses: c.lapses,
    intervals: Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, v.due - now])),
  };
}

/* ---------- Antworten ---------- */

const FIELDS = ['state', 'due', 'stability', 'difficulty', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'last_review'];
const UPDATE = `UPDATE cards SET ${FIELDS.map((f) => `${f}=?`).join(',')} WHERE id=?`;

// expectedReps verhindert, dass ein Doppelklick oder zweiter Tab dieselbe Karte zweimal bewertet.
export function answer(db, cardId, rating, duration, expectedReps, now = Date.now()) {
  return tx(db, () => {
    const c = db.prepare(CARD_SQL).get(cardId);
    if (!c) return 'missing';
    if (expectedReps !== undefined && expectedReps !== c.reps) return 'stale';
    const next = schedule(c, c.retention, now)[rating];
    db.prepare(UPDATE).run(...FIELDS.map((f) => next[f]), cardId);
    db.prepare('INSERT INTO reviews (card_id,note_id,deck_id,ts,rating,state,duration,prev) VALUES (?,?,?,?,?,?,?,?)')
      .run(cardId, c.note_id, c.deck_id, now, rating, c.state, Math.min(duration, 60_000),
        JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, c[f]]))));
    return 'ok';
  });
}

function lastReview(db, now) {
  return db.prepare(`SELECT r.* FROM reviews r JOIN cards c ON c.id=r.card_id
    WHERE r.ts>=? AND r.prev IS NOT NULL ORDER BY r.id DESC LIMIT 1`).get(dayStart(now));
}

export function undo(db, now = Date.now()) {
  return tx(db, () => {
    const r = lastReview(db, now);
    if (!r) return null;
    const prev = JSON.parse(r.prev);
    db.prepare(UPDATE).run(...FIELDS.map((f) => prev[f]), r.card_id);
    db.prepare('DELETE FROM reviews WHERE id=?').run(r.id);
    return r.card_id;
  });
}

export function cardById(db, id, now = Date.now()) {
  return cardPayload(db, id, now);
}

/* ---------- Statistik ---------- */

export function stats(db, now = Date.now()) {
  const today = dayStart(now);
  const key = (ts) => {
    const d = new Date(dayStart(ts));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const days = {};
  for (const { ts } of db.prepare('SELECT ts FROM reviews WHERE ts>=?').all(today - 372 * DAY)) {
    const k = key(ts);
    days[k] = (days[k] ?? 0) + 1;
  }
  let streak = 0;
  const cursor = new Date(today);
  if (!days[key(cursor)]) cursor.setDate(cursor.getDate() - 1); // Heute zählt erst ab der ersten Karte.
  while (days[key(cursor)]) { streak++; cursor.setDate(cursor.getDate() - 1); }

  const forecast = Array(30).fill(0);
  for (const { due } of db.prepare('SELECT due FROM cards WHERE suspended=0 AND state<>0').all()) {
    const i = due < today ? 0 : Math.round((dayStart(due) - today) / DAY);
    if (i < 30) forecast[i]++;
  }
  const states = db.prepare(`SELECT
      coalesce(sum(suspended=0 AND state=0),0) AS new,
      coalesce(sum(suspended=0 AND state IN (1,3)),0) AS learning,
      coalesce(sum(suspended=0 AND state=2 AND scheduled_days<21),0) AS young,
      coalesce(sum(suspended=0 AND state=2 AND scheduled_days>=21),0) AS mature,
      coalesce(sum(suspended),0) AS suspended FROM cards`).get();
  const month = db.prepare('SELECT count(*) n, coalesce(sum(rating>1),0) ok FROM reviews WHERE state=2 AND ts>=?').get(today - 29 * DAY);
  const t = db.prepare('SELECT count(*) n, coalesce(sum(duration),0) ms FROM reviews WHERE ts>=?').get(today);
  return {
    today: key(now), days, streak, forecast, states,
    retention: month.n ? month.ok / month.n : null, retentionCount: month.n,
    reviewsToday: t.n, minutesToday: Math.round(t.ms / 60_000),
  };
}
