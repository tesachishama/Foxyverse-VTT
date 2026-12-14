// Pass 5 part B, section 4: chat history, roll cards (server side).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, T, gm, pip, slot;
before(async () => {
  srv = await startServer(); T = await srv.table('p5bchat'); gm = T.gm;
  slot = await T.slot('Pip'); pip = await T.join(slot.id);
});
after(() => srv.stop());

test('4.1 the chat history: the last 100 messages first, then older ones by pages down to the first; whispers stay hidden', async () => {
  for (let i = 1; i <= 130; i++) await gm('POST', '/chat', { text: (i % 10 === 0 ? '/gm ' : '') + `m${i}` });
  const st = (await pip('GET', '/state')).body;
  assert.equal(st.chat.length, 100); assert.equal(st.chatMore, true);
  assert.ok(!st.chat.some((m) => m.whisper));
  const seen = [...st.chat];
  let before = seen[0].id, pages = 0;
  for (;;) {
    const r = (await pip('GET', `/chat?before=${before}`)).body; pages++;
    seen.unshift(...r.messages);
    if (!r.more) break;
    before = r.messages[0].id;
  }
  assert.equal(seen.length, 117); // 130 minus the 13 whispers
  assert.equal(seen[0].body.text, 'm1');
  assert.ok(seen.every((m, i) => !i || m.id > seen[i - 1].id));
  const gmAll = (await gm('GET', '/state')).body;
  assert.equal(gmAll.chat.length, 100); assert.ok(gmAll.chat.some((m) => m.whisper));
});

test('4.1 the GM downloads the whole history as JSON with the real names; players cannot', async () => {
  const npc = (await gm('POST', '/actors', { name: 'Masked One' })).body;
  await gm('PATCH', `/actors/${npc.id}`, { data: { ...npc.data, hideName: true } });
  await gm('POST', '/chat', { text: 'Hidden speaks', actorId: npc.id });
  const res = await fetch(`${srv.base}/admin/api/t/${T.slug}/chat/export`);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="p5bchat-chat-/);
  const file = await res.json();
  assert.equal(file.count, file.messages.length); assert.ok(file.count > 130);
  assert.equal(file.messages.at(-1).actor, 'Masked One'); assert.equal(file.messages.at(-1).body.name, 'Masked One');
  assert.equal((await pip('GET', '/chat/export')).status, 404);
});

test('4.1 the backup keeps the whole history (no limit at 5000)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { join } = await import('node:path');
  const db = new DatabaseSync(join(srv.dataDir, 'foxy.db'));
  const tid = db.prepare("SELECT id FROM game_tables WHERE slug = 'p5bchat'").get().id, ins = db.prepare('INSERT INTO chat (table_id, user_id, user_name, body, ts) VALUES (?,?,?,?,?)');
  db.exec('BEGIN'); for (let i = 0; i < 5200; i++) ins.run(tid, 0, 'MJ', JSON.stringify({ t: 'text', text: 'x' + i }), i + 1); db.exec('COMMIT');
  const total = db.prepare('SELECT count(*) AS n FROM chat WHERE table_id = ?').get(tid).n; db.close();
  const zip = Buffer.from(await (await fetch(`${srv.base}/admin/api/tables/p5bchat/archive`)).arrayBuffer());
  const r = await (await fetch(`${srv.base}/admin/api/tables/archive?slug=chatback`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip })).json();
  const db2 = new DatabaseSync(join(srv.dataDir, 'foxy.db'));
  assert.equal(db2.prepare('SELECT count(*) AS n FROM chat c JOIN game_tables t ON t.id = c.table_id WHERE t.slug = ?').get(r.slug).n, total);
  db2.close();
});

test('4.4 a rerolled card keeps its first result (the second reroll does not replace it)', async () => {
  const r = (await gm('POST', '/chat', { text: '/roll 2 1d1000' })).body;
  const once = (await gm('POST', `/chat/${r.id}/reroll`, { free: true })).body;
  assert.deepEqual(once.body.original.map((x) => x.total), r.body.results.map((x) => x.total));
  const twice = (await gm('POST', `/chat/${r.id}/reroll`, { free: true })).body;
  assert.deepEqual(twice.body.original, once.body.original);
});

test('4.6 a roll card shows the value of each variable of its formula', async () => {
  const a = (await gm('POST', '/actors', { name: 'Brute' })).body;
  const r = (await gm('POST', '/chat', { text: '/pdmg 1d6 + str', actorId: a.id })).body;
  assert.equal(r.body.annotated, `1d6 + str (${a.computed.stats.strength.total})`);
});

test('4.9 pause: the sound stops everywhere and goes on from where it was; stop forgets it', async () => {
  const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(3000, 9)]);
  const url = (await (await fetch(`${srv.base}/admin/api/t/${T.slug}/upload`, { method: 'POST', headers: { 'Content-Type': 'audio/mpeg' }, body: MP3 })).json()).url;
  const snd = (await gm('POST', '/sounds', { name: 'Song', url })).body;
  const sse = await srv.events(`/api/t/${T.slug}/events`, pip.cookie);
  const started = (await gm('POST', `/sounds/${snd.id}/play`)).body.startedAt;
  await new Promise((r) => setTimeout(r, 120));
  const p = (await gm('POST', `/sounds/${snd.id}/pause`)).body;
  assert.equal(p.paused, true); assert.ok(p.offset >= 100);
  assert.deepEqual((await sse.next((e) => e.type === 'audio' && e.op !== 'play')).op, 'pause');
  const st = (await gm('GET', '/state')).body;
  assert.deepEqual(st.paused, [snd.id]); assert.ok(!st.playing.some((x) => x.id === snd.id));
  const again = (await gm('POST', `/sounds/${snd.id}/play`)).body.startedAt;
  assert.ok(Date.now() - again >= p.offset && again > started, 'it goes on from where it was');
  await gm('POST', `/sounds/${snd.id}/stop`);
  assert.deepEqual((await gm('GET', '/state')).body.paused, []);
  assert.equal((await pip('POST', `/sounds/${snd.id}/pause`)).status, 404); // the GM's
  sse.close();
});
