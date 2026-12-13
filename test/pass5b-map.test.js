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
