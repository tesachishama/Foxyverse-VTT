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
