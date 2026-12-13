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
