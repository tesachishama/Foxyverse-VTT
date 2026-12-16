// Walls, doors and lights of a scene. Pure functions (no DOM): shared by the map, the server and the tests.
//
// A wall is [x1, y1, x2, y2, door, open, locked, move, sight]:
//   door   1 = a door (shown as an icon; closed: blocks sight, light AND movement; open: blocks nothing)
//   open   a door's state           locked  only the GM opens it
//   move   blocks movement ("tangible": players cannot walk through; the GM always can)
//   sight  blocks sight and light (one property for both)
// Walls saved before these properties existed ([x1, y1, x2, y2, door, open]) block sight and light, not movement.

export const W = { door: 4, open: 5, locked: 6, move: 7, sight: 8 };
/** Drawing presets: plain wall (sight + light), tangible wall (movement), or both. */
export const PRESETS = { wall: { move: 0, sight: 1 }, tangible: { move: 1, sight: 0 }, both: { move: 1, sight: 1 } };

/** A wall in the full format, whatever was stored. */
export function normWall(w) {
  const b = (i, d) => (w[i] === undefined || w[i] === null ? d : w[i] ? 1 : 0);
  return [w[0], w[1], w[2], w[3], b(4, 0), b(5, 0), b(6, 0), b(7, 0), b(8, 1)];
}
/** preset: a PRESETS name, or the wall tool's boxes { move, sight } (ROADMAP 3 §1.4). */
export const makeWall = (x1, y1, x2, y2, preset = 'wall', door = false) => {
  const p = typeof preset === 'object' && preset ? { move: preset.move ? 1 : 0, sight: preset.sight ? 1 : 0 } : PRESETS[preset] ?? PRESETS.wall;
  return [x1, y1, x2, y2, door ? 1 : 0, 0, 0, door ? 1 : p.move, door ? 1 : p.sight];
};
const closedDoor = (w) => !!w[W.door] && !w[W.open];
/** Does this wall stop sight and light right now? */
export const blocksSight = (w) => (w[W.door] ? !w[W.open] : (w[W.sight] ?? 1) !== 0);
/** Does this wall stop a player's token right now? */
export const blocksMove = (w) => (w[W.door] ? closedDoor(w) : !!w[W.move]);

/** Do segments p1-p2 and q1-q2 cross or touch? */
export function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const o = (px, py, qx, qy, rx, ry) => { const v = (qx - px) * (ry - py) - (qy - py) * (rx - px); return Math.abs(v) < 1e-9 ? 0 : v > 0 ? 1 : -1; };
  const on = (px, py, qx, qy, rx, ry) => Math.min(px, qx) - 1e-9 <= rx && rx <= Math.max(px, qx) + 1e-9 && Math.min(py, qy) - 1e-9 <= ry && ry <= Math.max(py, qy) + 1e-9;
  const o1 = o(ax, ay, bx, by, cx, cy), o2 = o(ax, ay, bx, by, dx, dy), o3 = o(cx, cy, dx, dy, ax, ay), o4 = o(cx, cy, dx, dy, bx, by);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && on(ax, ay, bx, by, cx, cy)) || (o2 === 0 && on(ax, ay, bx, by, dx, dy)) || (o3 === 0 && on(cx, cy, dx, dy, ax, ay)) || (o4 === 0 && on(cx, cy, dx, dy, bx, by));
}
/** Would moving a token's centre from (x1, y1) to (x2, y2) go through a wall that blocks movement (tangible wall, closed door)? */
export function moveBlocked(walls, x1, y1, x2, y2) {
  if (x1 === x2 && y1 === y2) return false;
  return (walls || []).some((w) => blocksMove(w) && segmentsCross(x1, y1, x2, y2, w[0], w[1], w[2], w[3]));
}

// ---------------------------------------------------------------- paths (a token's move, sent once on release)
// A path is a list of points [{ x, y }]: where the token starts, its waypoints, where it ends. Nothing is sent while dragging;
// the server checks every segment, so going round a wall corner is a legal move even when the straight line crosses the wall.
export const MAX_PATH = 200;
/** The first segment of a path that a tangible wall or a closed door cuts (its index), or -1. */
export function pathBlockedAt(walls, pts) {
  for (let i = 0; i + 1 < (pts || []).length; i++) if (moveBlocked(walls, pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y)) return i;
  return -1;
}
export const pathBlocked = (walls, pts) => pathBlockedAt(walls, pts) >= 0;
/**
 * Record a drag as few waypoints as possible, while it happens: "path" holds the kept points (the start first), "prev" is the
 * last position the token reached and "next" the new one (prev -> next is never blocked for a player). A point is only kept when the
 * last kept point cannot see "next" any more: the path stays clear of walls segment by segment. Returns the path (changed in place).
 */
export function extendPath(walls, path, prev, next) {
  const last = path[path.length - 1];
  if (moveBlocked(walls, last.x, last.y, next.x, next.y) && (prev.x !== last.x || prev.y !== last.y)) path.push({ x: prev.x, y: prev.y });
  return path;
}
/** Total length of a path, in map pixels. */
export const pathLength = (pts) => (pts || []).reduce((s, p, i) => (i ? s + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);
/** Distance in cells of a path, counting a diagonal step as one cell (each segment: the larger of its two sides). */
export const pathCells = (pts, grid) => (pts || []).reduce((s, p, i) => (i ? s + Math.max(Math.abs(p.x - pts[i - 1].x), Math.abs(p.y - pts[i - 1].y)) / (grid || 70) : 0), 0);
/** The point at distance d along a path. */
export function pointAlong(pts, d) {
  if (!pts?.length) return null;
  let left = Math.max(0, d);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], len = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= len) return len ? { x: a.x + ((b.x - a.x) * left) / len, y: a.y + ((b.y - a.y) * left) / len } : { x: b.x, y: b.y };
    left -= len;
  }
  return { ...pts[pts.length - 1] };
}
/** The points where vision is sampled along a path: every "step" pixels (one cell), every waypoint, and the end. [{ x, y, d }] */
export function pathSamples(pts, step) {
  const out = [], total = pathLength(pts), s = Math.max(1, step || 70);
  const marks = new Set([0, total]);
  let acc = 0;
  for (let i = 1; i < (pts || []).length; i++) { acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); marks.add(acc); }
  for (let d = s; d < total; d += s) marks.add(d);
  for (const d of [...marks].sort((a, b) => a - b)) out.push({ ...pointAlong(pts, d), d });
  return out;
}
/**
 * How long a move's animation lasts (ms): constant speed, the table's (cells a second, 2.5 by default; a table setting since 0.6.4, it was
 * in the rules with 6 by default before), and never longer than 12 cells at that speed: the cap follows the speed.
 */
export const MOVE_SPEED = 2.5, OLD_MOVE_SPEED = 6;
/** A token speed as stored: 0.5 to 60 cells a second, one decimal; anything else is the default. */
export const cleanMoveSpeed = (v) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? MOVE_SPEED : Math.min(60, Math.max(0.5, Math.round(n * 10) / 10)); };
/**
 * How fast an animation runs, as a multiple of its normal speed (0.6.4): always the same while one move is running (a long way does not
 * start fast and slow down); while other moves wait behind it (keys held down, moves received in a burst) it runs CATCH_UP times faster,
 * until the last one, which runs at the normal speed.
 */
export const CATCH_UP = 3;
export const animRate = (queued) => (queued > 1 ? CATCH_UP : 1);
export const animDuration = (pts, grid, speed = MOVE_SPEED) => { const v = Math.min(60, Math.max(0.5, Number(speed) || MOVE_SPEED)); return (Math.min(12, pathLength(pts) / (grid || 70)) / v) * 1000; };
/** A path received from a client: at most MAX_PATH finite points, or null. */
export function cleanPath(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const p of raw.slice(0, MAX_PATH)) {
    const x = Number(Array.isArray(p) ? p[0] : p?.x), y = Number(Array.isArray(p) ? p[1] : p?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    out.push({ x, y });
  }
  return out;
}

/** Where a door's icon sits: the middle of its segment. */
export const doorCenter = (w) => ({ x: (w[0] + w[2]) / 2, y: (w[1] + w[3]) / 2 });

// ---------------------------------------------------------------- editing (the GM's wall editor)
/** Add a node on a segment: wall i is cut in two at (x, y); both halves keep its properties. Returns a new list. */
export function splitWall(walls, i, x, y) {
  const w = walls[i]; if (!w) return walls;
  const a = [...w], b = [...w];
  a[2] = x; a[3] = y; b[0] = x; b[1] = y;
  return [...walls.slice(0, i), a, b, ...walls.slice(i + 1)];
}
/** The ends ([wall index, 0 | 2]) found at a point: every wall end at that spot moves together. */
export function nodesAt(walls, x, y, eps = 0.01) {
  const refs = [];
  walls.forEach((w, i) => { for (const k of [0, 2]) if (Math.abs(w[k] - x) < eps && Math.abs(w[k + 1] - y) < eps) refs.push([i, k]); });
  return refs;
}
/** Move exactly the grabbed ends (not whatever they pass over while dragging). Returns a new list. */
export function moveNodes(walls, refs, x, y) {
  const out = walls.map((w) => [...w]);
  for (const [i, k] of refs) { out[i][k] = x; out[i][k + 1] = y; }
  return out;
}
/**
 * On release only: if the dragged ends landed on another node (within "near"), they snap onto it and merge.
 * Walls that shrank to nothing are dropped. Returns a new list.
 */
export function mergeOnRelease(walls, refs, near) {
  if (!refs.length) return walls;
  const [i0, k0] = refs[0], x = walls[i0][k0], y = walls[i0][k0 + 1];
  const mine = new Set(refs.map(([i, k]) => `${i}:${k}`));
  let best = null;
  walls.forEach((w, i) => { for (const k of [0, 2]) {
    if (mine.has(`${i}:${k}`)) continue;
    const d = Math.hypot(w[k] - x, w[k + 1] - y);
    if (d < near && (!best || d < best.d)) best = { d, x: w[k], y: w[k + 1] };
  } });
  const out = best ? moveNodes(walls, refs, best.x, best.y) : walls;
  return out.filter((w) => Math.hypot(w[2] - w[0], w[3] - w[1]) > 0.5);
}

// ---------------------------------------------------------------- lights (small GM tokens)
/** Light radius, in cells, in steps of half a cell (0 to 100). */
export const radiusStep = (r) => Math.min(100, Math.max(0, Math.round((Number(r) || 0) * 2) / 2));

// ---- several walls in the inspector at once (pass 5 §3.4)
/** Which walls a flag applies to: "door" to all; "open" and "locked" to doors; "move" and "sight" to plain walls. */
export const flagApplies = (w, k) => (k === W.door ? true : k === W.open || k === W.locked ? !!w[W.door] : !w[W.door]);
/** The state of flag k (an index of W) over the walls at these indexes: true, false, 'mixed', or null when it applies to none of them. */
export function wallsFlag(walls, indexes, k) {
  const vals = indexes.map((i) => walls[i]).filter((w) => w && flagApplies(w, k)).map((w) => !!w[k]);
  if (!vals.length) return null;
  return vals.every((v) => v === vals[0]) ? vals[0] : 'mixed';
}
/** The walls with flag k set to v on the walls at these indexes (where it applies). A new list; the others are untouched. */
export function setWallsFlag(walls, indexes, k, v) {
  const set = new Set(indexes);
  return walls.map((w, i) => {
    if (!set.has(i) || !flagApplies(w, k)) return w;
    const n = w.slice(); n[k] = v ? 1 : 0;
    if (k === W.door && v) { n[W.move] = 1; n[W.sight] = 1; } // a door blocks everything while closed
    return n;
  });
}
