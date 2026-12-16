// Pass 5 part B, section 3: map, scenes and tools (server side).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, T, gm;
before(async () => { srv = await startServer(); T = await srv.table('p5bmap'); gm = T.gm; });
after(() => srv.stop());

test('3.1 new scenes and library maps get a 100 px grid; an explicit grid is kept', async () => {
  assert.equal((await gm('POST', '/scenes', { name: 'A' })).body.grid, 100);
  assert.equal((await gm('POST', '/scenes', { name: 'B', grid: 70 })).body.grid, 70);
  assert.equal((await srv.call('POST', '/admin/api/library/scenes', { name: 'L' })).body.grid, 100);
});

test('3.2 a scene can be renamed', async () => {
  const s = (await gm('POST', '/scenes', { name: 'Old' })).body;
  assert.equal((await gm('PATCH', `/scenes/${s.id}`, { name: 'New name' })).body.name, 'New name');
});

test('3.5 the ruler: relayed live to the table only, flood-limited, nothing stored', async () => {
  const T2 = await srv.table('p5bruler'), sc = (await T2.gm('POST', '/scenes', { name: 'S' })).body;
  await T2.gm('POST', `/scenes/${sc.id}/activate`);
  const slot = await T2.slot('Pip'), pip = await T2.join(slot.id);
  const other = await srv.table('p5bother'), oslot = await other.slot('Zed'), zed = await other.join(oslot.id);
  const sse = await srv.events(`/admin/api/t/${T2.slug}/events`), far = await srv.events(`/api/t/${other.slug}/events`, zed.cookie);
  assert.equal((await pip('POST', '/ruler', { pts: [[0, 0], [300, 0]] })).status, 400); // no page id
  const r = await pip('POST', '/ruler', { pts: [[0, 0], [300, 0]] }, { 'X-Client': 'pipPage' });
  assert.deepEqual(r.body, { ok: true });
  const ev = await sse.next((e) => e.type === 'ruler');
  assert.deepEqual(ev.pts, [[0, 0], [300, 0]]); assert.equal(ev.key, 'pipPage'); assert.equal(ev.color, slot.color); assert.equal(ev.sceneId, sc.id);
  assert.equal((await pip('POST', '/ruler', { pts: [[0, 0]] }, { 'X-Client': 'pipPage' })).status, 400);
  let dropped = 0;
  for (let i = 0; i < 30; i++) if (!(await pip('POST', '/ruler', { pts: [[0, 0], [i, 0]] }, { 'X-Client': 'pipPage' })).body.ok) dropped++;
  assert.ok(dropped > 0, 'a flood is cut');
  // another table never hears it
  const heard = await Promise.race([far.next((e) => e.type === 'ruler'), new Promise((res) => setTimeout(() => res('none'), 300))]);
  assert.equal(heard, 'none');
  sse.close(); far.close();
});

test('3.6 journal entries pinned on the map: a player only gets the pins of entries they may read (state and live events)', async () => {
  const T3 = await srv.table('p5bpins'), g = T3.gm, sc = (await g('POST', '/scenes', { name: 'S' })).body;
  await g('POST', `/scenes/${sc.id}/activate`);
  const slot = await T3.slot('Pip'), pip = await T3.join(slot.id);
  const open = (await g('POST', '/journals', { title: 'Open', visibility: 'all' })).body, secret = (await g('POST', '/journals', { title: 'Secret' })).body;
  // 0.6.5: pins are tokens (journalId); a token of an entry the player may not read never reaches them
  const p1 = (await g('POST', '/tokens', { sceneId: sc.id, x: 50, y: 50, journalId: open.id, style: 'pin' })).body;
  const p2 = (await g('POST', '/tokens', { sceneId: sc.id, x: 150, y: 50, journalId: secret.id, style: 'token', size: 2 })).body;
  assert.equal(p2.size, 2); assert.equal(p2.style, 'token'); assert.equal(p1.name, 'Open');
  assert.equal((await g('POST', '/tokens', { sceneId: sc.id, x: 1, y: 1, journalId: 999999 })).status, 400);
  const mine = () => pip('GET', '/state').then((x) => x.body.tokens.filter((t) => t.journalId != null).map((p) => p.journalId));
  assert.deepEqual(await mine(), [open.id]);
  const sse = await srv.events(`/api/t/${T3.slug}/events`, pip.cookie);
  await g('PATCH', `/journals/${secret.id}`, { visibility: [slot.id] }); // now Pip may read it: its token comes
  const ev = await sse.next((e) => e.type === 'token');
  assert.equal(ev.op, 'upsert'); assert.equal(ev.data.journalId, secret.id);
  await g('PATCH', `/journals/${secret.id}`, { visibility: 'gm' });
  assert.deepEqual((await sse.next((e) => e.type === 'token')), { type: 'token', op: 'delete', data: { id: p2.id }, by: null });
  assert.deepEqual(await mine(), [open.id]);
  await g('PATCH', `/tokens/${p1.id}`, { hidden: true }); // hidden like any token
  assert.deepEqual(await mine(), []);
  assert.equal((await pip('PATCH', `/tokens/${p1.id}`, { x: 0, y: 0 })).status, 403); // a player never moves a pin
  await g('DELETE', `/journals/${open.id}`); // a deleted entry takes its pins off the map
  assert.deepEqual((await g('GET', '/state')).body.tokens.filter((t) => t.sceneId === sc.id).map((p) => p.journalId), [secret.id]);
  sse.close();
});

test('3.7 the token size of a sheet and of a journal entry is kept and used when the token is put down', async () => {
  const sc = (await gm('POST', '/scenes', { name: 'Sz' })).body;
  const a = (await gm('POST', '/actors', { name: 'Ogre' })).body;
  assert.equal(a.data.tokenSize, 1);
  const big = (await gm('PATCH', `/actors/${a.id}`, { data: { ...a.data, tokenSize: 2 } })).body;
  assert.equal(big.data.tokenSize, 2);
  assert.equal((await gm('POST', '/tokens', { sceneId: sc.id, actorId: a.id, x: 100, y: 100 })).body.size, 2);
  assert.equal((await gm('POST', '/tokens', { sceneId: sc.id, actorId: a.id, x: 100, y: 100, size: 1 })).body.size, 1); // asked for: wins
  const j = (await gm('POST', '/journals', { title: 'Big map note', tokenSize: 3 })).body;
  assert.equal(j.tokenSize, 3);
  assert.equal((await gm('PATCH', `/journals/${j.id}`, { tokenSize: 0.5 })).body.tokenSize, 0.5);
});

test('3.8 an NPC HP bar is the GM\'s by default: a player without rights never gets the HP (state or live events), unless set to everyone', async () => {
  const T4 = await srv.table('p5bhp'), g = T4.gm, sc = (await g('POST', '/scenes', { name: 'S' })).body;
  await g('POST', `/scenes/${sc.id}/activate`);
  const slot = await T4.slot('Pip'), pip = await T4.join(slot.id);
  const npc = (await g('POST', '/actors', { name: 'Orc' })).body;
  const tok = (await g('POST', '/tokens', { sceneId: sc.id, actorId: npc.id, x: 50, y: 50 })).body;
  assert.equal(tok.hpbar, 'gm');
  const seen = async () => (await pip('GET', '/state')).body.tokens.find((x) => x.id === tok.id);
  assert.equal((await seen()).hp, undefined);
  const sse = await srv.events(`/api/t/${T4.slug}/events`, pip.cookie);
  await g('POST', '/chat', { text: '/tdmg 3' });
  const roll = (await g('GET', '/state')).body.chat.at(-1);
  await g('POST', `/chat/${roll.id}/apply`, { tokenIds: [tok.id] });
  await g('PATCH', `/tokens/${tok.id}`, { x: 150 });
  const ev = await sse.next((e) => e.type === 'token' && e.data.id === tok.id);
  assert.equal(ev.data.hp, undefined); assert.ok(!JSON.stringify(ev).includes('"hp"'));
  await g('PATCH', `/tokens/${tok.id}`, { hpbar: 'all' });
  const shown = await sse.next((e) => e.type === 'token' && e.data.id === tok.id && e.data.hpbar === 'all');
  assert.equal(shown.data.hp.max, npc.computed.derived.maxhp); assert.equal(shown.data.hp.cur, npc.computed.derived.maxhp - 3);
  assert.equal((await seen()).hp.cur, npc.computed.derived.maxhp - 3);
  await g('POST', `/chat/${roll.id}/apply`, { tokenIds: [tok.id] }); // more damage: the bar follows, live
  assert.equal((await sse.next((e) => e.type === 'token' && e.data.id === tok.id)).data.hp.cur, npc.computed.derived.maxhp - 6);
  sse.close();
});
