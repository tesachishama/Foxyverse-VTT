// Pass 5 §1.3: a map too big for browsers is refused with its size, before anything is kept (files, links, Universal VTT).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { headerImageSize, mapTooBig } from '../public/imagesize.js';
import { startServer } from './helpers.js';

/** The first bytes of a PNG of w × h (enough for the header; the rest is junk). */
const png = (w, h) => { const b = Buffer.alloc(64, 0); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const jpg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 0, 0, 0, 0, 0, 0]);
const gif = (w, h) => { const b = Buffer.alloc(16); b.write('GIF89a', 0, 'latin1'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8); return b; };
const webpX = (w, h) => { const b = Buffer.alloc(40); b.write('RIFF', 0, 'latin1'); b.write('WEBPVP8X', 8, 'latin1'); b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); return b; };

test('the size read from the first bytes: PNG, JPEG, GIF, WebP; junk gives null', () => {
  assert.deepEqual(headerImageSize(png(27648, 19200)), { w: 27648, h: 19200, type: 'png' });
  assert.deepEqual(headerImageSize(jpg(4000, 3000)), { w: 4000, h: 3000, type: 'jpg' });
  assert.deepEqual(headerImageSize(gif(320, 200)), { w: 320, h: 200, type: 'gif' });
  assert.deepEqual(headerImageSize(webpX(9000, 5000)), { w: 9000, h: 5000, type: 'webp' });
  assert.equal(headerImageSize(Buffer.from('hello world, not an image at all')), null);
  assert.equal(headerImageSize(png(10, 10).subarray(0, 12)), null); // cut too short
});

test('too big: more than 16384 px on a side or more than 268 Mpx', () => {
  assert.deepEqual(mapTooBig(27648, 19200), { w: 27648, h: 19200 });
  assert.equal(mapTooBig(8000, 6000), null);
  assert.equal(mapTooBig(16384, 16384), null);
  assert.ok(mapTooBig(16385, 100));
});

test('server: a map by link or in a Universal VTT file too big for browsers is refused with its size, and nothing is kept', async () => {
  const srv = await startServer({ ALLOW_PRIVATE_FETCH: '1' });
  try {
    const T = await srv.table('bigmap');
    const up = async (buf) => (await (await fetch(`${srv.base}/admin/api/t/bigmap/upload`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: buf })).json()).url;
    const big = await up(png(27648, 19200)), small = await up(png(4000, 3000));
    const files = () => readdirSync(join(srv.dataDir, 'uploads')).length;
    const r = await T.gm('POST', '/upload-url', { url: `${srv.base}${big}`, map: true });
    assert.equal(r.status, 400); assert.equal(r.body.code, 'mapTooBig'); assert.deepEqual([r.body.w, r.body.h], [27648, 19200]);
    assert.match(r.body.error, /27648 × 19200/);
    const ok = await T.gm('POST', '/upload-url', { url: `${srv.base}${small}`, map: true });
    assert.equal(ok.status, 200); assert.deepEqual([ok.body.width, ok.body.height], [4000, 3000]);
    assert.equal((await T.gm('POST', '/upload-url', { url: `${srv.base}${big}` })).status, 200); // not a map (a portrait...): no map limit
    const before = files();
    const uvtt = { resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 10, y: 8 }, pixels_per_grid: 100 }, image: Buffer.concat([png(30000, 20000), Buffer.alloc(8, 1)]).toString('base64') };
    const u = await fetch(`${srv.base}/admin/api/t/bigmap/scenes/uvtt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(uvtt) });
    assert.equal(u.status, 400); const ub = await u.json(); assert.equal(ub.code, 'mapTooBig'); assert.equal(ub.w, 30000);
    assert.equal(files(), before); // nothing written
    assert.equal((await T.gm('GET', '/state')).body.scenes.length, 0);
  } finally { await srv.stop(); }
});
