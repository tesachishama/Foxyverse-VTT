// ROADMAP 4 §2: the chat (spell effect on the card, "is typing", who sent a message).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, T, gm, pip, pipSlot, quill, hero;
before(async () => {
  srv = await startServer();
  T = await srv.table('r4chat');
  gm = T.gm;
  pipSlot = await T.slot('Pip');
  pip = await T.join(pipSlot.id);
  quill = await T.join((await T.slot('Quill')).id);
  hero = (await gm('POST', '/actors', { name: 'Gwen' })).body;
  await gm('PUT', `/actors/${hero.id}/perms`, { perms: { [pipSlot.id]: 'edit' } });
  const data = (await gm('GET', '/state')).body.actors.find((a) => a.id === hero.id).data;
  data.spells = [{ name: 'Fireball', effect: 'Burns: [pdmg 2d6 | fire]', cost: 0 }];
  hero = (await gm('PATCH', `/actors/${hero.id}`, { name: 'Gwen', data })).body;
});
after(() => srv.stop());

test('2.1 a spell roll carries the spell\'s effect as it was when cast; only for a spell of that sheet', async () => {
  const spellId = hero.data.spells[0].id;
  const r = await pip('POST', '/chat', { text: '/int |Fireball', actorId: hero.id, spellId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.body.spell, { name: 'Fireball', effect: 'Burns: [pdmg 2d6 | fire]' });
  assert.equal(r.body.byGm, false);
  const plain = await pip('POST', '/chat', { text: '/int', actorId: hero.id, spellId: 'nope' });
  assert.equal(plain.body.body.spell, undefined);
  const noActor = await pip('POST', '/chat', { text: '/pdmg 1d4', spellId });
  assert.equal(noActor.body.body.spell, undefined);
  assert.equal((await gm('POST', '/chat', { text: 'hello' })).body.byGm, true);
});

test('2.4 "is typing": one event to start, one to stop, nothing when it does not change; sending a message stops it', async () => {
  const sse = await srv.events(`/api/t/${T.slug}/events`, quill.cookie);
  const H = { 'X-Client': 'pip-page' };
  assert.equal((await pip('POST', '/typing', { on: true }, H)).status, 200);
  const on = await sse.next((e) => e.type === 'typing');
  assert.deepEqual([on.on, on.name, on.key], [true, 'Pip', 'pip-page']);
  await pip('POST', '/typing', { on: true }, H); // again: nothing new is sent
  await pip('POST', '/chat', { text: 'hi' }, H);
  const off = await sse.next((e) => e.type === 'typing' || e.type === 'chat');
  assert.equal(off.type, 'typing'); assert.equal(off.on, false); // stopped before the message itself
  sse.close();
});
