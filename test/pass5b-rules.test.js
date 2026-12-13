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
