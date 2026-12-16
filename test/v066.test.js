// 0.6.6 (pass 6C): creatures (models and their numbered copies), the layout kept by the server, images of the table, hidden journal and
// compendium entries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sheetKind, nextCopyNumber, copyName, modelNameFor } from '../public/creatures.js';
import { splitSheets } from '../public/sheets.js';
import { LAYOUT_KEYS, pickLayout, applyLayout, floatTarget, sectionFloatId } from '../public/layout.js';
import { startServer } from './helpers.js';

// ---------------------------------------------------------------- pure parts
test('§1 creatures: kinds, the next number, names', () => {
  assert.equal(sheetKind({ copy: true, creature: false }), 'copy');
  assert.equal(sheetKind({ creature: true, perms: { 1: 'edit' } }), 'creature'); // a model is a creature even when a player may edit it
  assert.equal(sheetKind({ perms: { 1: 'edit' } }), 'pc');
  assert.equal(sheetKind({ perms: { 1: 'view' } }), 'npc');
  assert.equal(nextCopyNumber([]), 1);
  assert.equal(nextCopyNumber([1, 3, null, 'x']), 4);
  assert.equal(copyName('Wolf', 2), 'Wolf 2');
  assert.equal(copyName('x'.repeat(90), 12).length, 80);
  assert.equal(modelNameFor('Wolf 3', 'Wolf', ['Bear']), 'Wolf');
  assert.equal(modelNameFor('Wolf 3', 'Wolf', ['wolf', 'Wolf (2)']), 'Wolf (3)');
  assert.equal(modelNameFor('Alpha 2', null, []), 'Alpha');
  const { pcs, npcs, creatures } = splitSheets([{ name: 'B', creature: true }, { name: 'A', copy: true }, { name: 'C', perms: { 1: 'edit' } }, { name: 'D' }]);
  assert.deepEqual([pcs.map((a) => a.name), npcs.map((a) => a.name), creatures.map((a) => a.name)], [['C'], ['D'], ['B']]);
});

test('§2 layout: the keys kept by the server, put back in the browser (missing ones cleared); section windows', () => {
  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
  const a = mem(); a.setItem('dockWidth', '420'); a.setItem('lang', 'fr'); a.setItem('floatTabs', '{"comp":{"open":true}}');
  assert.deepEqual(pickLayout(a), { dockWidth: '420', floatTabs: '{"comp":{"open":true}}' }); // the language is not part of it
  const b = mem(); b.setItem('chatWidth', '500'); b.setItem('lang', 'en');
  assert.equal(applyLayout(b, pickLayout(a)), true);
  assert.deepEqual([b.getItem('dockWidth'), b.getItem('chatWidth'), b.getItem('lang')], ['420', null, 'en']);
  assert.equal(applyLayout(b, null), false);
  assert.ok(LAYOUT_KEYS.includes('sheetFolds') && LAYOUT_KEYS.includes('compGroups'));
  assert.deepEqual(floatTarget(sectionFloatId('sheets', 'creatures')), { kind: 'section', tab: 'sheets', key: 'creatures' });
  assert.deepEqual(floatTarget('sheet:12'), { kind: 'sheet', actorId: 12 });
  assert.deepEqual(floatTarget('comp'), { kind: 'tab', tab: 'comp' });
});

// ---------------------------------------------------------------- server
let srv;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv?.stop(); });

test('§1 a creature token makes a numbered copy with the model\'s rights; the copy goes with its token', async () => {
  const T = await srv.table('v066crea'), g = T.gm, sc = (await g('POST', '/scenes', { name: 'S' })).body;
  const slot = await T.slot('Sam'), p = await T.join(slot.id);
  const wolf = (await g('POST', '/actors', { name: 'Wolf' })).body;
  await g('PUT', `/actors/${wolf.id}/perms`, { perms: { [slot.id]: 'view' } });
  assert.equal((await g('PATCH', `/actors/${wolf.id}`, { creature: true })).body.creature, true);
  assert.equal((await p('PATCH', `/actors/${wolf.id}`, { creature: false })).status, 403); // the GM's alone
  assert.equal((await p('POST', '/tokens', { sceneId: sc.id, actorId: wolf.id })).status, 404); // players never put tokens down (GM door only)
  const [t1, t2] = await Promise.all([1, 2].map(() => g('POST', '/tokens', { sceneId: sc.id, actorId: wolf.id, x: 10, y: 10 }).then((r) => r.body)));
  assert.notEqual(t1.actorId, wolf.id); assert.notEqual(t1.actorId, t2.actorId);
  assert.deepEqual([t1.name, t2.name].sort(), ['Wolf 1', 'Wolf 2']); // no duplicate number
  assert.equal(t1.actor.copy, true); assert.equal(t1.actor.templateId, wolf.id);
  const st = (await p('GET', '/state')).body;
  const copy = st.actors.find((a) => a.id === t1.actorId);
  assert.ok(copy && copy.perm === 'view'); // the model's rights
  // the copy is independent: changing it does not touch the model
  await g('PATCH', `/actors/${t1.actorId}`, { name: 'Wolf 1', data: { ...copy.data, hp: { ...copy.data.hp, cur: 1 } } });
  assert.notEqual((await g('GET', '/state')).body.actors.find((a) => a.id === wolf.id).data.hp.cur, 1);
  assert.equal((await g('PATCH', `/actors/${t1.actorId}`, { creature: true })).status, 400); // a copy is never a model
  // pasting a copy's token: a new copy (next number) with the state of the copied one
  const t3 = (await g('POST', '/tokens', { sceneId: sc.id, actorId: t1.actorId, x: 20, y: 20 })).body;
  assert.equal(t3.name, 'Wolf 3'); assert.equal(t3.actor.data.hp.cur, 1); assert.equal(t3.actor.templateId, wolf.id);
  // speaking as the copy, then deleting its token: the copy goes, the chat keeps its name
  await g('POST', '/chat', { text: 'Grr', actorId: t1.actorId });
  assert.equal((await g('DELETE', `/tokens/${t1.id}`)).status, 200);
  const after = (await g('GET', '/state')).body;
  assert.ok(!after.actors.some((a) => a.id === t1.actorId));
  assert.equal(after.chat.find((m) => m.body.text === 'Grr').body.name, 'Wolf 1');
  // a new copy takes the next number of those that exist
  assert.equal((await g('POST', '/tokens', { sceneId: sc.id, actorId: wolf.id })).body.name, 'Wolf 4');
  // save as a creature sheet: a new model, the original untouched
  const model = (await g('POST', `/actors/${t3.actorId}/save-creature`, {})).body;
  assert.equal(model.creature, true); assert.equal(model.name, 'Wolf (2)'); assert.equal(model.data.hp.cur, 1);
  assert.equal((await g('POST', `/actors/${wolf.id}/save-creature`, {})).status, 400);
  // deleting the scene deletes its copies
  await g('DELETE', `/scenes/${sc.id}`);
  const end = (await g('GET', '/state')).body;
  assert.deepEqual(end.actors.filter((a) => a.copy), []);
  assert.ok(end.actors.some((a) => a.id === wolf.id));
});

test('§1 copies are in backups with their tokens; packs carry the tokens of packed sheets and the copies of packed models', async () => {
  const T = await srv.table('v066back'), g = T.gm;
  const camp = (await srv.call('POST', '/admin/api/campaigns', { name: 'C66' })).body;
  await srv.call('PATCH', '/admin/api/tables/v066back', { campaignId: camp.id });
  const sc = (await g('POST', '/scenes', { name: 'Den' })).body;
  const wolf = (await g('POST', '/actors', { name: 'Wolf' })).body; await g('PATCH', `/actors/${wolf.id}`, { creature: true });
  const other = (await g('POST', '/actors', { name: 'Other' })).body;
  const tw = (await g('POST', '/tokens', { sceneId: sc.id, actorId: wolf.id })).body;
  await g('POST', '/tokens', { sceneId: sc.id, actorId: other.id }); await g('POST', '/tokens', { sceneId: sc.id, name: 'Plain' });
  // backup -> restore
  const zip = await fetch(`${srv.base}/admin/api/tables/v066back/archive`).then((r) => r.arrayBuffer());
  const made = await fetch(`${srv.base}/admin/api/tables/archive?slug=v066back2`, { method: 'POST', body: zip }).then((r) => r.json());
  const st = (await srv.call('GET', `/admin/api/t/${made.slug}/state`)).body;
  const copy = st.actors.find((a) => a.copy), model = st.actors.find((a) => a.creature);
  assert.ok(copy && model); assert.equal(copy.templateId, model.id); assert.equal(copy.name, 'Wolf 1');
  assert.ok(st.tokens.some((t) => t.actorId === copy.id));
  // pack: the model ticked, not "Other"
  const contents = (await srv.call('GET', `/admin/api/campaigns/${camp.id}/contents`)).body;
  assert.ok(!contents.actors.some((a) => a.name === 'Wolf 1')); // copies are not listed
  const pack = await fetch(`${srv.base}/admin/api/packs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ campaignId: camp.id, actors: [wolf.id], scenes: [sc.id] }) }).then((r) => r.arrayBuffer());
  const P = await srv.table('v066pack');
  const counts = await fetch(`${srv.base}/admin/api/t/v066pack/packs/archive`, { method: 'POST', body: pack }).then((r) => r.json());
  assert.equal(counts.actors, 1);
  const ps = (await P.gm('GET', '/state')).body;
  const pc = ps.actors.find((a) => a.copy);
  assert.ok(pc); assert.equal(pc.templateId, ps.actors.find((a) => a.creature).id);
  assert.deepEqual(ps.tokens.map((t) => t.name).sort(), ['Plain', tw.name].sort()); // "Other" stayed out: its sheet was not ticked
});

test('§2.4 layouts: per slot for players, per Remote-User for the GM (else shared), never someone else\'s', async () => {
  const T = await srv.table('v066lay'), g = T.gm;
  const a = await T.join((await T.slot('A')).id), b = await T.join((await T.slot('B')).id);
  assert.equal((await a('GET', '/layout')).body.layout, null);
  await a('PUT', '/layout', { layout: { dockWidth: 300 } });
  assert.deepEqual((await a('GET', '/layout')).body.layout, { dockWidth: 300 });
  assert.equal((await b('GET', '/layout')).body.layout, null);
  assert.equal((await a('PUT', '/layout', { layout: [1] })).status, 400);
  await g('PUT', '/layout', { layout: { who: 'shared' } });
  await g('PUT', '/layout', { layout: { who: 'alice' } }, { 'Remote-User': 'alice' });
  assert.deepEqual((await g('GET', '/layout')).body.layout, { who: 'shared' });
  assert.deepEqual((await g('GET', '/layout', null, { 'Remote-User': 'alice' })).body.layout, { who: 'alice' });
  assert.equal((await g('GET', '/layout', null, { 'Remote-User': 'bob' })).body.layout, null);
  assert.equal((await a('GET', '/layout', null, { 'Remote-User': 'alice' })).body.layout.dockWidth, 300); // the header means nothing on the player door
});

test('§2.8 hidden journal and compendium entries: masked by the server for players, never for the GM nor in backups', async () => {
  const T = await srv.table('v066hide'), g = T.gm, p = await T.join((await T.slot('Sam')).id);
  const sc = (await g('POST', '/scenes', { name: 'S' })).body; await g('POST', `/scenes/${sc.id}/activate`, {});
  const j = (await g('POST', '/journals', { title: 'Letter', visibility: 'all' })).body;
  await g('PATCH', `/journals/${j.id}`, { body: 'The duke did it', image: null, hide: { name: true, body: true } });
  await g('POST', '/tokens', { sceneId: sc.id, journalId: j.id, x: 5, y: 5 });
  const c = (await g('POST', '/compendium', { kind: 'item', name: 'Cursed ring', data: { type: 'other', notes: 'Cursed!' }, visible: true, hide: { name: true, body: true } })).body;
  assert.deepEqual(c.hide, { name: true, image: false, body: true });
  const ps = (await p('GET', '/state')).body;
  const pj = ps.journals.find((x) => x.id === j.id), pc = ps.compendium.find((x) => x.id === c.id);
  assert.equal(pj.title, '???'); assert.equal(pj.body, ''); assert.equal(pj.hide, undefined);
  assert.equal(pc.name, '???'); assert.equal(pc.data.name, '???'); assert.equal(pc.data.notes, undefined);
  assert.equal(ps.tokens.find((x) => x.journalId === j.id).name, '???'); // its pin too
  assert.ok(!JSON.stringify(ps).includes('duke') && !JSON.stringify(ps).includes('Cursed'));
  const gs = (await g('GET', '/state')).body;
  assert.equal(gs.journals.find((x) => x.id === j.id).title, 'Letter'); assert.equal(gs.compendium.find((x) => x.id === c.id).name, 'Cursed ring');
  // a backup keeps the real texts and the boxes
  const zip = await fetch(`${srv.base}/admin/api/tables/v066hide/archive`).then((r) => r.arrayBuffer());
  const made = await fetch(`${srv.base}/admin/api/tables/archive?slug=v066hide2`, { method: 'POST', body: zip }).then((r) => r.json());
  const rs = (await srv.call('GET', `/admin/api/t/${made.slug}/state`)).body;
  assert.deepEqual(rs.journals[0].hide, { name: true, image: false, body: true }); assert.equal(rs.journals[0].body, 'The duke did it');
  assert.equal(rs.compendium.find((x) => x.name === 'Cursed ring').hide.name, true);
  // a new item needs its type
  assert.equal((await g('POST', '/compendium', { kind: 'item', name: 'Thing' })).status, 400);
});

test('§2.5 the gallery: images of this table and its campaign only, with names to search by; GM only', async () => {
  const camp = (await srv.call('POST', '/admin/api/campaigns', { name: 'Gal' })).body;
  const A = await srv.table('v066gala'), B2 = await srv.table('v066galb'), C = await srv.table('v066galc');
  await srv.call('PATCH', '/admin/api/tables/v066gala', { campaignId: camp.id }); await srv.call('PATCH', '/admin/api/tables/v066galb', { campaignId: camp.id });
  const png = (n) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fake${n}`)]);
  const up = (slug, n, name) => fetch(`${srv.base}/admin/api/t/${slug}/upload`, { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-File-Name': encodeURIComponent(name) }, body: png(n) }).then((r) => r.json());
  const a = await up('v066gala', 1, 'dragon lair.png'), b = await up('v066galb', 2, 'tavern.png'), c = await up('v066galc', 3, 'other campaign.png');
  const hero = (await B2.gm('POST', '/actors', { name: 'Hero' })).body; await B2.gm('PATCH', `/actors/${hero.id}`, { data: { ...hero.data, portrait: b.url } });
  const list = (await A.gm('GET', '/images')).body.images;
  const by = (u) => list.find((x) => x.url === u);
  assert.deepEqual(by(a.url).names, ['dragon lair']);
  assert.deepEqual(by(b.url).names.sort(), ['Hero', 'tavern']); // its file's name and where it is used
  assert.equal(by(c.url), undefined); // another campaign's table
  assert.equal((await C.gm('GET', '/images')).body.images.length, 1);
  const p = await A.join((await A.slot('P')).id);
  assert.equal((await p('GET', '/images')).status, 404); // the GM door only
});
