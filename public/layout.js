// Layout rules of the page: tab rows, floating windows, chat bubbles. Pure (no DOM): the page and the tests share it.

/** Tabs never scroll: up to 5 fit on one line, more go on two lines (the GM's 7 tabs: 4 + 3). Returns the number of columns. */
export const tabColumns = (count) => (count > 5 ? Math.ceil(count / 2) : Math.max(1, count));

/** A floating window's rectangle kept usable inside the viewport: at least its title bar stays reachable. */
export function clampRect(r, vw, vh, min = { w: 260, h: 180 }) {
  const w = Math.max(min.w, Math.min(Number(r?.w) || 380, vw - 16));
  const h = Math.max(min.h, Math.min(Number(r?.h) || 520, vh - 16));
  const x = Math.min(Math.max(0, Number(r?.x) || 0), Math.max(0, vw - 120));
  const y = Math.min(Math.max(0, Number(r?.y) || 0), Math.max(0, vh - 40));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/**
 * A floating window folded to its title bar (double click on the title, ROADMAP 3 §1.8) and back. Its saved size is kept as it
 * was, so it unfolds to the same size. Returns the new saved entry.
 */
export const toggleFold = (saved) => ({ ...(saved ?? {}), folded: !saved?.folded });
/** Floating windows are tabs ("sheets", "journal"...) or single sheets ("sheet:<id>", ROADMAP 3 §2.7, several at once). */
export const sheetFloatId = (actorId) => `sheet:${actorId}`;
export function floatTarget(id) {
  const m = /^sheet:(\d+)$/.exec(String(id));
  if (m) return { kind: 'sheet', actorId: Number(m[1]) };
  const sec = /^sec:([a-z]+):([\w:-]+)$/.exec(String(id)); // a section in its own window (0.6.6)
  return sec ? { kind: 'section', tab: sec[1], key: sec[2] } : { kind: 'tab', tab: String(id) };
}
/** The size to remember after a resize: none while folded (the window is only its title bar then). */
export const sizeToSave = (folded, w, h) => (folded ? null : { w, h });

/**
 * Folding groups of the compendium (ROADMAP 3 §3.3): folded by default; the open ones are remembered in this browser.
 * While searching, every group opens so the results show.
 */
export const isGroupOpen = (state, key, searching = false) => searching || state?.[key] === true;
export const toggleGroup = (state, key) => { const next = { ...(state ?? {}) }; if (next[key]) delete next[key]; else next[key] = true; return next; };

/** Browser storage can be missing or throw (private window, blocked site data): reads fall back, writes are best effort. */
export function readJSON(storage, key, fallback) {
  try { const v = storage?.getItem(key); return v == null ? fallback : JSON.parse(v) ?? fallback; } catch { return fallback; }
}
export function writeJSON(storage, key, value) {
  try { storage?.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

/**
 * Chat bubbles while the chat is folded: each bubble has its own timer (5 s by default), so several bubbles never vanish together
 * on the first one's timer. onExpire(id) removes it from the page. Timers are injectable for the tests.
 */
export function createBubbles({ life = 5000, onExpire, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const timers = new Map();
  return {
    add(id) { clearTimer(timers.get(id)); timers.set(id, setTimer(() => { timers.delete(id); onExpire(id); }, life)); },
    remove(id) { clearTimer(timers.get(id)); timers.delete(id); },
    clear() { for (const id of [...timers.keys()]) { clearTimer(timers.get(id)); timers.delete(id); onExpire(id); } },
    ids: () => [...timers.keys()],
  };
}

/**
 * Keyboard moves for the selected tokens: arrows, and the WASD keys by their place on the keyboard (event.code), so the same keys
 * work as ZQSD on a French AZERTY keyboard without detecting anything. Returns { dx, dy } in cells, or null.
 */
const STEPS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], KeyW: [0, -1], KeyS: [0, 1], KeyA: [-1, 0], KeyD: [1, 0] };
export function keyStep(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return null; // shortcuts (Ctrl+Z, Ctrl+S...) are not moves
  const s = STEPS[e.code] ?? STEPS[e.key];
  return s ? { dx: s[0], dy: s[1] } : null;
}
/** Map shortcuts (ROADMAP 3 §1.5): "delete" (Delete, or Backspace for keyboards without Delete), "undo" (Ctrl/Cmd+Z), or null. */
export function mapShortcut(e) {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) return 'undo';
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) return 'delete';
  return null;
}
/** Keys go to the map only when nobody is typing (fields, the chat) and no dialog is open. */
export const typingTarget = (el) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable === true);

/**
 * Width of a side (ROADMAP 4 §3.1) while its inner edge is dragged: "side" is 'dock' (left, grows to the right) or 'chat' (right, grows
 * to the left); start = its width when the drag began, dx = how far the pointer went. Kept between 240 px and 60 % of the window (900 px at most).
 */
export const SIDE_DEFAULT = { dock: 400, chat: 340 };
export function sideWidth(side, start, dx, viewport) {
  const w = side === 'chat' ? start - dx : start + dx;
  return Math.round(Math.min(Math.max(240, Math.min(900, (viewport || 1200) * 0.6)), Math.max(240, w)));
}

/** When the next chat "ding" starts (seconds, audio clock): now, or a little after the last one so two dings never merge into one. */
export const DING_GAP = 0.22;
export const dingStart = (now, last) => Math.max(now, last + DING_GAP);

/**
 * The page's layout kept by the server (0.6.6), per table and per person: the browser keys that make it (raw strings, as stored).
 * Widths and folding of both sides, the open windows (tabs, sheets, sections) with their places, the folded groups of the compendium and
 * the folded sections of the sheet list. Preferences such as the chat's text size or the language stay in the browser.
 */
export const LAYOUT_KEYS = ['floatTabs', 'dockWidth', 'chatWidth', 'dockMode', 'chatMode', 'compGroups', 'sheetFolds'];
/** The layout as it is in this browser: { key: raw string } for the keys that are set. */
export function pickLayout(storage) {
  const out = {};
  for (const k of LAYOUT_KEYS) { try { const v = storage?.getItem(k); if (v != null) out[k] = String(v); } catch { /* no storage */ } }
  return out;
}
/** Put a layout from the server into this browser: its keys are set, the layout keys it does not have are cleared (the defaults). */
export function applyLayout(storage, layout) {
  if (!layout || typeof layout !== 'object') return false;
  for (const k of LAYOUT_KEYS) {
    try { if (typeof layout[k] === 'string') storage?.setItem(k, layout[k]); else storage?.removeItem(k); } catch { /* not kept */ }
  }
  return true;
}
/** Windows of single sections (0.6.6): "sec:<tab>:<key>", e.g. a section of the sheet list or a group of the compendium. */
export const sectionFloatId = (tab, key) => `sec:${tab}:${key}`;
