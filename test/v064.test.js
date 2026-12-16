// 0.6.4 (pass 6A): the actions formula and the end of bonact, the token speed as a table setting, and the bugs fixed with a test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { evaluateStatic } from '../server/engine.js';
import { validateSystem, defaultActorData, sanitizeActorData, actorContext, executeRoll, withoutBonact, withCurrentActions, legacyMoveSpeed, ACT_FORMULA, LEGACY_ACT_FORMULAS } from '../server/rules.js';
import { parseCommand } from '../server/engine.js';
import { animRate, CATCH_UP, cleanMoveSpeed, MOVE_SPEED } from '../public/walls.js';
import { startServer } from './helpers.js';

const OLD = 'max(1, lvl\\5 + agi\\10) + bonact', NEW = 'max(1, lvl\\5) + agi\\10 + bonact';
const sys = validateSystem(JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8')));
const sheet = (lvl, agi, manual) => {
  const d = defaultActorData(sys); d.bio.level = lvl; d.stats.agility.base = agi;
  if (manual) d.manual = { on: true, ...manual };
  return sanitizeActorData(d, sys);
};
const act = (d) => actorContext(sys, d).derived.act;

// ---------------------------------------------------------------- §1 actions
test('§1.1 the default actions formula: the minimum of 1 is on the whole total', () => {
  assert.equal(ACT_FORMULA, 'max(1, lvl\\5 + agi\\10)');
  assert.equal(sys.derived.find((d) => d.id === 'act').formula, ACT_FORMULA);
  assert.equal(evaluateStatic(ACT_FORMULA, { lvl: 3, agi: 25 }), 2);  // 0 + 2
  assert.equal(evaluateStatic(ACT_FORMULA, { lvl: 1, agi: 5 }), 1);   // 0: the minimum
  assert.equal(evaluateStatic(ACT_FORMULA, { lvl: 12, agi: 31 }), 5); // 2 + 3
  assert.equal(act(sheet(3, 25)), 2);
});

test('§1.3 never fewer than 1 action, even after a negative manual adjustment or a typed 0', () => {
  assert.equal(act(sheet(12, 31, { act: '-2' })), 3);
  assert.equal(act(sheet(12, 31, { act: '-10' })), 1);
  assert.equal(act(sheet(3, 25, { act: '-1' })), 1);
  assert.equal(act(sheet(3, 25, { act: 0 })), 1);
  assert.equal(act(sheet(3, 25, { act: '+2' })), 4);
  assert.equal(act(sheet(3, 25, { act: 7 })), 7);
});

test('§1.4 bonact is gone from the sheets, the built-in names and the defaults', () => {
  assert.equal('bonact' in defaultActorData(sys), false);
  assert.equal('bonact' in sanitizeActorData({ bonact: 3 }, sys), false);
  assert.doesNotMatch(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8'), /bonact/);
  assert.equal('bonact' in actorContext(sys, sheet(3, 25)).vars, false);
});

test('§1.4 a formula still using bonact fails with a clear message, not a silent 0', () => {
  assert.throws(() => evaluateStatic('agi\\10 + bonact', { agi: 20 }), /"bonact" no longer exists/);
  assert.throws(() => evaluateStatic('agi\\10 + actbon', { agi: 20 }), /no longer exists/);
  assert.equal(evaluateStatic('bonact + 1', { bonact: 2 }), 3); // a stat a system names so still works
  const custom = JSON.parse(JSON.stringify(sys)); custom.derived.find((d) => d.id === 'act').formula = 'agi\\10 + bonact + 1';
  assert.throws(() => validateSystem(custom), /derived act: "bonact" no longer exists/); // saving
  const loaded = validateSystem(custom, { lenient: true }); // rules already stored: they load, the sheets show the error
  const c = actorContext(loaded, sheet(3, 25));
  assert.match(c.errors.act, /"bonact" no longer exists/);
  assert.equal(c.derived.act, 1);
  assert.throws(() => executeRoll(sys, parseCommand('/roll 1d6 + bonact'), sheet(3, 25)), /"bonact" no longer exists/);
});

test('§1.2 the earlier default formulas become the current one; an edited formula is kept', () => {
  assert.deepEqual(LEGACY_ACT_FORMULAS, [OLD, NEW]);
  const withAct = (f) => ({ ...sys, derived: sys.derived.map((d) => (d.id === 'act' ? { ...d, formula: f } : d)) });
  assert.equal(withCurrentActions(withAct(OLD)).derived.find((d) => d.id === 'act').formula, ACT_FORMULA);
  assert.equal(withCurrentActions(withAct(NEW)).derived.find((d) => d.id === 'act').formula, ACT_FORMULA);
  assert.equal(withCurrentActions(withAct('agi\\10')), null);
  assert.equal(withCurrentActions(withAct(NEW + ' + 1')), null);
  assert.equal(validateSystem(withAct(NEW)).derived.find((d) => d.id === 'act').formula, ACT_FORMULA); // an older exported system imports
});

test('§1.4 a sheet\'s bonact becomes a manual "+bonact" on its actions, added to the adjustment there', () => {
  assert.equal(withoutBonact({ hp: {} }), null); // no field: nothing to do
  assert.deepEqual(withoutBonact({ bonact: 0, x: 1 }), { x: 1 });
  const fresh = withoutBonact({ bonact: 2 });
  assert.equal(fresh.manual.on, true); assert.equal(fresh.manual.act, '+2'); assert.equal(fresh.manual.maxhp, null); assert.equal('bonact' in fresh, false);
  assert.equal(withoutBonact({ bonact: -1 }).manual.act, '-1');
  assert.equal(withoutBonact({ bonact: 2, manual: { on: true, act: '+1', maxhp: 50 } }).manual.act, '+3');
  assert.equal(withoutBonact({ bonact: 2, manual: { on: true, act: '+1', maxhp: 50 } }).manual.maxhp, 50);
  assert.equal(withoutBonact({ bonact: 2, manual: { on: true, act: '-3' } }).manual.act, '-1');
  assert.equal(withoutBonact({ bonact: 2, manual: { on: true, act: '+lvl' } }).manual.act, '+lvl+2');
  assert.equal(withoutBonact({ bonact: 2, manual: { on: true, act: 4 } }).manual.act, 4); // a typed value replaced the formula: the bonus never counted
  const off = withoutBonact({ bonact: 1, manual: { on: false, act: '+5', maxhp: 80 } }); // manual mode off: its old values were not in use
  assert.deepEqual([off.manual.on, off.manual.act, off.manual.maxhp], [true, '+1', null]);
  // the same number of actions as before, under the new formula
  const before = evaluateStatic(NEW, { lvl: 12, agi: 31, bonact: 1 });
  const d = sanitizeActorData({ ...withoutBonact({ ...sheet(12, 31), bonact: 1 }) }, sys);
  assert.equal(act(d), before);
});

/** A server whose database is changed while it is stopped, then started again with the 0.6.4 migration to run once more. */
async function migrated(prepare, check) {
  const dir = mkdtempSync(join(tmpdir(), 'foxy-064-'));
  try {
    const one = await startServer({ DATA_DIR: dir });
    const ctx = await prepare(one);
    await one.stop();
    const db = new DatabaseSync(join(dir, 'foxy.db'));
    ctx.db = db; await ctx.edit?.(db);
    db.prepare("DELETE FROM settings WHERE key = 'r7actions'").run();
    db.close();
    const two = await startServer({ DATA_DIR: dir });
    try { await check(two, ctx, dir); } finally { await two.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const setRules = (db, slug, fn) => { const t = db.prepare('SELECT id, system FROM game_tables WHERE slug = ?').get(slug); const s = JSON.parse(t.system); fn(s); db.prepare('UPDATE game_tables SET system = ? WHERE id = ?').run(JSON.stringify(s), t.id); };
const setAct = (f) => (s) => { s.derived.find((d) => d.id === 'act').formula = f; };
const setData = (db, id, fn) => { const r = db.prepare('SELECT data FROM actors WHERE id = ?').get(id); const d = JSON.parse(r.data); fn(d); db.prepare('UPDATE actors SET data = ? WHERE id = ?').run(JSON.stringify(d), id); };

test('§1.2 migration: default OLD, default NEW, edited, and an edited formula with bonact; sheets\' bonact become manual adjustments; once', async () => {
  await migrated(async (s) => {
    for (const slug of ['old', 'new', 'edited', 'withbon']) await s.call('POST', '/admin/api/tables', { slug });
    const mk = async (slug, name) => (await s.call('POST', `/admin/api/t/${slug}/actors`, { name })).body.id;
    const ids = { plain: await mk('new', 'Plain'), bon: await mk('new', 'Bon'), both: await mk('new', 'Both'), typed: await mk('new', 'Typed'), edited: await mk('withbon', 'E') };
    await s.call('POST', '/admin/api/systems', { name: 'Saved', table: 'new' });
    return { ids, edit: (db) => {
      setRules(db, 'old', setAct(OLD)); setRules(db, 'new', setAct(NEW)); setRules(db, 'edited', setAct('agi\\10 + 2')); setRules(db, 'withbon', setAct('agi\\10 + bonact'));
      for (const sv of db.prepare('SELECT id, data FROM systems').all()) { const x = JSON.parse(sv.data); setAct(OLD)(x); db.prepare('UPDATE systems SET data = ? WHERE id = ?').run(JSON.stringify(x), sv.id); }
      const lvl = (d) => { d.bio.level = 12; d.stats.agility.base = 31; };
      setData(db, ids.plain, (d) => { lvl(d); d.bonact = 0; });
      setData(db, ids.bon, (d) => { lvl(d); d.bonact = 2; });
      setData(db, ids.both, (d) => { lvl(d); d.bonact = 1; d.manual = { on: true, act: '+1', maxhp: null, maxmp: null, maxfav: null, pdef: null, mdef: null }; });
      setData(db, ids.typed, (d) => { lvl(d); d.bonact = 3; d.manual = { on: true, act: 6, maxhp: null, maxmp: null, maxfav: null, pdef: null, mdef: null }; });
      setData(db, ids.edited, (d) => { d.bonact = 1; });
    } };
  }, async (two, { ids }) => {
    const formula = async (slug) => (await two.call('GET', `/admin/api/t/${slug}/system`)).body.derived.find((d) => d.id === 'act').formula;
    assert.equal(await formula('old'), ACT_FORMULA);
    assert.equal(await formula('new'), ACT_FORMULA);
    assert.equal(await formula('edited'), 'agi\\10 + 2');
    assert.equal(await formula('withbon'), 'agi\\10 + bonact');
    assert.match(two.logs(), /Table "withbon": a formula of its rules still uses "bonact"/);
    const actors = Object.fromEntries((await two.call('GET', '/admin/api/t/new/state')).body.actors.map((a) => [a.id, a]));
    for (const a of Object.values(actors)) assert.equal('bonact' in a.data, false);
    assert.equal(actors[ids.plain].data.manual.on, false);
    assert.equal(actors[ids.plain].computed.derived.act, 5);  // 12\5 + 31\10
    assert.equal(actors[ids.bon].data.manual.act, '+2');
    assert.equal(actors[ids.bon].computed.derived.act, 7);    // as before: 2 + 3 + 2
    assert.equal(actors[ids.both].data.manual.act, '+2');     // "+1" and bonact 1
    assert.equal(actors[ids.typed].data.manual.act, 6);       // a typed value stays
    const e = (await two.call('GET', '/admin/api/t/withbon/state')).body.actors[0];
    assert.match(e.computed.errors.act, /"bonact" no longer exists/);
    assert.equal(e.data.manual.act, '+1');
    const bad = await two.call('PUT', '/admin/api/t/withbon/system', (await two.call('GET', '/admin/api/t/withbon/system')).body);
    assert.equal(bad.status, 400); assert.match(bad.body.error, /"bonact" no longer exists/);
  });
});

// ---------------------------------------------------------------- §3 token speed
test('§3 token speed: a table setting, 2.5 by default; older rules give their speed when it was changed', () => {
  assert.equal(MOVE_SPEED, 2.5);
  assert.equal(legacyMoveSpeed({}), 2.5);
  assert.equal(legacyMoveSpeed({ moveSpeed: 6 }), 2.5);   // the old default
  assert.equal(legacyMoveSpeed({ moveSpeed: '6' }), 2.5);
  assert.equal(legacyMoveSpeed({ moveSpeed: 3.5 }), 3.5); // changed: kept
  assert.equal(legacyMoveSpeed({ moveSpeed: 500 }), 60);
  assert.equal(legacyMoveSpeed({ moveSpeed: 'fast' }), 2.5);
  assert.equal(cleanMoveSpeed(0), 0.5); assert.equal(cleanMoveSpeed(''), 2.5); assert.equal(cleanMoveSpeed(4.44), 4.4);
});

test('§3 migration: a changed speed is kept, the old default becomes 2.5, the rules lose moveSpeed; the GM sets it in the table', async () => {
  await migrated(async (s) => {
    for (const slug of ['fast', 'plain', 'none']) await s.call('POST', '/admin/api/tables', { slug });
    return { edit: (db) => {
      setRules(db, 'fast', (x) => { x.moveSpeed = 4; }); setRules(db, 'plain', (x) => { x.moveSpeed = 6; }); setRules(db, 'none', (x) => { delete x.moveSpeed; });
    } };
  }, async (two) => {
    const speed = async (slug) => (await two.call('GET', `/admin/api/t/${slug}/state`)).body.table.moveSpeed;
    assert.equal(await speed('fast'), 4);
    assert.equal(await speed('plain'), 2.5);
    assert.equal(await speed('none'), 2.5);
    assert.equal('moveSpeed' in (await two.call('GET', '/admin/api/t/fast/system')).body, false);
    assert.equal((await two.call('PATCH', '/admin/api/tables/plain', { moveSpeed: 3 })).body.moveSpeed, 3);
    assert.equal(await speed('plain'), 3);
    const fresh = await two.call('POST', '/admin/api/tables', { slug: 'fresh' });
    assert.equal(fresh.body.moveSpeed, 2.5);
  });
});

test('§3 backups: the table speed goes with the table; older backups (speed in the rules, bonact on sheets) still import', async () => {
  const s = await startServer();
  try {
    const T = await s.table('src');
    await s.call('PATCH', '/admin/api/tables/src', { moveSpeed: 4.5 });
    const zip = await fetch(`${s.base}/admin/api/tables/src/archive`);
    const buf = Buffer.from(await zip.arrayBuffer());
    const r = await fetch(`${s.base}/admin/api/tables/archive`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: buf });
    const made = await r.json();
    assert.equal(r.status, 200, JSON.stringify(made));
    assert.equal((await s.call('GET', `/admin/api/t/${made.slug}/state`)).body.table.moveSpeed, 4.5);
    // a backup made by 0.6.3: the speed in the rules, the default actions formula with bonact, and a sheet with a bonact
    const old = async (moveSpeed, act) => {
      const { Writable } = await import('node:stream'), { zipWriter } = await import('../server/zip.js');
      const parts = [], out = new Writable({ write(c, _, cb) { parts.push(c); cb(); } }), z = zipWriter(out);
      const rules = (await T.gm('GET', '/system')).body; rules.moveSpeed = moveSpeed; rules.derived.find((d) => d.id === 'act').formula = act;
      const data = { table: { name: 'Old', slug: 'old' }, system: rules, slots: [], scenes: [], tokens: [],
        actors: [{ id: 3, name: 'Hero', data: { bio: { level: 12 }, stats: { agility: { base: 31 } }, bonact: 1 } }] };
      await z.add('manifest.json', Buffer.from(JSON.stringify({ format: 'foxyverse-vtt', formatVersion: 2, kind: 'table', name: 'Old' })));
      await z.add('data.json', Buffer.from(JSON.stringify(data))); await z.finish();
      const res = await fetch(`${s.base}/admin/api/tables/archive`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: Buffer.concat(parts) });
      const body = await res.json(); assert.equal(res.status, 200, JSON.stringify(body));
      return (await s.call('GET', `/admin/api/t/${body.slug}/state`)).body;
    };
    const a = await old(6, NEW);
    assert.equal(a.table.moveSpeed, 2.5);
    assert.equal(a.system.derived.find((d) => d.id === 'act').formula, ACT_FORMULA);
    assert.equal('bonact' in a.actors[0].data, false);
    assert.equal(a.actors[0].data.manual.act, '+1');
    assert.equal(a.actors[0].computed.derived.act, 6); // 2 + 3 + 1, as before
    const b = await old(3.5, 'agi\\10 + bonact'); // an edited formula with bonact: the file imports, the sheet shows the error
    assert.equal(b.table.moveSpeed, 3.5);
    assert.match(b.actors[0].computed.errors.act, /"bonact" no longer exists/);
  } finally { await s.stop(); }
});

// ---------------------------------------------------------------- §2.1 animation speed
test('§2.1 the animation runs at a constant speed; it only hurries while other moves wait behind it', () => {
  assert.equal(animRate(1), 1);
  assert.equal(animRate(2), CATCH_UP);
  assert.equal(animRate(5), CATCH_UP);
  assert.ok(CATCH_UP > 1);
});

// ---------------------------------------------------------------- §2.2 dead tokens follow the sheet's HP
test('§2.2 a token put down while its sheet is at 0 HP comes back to life when healed, for players too (even on a reused token id)', async () => {
  const s = await startServer();
  try {
    const T = await s.table('rp');
    const sc = (await T.gm('POST', '/scenes', { name: 'A' })).body;
    await T.gm('POST', `/scenes/${sc.id}/activate`);
    const a = (await T.gm('POST', '/actors', { name: 'Bob' })).body;
    const t1 = (await T.gm('POST', '/tokens', { sceneId: sc.id, actorId: a.id, x: 50, y: 50 })).body;
    a.data.hp.cur = 3; await T.gm('PATCH', `/actors/${a.id}`, { data: a.data });
    await T.gm('DELETE', `/tokens/${t1.id}`);
    a.data.hp.cur = 0; await T.gm('PATCH', `/actors/${a.id}`, { data: a.data });
    const p = await T.join((await T.slot('P')).id);
    const tok = (await T.gm('POST', '/tokens', { sceneId: sc.id, actorId: a.id, x: 50, y: 50 })).body;
    assert.equal(tok.dead, true);
    const ev = await s.events('/api/t/rp/events', p.cookie);
    a.data.hp.cur = 5; await T.gm('PATCH', `/actors/${a.id}`, { data: a.data });
    const e = await Promise.race([ev.next((x) => x.type === 'token' && x.data.id === tok.id), new Promise((r) => setTimeout(() => r(null), 3000))]);
    ev.close();
    assert.ok(e, 'the players get the token again');
    assert.equal(e.data.dead, false);
  } finally { await s.stop(); }
});

// ---------------------------------------------------------------- §2.5 player characters in the players' compendium
test('§2.5 players get the player characters they may see in their compendium, masked by the server; the GM\'s list stays the NPCs', async () => {
  const s = await startServer();
  try {
    const T = await s.table('pcs');
    const a = await T.slot('Ann'), b = await T.slot('Ben');
    const mk = async (name, perms, data) => { const r = (await T.gm('POST', '/actors', { name })).body; await T.gm('PUT', `/actors/${r.id}/perms`, { perms }); if (data) await T.gm('PATCH', `/actors/${r.id}`, { data: { ...r.data, ...data } }); return r.id; };
    const ann = await mk('Annie', { [a.id]: 'edit' });
    const ben = await mk('Benny', { [b.id]: 'edit', [a.id]: 'view' }, { hideName: true });
    const hidden = await mk('Secret', { [b.id]: 'edit' });
    const npc = (await T.gm('POST', '/actors', { name: 'Gob' })).body.id; await T.gm('PATCH', `/actors/${npc}`, { shown: true });
    const pa = await T.join(a.id);
    const list = (await pa('GET', '/compendium')).body.npcs;
    const byId = Object.fromEntries(list.map((n) => [n.id, n]));
    assert.equal(byId[ann].pc, true); assert.equal(byId[ann].name, 'Annie');
    assert.equal(byId[ben].pc, true); assert.equal(byId[ben].name, '???'); // she can view it, but the GM hid its name
    assert.equal(byId[hidden], undefined); // no right on it
    assert.equal(byId[npc].pc, undefined); assert.equal(byId[npc].name, 'Gob');
    assert.deepEqual((await pa('GET', '/state')).body.npcs.map((n) => n.id).sort(), list.map((n) => n.id).sort());
    await T.gm('PATCH', `/actors/${hidden}`, { shown: true }); // listed by the GM: name and picture
    assert.ok((await pa('GET', '/compendium')).body.npcs.some((n) => n.id === hidden && n.pc));
    assert.deepEqual((await T.gm('GET', '/compendium')).body.npcs.map((n) => n.id), [npc]);
  } finally { await s.stop(); }
});

// ---------------------------------------------------------------- §2.6 one owner per sheet: its colour on the tokens and in the chat
test('§2.6 a sheet\'s owner (one slot, with Edit) gives its colour to the tokens and the chat; no owner: the GM\'s colour', async () => {
  const s = await startServer();
  try {
    const T = await s.table('own');
    const sc = (await T.gm('POST', '/scenes', { name: 'A' })).body; await T.gm('POST', `/scenes/${sc.id}/activate`);
    const a = await T.slot('Ann'), b = await T.slot('Ben');
    await T.gm('PATCH', `/slots/${a.id}`, { color: '#112233' }); await T.gm('PATCH', `/slots/${b.id}`, { color: '#445566' });
    const hero = (await T.gm('POST', '/actors', { name: 'Hero' })).body;
    const tok = (await T.gm('POST', '/tokens', { sceneId: sc.id, actorId: hero.id, x: 10, y: 10 })).body;
    assert.equal(tok.ring, '#ff9a4d'); // the GM's sheet
    let r = (await T.gm('PUT', `/actors/${hero.id}/perms`, { perms: {}, owner: a.id })).body;
    assert.equal(r.owner, a.id); assert.equal(r.perms[a.id], 'edit'); assert.equal(r.ring, '#112233');
    r = (await T.gm('PUT', `/actors/${hero.id}/perms`, { perms: { [a.id]: 'edit' }, owner: b.id })).body; // only one owner
    assert.equal(r.owner, b.id); assert.equal(r.perms[a.id], 'edit'); assert.equal(r.perms[b.id], 'edit');
    const st = (await T.gm('GET', '/state')).body;
    assert.equal(st.tokens.find((x) => x.id === tok.id).ring, '#445566');
    const pb = await T.join(b.id);
    await pb('POST', '/chat', { text: 'hi', actorId: hero.id });
    const msg = (await pb('GET', '/state')).body.chat.find((m) => m.body.t === 'text');
    assert.equal(msg.body.ring, '#445566');
    r = (await T.gm('PUT', `/actors/${hero.id}/perms`, { perms: { [a.id]: 'edit', [b.id]: 'view' } })).body; // the owner loses Edit: no owner
    assert.equal(r.owner, null); assert.equal(r.ring, '#ff9a4d');
    // a backup keeps the owner; older files (no owner) take the slot with Edit
    r = (await T.gm('PUT', `/actors/${hero.id}/perms`, { perms: { [a.id]: 'edit' }, owner: a.id })).body;
    const buf = Buffer.from(await (await fetch(`${s.base}/admin/api/tables/own/archive`)).arrayBuffer());
    const made = await (await fetch(`${s.base}/admin/api/tables/archive`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: buf })).json();
    const copy = (await s.call('GET', `/admin/api/t/${made.slug}/state`)).body;
    assert.equal(copy.actors[0].ring, '#112233');
  } finally { await s.stop(); }
});

test('§2.6 migration: the slot with the Edit right becomes the owner, once', async () => {
  await migrated(async (s) => {
    const T = await s.table('mig');
    const a = await T.slot('Ann');
    const id = (await T.gm('POST', '/actors', { name: 'Hero' })).body.id;
    await T.gm('PUT', `/actors/${id}/perms`, { perms: { [a.id]: 'edit' } });
    return { edit: (db) => { db.prepare('UPDATE actors SET owner_slot = NULL').run(); db.prepare("DELETE FROM settings WHERE key = 'r7owner'").run(); }, a };
  }, async (two, { a }) => {
    const st = (await two.call('GET', '/admin/api/t/mig/state')).body;
    assert.equal(st.actors[0].owner, a.id);
  });
});

// ---------------------------------------------------------------- §2.7 the GM spends the selected token's favor
test('§2.7 on a player\'s roll the GM\'s favor comes from the selected token; without one, a clear error and nothing spent', async () => {
  const s = await startServer();
  try {
    const T = await s.table('fav');
    const sc = (await T.gm('POST', '/scenes', { name: 'A' })).body; await T.gm('POST', `/scenes/${sc.id}/activate`);
    const a = await T.slot('Ann');
    const hero = (await T.gm('POST', '/actors', { name: 'Hero' })).body; await T.gm('PUT', `/actors/${hero.id}/perms`, { perms: { [a.id]: 'edit' } });
    const npc = (await T.gm('POST', '/actors', { name: 'Boss' })).body;
    const tok = (await T.gm('POST', '/tokens', { sceneId: sc.id, actorId: npc.id, x: 1, y: 1, hidden: true })).body;
    const pa = await T.join(a.id);
    const roll = (await pa('POST', '/chat', { text: '/con', actorId: hero.id })).body;
    const fav = async (id) => (await T.gm('GET', '/state')).body.actors.find((x) => x.id === id).data.fav.cur;
    const none = await T.gm('POST', `/chat/${roll.id}/reroll`);
    assert.equal(none.status, 400); assert.match(none.body.error, /Select/);
    assert.equal(await fav(hero.id), 1); assert.equal(await fav(npc.id), 1);
    assert.equal((await T.gm('POST', `/chat/${roll.id}/reroll`, { payerTokenId: tok.id })).status, 200); // a hidden token is fine for the GM
    assert.equal(await fav(npc.id), 0); assert.equal(await fav(hero.id), 1);
    const own = (await T.gm('POST', '/chat', { text: '/con', actorId: npc.id })).body; // the GM's own roll: its character pays (none left)
    assert.match((await T.gm('POST', `/chat/${own.id}/reroll`)).body.error, /No favor left/);
  } finally { await s.stop(); }
});

// ---------------------------------------------------------------- §2.9 stacked tokens
test('§2.9 a click takes the first token from the top this page controls, even under one it does not', async () => {
  const { pickTokenAt } = await import('../public/select.js');
  const toks = [{ id: 1, mine: true }, { id: 2, mine: false }, { id: 3, mine: true }, { id: 4, mine: false }]; // bottom first
  const all = () => true, mine = (t) => t.mine;
  assert.equal(pickTokenAt(toks, all, mine).id, 3);
  assert.equal(pickTokenAt(toks, (t) => t.id <= 2, mine).id, 1);
  assert.equal(pickTokenAt(toks, (t) => t.id === 2 || t.id === 4, mine).id, 4); // nothing controlled there: the top one
  assert.equal(pickTokenAt(toks, () => false, mine), null);
  assert.equal(pickTokenAt(toks, all, all).id, 4); // the GM: the top one
});

// ---------------------------------------------------------------- §2.10 a GM message with a mention in the middle
test('§2.10 the GM speaking as themselves: the text before the first @alias is the GM\'s narration (as @mj)', async () => {
  const s = await startServer();
  try {
    const T = await s.table('narr');
    const gwen = (await T.gm('POST', '/actors', { name: 'Gwen' })).body;
    const m = (await T.gm('POST', '/chat', { text: 'The door opens. @Gwen Who is there?' })).body;
    assert.equal(m.body.t, 'narration');
    assert.deepEqual(m.body.parts.map((p) => [!!p.narration, p.actorId ?? null, p.text]), [[true, null, 'The door opens.'], [false, gwen.id, 'Who is there?']]);
    const as = (await T.gm('POST', '/chat', { text: 'Hello @Gwen Hi', actorId: gwen.id })).body; // speaking as a sheet: that sheet says it
    assert.deepEqual(as.body.parts.map((p) => [!!p.narration, p.actorId]), [[false, gwen.id], [false, gwen.id]]);
  } finally { await s.stop(); }
});

// ---------------------------------------------------------------- §2.12 "Show to players" moves the GM pages too
test('§2.12 "Show to players" tells every page, the GM pages included, which scene to go to', async () => {
  const s = await startServer();
  try {
    const T = await s.table('show');
    await T.gm('POST', '/scenes', { name: 'A' }); const b = (await T.gm('POST', '/scenes', { name: 'B' })).body;
    const ev = await s.events('/admin/api/t/show/events');
    await T.gm('POST', `/scenes/${b.id}/activate`);
    const e = await Promise.race([ev.next((x) => x.type === 'refresh'), new Promise((r) => setTimeout(() => r(null), 3000))]);
    ev.close();
    assert.equal(e?.scene, b.id);
  } finally { await s.stop(); }
});
