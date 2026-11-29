// Universal VTT import (.uvtt / .dd2vtt / .df2vtt): walls tangible and opaque, doors, the image, the grid.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseUvtt } from '../server/uvtt.js';
import { blocksMove, blocksSight, W } from '../public/walls.js';
import { startServer } from './helpers.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
const sample = (extra = {}) => ({
  format: 0.3,
  resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 10, y: 8 }, pixels_per_grid: 100 },
  line_of_sight: [[{ x: 1, y: 1 }, { x: 5, y: 1 }, { x: 5, y: 4 }]],
  objects_line_of_sight: [[{ x: 7, y: 7 }, { x: 8, y: 7 }]],
  portals: [
    { position: { x: 3, y: 4 }, bounds: [{ x: 2.5, y: 4 }, { x: 3.5, y: 4 }], rotation: 0, closed: true, freestanding: false },
    { position: { x: 6, y: 2 }, bounds: [{ x: 6, y: 1.5 }, { x: 6, y: 2.5 }], rotation: 1.57, closed: false, freestanding: false },
  ],
  lights: [],
  image: PNG.toString('base64'),
  ...extra,
});

test('a Universal VTT map: grid and size in pixels, walls tangible and opaque, doors closed or open as saved', () => {
  const m = parseUvtt(sample());
  assert.deepEqual([m.grid, m.width, m.height], [100, 1000, 800]);
  const walls = m.walls.filter((w) => !w[W.door]), doors = m.walls.filter((w) => w[W.door]);
  assert.equal(walls.length, 3); // a polyline of 3 points is 2 segments, plus one object
  assert.deepEqual(walls[0].slice(0, 4), [100, 100, 500, 100]);
  assert.ok(walls.every((w) => blocksMove(w) && blocksSight(w)));
  assert.equal(m.doors, 2);
  assert.deepEqual(doors[0].slice(0, 4), [250, 400, 350, 400]);
  assert.ok(blocksMove(doors[0]) && blocksSight(doors[0]));    // closed: blocks everything
  assert.ok(!blocksMove(doors[1]) && !blocksSight(doors[1]));  // saved open
  assert.equal(m.image.ext, 'png'); assert.deepEqual(m.image.buf, PNG);
});

test('the map origin is taken off; bad points and empty segments are skipped; junk is refused clearly', () => {
  const m = parseUvtt(sample({ resolution: { map_origin: { x: 1, y: 1 }, map_size: { x: 2, y: 2 }, pixels_per_grid: 50 }, line_of_sight: [[{ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 3, y: 1 }, { x: 'a' }]], objects_line_of_sight: [], portals: [], image: '' }));
  assert.deepEqual(m.walls.map((w) => w.slice(0, 4)), [[0, 0, 100, 0]]);
  assert.equal(m.image, null);
  assert.throws(() => parseUvtt({}), /pixels_per_grid/);
  assert.throws(() => parseUvtt(null), /Universal VTT/);
  assert.throws(() => parseUvtt(sample({ image: Buffer.from('GIF89a....').toString('base64') })), /PNG, JPEG or WebP/);
});

let srv, T;
before(async () => { srv = await startServer(); T = await srv.table('uvtt'); });
after(() => srv.stop());

test('import (GM): a new scene with the image (an uploaded file), the grid, the walls and the doors; the library too; players cannot', async () => {
  const body = JSON.stringify(sample());
  const post = (path, b = body) => fetch(srv.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: b });
  const r = await post(`/admin/api/t/uvtt/scenes/uvtt?name=${encodeURIComponent('Crypte')}`);
  assert.equal(r.status, 200, await r.clone().text());
  const sc = await r.json();
  assert.equal(sc.name, 'Crypte'); assert.deepEqual([sc.grid, sc.width, sc.height, sc.ox, sc.oy], [100, 1000, 800, 0, 0]);
  assert.equal(sc.walls.length, 5); assert.equal(sc.walls.filter((w) => w[W.door]).length, 2);
  assert.match(sc.image, /^\/uploads\/[a-f0-9]{64}\.png$/); assert.ok(existsSync(join(srv.dataDir, sc.image)));
  assert.equal((await post('/admin/api/t/uvtt/scenes/uvtt', '{ not json')).status, 400);
  const lib = await post('/admin/api/library/scenes/uvtt?name=Lib');
  assert.equal(lib.status, 200); assert.equal((await lib.json()).walls.length, 5);
  const pip = await T.join((await T.slot('Pip')).id);
  assert.equal((await fetch(srv.base + '/api/t/uvtt/scenes/uvtt', { method: 'POST', headers: { Cookie: pip.cookie, 'Content-Type': 'application/json' }, body })).status, 404);
});
