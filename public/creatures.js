// Creatures (0.6.6): a sheet marked "creature" is a model; putting its token down makes an independent, numbered copy of it.
// Pure (no DOM): the page, the server and the tests share it.

/** The kind of a sheet for the lists: 'copy' (a creature's copy: never listed), 'creature' (a model), 'pc' or 'npc'. */
export function sheetKind(actor) {
  if (actor?.copy) return 'copy';
  if (actor?.creature) return 'creature';
  return Object.values(actor?.perms ?? {}).includes('edit') ? 'pc' : 'npc';
}

/**
 * The number of the next copy: one more than the highest number among the copies that exist now (so "Wolf 1, 2, 3", and after all the
 * wolves are gone, "Wolf 1" again). Numbers that are not positive integers are ignored.
 */
export function nextCopyNumber(numbers) {
  let hi = 0;
  for (const n of numbers ?? []) { const v = Number(n); if (Number.isSafeInteger(v) && v > hi) hi = v; }
  return hi + 1;
}

/** "Wolf" and 3 -> "Wolf 3" (cut so that the number always fits in a sheet's 80 characters). */
export function copyName(base, n) {
  const b = String(base ?? '').trim() || 'Creature', tail = ` ${n}`;
  return b.slice(0, 80 - tail.length) + tail;
}

/**
 * The name proposed for a new model made from a copy ("Save as a creature sheet"): the copy's name without its number, then the first of
 * "Wolf (2)", "Wolf (3)"... that no model of the table uses yet. The GM can change it.
 */
export function modelNameFor(copyNameText, base, takenNames) {
  const taken = new Set([...(takenNames ?? [])].map((x) => String(x).trim().toLowerCase()));
  const plain = String(base ?? '').trim() || String(copyNameText ?? '').replace(/\s+\d+$/, '').trim() || 'Creature';
  if (!taken.has(plain.toLowerCase())) return plain;
  for (let i = 2; ; i++) { const c = `${plain} (${i})`; if (!taken.has(c.toLowerCase())) return c; }
}
