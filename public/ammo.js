// A weapon's magazine and ammunition (0.6.5). Pure (no DOM): shared by the sheet, the server (which checks every shot and reload) and the tests.
//
// item.ammo = { on, mag, magMax, total }: on ticks the feature; mag is what the magazine holds now (0 to magMax), total the rounds left
// outside it (the reserve).

const int = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.trunc(Number(v)) || 0));
export const AMMO_MAX = 1_000_000;
/** A clean ammo record (missing: off, empty). The magazine never holds more than its size. */
export function cleanAmmo(raw) {
  const magMax = int(raw?.magMax, 0, 9999);
  return { on: raw?.on === true, mag: int(raw?.mag, 0, magMax), magMax, total: int(raw?.total, 0, AMMO_MAX) };
}
/** Reload: the magazine takes what it lacks from the reserve, as far as the reserve goes. Returns { ammo, moved }. */
export function reloadAmmo(raw) {
  const a = cleanAmmo(raw), moved = Math.min(a.magMax - a.mag, a.total);
  return { ammo: { ...a, mag: a.mag + moved, total: a.total - moved }, moved };
}
/** One shot: one round out of the magazine. An empty magazine refuses (error 'empty'); so does a weapon without the feature ('off'). */
export function fireAmmo(raw) {
  const a = cleanAmmo(raw);
  if (!a.on) return { error: 'off', ammo: a };
  if (a.mag <= 0) return { error: 'empty', ammo: a };
  return { ammo: { ...a, mag: a.mag - 1 } };
}
