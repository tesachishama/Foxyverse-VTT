// Pass 5 part B: every new piece of data travels in table backups and campaign packs; older files still import.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, src, gm, camp;
const get = async (path) => Buffer.from(await (await fetch(srv.base + path)).arrayBuffer());
const post = async (path, bytes) => { const r = await fetch(srv.base + path, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: bytes }); return { status: r.status, body: await r.json() }; };
const postJson = async (path, body) => Buffer.from(await (await fetch(srv.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).arrayBuffer());
const admin = (m, p, b) => srv.call(m, '/admin/api' + p, b);
before(async () => {
  srv = await startServer();
  camp = (await admin('POST', '/campaigns', { name: 'Saga' })).body;
  src = await srv.table('src', { name: 'Source' }); gm = src.gm;
  await admin('PATCH', '/tables/src', { campaignId: camp.id });
});
after(() => srv.stop());

test('3.3 library maps of the campaign: in the backup (restored in the library once) and pickable in packs', async () => {
  const lib = (await admin('POST', '/library/scenes', { name: 'Cave', campaignIds: [camp.id] })).body;
  assert.deepEqual(lib.campaignIds, [camp.id]);
  await admin('POST', '/library/scenes', { name: 'Elsewhere' });
  const zip = await get('/admin/api/tables/src/archive');
  await admin('DELETE', `/library/scenes/${lib.id}`);
  assert.equal((await post('/admin/api/tables/archive?slug=back', zip)).status, 200);
  assert.equal((await post('/admin/api/tables/archive?slug=back2', zip)).status, 200); // a second restore makes no copy
  const caves = (await admin('GET', '/library')).body.scenes.filter((s) => s.name === 'Cave');
  assert.equal(caves.length, 1); assert.deepEqual(caves[0].campaignIds, [camp.id]);
  const contents = (await admin('GET', `/campaigns/${camp.id}/contents`)).body;
  const pick = contents.scenes.find((s) => s.name === 'Cave');
  assert.ok(pick && pick.table === null); assert.ok(!contents.scenes.some((s) => s.name === 'Elsewhere'));
  const pack = await postJson('/admin/api/packs', { campaignId: camp.id, scenes: [pick.id] });
  await srv.table('dest');
  const r = await post('/admin/api/t/dest/packs/archive', pack);
  assert.equal(r.body.scenes, 1);
  assert.ok((await srv.call('GET', '/admin/api/t/dest/state')).body.scenes.some((s) => s.name === 'Cave'));
});
