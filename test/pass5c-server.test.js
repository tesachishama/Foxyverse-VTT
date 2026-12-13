// Pass 5 part C, section 6: sheets and interface (server side).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, T, gm, pip, slot;
const PNG = (n = 0) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, n)]);
const send = async (path, cookie, bytes, type = 'image/png') => { const r = await fetch(srv.base + path, { method: 'POST', headers: { 'Content-Type': type, ...(cookie ? { Cookie: cookie } : {}) }, body: bytes }); return { status: r.status, body: await r.json() }; };
const get = async (path) => Buffer.from(await (await fetch(srv.base + path)).arrayBuffer());
/** The names of the files a ZIP holds (server/zip.js reads it). */
async function zipNames(bytes) {
  const { openZip } = await import('../server/zip.js'), { writeFileSync, rmSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const f = join(tmpdir(), `p5c-${Date.now()}-${Math.random().toString(36).slice(2)}.zip`); writeFileSync(f, bytes);
  const zip = await openZip(f); const names = [...zip.names]; await zip.close(); rmSync(f, { force: true });
  return names;
}
before(async () => {
  srv = await startServer(); T = await srv.table('p5c'); gm = T.gm;
  slot = await T.slot('Pip'); pip = await T.join(slot.id);
});
after(() => srv.stop());

test('6.12 images in notes: a player uploads one (5 MB at most) into the shared notes; the backup carries the file and the note', async () => {
  const up = await send('/api/t/p5c/upload', pip.cookie, PNG(41));
  assert.equal(up.status, 200); assert.match(up.body.url, /^\/uploads\/[a-f0-9]{64}\.png$/);
  assert.equal((await send('/api/t/p5c/upload', pip.cookie, Buffer.concat([PNG(42), Buffer.alloc(6 * 1024 * 1024)]))).status, 413); // the players' limit
  const body = `The cave:\n![cave](${up.body.url})\nend`;
  const rev = (await pip('GET', '/notes')).body.shared.rev;
  assert.equal((await pip('PUT', '/notes/shared', { body, rev })).status, 200);
  const mine = await send('/api/t/p5c/upload', pip.cookie, PNG(43));
  await pip('PUT', '/notes/mine', { body: `![](${mine.body.url})` });
  const zip = await get('/admin/api/tables/p5c/archive');
  const names = await zipNames(zip);
  for (const u of [up.body.url, mine.body.url]) assert.ok(names.includes('files/' + u.slice('/uploads/'.length)), u);
  const r = await fetch(srv.base + '/admin/api/tables/archive?slug=p5c-back', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip });
  assert.equal(r.status, 200);
  const back = await srv.call('GET', '/admin/api/t/p5c-back/notes');
  assert.equal(back.body.shared.body, body);
});

test('6.12 a journal entry with an image travels in a campaign pack with its file', async () => {
  const camp = (await srv.call('POST', '/admin/api/campaigns', { name: 'Pack saga' })).body;
  await srv.call('PATCH', '/admin/api/tables/p5c', { campaignId: camp.id });
  const img = await send('/admin/api/t/p5c/upload', null, PNG(44));
  const j = (await gm('POST', '/journals', { title: 'Handout' })).body;
  await gm('PATCH', `/journals/${j.id}`, { body: `Look:\n![map](${img.body.url})`, campaignId: camp.id });
  const contents = (await srv.call('GET', `/admin/api/campaigns/${camp.id}/contents`)).body;
  const pick = contents.journals.find((x) => x.name === 'Handout');
  assert.ok(pick, JSON.stringify(contents.journals));
  const pack = Buffer.from(await (await fetch(srv.base + '/admin/api/packs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ campaignId: camp.id, journals: [pick.id] }) })).arrayBuffer());
  const names = await zipNames(pack); assert.ok(names.includes('files/' + img.body.url.slice('/uploads/'.length)), JSON.stringify([names, pack.length, String(pack.slice(0, 200))]));
});
