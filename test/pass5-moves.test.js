// Pass 5: token paste and moves (pure: public/select.js, public/walls.js, public/tp.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pastePositions } from '../public/select.js';

const sc = { grid: 100, ox: 0, oy: 0 };

test('§1.7 paste: the group keeps its exact layout wherever the pointer is in the cell; its anchor lands on the cell under the pointer', () => {
  const group = [{ x: 50, y: 50, size: 1 }, { x: 150, y: 50, size: 1 }, { x: 350, y: 250, size: 1 }]; // centre (183, 117): the anchor is (150, 50)
  const gaps = (ps) => ps.map((p) => [p.x - ps[0].x, p.y - ps[0].y]);
  for (const at of [{ x: 1010, y: 1010 }, { x: 1090, y: 1090 }, { x: 1049, y: 1051 }, { x: 1001, y: 1099 }]) {
    const ps = pastePositions(sc, group, at);
    assert.deepEqual(gaps(ps), [[0, 0], [100, 0], [300, 200]], JSON.stringify(at));
    for (const p of ps) assert.equal((p.x - 50) % 100, 0); // on cell centres
  }
  // the anchor (the token nearest the centre) is on the cell under the pointer
  assert.deepEqual(pastePositions(sc, group, { x: 1080, y: 1020 })[1], { x: 1050, y: 1050 });
  assert.deepEqual(pastePositions(sc, group, { x: 1180, y: 1020 })[1], { x: 1150, y: 1050 });
});

test('§1.7 paste with Alt (or snapping off): free, the centre of the group under the pointer, the same layout', () => {
  const group = [{ x: 50, y: 50, size: 1 }, { x: 150, y: 50, size: 1 }];
  assert.deepEqual(pastePositions(sc, group, { x: 333, y: 444 }, { free: true }), [{ x: 283, y: 444 }, { x: 383, y: 444 }]);
  assert.deepEqual(pastePositions(sc, group, { x: 333, y: 444 }, { mode: 'off' }), [{ x: 283, y: 444 }, { x: 383, y: 444 }]);
  assert.deepEqual(pastePositions(sc, [], { x: 0, y: 0 }), []);
});
