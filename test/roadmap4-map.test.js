// ROADMAP 4 §6: freeze, ping, token order, scenes without a drawn grid, several background images, images by link.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const PNG = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, n)]);
let srv, T, gm, pip, pipSlot, scene, tok, other;
const up = async (n) => (await (await fetch(`${srv.base}/admin/api/t/${T.slug}/upload`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG(n) })).json()).url;
before(async () => {
  srv = await startServer();
  T = await srv.table('r4map');
  gm = T.gm;
  pipSlot = await T.slot('Pip'); pip = await T.join(pipSlot.id);
  scene = (await gm('POST', '/scenes', { name: 'S', width: 1000, height: 1000, grid: 50 })).body;
  await gm('POST', `/scenes/${scene.id}/activate`);
  const hero = (await gm('POST', '/actors', { name: 'Hero' })).body;
  await gm('PUT', `/actors/${hero.id}/perms`, { perms: { [pipSlot.id]: 'edit' } });
  tok = (await gm('POST', '/tokens', { sceneId: scene.id, actorId: hero.id, x: 75, y: 75 })).body;
  other = (await gm('POST', '/tokens', { sceneId: scene.id, name: 'Rock', x: 75, y: 75 })).body;
});
after(() => srv.stop());

test('6.2 freeze: players cannot move their tokens (the server refuses), the GM can; everybody is told', async () => {
  const sse = await srv.events(`/api/t/${T.slug}/events`, pip.cookie);
  assert.equal((await gm('POST', '/freeze', { on: true })).body.frozen, true);
  assert.equal((await sse.next((e) => e.type === 'table')).data.frozen, true);
  const r = await pip('PATCH', `/tokens/${tok.id}`, { x: 125, y: 75 });
  assert.equal(r.status, 423); assert.equal(r.body.frozen, true); assert.equal(r.body.token.x, 75);
  assert.equal((await pip('GET', '/state')).body.table.frozen, true);
  assert.equal((await gm('PATCH', `/tokens/${tok.id}`, { x: 125, y: 75 })).status, 200); // the GM still moves it
  await gm('POST', '/freeze', { on: false });
  assert.equal((await pip('PATCH', `/tokens/${tok.id}`, { x: 175, y: 75 })).status, 200);
  assert.equal((await pip('POST', '/freeze', { on: true })).status, 404); // no such route on the player door
  sse.close();
});

test('6.3 ping: everybody gets it with the colour of whoever pinged; no flood', async () => {
  const sse = await srv.events(`/admin/api/t/${T.slug}/events`);
  assert.equal((await pip('POST', '/ping', { x: 100, y: 200 })).body.ok, true);
  const ev = await sse.next((e) => e.type === 'ping');
  assert.deepEqual([ev.x, ev.y, ev.sceneId, ev.name], [100, 200, scene.id, 'Pip']);
  assert.match(ev.color, /^#/);
  let refused = 0;
  for (let i = 0; i < 8; i++) if (!(await pip('POST', '/ping', { x: 1, y: 1 })).body.ok) refused++;
  assert.ok(refused >= 3);
  sse.close();
});

test('6.4 token order: the GM brings a token to the front or sends it to the back; the order is kept', async () => {
  const order = async () => (await gm('GET', '/state')).body.tokens.filter((t) => t.sceneId === scene.id).map((t) => t.name);
  assert.deepEqual(await order(), ['Hero', 'Rock']); // the newer token on top
  await gm('PATCH', `/tokens/${tok.id}`, { order: 'front' });
  assert.deepEqual(await order(), ['Rock', 'Hero']);
  await gm('PATCH', `/tokens/${tok.id}`, { order: 'back' });
  assert.deepEqual(await order(), ['Hero', 'Rock']);
  assert.deepEqual((await pip('GET', '/state')).body.tokens.map((t) => t.name), ['Hero', 'Rock']);
  await pip('PATCH', `/tokens/${tok.id}`, { order: 'front' }); // a player cannot reorder (silently ignored, like the other GM fields)
  assert.deepEqual(await order(), ['Hero', 'Rock']);
});

test('6.6 / 6.7 a scene without a drawn grid; several background images, the shown one is always in the list', async () => {
  const a = await up(1), b = await up(2), c = await up(3);
  let s = (await gm('PATCH', `/scenes/${scene.id}`, { nogrid: true, image: a })).body;
  assert.equal(s.nogrid, true); assert.deepEqual(s.images, []); // one image: no list
  s = (await gm('PATCH', `/scenes/${scene.id}`, { images: [{ url: b, name: 'Night' }] })).body;
  assert.deepEqual(s.images.map((x) => x.url), [a, b]); // the shown image joins the list
  s = (await gm('PATCH', `/scenes/${scene.id}`, { image: b })).body; // the GM switches: for everybody
  assert.equal(s.image, b);
  assert.equal((await pip('GET', '/state')).body.scene.image, b);
  assert.equal((await gm('PATCH', `/scenes/${scene.id}`, { images: [{ url: 'http://evil/x.png' }] })).status, 400);
  s = (await gm('PATCH', `/scenes/${scene.id}`, { images: [{ url: a }, { url: b }, { url: c, name: 'After' }] })).body;
  assert.equal(s.images.length, 3);
  assert.equal(s.walls.length, 0);
});

test('6.8 images by link: private and local addresses refused', async () => {
  for (const url of ['http://127.0.0.1:80/x.png', 'http://localhost/x.png', 'http://10.0.0.1/x.png', 'file:///etc/passwd', 'http://169.254.169.254/']) {
    const r = await gm('POST', '/upload-url', { url });
    assert.equal(r.status, 400, url);
  }
  assert.equal((await pip('POST', '/upload-url', { url: 'http://192.168.1.1/a.png' })).status, 400);
});

test('6.8 images by link: downloaded and kept like an upload (checked by content); not an image: refused', async () => {
  const s2 = await startServer({ ALLOW_PRIVATE_FETCH: '1' }); // the test server only serves itself on 127.0.0.1
  try {
    const T2 = await s2.table('r4link');
    const src = (await (await fetch(`${s2.base}/admin/api/t/r4link/upload`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG(7) })).json()).url;
    const r = await T2.gm('POST', '/upload-url', { url: `${s2.base}${src}` });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.url, src); // same content, same file
    const svg = await T2.gm('POST', '/upload-url', { url: `${s2.base}/icons/unknown.svg` });
    assert.equal(svg.status, 400);
  } finally { await s2.stop(); }
});

test('7.4 the eye can show a pop-up to the GM too; 7.1 entries carry their creation date for sorting', async () => {
  const npc = (await gm('POST', '/actors', { name: 'Shopkeeper' })).body;
  const gmSse = await srv.events(`/admin/api/t/${T.slug}/events`);
  await gm('POST', `/actors/${npc.id}/show`, { slots: [], gm: true });
  const ev = await gmSse.next((e) => e.type === 'show');
  assert.equal(ev.data.name, 'Shopkeeper');
  gmSse.close();
  const j = (await gm('POST', '/journals', { title: 'Lore' })).body;
  assert.ok(j.created > 0);
  await gm('PATCH', `/actors/${npc.id}`, { shown: true });
  const st = (await pip('GET', '/state')).body;
  assert.ok(st.npcs.every((n) => n.created > 0));
});
