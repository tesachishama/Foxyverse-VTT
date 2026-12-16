// Roll statistics (pass 5 §5.8). Every roll result is recorded in its own row when it is rolled (and once, at the first start of 0.6.1,
// from the rolls already in the chat): a roll deleted from the chat stays in the statistics. Pure functions (no database): tested on their own.

/**
 * The rows a roll card makes: one per result ("/pdmg 3 2d6" makes three). body: the chat body of a roll (server/rules.js executeRoll).
 * meta: { tableId, chatId, ts, userId, userName, actorId, actorName, reroll, whisper, attempt }. attempt: 0 for the first roll, n for the n-th
 * reroll (0.6.5: undoing a reroll takes its rows out); whisper: the roll was whispered to the GM (never in a player's statistics).
 */
export function rollRows(body, meta) {
  if (body?.t !== 'roll' || !Array.isArray(body.results)) return [];
  return body.results.map((r) => {
    const g = (r.dice ?? []).find((d) => d.results?.length);
    return {
      table_id: meta.tableId, chat_id: meta.chatId ?? null, ts: Number(meta.ts) || 0, user_id: meta.userId ?? null, user_name: String(meta.userName ?? '').slice(0, 60),
      actor_id: meta.actorId ?? null, actor_name: meta.actorName ? String(meta.actorName).slice(0, 80) : null,
      type: String(body.type ?? '').slice(0, 40), kind: String(body.kind ?? '').slice(0, 20), label: String(body.label || body.title || '').slice(0, 80),
      formula: String(body.formula ?? '').slice(0, 300), total: Number(r.total) || 0,
      first: g ? Number(g.results[0]) : null, faces: g ? Number(g.faces) : null, outcome: r.outcome ?? null, reroll: meta.reroll ? 1 : 0,
      whisper: meta.whisper ? 1 : 0, attempt: Math.max(0, Math.trunc(Number(meta.attempt) || 0)),
    };
  });
}

/**
 * Do these rows pass the filters? f: { from, to (ms, inclusive), userId, actorId, type, rerolls }; null / undefined = any. rerolls: false
 * keeps only the first rolls (0.6.5; a reroll counts for whoever rerolled, in its own row).
 */
export function rowMatches(row, f = {}) {
  if (f.rerolls === false && row.reroll) return false;
  if (f.from != null && row.ts < f.from) return false;
  if (f.to != null && row.ts > f.to) return false;
  if (f.userId != null && row.user_id !== f.userId) return false;
  if (f.actorId != null && row.actor_id !== f.actorId) return false;
  if (f.type != null && f.type !== '' && row.type !== f.type) return false;
  return true;
}

const pct = (n, of) => (of ? Math.round((n / of) * 1000) / 10 : 0);
/**
 * The statistics of a list of rows: count, average total, the first die's results (per kind of die: d20, d6...), and for stat checks
 * (rows with an outcome) the success / failure / critical rates, in per cent.
 */
export function rollStats(rows) {
  const count = rows.length, sum = rows.reduce((n, r) => n + r.total, 0);
  const dice = {};
  for (const r of rows) {
    if (!r.faces || r.first == null) continue;
    const d = (dice[r.faces] ??= { faces: r.faces, count: 0, sum: 0, counts: {} });
    d.count++; d.sum += r.first; d.counts[r.first] = (d.counts[r.first] ?? 0) + 1;
  }
  const firstDice = Object.values(dice).sort((a, b) => b.count - a.count || b.faces - a.faces)
    .map((d) => ({ faces: d.faces, count: d.count, average: Math.round((d.sum / d.count) * 100) / 100, expected: (d.faces + 1) / 2, counts: d.counts }));
  const graded = rows.filter((r) => r.outcome), o = (k) => graded.filter((r) => r.outcome === k).length;
  const checks = rows.filter((r) => r.kind === 'stat' && r.outcome);
  const c = (k) => checks.filter((r) => r.outcome === k).length;
  const rates = (n, k) => ({ count: n, success: pct(k('success') + k('critSuccess'), n), failure: pct(k('failure') + k('critFailure'), n), critSuccess: pct(k('critSuccess'), n), critFailure: pct(k('critFailure'), n) });
  return {
    count, average: count ? Math.round((sum / count) * 100) / 100 : 0, rerolls: rows.filter((r) => r.reroll).length,
    firstDice, checks: rates(checks.length, c), graded: rates(graded.length, o),
  };
}

/**
 * May a player see this row in their statistics (0.6.5)? Only stat checks, never a roll whispered to the GM, never a roll without a sheet,
 * and only the sheets they may count: seeSheet(actorId) -> boolean (a PC or a sheet they may see, whose name is not hidden from them).
 * The server filters the rows before any total is made, so nothing else is in the answer, not even in an average.
 */
export const playerMaySee = (row, seeSheet) => row.kind === 'stat' && !row.whisper && row.actor_id != null && !!seeSheet(row.actor_id);
