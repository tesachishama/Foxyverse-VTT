// The text editor's rules (ROADMAP 4 §5.1). Pure (no DOM): shared by public/editor.js and the tests.
// Every edit takes the text and the selection (start, end) and returns { value, start, end }: the new text and where the selection goes.

/**
 * Put marks around the selection (bold "**", italic "*", underline "__"). Nothing selected: the marks go in at the caret, with the caret
 * between them. A selection already between those marks loses them (the button works both ways).
 */
export function surround(value, start, end, mark) {
  const before = value.slice(0, start), sel = value.slice(start, end), after = value.slice(end), n = mark.length;
  if (before.endsWith(mark) && after.startsWith(mark) && !(mark === '*' && before.endsWith('**') && after.startsWith('**'))) {
    return { value: before.slice(0, -n) + sel + after.slice(n), start: start - n, end: end - n };
  }
  if (sel.length > 2 * n && sel.startsWith(mark) && sel.endsWith(mark)) {
    const inner = sel.slice(n, -n);
    return { value: before + inner + after, start, end: start + inner.length };
  }
  return { value: before + mark + sel + mark + after, start: start + n, end: end + n };
}

const lineStart = (value, i) => value.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (value, i) => { const k = value.indexOf('\n', i); return k < 0 ? value.length : k; };
const PREFIX = { heading: /^#{1,3}\s+/, bullet: /^[-*]\s+/, numbered: /^\d{1,4}[.)]\s+/ };

/**
 * Start every line of the selection with a heading "# ", a bullet "- " or a number "1. ", "2. "... If every line already has it, it is
 * taken off instead. Other list marks are replaced (a bullet line becomes numbered).
 */
export function prefixLines(value, start, end, kind) {
  const from = lineStart(value, start), to = lineEnd(value, Math.max(start, end - (end > start && value[end - 1] === '\n' ? 1 : 0)));
  const lines = value.slice(from, to).split('\n');
  const all = lines.every((l) => PREFIX[kind].test(l));
  const out = lines.map((l, i) => {
    const bare = l.replace(PREFIX.heading, '').replace(PREFIX.bullet, '').replace(PREFIX.numbered, '');
    if (all) return bare;
    return (kind === 'heading' ? '# ' : kind === 'bullet' ? '- ' : `${i + 1}. `) + bare;
  }).join('\n');
  return { value: value.slice(0, from) + out + value.slice(to), start: from, end: from + out.length };
}

/** Enter at the caret (no selection): in a list, the next item ("- " or the next number); on an empty item, the list ends. null: a plain Enter. */
export function enterInList(value, pos) {
  const from = lineStart(value, pos), line = value.slice(from, pos);
  if (lineEnd(value, pos) !== pos) return null; // only at the end of a line
  const b = /^(\s*)([-*])\s+(.*)$/.exec(line), n = /^(\s*)(\d{1,4})([.)])\s+(.*)$/.exec(line);
  const m = b ?? n; if (!m) return null;
  const empty = !(b ? b[3] : n[4]).trim();
  if (empty) return { value: value.slice(0, from) + value.slice(pos), start: from, end: from }; // an empty item: out of the list
  const next = b ? `\n${b[1]}${b[2]} ` : `\n${n[1]}${Number(n[2]) + 1}${n[3]} `;
  return { value: value.slice(0, pos) + next + value.slice(pos), start: pos + next.length, end: pos + next.length };
}

/** A roll button's text: [pdmg 2d6 | label]. */
export function rollTag(type, formula, label) {
  const ty = String(type ?? '').trim(), f = String(formula ?? '').replace(/[\]|]/g, '').trim(), l = String(label ?? '').replace(/[\]]/g, '').trim();
  return `[${ty}${f ? ' ' + f : ''}${l ? ' | ' + l : ''}]`;
}
/** Put text in place of the selection; the caret goes after it. */
export const insertAt = (value, start, end, text) => ({ value: value.slice(0, start) + text + value.slice(end), start: start + text.length, end: start + text.length });

// ---------------------------------------------------------------- merging two versions of a shared note
/** Matching lines of a and b (longest common subsequence): Map(index in a -> index in b). */
function lcs(a, b) {
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const map = new Map();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { map.set(i, j); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  return map;
}
const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
/**
 * Three-way merge by lines: "base" is the text this page started from, "mine" what it wants to save, "theirs" what the server has now.
 * A part changed on one side only takes that change; a part changed on both sides keeps both versions, theirs first, then mine
 * (counted in "conflicts", so that the person reads it again before saving). Nothing is ever dropped silently.
 */
export function mergeText(base, mine, theirs) {
  const B = String(base ?? '').split('\n'), A = String(mine ?? '').split('\n'), T = String(theirs ?? '').split('\n');
  if (B.length * Math.max(A.length, T.length) > 4_000_000) return { text: same(A, B) ? T.join('\n') : same(T, B) ? A.join('\n') : [...T, ...A].join('\n'), conflicts: same(A, B) || same(T, B) ? 0 : 1 };
  const ma = lcs(B, A), mt = lcs(B, T), out = [];
  let conflicts = 0, i = 0, a = 0, t = 0;
  const chunk = (bi, ai, ti) => {
    const b = B.slice(i, bi), x = A.slice(a, ai), y = T.slice(t, ti);
    if (same(x, b)) out.push(...y); else if (same(y, b) || same(x, y)) out.push(...x); else { out.push(...y, ...x); conflicts++; }
  };
  for (let k = 0; k < B.length; k++) {
    if (!ma.has(k) || !mt.has(k) || ma.get(k) < a || mt.get(k) < t) continue; // a line both sides kept: a fixed point
    chunk(k, ma.get(k), mt.get(k));
    out.push(B[k]); i = k + 1; a = ma.get(k) + 1; t = mt.get(k) + 1;
  }
  chunk(B.length, A.length, T.length);
  return { text: out.join('\n'), conflicts };
}

/**
 * An editor in edit mode is drawn again with a newer saved text (somebody saved meanwhile, the page caught up). st: { base, draft, auto }
 * (base: the text editing started from; draft: what is typed, null when nothing yet; auto: it opened by itself on an empty text).
 *  - 'keep': something was typed: the draft and its base stay (saving then merges with the newer text);
 *  - 'rebase': nothing typed: editing goes on from the newer text (new base, and the caller's revision with it);
 *  - 'read': nothing typed in an editor that only opened because the text was empty, and it is not empty any more: back to reading.
 * Without this, an untouched editor showed the newer text over the old (empty) base, and saving "merged" the text with itself: it doubled.
 */
export function editorFollow(st, value) {
  if (value === st.base) return 'keep';
  if (st.draft != null && st.draft !== st.base) return 'keep';
  return st.auto && String(value).trim() ? 'read' : 'rebase';
}

/**
 * A text that is the very same block repeated whole N times (N >= 2), as the doubled notes were: { block, times }, else null.
 * The block must hold at least two lines: one line said twice may be meant ("- potion" twice), so it is not "repaired".
 * The copies were put together with "\n" (lines), so a text is cut into lines and every copy must match exactly.
 */
export function repeatedBlock(text) {
  const lines = String(text ?? '').split('\n'), n = lines.length;
  for (let p = 2; p <= n / 2; p++) {
    if (n % p) continue;
    let ok = true;
    for (let i = p; i < n && ok; i++) ok = lines[i] === lines[i - p];
    if (ok && lines.slice(0, p).some((l) => l.trim())) return { block: lines.slice(0, p).join('\n'), times: n / p };
  }
  return null;
}

/**
 * Worth a look by hand (never changed by itself): a text that starts with a block of 2+ lines (not all blank) said again right after it
 * without being only copies of it, or one non-blank line said again and again (a doubled one-line note, or meant so).
 */
export function looksDoubled(text) {
  if (repeatedBlock(text)) return false;
  const lines = String(text ?? '').split('\n');
  if (lines.length > 1 && lines[0].trim() && lines.every((l) => l === lines[0])) return true;
  for (let p = 2; p * 2 <= lines.length; p++) {
    let ok = true;
    for (let i = 0; i < p && ok; i++) ok = lines[i] === lines[i + p];
    if (ok && lines.slice(0, p).some((l) => l.trim())) return true;
  }
  return false;
}

// ---------------------------------------------------------------- images in texts (pass 5 §6.12)
/** Only our own uploads are ever shown: "/uploads/<sha256>.<png|jpg|webp|gif>" (what /upload and /upload-url give). */
export const UPLOAD_IMAGE = /^\/uploads\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/;
/**
 * A line that is an image, "![text](/uploads/….png)" (spaces around allowed): { alt, src }, else null. Anything else, an outside
 * address included, is not an image and stays plain text.
 */
export function imageLine(line) {
  const m = /^\s*!\[([^\]\n]*)\]\(\s*([^)\s]+)\s*\)\s*$/.exec(String(line ?? ''));
  return m && UPLOAD_IMAGE.test(m[2]) ? { alt: m[1].trim(), src: m[2] } : null;
}
/** The text of an image, on a line of its own. */
export const imageTag = (alt, src) => `![${String(alt ?? '').replace(/[[\]\n]/g, ' ').trim()}](${src})`;
/** Put an image at the caret, on a line of its own (a line break is added before / after when needed); the caret goes after it. */
export function insertImage(value, start, end, alt, src) {
  const before = value.slice(0, start), after = value.slice(end);
  const text = (before && !before.endsWith('\n') ? '\n' : '') + imageTag(alt, src) + (after.startsWith('\n') ? '' : '\n');
  return insertAt(value, start, end, text);
}
