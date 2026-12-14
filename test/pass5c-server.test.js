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

test('6.14 the bed: HP and mana to their maximum for whoever may edit the sheet, a chat message, and an exact undo', async () => {
  const hero = (await gm('POST', '/actors', { name: 'Resting hero' })).body, npc = (await gm('POST', '/actors', { name: 'Watcher' })).body;
  await gm('PUT', `/actors/${hero.id}/perms`, { perms: { [slot.id]: 'edit' } });
  await gm('PUT', `/actors/${npc.id}/perms`, { perms: { [slot.id]: 'view' } });
  const maxHp = hero.computed.derived.maxhp, maxMp = hero.computed.derived.maxmp;
  const d = structuredClone(hero.data); d.hp.cur = 2; d.mp.cur = 0;
  await gm('PATCH', `/actors/${hero.id}`, { data: d });
  assert.equal((await pip('POST', `/actors/${npc.id}/rest`)).status, 403); // view only: no
  const r = await pip('POST', `/actors/${hero.id}/rest`);
  assert.equal(r.status, 200); assert.equal(r.body.data.hp.cur, maxHp); assert.equal(r.body.data.mp.cur, maxMp);
  const msg = (await pip('GET', '/chat')).body.messages.at(-1);
  assert.equal(msg.actorId, hero.id); assert.equal(msg.body.t, 'info');
  assert.deepEqual(msg.body.rest, { hp: maxHp - 2, mp: maxMp }); assert.equal(msg.body.name, 'Resting hero'); // the values before stay on the server
  // hurt meanwhile: the undo still puts back exactly the values before the rest
  const now = (await gm('GET', '/state')).body.actors.find((a) => a.id === hero.id).data; now.hp.cur = 5;
  await gm('PATCH', `/actors/${hero.id}`, { data: now });
  const quill = await T.join((await T.slot('Quill')).id);
  assert.equal((await quill('POST', `/chat/${msg.id}/rest-undo`)).status, 403); // someone who may not edit the sheet
  const u = await pip('POST', `/chat/${msg.id}/rest-undo`);
  assert.equal(u.status, 200); assert.equal(u.body.body.rest.undone, true);
  const back = (await gm('GET', '/state')).body.actors.find((a) => a.id === hero.id).data;
  assert.deepEqual([back.hp.cur, back.mp.cur], [2, 0]);
  assert.equal((await pip('POST', `/chat/${msg.id}/rest-undo`)).status, 400); // once only
  // the GM rests any sheet
  assert.equal((await gm('POST', `/actors/${npc.id}/rest`)).status, 200);
});

test('6.7, 6.8, 6.14 a restored backup keeps the order of the lists, the stats padlock and a rest that can still be undone', async () => {
  const T2 = await srv.table('p5c-order'), g = T2.gm;
  const a = (await g('POST', '/actors', { name: 'Ordered' })).body;
  const d = structuredClone(a.data);
  d.spells = [{ name: 'Second' }, { name: 'First' }]; d.talents = [{ name: 'Z' }, { name: 'A' }];
  d.items = [{ name: 'Axe', type: 'weapon' }, { name: 'Bow', type: 'weapon' }, { name: 'Coat', type: 'armor' }].reverse();
  d.statsLocked = false; d.hp.cur = 1;
  await g('PATCH', `/actors/${a.id}`, { data: d });
  await g('POST', `/actors/${a.id}/rest`);
  const zip = await get('/admin/api/tables/p5c-order/archive');
  const r = await fetch(srv.base + '/admin/api/tables/archive?slug=p5c-order2', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip });
  assert.equal(r.status, 200);
  const g2 = (m, p, b) => srv.call(m, `/admin/api/t/p5c-order2${p}`, b);
  const st = (await g2('GET', '/state')).body, back = st.actors[0];
  assert.deepEqual(back.data.spells.map((x) => x.name), ['Second', 'First']);
  assert.deepEqual(back.data.talents.map((x) => x.name), ['Z', 'A']);
  assert.deepEqual(back.data.items.map((x) => x.name), ['Coat', 'Bow', 'Axe']);
  assert.equal(back.data.statsLocked, false);
  const msg = st.chat.find((m) => m.body.rest);
  assert.ok(msg);
  assert.equal((await g2('POST', `/chat/${msg.id}/rest-undo`)).status, 200);
  assert.equal((await g2('GET', '/state')).body.actors[0].data.hp.cur, 1);
});

test('rerolls: a card rerolled 4 times keeps the 4 earlier results, in order', async () => {
  const roll = (await gm('POST', '/chat', { text: '/roll 2 1d1000' })).body;
  const seen = [roll.body.results.map((r) => r.total)];
  let cur = roll;
  for (let i = 0; i < 4; i++) { cur = (await gm('POST', `/chat/${roll.id}/reroll`, { free: true })).body; if (i < 3) seen.push(cur.body.results.map((r) => r.total)); }
  assert.equal(cur.body.rerolls, 4);
  assert.deepEqual(cur.body.previous.map((att) => att.map((o) => o.total)), seen);
});
