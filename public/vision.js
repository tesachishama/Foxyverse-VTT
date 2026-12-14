// Line-of-sight geometry. Pure functions, no DOM: used by the map renderer and by the tests.
// Walls: see walls.js. Distances in px unless stated; token vision/light are in grid cells.
import { blocksSight } from './walls.js';

/** Segments that block sight and light: walls that do, closed doors, and the map border (tangible-only walls do not). */
// kept per walls list (a scene's walls are always replaced, never changed in place), so the rays' grid is built once per change
const blockerCache = new WeakMap();
export function blockers(scene) {
  const w = scene.width || 2000, h = scene.height || 1400, walls = scene.walls || [];
  const hit = Array.isArray(scene.walls) && blockerCache.get(scene.walls);
  if (hit && hit.w === w && hit.h === h) return hit.out;
  const out = [[0, 0, w, 0], [w, 0, w, h], [w, h, 0, h], [0, h, 0, 0]];
  for (const s of walls) if (blocksSight(s)) out.push(s);
  if (Array.isArray(scene.walls)) blockerCache.set(scene.walls, { w, h, out });
  return out;
}

function raySeg(ox, oy, dx, dy, s) {
  const sx = s[2] - s[0], sy = s[3] - s[1];
  const den = dx * sy - dy * sx;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((s[0] - ox) * sy - (s[1] - oy) * sx) / den;
  const u = ((s[0] - ox) * dy - (s[1] - oy) * dx) / den;
  return t >= 0 && u >= -1e-9 && u <= 1 + 1e-9 ? t : null;
}

/** Polygon of everything visible from (ox, oy), by casting rays at every wall endpoint (+/- a hair). */
const polyCache = new WeakMap(); // segs -> Map("x,y" -> polygon): lights stand still, so their polygons are made once
export function visibilityPolygon(ox, oy, segs) {
  let memo = polyCache.get(segs); if (!memo) polyCache.set(segs, (memo = new Map()));
  const key = ox + ',' + oy, known = memo.get(key);
  if (known) return known;
  const poly = castPolygon(ox, oy, segs);
  if (memo.size > 300) memo.delete(memo.keys().next().value);
  memo.set(key, poly);
  return poly;
}
function castPolygon(ox, oy, segs) {
  const ix = segIndex(segs), cast = ix && inBox(ix, ox, oy) ? (dx, dy) => castGrid(ix, ox, oy, dx, dy) : (dx, dy) => castAll(segs, ox, oy, dx, dy);
  const seen = new Set(), angles = [];
  for (const s of segs) for (let i = 0; i < 4; i += 2) {
    const k = s[i] + ',' + s[i + 1]; if (seen.has(k)) continue; // walls share their ends: one set of rays per corner
    seen.add(k);
    const a = Math.atan2(s[i + 1] - oy, s[i] - ox); angles.push(a - 1e-5, a, a + 1e-5);
  }
  const pts = [];
  for (const a of angles) {
    const dx = Math.cos(a), dy = Math.sin(a), best = cast(dx, dy);
    if (best < Infinity) pts.push([a, ox + dx * best, oy + dy * best]);
  }
  pts.sort((p, q) => p[0] - q[0]);
  return pts.map((p) => [p[1], p[2]]);
}
/** The nearest hit of a ray among all segments (the plain way, for a point outside the walls' box). */
function castAll(segs, ox, oy, dx, dy) {
  let best = Infinity;
  for (const s of segs) { const t = raySeg(ox, oy, dx, dy, s); if (t !== null && t < best) best = t; }
  return best;
}
// Rays are cast through a grid of buckets (each holds the segments crossing its box), nearest buckets first, and stop as soon as a hit
// is nearer than the next bucket: the same result as trying every segment, without trying them all (big imported maps have thousands).
const indexes = new WeakMap(); // segs array -> grid
function segIndex(segs) {
  if (segs.length < 48) return null; // few walls: the plain way is as quick
  let ix = indexes.get(segs); if (ix) return ix;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of segs) { x0 = Math.min(x0, s[0], s[2]); y0 = Math.min(y0, s[1], s[3]); x1 = Math.max(x1, s[0], s[2]); y1 = Math.max(y1, s[1], s[3]); }
  const size = Math.max(16, Math.sqrt(((x1 - x0) * (y1 - y0) || 1) / segs.length) * 2);
  const cols = Math.max(1, Math.ceil((x1 - x0) / size) + 1), rows = Math.max(1, Math.ceil((y1 - y0) / size) + 1);
  const cells = Array.from({ length: cols * rows }, () => []);
  segs.forEach((s, i) => { // every bucket the segment crosses (walked along it, a little wide so no bucket is missed)
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]), n = Math.max(1, Math.ceil((len / size) * 2)), got = new Set();
    for (let k = 0; k <= n; k++) {
      const x = s[0] + ((s[2] - s[0]) * k) / n, y = s[1] + ((s[3] - s[1]) * k) / n;
      for (const ex of [-1e-6, 1e-6]) for (const ey of [-1e-6, 1e-6]) {
        const c = Math.min(cols - 1, Math.max(0, Math.floor((x + ex * size - x0) / size))), r = Math.min(rows - 1, Math.max(0, Math.floor((y + ey * size - y0) / size)));
        got.add(r * cols + c);
      }
    }
    // a segment crossing a bucket corner between two samples: its neighbours too
    for (const id of [...got]) { const c = id % cols, r = (id - c) / cols; for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const cc = c + dc, rr = r + dr; if (cc >= 0 && rr >= 0 && cc < cols && rr < rows) got.add(rr * cols + cc); } }
    for (const id of got) cells[id].push(i);
  });
  ix = { segs, x0, y0, size, cols, rows, cells, stamp: new Int32Array(segs.length), ray: 0 };
  indexes.set(segs, ix);
  return ix;
}
const inBox = (ix, x, y) => x >= ix.x0 && y >= ix.y0 && x <= ix.x0 + ix.cols * ix.size && y <= ix.y0 + ix.rows * ix.size;
function castGrid(ix, ox, oy, dx, dy) {
  const { size, cols, rows, cells, segs, stamp } = ix, ray = ++ix.ray;
  let c = Math.min(cols - 1, Math.floor((ox - ix.x0) / size)), r = Math.min(rows - 1, Math.floor((oy - ix.y0) / size));
  const sc = dx > 0 ? 1 : -1, sr = dy > 0 ? 1 : -1;
  const edgeX = (k) => ix.x0 + (k + (dx > 0 ? 1 : 0)) * size, edgeY = (k) => ix.y0 + (k + (dy > 0 ? 1 : 0)) * size;
  let tx = dx ? (edgeX(c) - ox) / dx : Infinity, ty = dy ? (edgeY(r) - oy) / dy : Infinity;
  const stepX = dx ? size / Math.abs(dx) : Infinity, stepY = dy ? size / Math.abs(dy) : Infinity;
  let best = Infinity;
  while (c >= 0 && r >= 0 && c < cols && r < rows) {
    for (const i of cells[r * cols + c]) {
      if (stamp[i] === ray) continue; stamp[i] = ray;
      const t = raySeg(ox, oy, dx, dy, segs[i]); if (t !== null && t < best) best = t;
    }
    const exit = Math.min(tx, ty);
    if (best <= exit) break;
    if (tx < ty) { c += sc; tx += stepX; } else { r += sr; ty += stepY; }
  }
  return best;
}

export function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The vision model (ROADMAP 2 §4).
 *  L (light)  = every light (GM lights, lights tokens carry), stopped by walls that block light, minus anti-lights.
 *               A scene that is not dark is all light.
 *  V (vision) = the union of the viewers' sight, each limited by its radius (in cells; 0 = sees nothing) and by walls.
 *  A light only adds to L, a viewer only adds to V. What the page shows: V ∩ L. A viewer with darkvision sees its whole V
 *  without light, but what lies outside L is shown in black and white.
 *
 * viewers: [{x, y, vision, darkvision?}]
 * lights:  [{x, y, radius, anti?, playersWin?, player?}]   radius in cells
 *   anti: removes light under its area. It always wins over lights, except a player's token light when it has playersWin.
 * Returns { dark, sight, lit, anti, canSee(x, y), isLit(x, y), grey(x, y) }:
 *   canSee: inside what is shown; grey: shown, but only thanks to darkvision (black and white).
 */
export function computeVision(scene, viewers, lights) {
  const segs = blockers(scene), g = scene.grid || 70, dark = !!scene.dark;
  const sight = viewers.filter((v) => (Number(v.vision) || 0) > 0)
    .map((v) => ({ x: v.x, y: v.y, r: v.vision * g, dv: !!v.darkvision, poly: visibilityPolygon(v.x, v.y, segs) }));
  const zone = (l) => ({ x: l.x, y: l.y, r: l.radius * g, player: !!l.player, playersWin: !!l.playersWin, poly: visibilityPolygon(l.x, l.y, segs) });
  const lit = lights.filter((l) => l.radius > 0 && !l.anti).map(zone);
  const anti = lights.filter((l) => l.radius > 0 && l.anti).map(zone);
  const covers = (z, x, y) => Math.hypot(x - z.x, y - z.y) <= z.r && pointInPoly(x, y, z.poly);
  const isLit = (x, y) => !dark || lit.some((l) => covers(l, x, y) && !anti.some((a) => covers(a, x, y) && !(a.playersWin && l.player)));
  const inV = (s, x, y) => covers(s, x, y);
  const canSee = (x, y) => sight.some((s) => inV(s, x, y) && (s.dv || isLit(x, y)));
  const grey = (x, y) => dark && !isLit(x, y) && sight.some((s) => s.dv && inV(s, x, y));
  return { dark, sight, lit, anti, canSee, isLit, grey };
}

/**
 * Whose eyes a page uses, and which tokens it always draws.
 *  perm(tok): 'edit' | 'view' | 'none' for the player looking; dead(tok): no vision when dead.
 *  - tokens in edit: always drawn (even dead, even in the dark), and always give their vision while alive;
 *  - tokens in view only: give their vision when the scene has "shared vision", or when the player has no living token in edit;
 *  - a token marked "shares its sight" (sight) gives its vision to everyone (the GM's override).
 */
export function pickViewers(tokens, perm, dead, shared) {
  const own = tokens.filter((t) => perm(t) === 'edit');
  const share = !!shared || !own.some((t) => !dead(t));
  const eyes = tokens.filter((t) => !dead(t) && (perm(t) === 'edit' || (share && perm(t) === 'view') || t.sight));
  return { eyes, own, shared: share };
}

// ---------------------------------------------------------------- exploration memory ("dynamic fog")
// What a player has seen on a scene, as a bitmap of half cells (one bit per half cell, row by row). The server keeps one
// per player slot and scene; pages OR what they see into it.
export function exploreDims(scene) {
  const cell = Math.max(5, (scene.grid || 70) / 2), w = scene.width || 2000, h = scene.height || 1400;
  return { cell, cols: Math.ceil(w / cell), rows: Math.ceil(h / cell) };
}
export const emptyBits = (d) => new Uint8Array(Math.ceil((d.cols * d.rows) / 8));
export const getBit = (bits, i) => (bits[i >> 3] >> (i & 7)) & 1;
/** Mark every half cell whose centre is seen right now. Returns true when something new was marked. */
export function markSeen(bits, d, canSee) {
  let changed = false;
  for (let r = 0; r < d.rows; r++) for (let c = 0; c < d.cols; c++) {
    const i = r * d.cols + c;
    if (getBit(bits, i)) continue;
    if (canSee((c + 0.5) * d.cell, (r + 0.5) * d.cell)) { bits[i >> 3] |= 1 << (i & 7); changed = true; }
  }
  return changed;
}
/** a |= b, in place (same size). */
export function orBits(a, b) { for (let i = 0; i < a.length && i < b.length; i++) a[i] |= b[i]; return a; }
export const bitsToBase64 = (bits) => { let s = ''; for (let i = 0; i < bits.length; i += 0x8000) s += String.fromCharCode(...bits.subarray(i, i + 0x8000)); return btoa(s); };
export const bitsFromBase64 = (b64, d) => { const out = emptyBits(d); try { const s = atob(b64 || ''); for (let i = 0; i < out.length && i < s.length; i++) out[i] = s.charCodeAt(i); } catch { /* bad data: nothing explored */ } return out; };
/**
 * Dead look (black and white, 50 %) and no vision: forced by the GM ("dead" / "alive"), else the linked sheet's HP
 * (hp = current HP when the page has the sheet, else null), else what the server says (tok.dead).
 */
export function isTokenDead(tok, hp = null) {
  if (tok.life === 'dead') return true;
  if (tok.life === 'alive') return false;
  return hp != null ? hp <= 0 : !!tok.dead;
}

/** A revealed area is a rectangle [x, y, w, h] or a polygon { poly: [[x, y], ...] } (drawn with the lasso or the polygon tool). */
function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}
export const inRevealArea = (r, x, y) => (Array.isArray(r) ? x >= r[0] && y >= r[1] && x <= r[0] + r[2] && y <= r[1] + r[3] : Array.isArray(r?.poly) && inPoly(x, y, r.poly));
export const inReveal = (scene, x, y) => (scene.reveal || []).some((r) => inRevealArea(r, x, y));

/** Distance from point to segment, for click-to-erase / door toggling. */
export function distToSeg(px, py, s) {
  const dx = s[2] - s[0], dy = s[3] - s[1], len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - s[0]) * dx + (py - s[1]) * dy) / len2)) : 0;
  return Math.hypot(px - (s[0] + t * dx), py - (s[1] + t * dy));
}
