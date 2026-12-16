// Pass 5 part B, section 5: rolls and rules (server side).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, T, gm, pip, slot, sc, hero, other, heroTok, otherTok;
before(async () => {
  srv = await startServer(); T = await srv.table('p5brules'); gm = T.gm;
  slot = await T.slot('Pip'); pip = await T.join(slot.id);
  sc = (await gm('POST', '/scenes', { name: 'S' })).body; await gm('POST', `/scenes/${sc.id}/activate`);
  hero = (await gm('POST', '/actors', { name: 'Hero' })).body; other = (await gm('POST', '/actors', { name: 'Other' })).body;
  await gm('PUT', `/actors/${hero.id}/perms`, { perms: { [slot.id]: 'edit' } });
  heroTok = (await gm('POST', '/tokens', { sceneId: sc.id, actorId: hero.id, x: 50, y: 50 })).body;
  otherTok = (await gm('POST', '/tokens', { sceneId: sc.id, actorId: other.id, x: 150, y: 50 })).body;
});
after(() => srv.stop());
const hp = async (id) => (await gm('GET', '/state')).body.actors.find((a) => a.id === id).data.hp.cur;

test('5.2 anyone applies with a multiplier and "ignore defenses", only on tokens of sheets they may edit', async () => {
  const roll = (await gm('POST', '/chat', { text: '/tdmg 2 5' })).body; // two hits of 5 true damage
  const before = await hp(hero.id);
  const r = (await pip('POST', `/chat/${roll.id}/apply`, { tokenIds: [heroTok.id], mult: 0.5 })).body;
  assert.equal(r.body.applied[0].dealt, 6); assert.equal(r.body.applied[0].mult, 0.5); // ceil(2.5) twice
  assert.equal(await hp(hero.id), before - 6);
  assert.equal((await pip('POST', `/chat/${roll.id}/apply`, { tokenIds: [otherTok.id], mult: 2 })).status, 403);
  const zero = (await pip('POST', `/chat/${roll.id}/apply`, { tokenIds: [heroTok.id], mult: 0 })).body;
  assert.equal(zero.body.applied.at(-1).dealt, 0);
});

test('5.3 a favor on someone else\'s roll: taken from the selected token\'s sheet if the player may edit it; otherwise nothing is spent', async () => {
  const roll = (await gm('POST', '/chat', { text: '/roll 1d20' })).body;
  const favs = async (id) => (await gm('GET', '/state')).body.actors.find((a) => a.id === id).data.fav.cur;
  const h0 = await favs(hero.id), o0 = await favs(other.id);
  assert.ok(h0 >= 1);
  assert.equal((await pip('POST', `/chat/${roll.id}/reroll`, {})).status, 400); // no token selected
  assert.equal((await pip('POST', `/chat/${roll.id}/reroll`, { payerTokenId: otherTok.id })).status, 403); // not theirs
  assert.equal(await favs(hero.id), h0); assert.equal(await favs(other.id), o0);
  const r = await pip('POST', `/chat/${roll.id}/reroll`, { payerTokenId: heroTok.id });
  assert.equal(r.status, 200); assert.equal(r.body.body.rerolls, 1);
  assert.equal(await favs(hero.id), h0 - 1); assert.equal(await favs(other.id), o0);
  // the player's own roll as Hero: Hero pays, no token needed
  const own = (await pip('POST', '/chat', { text: '/roll 1d20', actorId: hero.id })).body;
  assert.equal((await pip('POST', `/chat/${own.id}/reroll`, {})).status, h0 - 1 >= 1 ? 200 : 400);
});

test('5.4 the GM resets every sheet\'s favors to their maximum; players cannot', async () => {
  for (const a of [hero, other]) { const cur = (await gm('GET', '/state')).body.actors.find((x) => x.id === a.id); await gm('PATCH', `/actors/${a.id}`, { data: { ...cur.data, fav: { cur: 0 } } }); }
  assert.equal((await pip('POST', '/actors/favors/reset')).status, 404);
  const r = (await gm('POST', '/actors/favors/reset')).body;
  assert.equal(r.changed, 2);
  for (const a of (await gm('GET', '/state')).body.actors) assert.equal(a.data.fav.cur, a.computed.derived.maxfav);
});

test('5.5 the GM edits the bio fields; a field used in a formula cannot be deleted (the message says where); sheets keep their values', async () => {
  const sys = (await gm('GET', '/system')).body;
  const a = (await gm('POST', '/actors', { name: 'Bard', data: { bio: { race: 'Gnome', element: 'Air', level: 2 } } })).body;
  const without = { ...sys, bio: sys.bio.filter((f) => f.id !== 'element').concat([{ id: 'age' }]), labels: { bio: { ...sys.labels.bio, age: { fr: 'Âge', en: 'Age' } } } };
  const r = await gm('PUT', '/system', without);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.bio.map((f) => f.id), ['race', 'class', 'level', 'age']);
  const bard = (await gm('GET', '/state')).body.actors.find((x) => x.id === a.id);
  assert.equal(bard.data.bio.element, 'Air'); assert.equal(bard.data.bio.age, '');
  const noLevel = await gm('PUT', '/system', { ...r.body, bio: r.body.bio.filter((f) => f.id !== 'level') });
  assert.equal(noLevel.status, 400); assert.match(noLevel.body.error, /level/);
  const used = { ...r.body, derived: [...r.body.derived, { id: 'agebonus', label: 'Age bonus', aliases: [], formula: 'age + 1' }] };
  assert.equal((await gm('PUT', '/system', used)).status, 200);
  const gone = await gm('PUT', '/system', { ...used, bio: used.bio.filter((f) => f.id !== 'age') });
  assert.equal(gone.status, 400); assert.match(gone.body.error, /"age".*derived agebonus/);
  assert.equal((await pip('PUT', '/system', used)).status, 404);
});

test('5.8 roll statistics: every roll is recorded, filters, rerolls, deleted messages stay counted; players see only the stat checks (0.6.5)', async () => {
  const T2 = await srv.table('p5bstats'), g = T2.gm, s2 = await T2.slot('Zoe'), zoe = await T2.join(s2.id);
  const a = (await g('POST', '/actors', { name: 'Zed' })).body;
  await g('PUT', `/actors/${a.id}/perms`, { perms: { [s2.id]: 'edit' } });
  for (let i = 0; i < 3; i++) await zoe('POST', '/chat', { text: '/str', actorId: a.id });
  const dmg = (await g('POST', '/chat', { text: '/pdmg 2 1d6' })).body;
  await g('POST', `/chat/${dmg.id}/reroll`, { free: true });
  await g('DELETE', `/chat/${dmg.id}`);
  const all = (await g('GET', '/rolls/stats')).body;
  assert.equal(all.stats.count, 7); assert.equal(all.stats.rerolls, 2); // 3 checks, 2 hits, 2 hits rerolled; the deleted card still counts
  assert.equal(all.stats.checks.count, 3);
  assert.ok(all.users.some((u) => u.name === 'Zoe')); assert.ok(all.actors.some((x) => x.id === a.id)); assert.ok(all.types.some((x) => x.id === 'strength'));
  assert.equal((await g('GET', `/rolls/stats?user=${s2.id}`)).body.stats.count, 3);
  assert.equal((await g('GET', `/rolls/stats?actor=${a.id}&type=strength`)).body.stats.count, 3);
  assert.equal((await g('GET', '/rolls/stats?type=pdmg')).body.stats.count, 4);
  assert.equal((await g('GET', '/rolls/stats?from=2000-01-01&to=2000-01-02')).body.stats.count, 0);
  const d20 = all.stats.firstDice.find((d) => d.faces === 20);
  assert.equal(d20.count, 3);
  const zs = (await zoe('GET', '/rolls/stats')).body; // 0.6.5: a player gets the stat checks only
  assert.equal(zs.stats.count, 3); assert.ok(!zs.types.some((x) => x.id === 'pdmg'));
  // in the backup, ids remapped
  const zip = Buffer.from(await (await fetch(`${srv.base}/admin/api/tables/p5bstats/archive`)).arrayBuffer());
  const made = await (await fetch(`${srv.base}/admin/api/tables/archive?slug=statsback`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip })).json();
  const back = (await srv.call('GET', `/admin/api/t/${made.slug}/rolls/stats`)).body;
  assert.equal(back.stats.count, 7); assert.ok(back.users.some((u) => u.name === 'Zoe')); assert.ok(back.actors.some((x) => x.name === 'Zed'));
});

test('5.8 the first start fills the statistics once from the chat history, without duplicates', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'foxy-rolls-'));
  process.env.DATA_DIR = dir;
  const { db, fillRollsFromChat } = await import(`../server/db.js?rolls=${Date.now()}`);
  const t = db.prepare("INSERT INTO game_tables (slug, name, system, created) VALUES ('x', 'x', '{}', 1)").run().lastInsertRowid;
  const body = (n) => JSON.stringify({ t: 'roll', type: 'roll', kind: 'generic', formula: '1d20', results: Array.from({ length: n }, () => ({ total: 7, dice: [{ count: 1, faces: 20, results: [7] }] })) });
  db.prepare('INSERT INTO chat (table_id, user_id, user_name, body, ts) VALUES (?,?,?,?,?)').run(t, 0, 'MJ', body(2), 5);
  db.prepare('INSERT INTO chat (table_id, user_id, user_name, body, ts) VALUES (?,?,?,?,?)').run(t, 0, 'MJ', JSON.stringify({ t: 'text', text: 'hi' }), 6);
  assert.equal(fillRollsFromChat(db, { force: true }), 2);
  assert.equal(fillRollsFromChat(db, { force: true }), 0); // again: nothing added
  assert.equal(fillRollsFromChat(db), 0); // and the flag says it is done
  assert.equal(db.prepare('SELECT count(*) AS n FROM rolls').get().n, 2);
  db.close(); delete process.env.DATA_DIR; rmSync(dir, { recursive: true, force: true });
});
