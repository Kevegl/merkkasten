// Lückentext-Syntax {{c1::Text::Hinweis}}. Wird von Server und Browser benutzt.

export function clozeNumbers(text) {
  const found = new Set();
  for (const m of text.matchAll(/\{\{c(\d+)::/g)) if (+m[1] > 0) found.add(+m[1]);
  return [...found].sort((a, b) => a - b);
}

// Ende der Lücke suchen und dabei Klammern zählen, damit \frac{a}{b}}} richtig endet.
function closing(text, from) {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      if (depth > 0) depth--;
      else if (text[i + 1] === '}') return i;
    }
  }
  return -1;
}

function mathRanges(text) {
  return [...text.matchAll(/\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g)]
    .map((m) => [m.index, m.index + m[0].length]);
}

export function renderCloze(text, active, reveal, insideMath = false) {
  const ranges = mathRanges(text);
  let out = '';
  let pos = 0;
  const open = /\{\{c(\d+)::/g;
  let m;
  while ((m = open.exec(text))) {
    const start = m.index + m[0].length;
    const end = closing(text, start);
    if (end < 0) break;
    const math = insideMath || ranges.some(([a, b]) => m.index > a && m.index < b);
    const inner = text.slice(start, end);
    const split = inner.includes('{{c') ? -1 : inner.lastIndexOf('::');
    const body = split < 0 ? inner : inner.slice(0, split);
    const hint = split < 0 ? '' : inner.slice(split + 2);
    out += text.slice(pos, m.index);
    if (+m[1] !== active) out += renderCloze(body, active, reveal, math);
    else if (math) out += reveal ? `\\boxed{${renderCloze(body, active, reveal, math)}}` : '\\boxed{\\,\\ldots\\,}';
    else if (reveal) out += `<span class="cloze">${renderCloze(body, active, reveal)}</span>`;
    else out += `<span class="cloze">[${hint || '…'}]</span>`;
    pos = end + 2;
    open.lastIndex = pos;
  }
  return out + text.slice(pos);
}
