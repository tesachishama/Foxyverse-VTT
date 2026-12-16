// ROADMAP 4 §1.1: a token move is sent once, with the way it went; the server checks every segment against walls.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeWall, extendPath, pathBlocked, pathBlockedAt, pathLength, pathCells, pointAlong, pathSamples, animDuration, cleanPath, MAX_PATH } from '../public/walls.js';
import { startServer } from './helpers.js';

const wall = makeWall(200, 0, 200, 250, 'tangible'); // a vertical wall from the top down to y 250

test('paths: blocked segment, length, cells (a diagonal step is one cell), point along, samples every cell', () => {
  assert.equal(pathBlocked([wall], [{ x: 100, y: 100 }, { x: 300, y: 100 }]), true);
  assert.equal(pathBlocked([wall], [{ x: 100, y: 100 }, { x: 100, y: 300 }, { x: 300, y: 300 }]), false); // round the end of the wall
  assert.equal(pathBlockedAt([wall], [{ x: 100, y: 300 }, { x: 150, y: 300 }, { x: 150, y: 100 }, { x: 300, y: 100 }]), 2);
  assert.equal(pathLength([{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 30, y: 0 }]), 90);
  assert.equal(pathCells([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 300, y: 100 }], 100), 3);
  assert.deepEqual(pointAlong([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 150), { x: 100, y: 50 });
  assert.deepEqual(pointAlong([{ x: 0, y: 0 }, { x: 10, y: 0 }], 99), { x: 10, y: 0 });
  const s = pathSamples([{ x: 0, y: 0 }, { x: 250, y: 0 }, { x: 250, y: 100 }], 100);
  assert.deepEqual(s.map((q) => [q.x, q.y]), [[0, 0], [100, 0], [200, 0], [250, 0], [250, 50], [250, 100]]);
  assert.ok(s.every((q, i) => !i || q.d > s[i - 1].d));
});

test('paths: the animation runs at the table speed and never lasts longer than 12 cells', () => {
  // 0.6.4: 2.5 cells a second by default (a table setting), capped at 12 cells (4.8 s); the cap follows the table's speed
  assert.equal(animDuration([{ x: 0, y: 0 }, { x: 500, y: 0 }], 100), 2000); // 5 cells
  assert.equal(animDuration([{ x: 0, y: 0 }, { x: 100000, y: 0 }], 100), 4800);
  assert.equal(animDuration([{ x: 0, y: 0 }, { x: 600, y: 0 }], 100, 6), 1000);
  assert.equal(animDuration([{ x: 0, y: 0 }, { x: 600, y: 0 }], 100, 12), 500);
  assert.equal(animDuration([{ x: 0, y: 0 }, { x: 100000, y: 0 }], 100, 12), 1000);
  assert.equal(animDuration([{ x: 0, y: 0 }, { x: 300, y: 0 }], 100, 3), 1000);
});

test('paths: a drag keeps a waypoint only when the last one cannot see the new position; segments never cross a wall', () => {
  // the token goes down past the end of the wall, then right, then up on the other side
  const moves = [{ x: 100, y: 100 }, { x: 100, y: 200 }, { x: 100, y: 300 }, { x: 200, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 200 }, { x: 300, y: 100 }];
  const path = [moves[0]];
  for (let i = 1; i < moves.length; i++) extendPath([wall], path, moves[i - 1], moves[i]);
  path.push(moves[moves.length - 1]);
  assert.equal(pathBlocked([wall], path), false);
  assert.ok(path.length < moves.length); // simplified
  assert.ok(path.length >= 3);           // but it goes round the wall
  // no wall: just the start and the end
  const free = [moves[0]];
  for (let i = 1; i < moves.length; i++) extendPath([], free, moves[i - 1], moves[i]);
  assert.equal(free.length, 1);
});

test('paths: what a client sends is cleaned (numbers only, at most MAX_PATH points)', () => {
  assert.deepEqual(cleanPath([[1, 2], { x: 3, y: '4' }]), [{ x: 1, y: 2 }, { x: 3, y: 4 }]);
  assert.equal(cleanPath([[1, 'x']]), null);
  assert.equal(cleanPath('nope'), null);
  assert.equal(cleanPath(Array.from({ length: 500 }, () => [0, 0])).length, MAX_PATH);
});

let srv, T, gm, pip, pipSlot, scene, tok;
before(async () => {
  srv = await startServer();
  T = await srv.table('r4moves');
  gm = T.gm;
  pipSlot = await T.slot('Pip');
  pip = await T.join(pipSlot.id);
  scene = (await gm('POST', '/scenes', { name: 'S', width: 1000, height: 1000, grid: 100, walls: [[200, 0, 200, 250, 0, 0, 0, 1, 1]] })).body;
  await gm('POST', `/scenes/${scene.id}/activate`);
  const hero = (await gm('POST', '/actors', { name: 'Walker' })).body;
  await gm('PUT', `/actors/${hero.id}/perms`, { perms: { [pipSlot.id]: 'edit' } });
  tok = (await gm('POST', '/tokens', { sceneId: scene.id, actorId: hero.id, x: 150, y: 150 })).body;
});
after(() => srv.stop());

test('server: a move round a wall corner is accepted with its path; the straight line through the wall is refused', async () => {
  const move = (body) => pip('PATCH', `/tokens/${tok.id}`, body);
  assert.equal((await move({ x: 250, y: 150 })).status, 409); // straight through the wall
  const sse = await srv.events(`/api/t/${T.slug}/events`, pip.cookie);
  const ok = await move({ x: 250, y: 150, path: [[150, 350], [250, 350]] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.path, [[150, 150], [150, 350], [250, 350], [250, 150]]); // start, waypoints, end
  const ev = await sse.next((e) => e.type === 'token' && e.data?.id === tok.id);
  assert.deepEqual(ev.path, ok.body.path); // every page animates along it
  sse.close();
  // one blocked segment refuses the whole move, and the token stays put
  assert.equal((await move({ x: 150, y: 150, path: [[250, 350], [250, 150]] })).status, 409); // last segment crosses the wall
  assert.equal((await gm('GET', '/state')).body.tokens.find((t) => t.id === tok.id).x, 250);
  assert.equal((await move({ x: 150, y: 150, path: [[250, 'x']] })).status, 400);
  // the GM is not checked, and his path is kept for the animation
  const g = await gm('PATCH', `/tokens/${tok.id}`, { x: 150, y: 150, path: [[200, 100]] });
  assert.equal(g.status, 200); assert.equal(g.body.path.length, 3);
});

test('server: a move from a TP ghost checks its path from the linked cell', async () => {
  const sc = (await gm('POST', '/scenes', { name: 'TP', width: 1000, height: 1000, grid: 100,
    tps: [{ id: 'a', x: 50, y: 50, group: 'g' }, { id: 'b', x: 750, y: 150, group: 'g' }], walls: [[800, 0, 800, 250, 0, 0, 0, 1, 1]] })).body;
  await gm('POST', `/scenes/${sc.id}/activate`);
  const hero = (await gm('POST', '/actors', { name: 'Jumper' })).body;
  await gm('PUT', `/actors/${hero.id}/perms`, { perms: { [pipSlot.id]: 'edit' } });
  const tk = (await gm('POST', '/tokens', { sceneId: sc.id, actorId: hero.id, x: 50, y: 50 })).body;
  const move = (body) => pip('PATCH', `/tokens/${tk.id}`, body);
  assert.equal((await move({ x: 850, y: 150, via: 'b' })).status, 409); // from the ghost on b, straight through the wall at x 800
  const r = await move({ x: 850, y: 150, via: 'b', path: [[750, 350], [850, 350]] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.path[0], [750, 150]); // the way starts at the ghost (the jump), not where the token stood
  assert.equal((await move({ x: 50, y: 50, via: 'a' })).status, 409); // it stands on no TP cell any more (850, 150)
});

test('pass 5 §2.5: a step-by-step way back to its start is a move: checked, sent to every page with its path', async () => {
  await gm('POST', `/scenes/${scene.id}/activate`); // the scene of "tok" (the test before showed another one)
  const at = (await gm('GET', '/state')).body.tokens.find((t) => t.id === tok.id);
  const move = (body) => pip('PATCH', `/tokens/${tok.id}`, body);
  const sse = await srv.events(`/api/t/${T.slug}/events`, pip.cookie);
  const r = await move({ x: at.x, y: at.y, path: [[at.x, at.y + 200], [at.x - 50, at.y + 200]] }); // a loop, back home
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.path, [[at.x, at.y], [at.x, at.y + 200], [at.x - 50, at.y + 200], [at.x, at.y]]);
  assert.deepEqual((await sse.next((e) => e.type === 'token' && e.data?.id === tok.id)).path, r.body.path);
  sse.close();
  assert.equal((await move({ x: at.x, y: at.y, path: [[250, 150]] })).status, 409); // through the wall and back: refused
  assert.equal((await move({ x: at.x, y: at.y })).body.path, undefined); // no way at all: not a move
});
