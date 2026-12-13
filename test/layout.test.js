// ROADMAP 2 §2: layout rules of the page (public/layout.js is pure).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tabColumns, clampRect, readJSON, writeJSON, createBubbles } from '../public/layout.js';

test('2.2 tabs never scroll: the GM\'s 7 tabs on 2 lines of 4, a player\'s 4 tabs on one line', () => {
  assert.equal(tabColumns(7), 4); assert.equal(Math.ceil(7 / tabColumns(7)), 2);
  assert.equal(tabColumns(4), 4); assert.equal(Math.ceil(4 / tabColumns(4)), 1);
  assert.equal(tabColumns(1), 1); assert.equal(tabColumns(0), 1);
});

test('2.3 folded chat: each bubble has its own 5 s timer; a newer bubble outlives an older one', () => {
  let now = 0; const timers = [];
  const setTimer = (fn, ms) => { const tm = { at: now + ms, fn, live: true }; timers.push(tm); return tm; };
  const clearTimer = (tm) => { if (tm) tm.live = false; };
  const advance = (ms) => { now += ms; for (const tm of timers) if (tm.live && tm.at <= now) { tm.live = false; tm.fn(); } };
  const gone = [];
  const b = createBubbles({ onExpire: (id) => gone.push(id), setTimer, clearTimer });
  b.add(1); advance(2000); b.add(2);
  advance(2999); assert.deepEqual(gone, []);
  advance(1); assert.deepEqual(gone, [1]); assert.deepEqual(b.ids(), [2]); // the first goes at 5 s, the second stays
  advance(2000); assert.deepEqual(gone, [1, 2]);
  b.add(3); b.clear(); assert.deepEqual(gone, [1, 2, 3]); // opening the chat clears every bubble
});

test('2.5 floating windows stay reachable inside the window and keep a usable size', () => {
  assert.deepEqual(clampRect({ x: 100, y: 50, w: 400, h: 500 }, 1400, 900), { x: 100, y: 50, w: 400, h: 500 });
  assert.deepEqual(clampRect({ x: 5000, y: -40, w: 10, h: 99999 }, 1400, 900), { x: 1280, y: 0, w: 260, h: 884 });
  assert.deepEqual(clampRect(null, 1400, 900), { x: 0, y: 0, w: 380, h: 520 });
});

test('2.5 window positions are remembered in browser storage, and a broken storage never breaks the page', () => {
  const mem = new Map(), store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(writeJSON(store, 'floatTabs', { sheets: { x: 1, y: 2, w: 300, h: 400, open: true } }), true);
  assert.deepEqual(readJSON(store, 'floatTabs', {}), { sheets: { x: 1, y: 2, w: 300, h: 400, open: true } });
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.deepEqual(readJSON(broken, 'floatTabs', {}), {}); assert.equal(writeJSON(broken, 'floatTabs', {}), false);
  assert.deepEqual(readJSON(null, 'x', 'fallback'), 'fallback');
  mem.set('bad', '{not json'); assert.deepEqual(readJSON(store, 'bad', {}), {});
});

test('keyboard: arrows and WASD by key position (ZQSD on AZERTY) move one cell; shortcuts and typing are left alone', async () => {
  const { keyStep, typingTarget } = await import('../public/layout.js');
  assert.deepEqual(keyStep({ code: 'ArrowUp', key: 'ArrowUp' }), { dx: 0, dy: -1 });
  assert.deepEqual(keyStep({ code: 'KeyW', key: 'z' }), { dx: 0, dy: -1 }); // AZERTY: the Z key sits where W is on QWERTY
  assert.deepEqual(keyStep({ code: 'KeyA', key: 'q' }), { dx: -1, dy: 0 }); // AZERTY Q
  assert.deepEqual(keyStep({ code: 'KeyS', key: 's' }), { dx: 0, dy: 1 });
  assert.deepEqual(keyStep({ code: 'KeyD', key: 'd' }), { dx: 1, dy: 0 });
  assert.equal(keyStep({ code: 'KeyZ', key: 'w' }), null); // AZERTY W key: not a move
  assert.equal(keyStep({ code: 'KeyW', key: 'w', ctrlKey: true }), null);
  assert.equal(keyStep({ code: 'KeyX', key: 'x' }), null);
  assert.equal(typingTarget({ tagName: 'TEXTAREA' }), true); assert.equal(typingTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(typingTarget({ tagName: 'BODY' }), false); assert.equal(typingTarget(null), false);
});

test('ROADMAP 4 §3.1 side widths: the dock grows to the right, the chat to the left, between 240 px and 60 % of the window', async () => {
  const { sideWidth, SIDE_DEFAULT } = await import('../public/layout.js');
  assert.equal(sideWidth('dock', 400, 50, 1600), 450);
  assert.equal(sideWidth('chat', 340, 50, 1600), 290);   // dragging its left edge to the right makes it narrower
  assert.equal(sideWidth('chat', 340, -2000, 1600), 900); // never past 60 % of the window, and 900 px at most
  assert.equal(sideWidth('dock', 400, -500, 1600), 240);
  assert.equal(sideWidth('dock', 400, 400, 1000), 600);
  assert.deepEqual(SIDE_DEFAULT, { dock: 400, chat: 340 });
});

test('pass 5 §1.5: chat dings in a row are spaced, never on top of each other (they sounded like one)', async () => {
  const { dingStart, DING_GAP } = await import('../public/layout.js');
  assert.equal(dingStart(10, -Infinity), 10);              // the first one: now
  assert.equal(dingStart(10.05, 10), 10 + DING_GAP);        // the next message right after: a little later
  assert.equal(dingStart(12, 10), 12);                      // long after: now
  let last = -Infinity; const starts = [];
  for (let i = 0; i < 3; i++) { last = dingStart(5, last); starts.push(last); } // three messages arriving together
  assert.equal(new Set(starts).size, 3);
});
