// Pass 5 §3.5: the ruler's pure rules (public/ruler.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { rulerCells, cleanRulerPts, throttle, liveRulers, rulerAllowed, RULER_TTL } from '../public/ruler.js';

test('a ruler measures in cells, diagonals count one cell, step by step', () => {
  assert.equal(rulerCells([{ x: 50, y: 50 }, { x: 350, y: 50 }], 100), 3);
  assert.equal(rulerCells([{ x: 50, y: 50 }, { x: 250, y: 250 }, { x: 250, y: 450 }], 100), 4);
});
test('points sent are checked: 2 to 50 finite points, rounded', () => {
  assert.equal(cleanRulerPts([[1, 2]]), null);
  assert.equal(cleanRulerPts('x'), null);
  assert.equal(cleanRulerPts([[0, 0], ['a', 1]]), null);
  assert.deepEqual(cleanRulerPts([[0.4, 1.6], [10, 20]]), [[0, 2], [10, 20]]);
  assert.equal(cleanRulerPts(Array.from({ length: 80 }, (_, i) => [i, i])).length, 50);
});
test('the page sends at most every 100 ms, and the last position always gets through', () => {
  let t = 0; const sent = [], timers = [];
  const th = throttle((v) => sent.push(v), 100, { now: () => t, later: (fn, ms) => { timers.push({ fn, at: t + ms }); return timers.length; }, cancel: (h) => { timers[h - 1].fn = null; } });
  th.push(1); th.push(2); th.push(3); // the first goes at once, then one waits
  assert.deepEqual(sent, [1]);
  t = 100; for (const x of timers.splice(0)) x.fn?.();
  assert.deepEqual(sent, [1, 3]);
  t = 150; th.push(4); th.flush(null); // the end of a measure goes at once, the waiting one is dropped
  assert.deepEqual(sent, [1, 3, null]);
  for (const x of timers.splice(0)) x.fn?.();
  assert.deepEqual(sent, [1, 3, null]);
});
test('rulers of other pages vanish after a few seconds without news', () => {
  const m = new Map([['a', { at: 0 }], ['b', { at: 2000 }]]);
  assert.equal(liveRulers(m, RULER_TTL + 1).length, 1);
  assert.ok(!m.has('a'));
});
test('the server takes about 10 updates a second from one page, not more', () => {
  const times = []; let ok = 0;
  for (let i = 0; i < 40; i++) if (rulerAllowed(times, i * 10)) ok++; // 40 in 400 ms
  assert.equal(ok, 15);
  assert.equal(rulerAllowed(times, 1500), true);
});
