// Pass 5 §1.2: the default actions formula is max(1, lvl\5) + agi\10 + bonact; existing tables follow only if they still had the old default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { evaluateStatic } from '../server/engine.js';
import { startServer } from './helpers.js';

const OLD = 'max(1, lvl\\5 + agi\\10) + bonact', NEW = 'max(1, lvl\\5) + agi\\10 + bonact';

test('the new default: the minimum of 1 is on the level part only', () => {
  const sys = JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8'));
  assert.equal(sys.derived.find((d) => d.id === 'act').formula, NEW);
  assert.equal(evaluateStatic(NEW, { lvl: 3, agi: 25, bonact: 0 }), 3); // 1 (minimum) + 2
  assert.equal(evaluateStatic(OLD, { lvl: 3, agi: 25, bonact: 0 }), 2);
  assert.equal(evaluateStatic(NEW, { lvl: 12, agi: 9, bonact: 1 }), 3);
});

test('migration: the old default becomes the new one, an edited formula stays, saved systems too, once; sheets follow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxy-act-'));
  try {
    const one = await startServer({ DATA_DIR: dir });
    for (const slug of ['plain', 'edited']) await one.call('POST', '/admin/api/tables', { slug });
    const bob = (await one.call('POST', '/admin/api/t/plain/actors', { name: 'Bob' })).body;
    bob.data.bio.level = 3; bob.data.stats.agility.base = 25;
    await one.call('PATCH', `/admin/api/t/plain/actors/${bob.id}`, { name: 'Bob', data: bob.data });
    await one.call('POST', '/admin/api/systems', { name: 'Saved', table: 'plain' });
    await one.stop();
    const db = new DatabaseSync(join(dir, 'foxy.db'));
    const setAct = (json, f) => { const s = JSON.parse(json); s.derived.find((d) => d.id === 'act').formula = f; return JSON.stringify(s); };
    for (const t of db.prepare('SELECT id, slug, system FROM game_tables').all()) db.prepare('UPDATE game_tables SET system = ? WHERE id = ?').run(setAct(t.system, t.slug === 'edited' ? 'agi\\10' : OLD), t.id);
    for (const s of db.prepare('SELECT id, data FROM systems').all()) db.prepare('UPDATE systems SET data = ? WHERE id = ?').run(setAct(s.data, OLD), s.id);
    db.prepare("DELETE FROM settings WHERE key = 'r5actions'").run();
    db.close();
    const two = await startServer({ DATA_DIR: dir });
    const act = async (slug) => (await two.call('GET', `/admin/api/t/${slug}/system`)).body.derived.find((d) => d.id === 'act').formula;
    assert.equal(await act('plain'), NEW);
    assert.equal(await act('edited'), 'agi\\10');
    assert.equal((await two.call('GET', '/admin/api/t/plain/state')).body.actors[0].computed.derived.act, 3);
    assert.match(two.logs(), /Table "plain": default actions formula updated/);
    assert.doesNotMatch(two.logs(), /Table "edited": default actions/);
    const saved = (await two.call('GET', '/admin/api/systems')).body.systems[0];
    assert.equal((saved.data ?? JSON.parse(new DatabaseSync(join(dir, 'foxy.db')).prepare('SELECT data FROM systems').get().data)).derived.find((d) => d.id === 'act').formula, NEW);
    await two.stop();
    const again = new DatabaseSync(join(dir, 'foxy.db'));
    for (const t of again.prepare('SELECT id, system FROM game_tables').all()) again.prepare('UPDATE game_tables SET system = ? WHERE id = ?').run(setAct(t.system, OLD), t.id);
    again.close();
    const three = await startServer({ DATA_DIR: dir }); // once: a GM who puts the old formula back keeps it
    assert.equal((await three.call('GET', '/admin/api/t/plain/system')).body.derived.find((d) => d.id === 'act').formula, OLD);
    await three.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
