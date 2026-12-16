// Small display rules shared by the page and the tests. Pure: no DOM, no storage.

/** A modifier as it acts on the die: "-3", "+1", and "-0" for zero (talent tiers are maluses on a roll-under d20). */
export const signed = (n) => (Number(n) > 0 ? '+' : '-') + Math.abs(Number(n) || 0);

/** "T2 -3": a talent tier with its modifier, signed as it acts on the die. Display only, the server does the maths. */
export const tierLabel = (tiers, n) => `T${n} ${signed(tiers?.[n] ?? 0)}`;

/** Damage rolls of one application, e.g. "20−5 + 15−5". Empty when there is nothing to explain (one roll, no armor). */
export function damageDetail(rolls) {
  if (!Array.isArray(rolls) || !rolls.length) return '';
  if (rolls.length === 1 && !rolls[0].armor && rolls[0].base === undefined) return '';
  // with a multiplier (pass 5 §5.2): "20×0.5=10−5", each roll multiplied (rounded up), then the defense
  return rolls.map((r) => `${r.base !== undefined ? `${r.base}×${r.mult ?? ''}=`.replace('×=', '×') : ''}${r.raw}${r.armor ? `−${r.armor}` : ''}`).join(' + ');
}
/** "took 25 damage (20−5 + 15−5)": the total received, then how it was made. tookWord(n) gives the words around the number. */
export const damageText = (a, tookWord) => {
  const d = damageDetail(a.mult !== undefined ? (a.rolls ?? []).map((r) => ({ ...r, mult: a.mult })) : a.rolls);
  return tookWord(a.dealt) + (d ? ` (${d})` : '');
};

/** Compendium search: entries whose name contains the query (case and accents ignored). */
const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const matchesSearch = (name, query) => !query?.trim() || fold(name).includes(fold(query.trim()));

/** The quick modifier buttons of a sheet (ROADMAP 4 §4.4): add n to the roll modifier. A plain number is summed ("+2" + 3 = "+5", 0 = empty);
 *  anything else (a formula) gets "+n" / "-n" put after it. */
export function bumpMod(cur, n) {
  const s = String(cur ?? '').trim(), k = Number(n) || 0;
  if (!s || /^[+-]?\d+$/.test(s)) { const v = (Number(s) || 0) + k; return v === 0 ? '' : (v > 0 ? '+' : '') + v; }
  return `${s}${k >= 0 ? '+' : '-'}${Math.abs(k)}`;
}
export const MOD_STEPS = [-10, -5, -3, -1, 1, 3, 5, 10];
/** The sheet list search (ROADMAP 4 §4.2): by name or "@" alias. */
export const sheetMatches = (a, q) => matchesSearch(a.name, q) || (!!a.alias && matchesSearch(a.alias, String(q ?? '').replace(/^@/, '')));

/** The compendium's order (ROADMAP 4 §7.1): 'az', 'za' (by name or title, accents and case ignored), 'new' / 'old' (by creation date). */
export const COMP_SORTS = ['az', 'za', 'new', 'old'];
export function sortEntries(list, mode = 'az') {
  const key = (x) => fold(x.name ?? x.title ?? ''), by = (x) => Number(x.created) || 0;
  const out = [...(list ?? [])];
  if (mode === 'new' || mode === 'old') out.sort((a, b) => (mode === 'new' ? by(b) - by(a) : by(a) - by(b)) || key(a).localeCompare(key(b)));
  else out.sort((a, b) => (mode === 'za' ? -1 : 1) * key(a).localeCompare(key(b)));
  return out;
}

/**
 * A chat message that is only "@alias" mentions (who speaks) and says nothing: not sent (pass 5 §1.12). aliases: the sheets' aliases;
 * "mj" and "gm" (narration) count too. Same reading as the server's narration (an alias ends at a space or punctuation).
 */
export function onlyMentions(text, aliases) {
  const names = [...aliases.filter(Boolean).map((a) => String(a).trim().toLowerCase()), 'mj', 'gm'].sort((a, b) => b.length - a.length);
  let rest = String(text ?? '').trim(), found = false;
  for (;;) {
    rest = rest.replace(/^[\s:]+/, '');
    if (!rest.startsWith('@')) break;
    const low = rest.toLowerCase(), hit = names.find((n) => low.startsWith(n, 1) && (rest.length === n.length + 1 || /[\s,.:;!?)]/.test(rest[n.length + 1])));
    if (!hit) break;
    rest = rest.slice(hit.length + 1); found = true;
  }
  return found && !rest.replace(/[\s:,.;!?)]+/g, '');
}

/**
 * When a chat message was sent (pass 5 §4.2): "14:05" the same day, else "13/12 14:05" (French) or "Dec 13 14:05" (English), with the year
 * when it is not this year. Local time.
 */
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function stampText(ts, now = Date.now(), lang = 'fr') {
  const d = new Date(Number(ts) || 0), n = new Date(now), p = (x) => String(x).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === n.toDateString()) return time;
  const year = d.getFullYear() !== n.getFullYear() ? (lang === 'en' ? `, ${d.getFullYear()}` : `/${d.getFullYear()}`) : '';
  return lang === 'en' ? `${MONTHS_EN[d.getMonth()]} ${d.getDate()}${year} ${time}` : `${p(d.getDate())}/${p(d.getMonth() + 1)}${year} ${time}`;
}

/** What a roll card says it is (pass 5 §4.5): the button's label and the roll's type ("Coup d'épée — Dégâts physiques"), or just the type. */
export const rollHeading = (b) => { const label = String(b?.label ?? '').trim(), title = String(b?.title ?? b?.type ?? '').trim();
  return label && title && label.toLowerCase() !== title.toLowerCase() ? `${label} — ${title}` : label || title; };

/**
 * The sheet's modifier buttons (pass 5 §5.1): a bonus row (−1 −3 −5 −10: a roll-under d20 gets easier) and a malus row (+1 +3 +5 +10).
 * One button at a time: a click picks it (replacing the one before), a click on the picked one turns it off.
 */
export const MOD_BONUS = [-1, -3, -5, -10], MOD_MALUS = [1, 3, 5, 10];
export const pickStep = (cur, n) => (Number(cur) === Number(n) ? 0 : Number(n) || 0);
/** The modifier sent with a roll: the picked button plus the free field ("+2" and -3 make "-1"; a formula is kept after it). */
export function rollModifier(step, free) {
  const k = Number(step) || 0, s = String(free ?? '').trim();
  if (!s) return k ? (k > 0 ? '+' : '') + k : '';
  if (/^[+-]?\d+$/.test(s)) { const v = k + Number(s); return v === 0 ? '' : (v > 0 ? '+' : '') + v; }
  if (!k) return s;
  return `${k > 0 ? '+' : ''}${k}${/^[+-]/.test(s) ? s : '+' + s}`;
}

/**
 * Reorder a sheet's list (pass 5 §6.7: spells, items, talents by drag and drop): a new array where el sits just before target
 * (or just after it when after is true). Items move within their section: target is an item of the same section, so the other
 * sections keep their order. Unknown elements, or el dropped on itself: the list as it was (a copy).
 */
export function moveNear(list, el, target, after = false) {
  const out = [...(list ?? [])];
  const from = out.indexOf(el);
  if (from < 0 || el === target || !out.includes(target)) return out;
  out.splice(from, 1);
  const to = out.indexOf(target) + (after ? 1 : 0);
  out.splice(to, 0, el);
  return out;
}

/** What a result keeps once rerolled: its total and its grade. */
export const resultSummary = (results) => (results ?? []).map((r) => ({ total: r.total, ...(r.outcome ? { outcome: r.outcome } : {}) }));
/**
 * Every result a card had before its rerolls, oldest first: one list per attempt (one entry per repeat of the roll). Cards rerolled since
 * 0.6.2 keep them all ("previous"); older ones kept the first results ("original") and, for a single roll, the earlier totals ("history").
 */
export function rerollHistory(b) {
  if (!b?.rerolls) return [];
  if (Array.isArray(b.previous)) return b.previous;
  if (b.count === 1 && Array.isArray(b.history) && b.history.length) return b.history.map((sum, k) => (k === 0 && b.original?.[0] ? [b.original[0]] : [{ total: sum }]));
  return b.original ? [b.original] : [];
}

/**
 * Reordering with the rows moving aside (0.6.5): where a dragged row would land. mids: the middle (y) of every row as they stood when the
 * drag began, from: the dragged row, center: the dragged row's middle now. Returns k, the place it takes (0 .. mids.length - 1).
 */
export function dropSlot(mids, from, center) {
  let k = 0;
  for (let i = 0; i < mids.length; i++) if (i !== from && mids[i] < center) k++;
  return k;
}
/** How far row i moves aside while the dragged row (from) would land at k: up or down by the dragged row's size, or not at all. */
export function slotShift(i, from, k, size) {
  if (i === from) return 0;
  if (from < k && i > from && i <= k) return -size;
  if (k < from && i >= k && i < from) return size;
  return 0;
}
/** The drop as sortable() reports it: onMove(from, to, after), or null when the row stays where it was. */
export const slotMove = (from, k) => (k === from ? null : k > from ? { to: k, after: true } : { to: k, after: false });
