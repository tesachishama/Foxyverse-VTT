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

test('3.6 pins follow their journal entries into a restored table and through a pack', async () => {
  const sc = (await gm('POST', '/scenes', { name: 'Pinned' })).body, j = (await gm('POST', '/journals', { title: 'Note' })).body;
  await gm('POST', '/tokens', { sceneId: sc.id, x: 10, y: 10, journalId: j.id, style: 'token', size: 2, hidden: true }); // 0.6.5: a pin is a token
  const zip = await get('/admin/api/tables/src/archive');
  const made = (await post('/admin/api/tables/archive?slug=pinsback', zip)).body;
  const st = (await srv.call('GET', `/admin/api/t/${made.slug}/state`)).body;
  const pinScene = st.scenes.find((s) => s.name === 'Pinned'), note = st.journals.find((x) => x.title === 'Note');
  const pin = st.tokens.find((t) => t.sceneId === pinScene.id && t.journalId != null);
  assert.equal(pin.journalId, note.id); assert.notEqual(note.id, j.id); assert.equal(pin.size, 2); assert.equal(pin.style, 'token'); assert.equal(pin.hidden, true);
  assert.equal(st.tokens.filter((t) => t.sceneId === pinScene.id).length, 1); // once, not also as a plain token
  const contents = (await admin('GET', `/campaigns/${camp.id}/contents`)).body;
  const pack = await postJson('/admin/api/packs', { campaignId: camp.id, scenes: contents.scenes.filter((s) => s.name === 'Pinned' && s.table === 'src').map((s) => s.id), journals: contents.journals.filter((x) => x.name === 'Note').map((x) => x.id) });
  await srv.table('pinsdest');
  await post('/admin/api/t/pinsdest/packs/archive', pack);
  const st2 = (await srv.call('GET', '/admin/api/t/pinsdest/state')).body;
  const sc2 = st2.scenes.find((s) => s.name === 'Pinned');
  assert.equal(st2.tokens.find((t) => t.sceneId === sc2.id).journalId, st2.journals.find((x) => x.title === 'Note').id);
});

test('3.7-3.8 token sizes (sheet, journal entry) and the HP bar setting travel in backups', async () => {
  const sc = (await gm('POST', '/scenes', { name: 'Bars' })).body, a = (await gm('POST', '/actors', { name: 'Troll' })).body;
  await gm('PATCH', `/actors/${a.id}`, { data: { ...a.data, tokenSize: 3 } });
  await gm('POST', '/tokens', { sceneId: sc.id, actorId: a.id, x: 5, y: 5, hpbar: 'all' });
  await gm('POST', '/journals', { title: 'Wide', tokenSize: 4 });
  const made = (await post('/admin/api/tables/archive?slug=barsback', await get('/admin/api/tables/src/archive'))).body;
  const st = (await srv.call('GET', `/admin/api/t/${made.slug}/state`)).body;
  const troll = st.actors.find((x) => x.name === 'Troll');
  assert.equal(troll.data.tokenSize, 3);
  const tk = st.tokens.find((x) => x.actorId === troll.id);
  assert.equal(tk.hpbar, 'all'); assert.equal(tk.size, 3);
  assert.equal(st.journals.find((x) => x.title === 'Wide').tokenSize, 4);
});

test('format 2: a version 1 backup (made before 0.6.1) still imports; its roll statistics come from its chat, its bio from the old fields', async () => {
  const { Writable } = await import('node:stream');
  const { zipWriter } = await import('../server/zip.js');
  const parts = [], out = new Writable({ write(c, _, cb) { parts.push(c); cb(); } }), z = zipWriter(out);
  const sys = (await gm('GET', '/system')).body; delete sys.bio; delete sys.labels; // rules as 0.6.0 saved them
  const data = { table: { name: 'Old', slug: 'old' }, system: sys, slots: [{ id: 4, name: 'Pip' }],
    scenes: [{ id: 1, name: 'Old map', grid: 70 }], tokens: [{ id: 1, sceneId: 1, name: 'T', x: 1, y: 1 }],
    actors: [{ id: 3, name: 'Old hero', data: { bio: { race: 'Elf', class: 'Mage', element: 'Fire', level: 3 } }, perms: { 4: 'edit' } }],
    chat: [{ userId: 4, userName: 'Pip', actorId: 3, body: { t: 'roll', type: 'strength', kind: 'stat', formula: '1d20', results: [{ total: 4, outcome: 'success', dice: [{ count: 1, faces: 20, results: [4] }] }] }, ts: 1000 }],
    journals: [{ id: 2, title: 'Old note' }] };
  await z.add('manifest.json', Buffer.from(JSON.stringify({ format: 'foxyverse-vtt', formatVersion: 1, kind: 'table', name: 'Old' })));
  await z.add('data.json', Buffer.from(JSON.stringify(data))); await z.finish();
  const r = await post('/admin/api/tables/archive', Buffer.concat(parts));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const st = (await srv.call('GET', `/admin/api/t/${r.body.slug}/state`)).body;
  assert.equal(st.scenes[0].grid, 70); assert.ok(!st.tokens.some((t) => t.journalId != null)); assert.equal(st.tokens[0].hpbar, 'gm');
  assert.deepEqual(st.actors[0].data.bio, { race: 'Elf', class: 'Mage', element: 'Fire', level: 3 }); assert.equal(st.actors[0].data.tokenSize, 1);
  assert.deepEqual(st.system.bio.map((f) => f.id), ['race', 'class', 'element', 'level']);
  assert.equal(st.journals[0].tokenSize, 1);
  const stats = (await srv.call('GET', `/admin/api/t/${r.body.slug}/rolls/stats`)).body;
  assert.equal(stats.stats.count, 1); assert.equal(stats.stats.checks.success, 100);
  const man = await get(`/admin/api/tables/${r.body.slug}/archive`); // and what this server writes now is format 2
  const { openZip } = await import('../server/zip.js'), { writeFileSync, rmSync } = await import('node:fs'), { join } = await import('node:path'), { tmpdir } = await import('node:os');
  const f = join(tmpdir(), `p5b-${Date.now()}.zip`); writeFileSync(f, man);
  const zip = await openZip(f);
  assert.equal(JSON.parse((await zip.buffer('manifest.json')).toString()).formatVersion, 2);
  await zip.close(); rmSync(f, { force: true });
});
