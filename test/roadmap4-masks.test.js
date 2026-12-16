// ROADMAP 4 §4.5-4.6: an NPC's name and picture hidden from players, on the server, in everything sent to them.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const SECRET = 'Zorglub', PIC = '/uploads/secret-face.png';
let srv, T, gm, pip, pipSlot, viewer, viewerSlot, npc, scene;
before(async () => {
  srv = await startServer();
  T = await srv.table('r4masks');
  gm = T.gm;
  pipSlot = await T.slot('Pip'); pip = await T.join(pipSlot.id);
  viewerSlot = await T.slot('Vee'); viewer = await T.join(viewerSlot.id);
  scene = (await gm('POST', '/scenes', { name: 'S', width: 1000, height: 1000, grid: 50 })).body;
  await gm('POST', `/scenes/${scene.id}/activate`);
  npc = (await gm('POST', '/actors', { name: SECRET })).body;
  const data = { ...npc.data, portrait: PIC, token: PIC, spells: [{ name: 'Hex', effect: 'x', cost: 0 }] };
  npc = (await gm('PATCH', `/actors/${npc.id}`, { data })).body;
  await gm('PUT', `/actors/${npc.id}/perms`, { perms: { [viewerSlot.id]: 'view' } });
  await gm('PATCH', `/actors/${npc.id}`, { shown: true });
  await gm('POST', '/tokens', { sceneId: scene.id, actorId: npc.id, x: 75, y: 75 });
  // history from before the box is ticked: a roll, a line, a narration, a cast
  await gm('POST', '/chat', { text: '/pdmg 1d4', actorId: npc.id });
  await gm('POST', '/chat', { text: 'I am here', actorId: npc.id });
  await gm('POST', '/chat', { text: `@${npc.alias} Boo\n@mj The wind` });
  await gm('POST', `/actors/${npc.id}/cast`, { spellId: npc.data.spells[0].id });
});
after(() => srv.stop());

const leaks = (x) => { const s = JSON.stringify(x); return s.includes(SECRET) || s.includes(PIC); };

test('4.5 hidden name and picture: players get "???" and the default picture everywhere, the past chat included; the GM sees all', async () => {
  const before = (await pip('GET', '/state')).body;
  assert.ok(leaks(before.tokens) && leaks(before.chat), 'visible before the box is ticked');
  const sse = await srv.events(`/api/t/${T.slug}/events`, pip.cookie);
  const r = await gm('PATCH', `/actors/${npc.id}`, { data: { ...npc.data, hideName: true, hideImage: true } });
  assert.equal(r.body.data.hideName, true);
  assert.equal((await sse.next((e) => e.type === 'refresh')).type, 'refresh'); // players reload everything, masked
  for (const who of [pip, viewer]) {
    const st = (await who('GET', '/state')).body;
    assert.ok(!leaks(st), 'the state never holds the real name or picture');
    assert.equal(st.tokens[0].name, '???'); assert.equal(st.tokens[0].image, '/icons/unknown.svg');
    assert.equal(st.npcs[0].name, '???');
    assert.ok(st.chat.some((m) => m.body.actorName === '???'));
    assert.ok(st.chat.some((m) => m.body.t === 'info' && m.body.text.startsWith('??? uses Hex') && m.body.cast.name === '???'));
  }
  const sheet = (await viewer('GET', '/state')).body.actors.find((a) => a.id === npc.id); // a view-only sheet: masked too
  assert.equal(sheet.name, '???'); assert.equal(sheet.data.portrait, '/icons/unknown.svg');
  assert.ok(!leaks((await pip('GET', '/compendium')).body));
  // live events: a new line, the token moving, the eye's pop-up
  const said = (await gm('POST', '/chat', { text: 'Still here', actorId: npc.id })).body;
  assert.equal(said.body.name, SECRET); // the GM's own answer
  const ev = await sse.next((e) => e.type === 'chat' && e.data.id === said.id);
  assert.equal(ev.data.body.name, '???'); assert.ok(!leaks(ev));
  await gm('POST', `/actors/${npc.id}/show`, { slots: 'all' });
  const pop = await sse.next((e) => e.type === 'show');
  assert.equal(pop.data.name, '???'); assert.ok(!leaks(pop));
  sse.close();
  // the GM always sees the real one
  const gst = (await gm('GET', '/state')).body;
  assert.equal(gst.actors.find((a) => a.id === npc.id).name, SECRET);
  assert.ok(gst.chat.some((m) => m.body.actorName === SECRET));
});

test('4.5 the masks are the GM\'s: a player with the edit right cannot change them, and is not masked', async () => {
  await gm('PUT', `/actors/${npc.id}/perms`, { perms: { [pipSlot.id]: 'edit', [viewerSlot.id]: 'view' } });
  const mine = (await pip('GET', '/state')).body.actors.find((a) => a.id === npc.id);
  assert.equal(mine.name, SECRET); // a sheet you play is yours
  const r = await pip('PATCH', `/actors/${npc.id}`, { data: { ...mine.data, hideName: false, hideImage: false } });
  assert.equal(r.status, 200);
  assert.equal((await gm('GET', '/state')).body.actors.find((a) => a.id === npc.id).data.hideName, true);
  assert.equal((await viewer('GET', '/state')).body.actors.find((a) => a.id === npc.id).name, '???');
});

test('4.5 stored chat messages hold no sheet name', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(`${srv.dataDir}/foxy.db`, { readOnly: true });
  const bodies = db.prepare('SELECT body FROM chat').all().map((r) => r.body);
  db.close();
  assert.ok(bodies.length >= 4);
  assert.ok(bodies.every((b) => !b.includes(SECRET)));
});
