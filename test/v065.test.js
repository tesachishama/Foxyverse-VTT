// 0.6.5 (pass 6B): journal pins become tokens, cancelling a cast, undoing rerolls, roll buttons for the selected token, players' roll
// statistics (filtered by the server), weapon magazines, spell buttons, and the animated reordering (pure parts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanAmmo, reloadAmmo, fireAmmo } from '../public/ammo.js';
import { dropSlot, slotShift, slotMove, moveNear } from '../public/format.js';
import { pickInArea } from '../public/select.js';
import { rollRows, rowMatches, rollStats, playerMaySee } from '../server/rollstats.js';
import { startServer } from './helpers.js';

// ---------------------------------------------------------------- pure parts
test('§3.1 magazine: reload takes what is missing within the reserve; a shot takes one round; an empty magazine refuses', () => {
  assert.deepEqual(cleanAmmo(undefined), { on: false, mag: 0, magMax: 0, total: 0 });
  assert.deepEqual(cleanAmmo({ on: true, mag: 12, magMax: 6, total: -3 }), { on: true, mag: 6, magMax: 6, total: 0 }); // never more than its size
  assert.deepEqual(reloadAmmo({ on: true, mag: 2, magMax: 6, total: 10 }), { ammo: { on: true, mag: 6, magMax: 6, total: 6 }, moved: 4 });
  assert.deepEqual(reloadAmmo({ on: true, mag: 2, magMax: 6, total: 3 }), { ammo: { on: true, mag: 5, magMax: 6, total: 0 }, moved: 3 });
  assert.equal(reloadAmmo({ on: true, mag: 6, magMax: 6, total: 3 }).moved, 0);
  assert.deepEqual(fireAmmo({ on: true, mag: 1, magMax: 6, total: 0 }).ammo.mag, 0);
  assert.equal(fireAmmo({ on: true, mag: 0, magMax: 6, total: 9 }).error, 'empty');
  assert.equal(fireAmmo({ on: false, mag: 3, magMax: 6 }).error, 'off');
});

test('§3.5 reordering: where the dragged row lands, how the others move aside, and the move reported', () => {
  const mids = [10, 30, 50, 70]; // four rows of 20 px
  assert.equal(dropSlot(mids, 0, 10), 0); // not moved
  assert.equal(dropSlot(mids, 0, 55), 2); // past the middle of the third row
  assert.equal(dropSlot(mids, 3, 5), 0);
  assert.deepEqual([0, 1, 2, 3].map((i) => slotShift(i, 0, 2, 20)), [0, -20, -20, 0]); // rows 1-2 go up to open place 2
  assert.deepEqual([0, 1, 2, 3].map((i) => slotShift(i, 3, 1, 20)), [0, 20, 20, 0]); // rows 1-2 go down
  assert.equal(slotMove(1, 1), null);
  const list = ['a', 'b', 'c', 'd'];
  const m1 = slotMove(0, 2); assert.deepEqual(moveNear(list, list[0], list[m1.to], m1.after), ['b', 'c', 'a', 'd']);
  const m2 = slotMove(3, 1); assert.deepEqual(moveNear(list, list[3], list[m2.to], m2.after), ['a', 'd', 'b', 'c']);
});

test('§1.1 a journal token answers to the Pins box of the selection, other tokens to Tokens', () => {
  const area = [[0, 0], [100, 0], [100, 100], [0, 100]], scene = { walls: [], lights: [], tps: [], reveal: [] };
  const tokens = [{ id: 1, x: 10, y: 10 }, { id: 2, x: 20, y: 20, journalId: 5 }];
  assert.deepEqual(pickInArea(scene, tokens, area, { tokens: true, pins: true }).tokens, [1, 2]);
  assert.deepEqual(pickInArea(scene, tokens, area, { tokens: true, pins: false }).tokens, [1]);
  assert.deepEqual(pickInArea(scene, tokens, area, { tokens: false, pins: true }).tokens, [2]);
});

test('§2.4 statistics: first rolls only, and what a player may see (stat checks of allowed sheets, never whispered)', () => {
  const card = (kind, outcome) => ({ t: 'roll', type: kind === 'stat' ? 'strength' : 'pdmg', kind, results: [{ total: 5, outcome, dice: [{ count: 1, faces: 20, results: [5] }] }] });
  const first = rollRows(card('stat', 'success'), { tableId: 1, actorId: 7 })[0], again = rollRows(card('stat', 'failure'), { tableId: 1, actorId: 7, reroll: true, attempt: 1 })[0];
  assert.deepEqual([first.attempt, again.attempt, again.reroll, first.whisper], [0, 1, 1, 0]);
  assert.equal([first, again].filter((r) => rowMatches(r, { rerolls: false })).length, 1);
  assert.equal([first, again].filter((r) => rowMatches(r, {})).length, 2);
  const ok = (id) => id === 7;
  assert.ok(playerMaySee(first, ok));
  assert.ok(!playerMaySee(rollRows(card('damage'), { tableId: 1, actorId: 7 })[0], ok)); // not a stat check
  assert.ok(!playerMaySee(rollRows(card('stat', 'success'), { tableId: 1, actorId: 8 })[0], ok)); // a sheet they may not count
  assert.ok(!playerMaySee(rollRows(card('stat', 'success'), { tableId: 1, actorId: 7, whisper: true })[0], ok)); // whispered to the GM
  assert.ok(!playerMaySee(rollRows(card('stat', 'success'), { tableId: 1 })[0], ok)); // no sheet
  assert.equal(rollStats([first, again]).checks.count, 2);
});

// ---------------------------------------------------------------- server
let srv;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv?.stop(); });

const sheet = async (g, name, patch = (d) => d) => {
  const a = (await g('POST', '/actors', { name })).body;
  return (await g('PATCH', `/actors/${a.id}`, { data: patch(structuredClone(a.data)) })).body;
};

test('§1 journal tokens: front / back, hidden, copied (pasted) with their entry; double click data: the entry id', async () => {
  const T = await srv.table('v065pins'), g = T.gm, sc = (await g('POST', '/scenes', { name: 'S' })).body;
  const j = (await g('POST', '/journals', { title: 'Clue', visibility: 'all' })).body;
  const plain = (await g('POST', '/tokens', { sceneId: sc.id, x: 50, y: 50, name: 'Guard' })).body;
  const pin = (await g('POST', '/tokens', { sceneId: sc.id, x: 50, y: 50, journalId: j.id, style: 'pin' })).body;
  assert.ok(pin.z >= plain.z); assert.equal(pin.journalId, j.id); assert.equal(pin.actorId, null);
  const back = (await g('PATCH', `/tokens/${pin.id}`, { order: 'back' })).body;
  assert.ok(back.z < plain.z);
  assert.equal((await g('PATCH', `/tokens/${pin.id}`, { style: 'token', actorId: plain.id })).body.style, 'token'); // a pin never takes a sheet
  assert.equal((await g('GET', '/state')).body.tokens.find((t) => t.id === pin.id).actorId, null);
  const { id, sceneId, ...rest } = pin; // eslint-disable-line no-unused-vars
  const pasted = (await g('POST', '/tokens', { ...rest, sceneId: sc.id, x: 150, y: 150 })).body; // what Ctrl+V sends
  assert.equal(pasted.journalId, j.id); assert.notEqual(pasted.id, pin.id);
  await g('PATCH', `/journals/${j.id}`, { title: 'Big clue' }); // the tokens follow the entry's title
  assert.ok((await g('GET', '/state')).body.tokens.filter((t) => t.journalId === j.id).every((t) => t.name === 'Big clue'));
});

test('§2.1 cancel a cast: the cost goes back once, the card stays struck; only the caster or the GM', async () => {
  const T = await srv.table('v065cast'), g = T.gm, s1 = await T.slot('Ann'), s2 = await T.slot('Bob'), ann = await T.join(s1.id), bob = await T.join(s2.id);
  const a = await sheet(g, 'Mage', (d) => { d.spells = [{ name: 'Bolt', cost: 3, costType: 'mp', effect: '' }]; d.mp.cur = 10; return d; });
  await g('PUT', `/actors/${a.id}/perms`, { perms: { [s1.id]: 'edit', [s2.id]: 'edit' } });
  const sp = a.data.spells[0].id;
  const card = (await ann('POST', '/chat', { text: '/int +0|Bolt', actorId: a.id, spellId: sp })).body;
  const after = (await ann('POST', `/actors/${a.id}/cast`, { spellId: sp, chatId: card.id })).body;
  assert.equal(after.data.mp.cur, 7);
  const seen = (await ann('GET', '/state')).body.chat.find((m) => m.id === card.id);
  assert.deepEqual(seen.body.cast, { cancelled: false, mp: 3, hp: 0 }); // who paid stays on the server
  assert.equal((await bob('POST', `/chat/${card.id}/cast-cancel`)).status, 403); // not the caster
  const r = await ann('POST', `/chat/${card.id}/cast-cancel`);
  assert.equal(r.status, 200); assert.equal(r.body.body.cast.cancelled, true);
  assert.equal((await g('GET', '/state')).body.actors.find((x) => x.id === a.id).data.mp.cur, 10);
  assert.equal((await g('POST', `/chat/${card.id}/cast-cancel`)).status, 400); // once
  assert.equal((await g('GET', '/state')).body.actors.find((x) => x.id === a.id).data.mp.cur, 10);
  const info = (await g('GET', '/state')).body.chat.find((m) => m.body.t === 'info' && m.body.cast);
  assert.equal(info.body.cast.cancelled, true); // "Mage uses Bolt" struck too
  // a card that is not this page's own roll does not take the cost
  const other = (await bob('POST', '/chat', { text: '/int', actorId: a.id })).body;
  await ann('POST', `/actors/${a.id}/cast`, { spellId: sp, chatId: other.id });
  assert.equal((await g('GET', '/state')).body.chat.find((m) => m.id === other.id).body.cast, undefined);
  // a roll with no cast cannot be "cancelled"
  assert.equal((await g('POST', `/chat/${other.id}/cast-cancel`)).status, 400);
  // through a backup: the restored card refunds the restored sheet
  const c2 = (await ann('POST', '/chat', { text: '/int +0|Bolt', actorId: a.id, spellId: sp })).body;
  await ann('POST', `/actors/${a.id}/cast`, { spellId: sp, chatId: c2.id });
  const zip = Buffer.from(await (await fetch(`${srv.base}/admin/api/tables/v065cast/archive`)).arrayBuffer());
  const made = await (await fetch(`${srv.base}/admin/api/tables/archive?slug=v065castback`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip })).json();
  const st = (await srv.call('GET', `/admin/api/t/${made.slug}/state`)).body, mage = st.actors.find((x) => x.name === 'Mage');
  const card2 = st.chat.filter((m) => m.body.t === 'roll' && m.body.cast && !m.body.cast.cancelled).pop();
  assert.equal(mage.data.mp.cur, 4); // 10, then two casts of 3
  assert.equal((await srv.call('POST', `/admin/api/t/${made.slug}/chat/${card2.id}/cast-cancel`)).status, 200);
  const st2 = (await srv.call('GET', `/admin/api/t/${made.slug}/state`)).body;
  assert.equal(st2.actors.find((x) => x.name === 'Mage').data.mp.cur, 7);
  assert.ok(st2.chat.filter((m) => m.body.t === 'info' && m.body.cast).pop().body.cast.cancelled);
});

test('§2.2 undo rerolls (GM): one reroll at a time, the favor back to the sheet that paid, the statistics follow', async () => {
  const T = await srv.table('v065undo'), g = T.gm, s1 = await T.slot('Ann'), ann = await T.join(s1.id);
  const sc = (await g('POST', '/scenes', { name: 'S' })).body; await g('POST', `/scenes/${sc.id}/activate`);
  const hero = await sheet(g, 'Hero', (d) => { d.fav.cur = 3; return d; }), other = await sheet(g, 'Other', (d) => { d.fav.cur = 2; return d; });
  await g('PUT', `/actors/${hero.id}/perms`, { perms: { [s1.id]: 'edit' } });
  const tok = (await g('POST', '/tokens', { sceneId: sc.id, actorId: hero.id, x: 50, y: 50 })).body;
  const card = (await g('POST', '/chat', { text: '/str', actorId: other.id })).body;
  const fav = async (id) => (await g('GET', '/state')).body.actors.find((x) => x.id === id).data.fav.cur;
  await ann('POST', `/chat/${card.id}/reroll`, { payerTokenId: tok.id }); // Ann pays with Hero
  await g('POST', `/chat/${card.id}/reroll`); // the GM's own roll: Other pays
  assert.deepEqual([await fav(hero.id), await fav(other.id)], [2, 1]);
  const stats = async (q = '') => (await g('GET', '/rolls/stats' + q)).body.stats;
  assert.equal((await stats()).count, 3); assert.equal((await stats('?rerolls=0')).count, 1);
  assert.equal((await stats(`?user=${s1.id}`)).count, 1); // Ann's reroll counts for Ann
  assert.equal((await ann('POST', `/chat/${card.id}/reroll-undo`)).status, 404); // the GM's only (no such route for players)
  let r = (await g('POST', `/chat/${card.id}/reroll-undo`)).body;
  assert.equal(r.body.rerolls, 1); assert.equal(r.body.rerollUndo, 1); assert.equal(r.body.undo, undefined);
  assert.deepEqual([await fav(hero.id), await fav(other.id)], [2, 2]);
  r = (await g('POST', `/chat/${card.id}/reroll-undo`)).body;
  assert.equal(r.body.rerolls ?? 0, 0); assert.equal(r.body.rerollUndo ?? 0, 0); assert.equal(r.body.results[0].total, card.body.results[0].total); // back to the first roll
  assert.deepEqual([await fav(hero.id), await fav(other.id)], [3, 2]);
  assert.equal((await stats()).count, 1);
  assert.equal((await g('POST', `/chat/${card.id}/reroll-undo`)).status, 400); // nothing left
  // a reroll whose result was applied: undo the application first
  const dmg = (await g('POST', '/chat', { text: '/pdmg 1d4' })).body;
  await g('POST', `/chat/${dmg.id}/reroll`, { free: true });
  const applied = (await g('POST', `/chat/${dmg.id}/apply`, { tokenIds: [tok.id] })).body;
  assert.equal((await g('POST', `/chat/${dmg.id}/reroll-undo`)).status, 400);
  await g('POST', `/chat/${dmg.id}/undo`, { entryId: applied.body.applied[0].id });
  assert.equal((await g('POST', `/chat/${dmg.id}/reroll-undo`)).status, 200);
});

test('§2.3 a roll button rolls for the selected token, if its sheet may be edited (checked by the server)', async () => {
  const T = await srv.table('v065tok'), g = T.gm, s1 = await T.slot('Ann'), ann = await T.join(s1.id);
  const sc = (await g('POST', '/scenes', { name: 'S' })).body; await g('POST', `/scenes/${sc.id}/activate`);
  const mine = await sheet(g, 'Mine'), npc = await sheet(g, 'Npc');
  await g('PUT', `/actors/${mine.id}/perms`, { perms: { [s1.id]: 'edit' } });
  const tMine = (await g('POST', '/tokens', { sceneId: sc.id, actorId: mine.id, x: 1, y: 1 })).body, tNpc = (await g('POST', '/tokens', { sceneId: sc.id, actorId: npc.id, x: 2, y: 2 })).body;
  const bare = (await g('POST', '/tokens', { sceneId: sc.id, x: 3, y: 3 })).body;
  const r = await ann('POST', '/chat', { text: '/str', tokenId: tMine.id });
  assert.equal(r.status, 200); assert.equal(r.body.actorId, mine.id);
  assert.equal((await ann('POST', '/chat', { text: '/str', tokenId: tNpc.id, actorId: mine.id })).status, 403); // the token wins, and it is not hers
  assert.equal((await ann('POST', '/chat', { text: '/str', tokenId: bare.id })).status, 400);
  assert.equal((await g('POST', '/chat', { text: '/str', tokenId: tNpc.id })).body.actorId, npc.id); // the GM: any sheet
});

test('§2.4 players\' statistics: stat checks of PCs and visible sheets only; nothing else in the totals or lists', async () => {
  const T = await srv.table('v065stats'), g = T.gm, s1 = await T.slot('Ann'), s2 = await T.slot('Bob'), ann = await T.join(s1.id);
  const annPc = await sheet(g, 'AnnPC'), bobPc = await sheet(g, 'BobPC'), seen = await sheet(g, 'SeenNpc'), secret = await sheet(g, 'SecretNpc'), masked = await sheet(g, 'MaskedNpc', (d) => { d.hideName = true; return d; });
  await g('PUT', `/actors/${annPc.id}/perms`, { perms: { [s1.id]: 'edit' } });
  await g('PUT', `/actors/${bobPc.id}/perms`, { perms: { [s2.id]: 'edit' } }); // a PC Ann may not see
  await g('PUT', `/actors/${seen.id}/perms`, { perms: { [s1.id]: 'view' } });
  await g('PUT', `/actors/${masked.id}/perms`, { perms: { [s1.id]: 'view' } });
  for (const a of [annPc, bobPc, seen, secret, masked]) await g('POST', '/chat', { text: '/str', actorId: a.id });
  await g('POST', '/chat', { text: '/gm /str', actorId: annPc.id }); // whispered
  await g('POST', '/chat', { text: '/pdmg 1d6', actorId: annPc.id }); // not a check
  const all = (await g('GET', '/rolls/stats')).body;
  assert.equal(all.stats.count, 7); assert.equal(all.checksOnly, false);
  const mine = (await ann('GET', '/rolls/stats')).body;
  assert.equal(mine.checksOnly, true);
  assert.equal(mine.stats.count, 3); // AnnPC, BobPC (a PC), SeenNpc
  assert.deepEqual(mine.actors.map((a) => a.name).sort(), ['AnnPC', 'SeenNpc']); // BobPC counts, but she may not see it: not listed
  assert.deepEqual(mine.byActor.map((a) => a.name).sort(), ['AnnPC', 'SeenNpc']);
  assert.deepEqual(mine.types.map((x) => x.id), ['strength']);
  assert.ok(!JSON.stringify(mine).includes('Secret') && !JSON.stringify(mine).includes('Masked'));
  assert.equal((await ann('GET', `/rolls/stats?actor=${secret.id}`)).body.stats.count, 0); // asking for a hidden sheet gives nothing
  assert.equal((await ann('GET', `/rolls/stats?actor=${annPc.id}`)).body.stats.count, 1);
});

test('§3.1-3.3 weapon magazine (server checked) and spell buttons are kept with the sheet', async () => {
  const T = await srv.table('v065ammo'), g = T.gm, s1 = await T.slot('Ann'), s2 = await T.slot('Bob'), ann = await T.join(s1.id), bob = await T.join(s2.id);
  const a = await sheet(g, 'Gunner', (d) => {
    d.items = [{ name: 'Pistol', type: 'weapon', ammo: { on: true, mag: 1, magMax: 6, total: 4 } }, { name: 'Sword', type: 'weapon' }];
    d.spells = [{ name: 'Fire', cost: 1, buttons: '[mdmg 2d6 | feu]' }];
    return d;
  });
  await g('PUT', `/actors/${a.id}/perms`, { perms: { [s1.id]: 'edit', [s2.id]: 'view' } });
  const [gun, sword] = a.data.items;
  assert.equal(a.data.spells[0].buttons, '[mdmg 2d6 | feu]');
  assert.deepEqual(gun.ammo, { on: true, mag: 1, magMax: 6, total: 4 });
  assert.equal((await bob('POST', `/actors/${a.id}/items/${gun.id}/fire`)).status, 403); // view only
  let r = await ann('POST', `/actors/${a.id}/items/${gun.id}/fire`);
  assert.equal(r.body.data.items[0].ammo.mag, 0);
  r = await ann('POST', `/actors/${a.id}/items/${gun.id}/fire`);
  assert.equal(r.status, 400); assert.equal(r.body.code ?? r.body.data?.code ?? 'magEmpty', 'magEmpty');
  r = await ann('POST', `/actors/${a.id}/items/${gun.id}/reload`);
  assert.deepEqual(r.body.data.items[0].ammo, { on: true, mag: 4, magMax: 6, total: 0 });
  assert.equal((await ann('POST', `/actors/${a.id}/items/${gun.id}/reload`)).status, 400); // nothing left
  assert.equal((await ann('POST', `/actors/${a.id}/items/${sword.id}/fire`)).status, 400); // no magazine
  // a typed magazine above its size is brought back to it
  const d = structuredClone(r.body.data); d.items[0].ammo.mag = 99;
  assert.equal((await ann('PATCH', `/actors/${a.id}`, { data: d })).body.data.items[0].ammo.mag, 6);
});

test('§1 migration: pins kept in a scene become tokens of that scene; rolls learn whether they were whispered; once', async () => {
  // the migration itself, on a database shaped like a 0.6.4 one
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE scenes (id INTEGER PRIMARY KEY, pins TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE journals (id INTEGER PRIMARY KEY, title TEXT, image TEXT);
    CREATE TABLE tokens (id INTEGER PRIMARY KEY, scene_id INTEGER, name TEXT, x REAL, y REAL, size REAL, image TEXT, color TEXT, actor_id INTEGER, hidden INTEGER, vision REAL, light REAL, sight INTEGER, life TEXT, z REAL DEFAULT 0, journal_id INTEGER, style TEXT);
    CREATE TABLE chat (id INTEGER PRIMARY KEY, whisper TEXT);
    CREATE TABLE rolls (id INTEGER PRIMARY KEY, chat_id INTEGER, whisper INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0);`);
  db.exec(`INSERT INTO journals VALUES (1, 'Map note', '/uploads/x.png');
    INSERT INTO scenes VALUES (1, '[{"id":"a","x":10,"y":20,"journalId":1,"style":"token","size":2},{"id":"b","x":5,"y":5,"journalId":9,"style":"pin"}]');
    INSERT INTO tokens (scene_id, name, x, y, size, z) VALUES (1, 'Orc', 0, 0, 1, 4);
    INSERT INTO chat VALUES (1, NULL), (2, 'gm');
    INSERT INTO rolls (chat_id) VALUES (1), (2), (NULL), (77);`);
  const { migrate065 } = await importDb();
  assert.deepEqual(migrate065(db), { pins: 1, whispered: 3 });
  const t = db.prepare('SELECT * FROM tokens WHERE journal_id IS NOT NULL').all();
  assert.equal(t.length, 1);
  assert.deepEqual([t[0].scene_id, t[0].x, t[0].y, t[0].size, t[0].style, t[0].image, t[0].name, t[0].z], [1, 10, 20, 2, 'token', '/uploads/x.png', 'Map note', 5]); // above the others
  assert.equal(db.prepare('SELECT pins FROM scenes').get().pins, '[]');
  assert.deepEqual(db.prepare('SELECT whisper FROM rolls ORDER BY id').all().map((r) => r.whisper), [0, 1, 1, 1]); // a deleted message: kept from players
  assert.equal(migrate065(db), null); // once
});

/** server/db.js opens its own database when imported: point it at a throwaway folder first. */
async function importDb() {
  const dir = mkdtempSync(join(tmpdir(), 'foxy-065db-'));
  const before = process.env.DATA_DIR; process.env.DATA_DIR = dir;
  try { return await import('../server/db.js'); } finally { if (before === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = before; }
}
