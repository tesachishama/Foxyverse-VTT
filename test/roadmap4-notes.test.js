// ROADMAP 4 §5.2: private notes per player slot (and the GM's), shared notes with no silent overwrite, both in table backups.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let srv, T, gm, pip, pipSlot, quill;
before(async () => {
  srv = await startServer();
  T = await srv.table('r4notes');
  gm = T.gm;
  pipSlot = await T.slot('Pip'); pip = await T.join(pipSlot.id);
  quill = await T.join((await T.slot('Quill')).id);
});
after(() => srv.stop());

test('5.2 private notes: each player has their own, the GM too; nobody else reads them', async () => {
  assert.deepEqual((await pip('GET', '/notes')).body.mine, { body: '', rev: 0, updated: null, by: null });
  assert.equal((await pip('PUT', '/notes/mine', { body: 'pip secret' })).body.body, 'pip secret');
  await gm('PUT', '/notes/mine', { body: 'gm plans' });
  assert.equal((await pip('GET', '/notes')).body.mine.body, 'pip secret');
  assert.equal((await quill('GET', '/notes')).body.mine.body, '');
  assert.equal((await gm('GET', '/notes')).body.mine.body, 'gm plans');
  const again = await T.join(pipSlot.id, pip.cookie); // the same player on another page: the same notes
  assert.equal((await again('GET', '/notes')).body.mine.body, 'pip secret');
});

test('5.2 shared notes: saved only over the version the page started from; otherwise 409 with the current text', async () => {
  const start = (await pip('GET', '/notes')).body.shared;
  const a = await pip('PUT', '/notes/shared', { body: 'from pip', rev: start.rev }, { 'X-Client': 'pip-page' });
  assert.equal(a.status, 200); assert.equal(a.body.rev, start.rev + 1); assert.equal(a.body.by, 'Pip');
  const late = await quill('PUT', '/notes/shared', { body: 'from quill', rev: start.rev }); // quill started from the old version
  assert.equal(late.status, 409);
  assert.equal(late.body.note.body, 'from pip');                       // what is there now, to merge with
  assert.equal((await gm('GET', '/notes')).body.shared.body, 'from pip'); // nothing overwritten
  const ok = await quill('PUT', '/notes/shared', { body: 'from pip\nand quill', rev: late.body.note.rev });
  assert.equal(ok.status, 200);
  assert.equal((await gm('PUT', '/notes/shared', { body: 'gm', rev: ok.body.rev })).status, 200); // the GM writes there too
});

test('5.2 notes are part of the table backup, private ones follow their player', async () => {
  const res = await fetch(`${srv.base}/admin/api/tables/${T.slug}/archive`);
  assert.equal(res.status, 200);
  const zip = Buffer.from(await res.arrayBuffer());
  const imp = await fetch(`${srv.base}/admin/api/tables/archive`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: zip });
  assert.equal(imp.status, 200, await imp.clone().text());
  const slug = (await imp.json()).slug;
  const g2 = (m, p, b) => srv.call(m, `/admin/api/t/${slug}${p}`, b);
  assert.equal((await g2('GET', '/notes')).body.shared.body, 'gm');
  assert.equal((await g2('GET', '/notes')).body.mine.body, 'gm plans');
  const slots = (await g2('GET', '/state')).body.users.filter((u) => u.role === 'player');
  const newPip = slots.find((s) => s.name === 'Pip');
  const j = await srv.call('POST', `/api/t/${slug}/join`, { slotId: newPip.id });
  const p2 = (m, p, b) => srv.call(m, `/api/t/${slug}${p}`, b, j.cookie);
  assert.equal((await p2('GET', '/notes')).body.mine.body, 'pip secret');
});
