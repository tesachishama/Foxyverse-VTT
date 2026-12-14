// The ruler (pass 5 §3.5): anyone measures a distance in cells, step by step; the others see it live, in the measurer's colour.
// Pure (no DOM): shared by the page, the server and the tests. Nothing is ever stored.
import { pathCells } from './walls.js';

/** Live rulers vanish on the other pages after this long without news (let go off the map, tab closed, connection lost). */
export const RULER_TTL = 3000;
/** At most this often a page sends where its ruler is (ms): about 10 a second. */
export const RULER_EVERY = 100;
/** The server takes at most this many ruler updates a second from one page (a little over 10, for timing jitter). */
export const RULER_MAX_PER_SEC = 15;

/** A ruler's length in cells (a diagonal step counts as one cell, like the moves), to one decimal. */
export const rulerCells = (pts, grid) => Math.round(pathCells(pts, grid) * 10) / 10;

/** A ruler's points as sent: 2 to 50 points [x, y], rounded; anything else is null. */
export function cleanRulerPts(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const out = pts.slice(0, 50).map((p) => (Array.isArray(p) ? [Math.round(Number(p[0])), Math.round(Number(p[1]))] : null));
  return out.every((p) => p && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) < 1e6 && Math.abs(p[1]) < 1e6) ? out : null;
}

/**
 * At most one call every `every` ms; the last value always gets through (sent when the wait ends). send(v) gets the value;
 * flush(v) sends v now (the end of a measure). Clock injectable for the tests: now(), later(fn, ms) -> handle, cancel(handle).
 */
export function throttle(send, every = RULER_EVERY, { now = () => Date.now(), later = setTimeout, cancel = clearTimeout } = {}) {
  let last = -Infinity, timer = null, waiting;
  const fire = () => { timer = null; last = now(); send(waiting); };
  return {
    push(v) {
      waiting = v;
      if (timer) return;
      const wait = last + every - now();
      if (wait <= 0) fire(); else timer = later(fire, wait);
    },
    flush(v) { if (timer) { cancel(timer); timer = null; } waiting = v; last = now(); send(v); },
  };
}

/** Rulers of the other pages still to draw: those heard from in the last RULER_TTL ms. rulers: Map key -> { pts, color, at }. */
export function liveRulers(rulers, now, ttl = RULER_TTL) {
  for (const [k, r] of rulers) if (now - r.at > ttl) rulers.delete(k);
  return [...rulers.values()];
}

/** The server's flood guard: may this page send one more update now? times: its recent update times (kept, mutated). */
export function rulerAllowed(times, now, max = RULER_MAX_PER_SEC) {
  while (times.length && now - times[0] >= 1000) times.shift();
  if (times.length >= max) return false;
  times.push(now); return true;
}
