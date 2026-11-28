// ROADMAP 3: pure client modules (tools, selection, layout helpers...).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { TOOLS, TOOL_BUTTONS } from '../public/tools.js';
import { DICT } from '../public/lib.js';

const icon = (name) => new URL(`../public/icons/${name}.svg`, import.meta.url);
/** Every DICT key used by a list of things exists in French and in English. */
const bothLangs = (keys) => { for (const k of keys) { assert.ok(DICT.fr[k], `missing fr "${k}"`); assert.ok(DICT.en[k], `missing en "${k}"`); } };
const squareSvg = (name) => {
  assert.ok(existsSync(icon(name)), `icon ${name}.svg is missing`);
  const svg = readFileSync(icon(name), 'utf8');
  const m = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  assert.ok(m && m[1] === m[2], `${name}.svg is not square`);
  for (const tag of svg.match(/<[a-z][^>]*>/g)) { const attrs = [...tag.matchAll(/\s([a-z-]+)=/g)].map((x) => x[1]); assert.equal(new Set(attrs).size, attrs.length, `${name}.svg: duplicate attribute (invalid SVG)`); }
};

test('1.1 every map tool is an icon (square SVG placeholder) with a tooltip name in FR and EN', () => {
  for (const tl of [...TOOLS, ...TOOL_BUTTONS]) squareSvg(tl.icon);
  bothLangs([...TOOLS, ...TOOL_BUTTONS].map((tl) => tl.label));
  assert.equal(new Set(TOOLS.map((tl) => tl.id)).size, TOOLS.length);
});

export { bothLangs, squareSvg };

// ---------------------------------------------------------------- 1.2 selection
import { pickInArea, rectPoly, pointInPoly, toggleItem, mergeSelection, moveItems, deleteItems, snapDelta, defaultFilter, revealPts, liveItems, SELECT_KINDS } from '../public/select.js';
const scene = () => ({ grid: 50, ox: 0, oy: 0,
  walls: [[0, 0, 100, 0, 0, 0, 0, 0, 1], [10, 10, 40, 10, 1, 0, 0, 1, 1], [0, 0, 900, 900, 0, 0, 0, 0, 1]], // a wall, a door, a long wall
  lights: [{ id: 'l1', x: 30, y: 30, radius: 2 }], tps: [{ id: 't1', x: 75, y: 25, group: '1' }], reveal: [[5, 5, 20, 20], [500, 500, 10, 10]] });
const toks = [{ id: 1, x: 20, y: 20 }, { id: 2, x: 400, y: 400 }];

test('1.2 the selection checkboxes exist in FR and EN, all ticked by default', () => {
  bothLangs(['selectWhat', 'selectedCount', 'groupHint', ...SELECT_KINDS.map((k) => 'sel_' + k)]);
  assert.ok(Object.values(defaultFilter()).every(Boolean));
});
test('1.2 a selection rectangle takes tokens, walls (both ends inside), doors, lights, TP cells and revealed areas inside it', () => {
  const got = pickInArea(scene(), toks, rectPoly(-1, -1, 110, 60));
  assert.deepEqual(got.tokens, [1]);
  assert.deepEqual(got.items, [{ kind: 'wall', index: 0 }, { kind: 'wall', index: 1 }, { kind: 'light', id: 'l1' }, { kind: 'tp', id: 't1' }, { kind: 'reveal', index: 0 }]);
});
test('1.2 unticked kinds are left out (walls apart from doors)', () => {
  const f = { ...defaultFilter(), tokens: false, doors: false, reveal: false };
  const got = pickInArea(scene(), toks, rectPoly(-1, -1, 110, 60), f);
  assert.deepEqual(got.tokens, []);
  assert.deepEqual(got.items.map((i) => i.kind + (i.index ?? i.id)), ['wall0', 'lightl1', 'tpt1']);
});
test('1.2 a lasso (free polygon) selects what is inside its shape', () => {
  const tri = [[0, 0], [60, 0], [0, 60]];
  assert.ok(pointInPoly(10, 10, tri)); assert.ok(!pointInPoly(50, 50, tri));
  assert.deepEqual(pickInArea(scene(), [{ id: 7, x: 10, y: 10 }, { id: 8, x: 50, y: 50 }], tri).tokens, [7]);
});
test('1.2 Shift+click adds or takes out; the lasso adds to the current selection', () => {
  let items = toggleItem([], { kind: 'light', id: 'l1' });
  items = toggleItem(items, { kind: 'wall', index: 2 });
  assert.equal(items.length, 2);
  assert.deepEqual(toggleItem(items, { kind: 'light', id: 'l1' }), [{ kind: 'wall', index: 2 }]);
  const m = mergeSelection({ tokens: [1], items }, { tokens: [1, 2], items: [{ kind: 'wall', index: 2 }, { kind: 'tp', id: 't1' }] });
  assert.deepEqual(m.tokens, [1, 2]); assert.equal(m.items.length, 3);
});
test('1.2 a group move shifts every selected item by the same snapped distance; TP cells stay on cell centres', () => {
  const sc = scene(), d = snapDelta(sc, 62, -8, 'grid');
  assert.deepEqual(d, { dx: 50, dy: 0 });
  assert.deepEqual(snapDelta(sc, 62, -8, 'half'), { dx: 50, dy: 0 });
  assert.deepEqual(snapDelta(sc, 62, -8, 'off'), { dx: 62, dy: -8 });
  const p = moveItems(sc, [{ kind: 'wall', index: 0 }, { kind: 'light', id: 'l1' }, { kind: 'tp', id: 't1' }, { kind: 'reveal', index: 0 }], 13, 0);
  assert.deepEqual(p.walls[0].slice(0, 4), [13, 0, 113, 0]); assert.deepEqual(p.walls[1], sc.walls[1]); // unselected: untouched
  assert.equal(p.lights[0].x, 43); assert.deepEqual([p.tps[0].x, p.tps[0].y], [75, 25]); assert.deepEqual(p.reveal[0], [18, 5, 20, 20]);
});
test('1.2 a group delete removes exactly the selected items, in one patch', () => {
  const sc = scene();
  const p = deleteItems(sc, [{ kind: 'wall', index: 1 }, { kind: 'reveal', index: 1 }, { kind: 'tp', id: 't1' }]);
  assert.equal(p.walls.length, 2); assert.equal(p.walls[1][2], 900);
  assert.deepEqual(p.reveal, [[5, 5, 20, 20]]); assert.deepEqual(p.tps, []); assert.equal(p.lights, undefined);
  assert.deepEqual(liveItems({ ...sc, ...p }, [{ kind: 'wall', index: 2 }, { kind: 'tp', id: 't1' }]), []);
  assert.deepEqual(revealPts({ poly: [[1, 2], [3, 4], [5, 6]] }), [[1, 2], [3, 4], [5, 6]]);
});

// ---------------------------------------------------------------- 1.3 reveal: rectangle, lasso, polygon
import { REVEAL_MODES } from '../public/tools.js';
import { inReveal } from '../public/vision.js';
test('1.3 the reveal tool has three sub-tools (icons, FR/EN names): rectangle, lasso, polygon', () => {
  assert.deepEqual(REVEAL_MODES.map((m) => m.id), ['rect', 'lasso', 'poly']);
  for (const m of REVEAL_MODES) squareSvg(m.icon);
  bothLangs(REVEAL_MODES.map((m) => m.label));
});
test('1.3 a polygon (lasso or clicked corners) reveals what is inside its shape, a rectangle still works', () => {
  const sc = { reveal: [[0, 0, 10, 10], { poly: [[100, 100], [200, 100], [100, 200]] }] };
  assert.ok(inReveal(sc, 5, 5)); assert.ok(inReveal(sc, 120, 120));
  assert.ok(!inReveal(sc, 190, 190)); // outside the triangle, inside its bounding box
  assert.ok(!inReveal({ reveal: [{ poly: 'junk' }] }, 1, 1));
});

// ---------------------------------------------------------------- 1.4 one wall tool
import { WALL_SHAPES, WALL_FLAGS, wallToolFlags } from '../public/tools.js';
import { makeWall, blocksMove, blocksSight, normWall } from '../public/walls.js';
test('1.4 a single wall tool: its sub-menu has the four shapes and three boxes (icons, FR/EN names)', () => {
  assert.ok(TOOLS.some((tl) => tl.id === 'wall'));
  for (const gone of ['twall', 'rect', 'circle', 'curve', 'door']) assert.ok(!TOOLS.some((tl) => tl.id === gone), gone);
  assert.deepEqual(WALL_SHAPES.map((s) => s.id), ['line', 'curve', 'rect', 'circle']);
  assert.deepEqual(WALL_FLAGS.map((s) => s.id), ['move', 'sight', 'door']);
  for (const x of [...WALL_SHAPES, ...WALL_FLAGS]) squareSvg(x.icon);
  bothLangs([...WALL_SHAPES, ...WALL_FLAGS].map((x) => x.label));
  bothLangs(['wallTangibleHint', 'wallOpaqueHint', 'toolDoorHint', 'doorLineOnly']);
});
test('1.4 the boxes make walls in the same format as before: tangible = blocks movement, opaque = blocks sight and light', () => {
  const mk = (shape, flags) => { const f = wallToolFlags(shape, flags); return makeWall(0, 0, 10, 0, f, f.door); };
  const tangible = mk('line', { move: true, sight: false }), opaque = mk('rect', { move: false, sight: true }), both = mk('circle', { move: true, sight: true });
  assert.deepEqual(tangible, normWall(tangible)); assert.equal(tangible.length, 9);
  assert.ok(blocksMove(tangible) && !blocksSight(tangible));
  assert.ok(!blocksMove(opaque) && blocksSight(opaque));
  assert.ok(blocksMove(both) && blocksSight(both));
  assert.deepEqual(makeWall(0, 0, 1, 1, 'tangible'), makeWall(0, 0, 1, 1, { move: true, sight: false })); // the old presets still mean the same
});
test('1.4 the door box: a closed door blocks everything; only a line can be a door', () => {
  const door = wallToolFlags('line', { door: true, move: false, sight: false });
  assert.deepEqual(door, { door: true, move: true, sight: true });
  const w = makeWall(0, 0, 10, 0, door, door.door);
  assert.equal(w[4], 1); assert.ok(blocksMove(w) && blocksSight(w));
  assert.equal(wallToolFlags('curve', { door: true }).door, false);
});

// ---------------------------------------------------------------- 1.5 Delete and Ctrl+Z
import { mapShortcut } from '../public/layout.js';
test('1.5 Delete (or Backspace) deletes the selection, Ctrl/Cmd+Z undoes; other keys and combinations do nothing', () => {
  assert.equal(mapShortcut({ key: 'Delete' }), 'delete');
  assert.equal(mapShortcut({ key: 'Backspace' }), 'delete');
  assert.equal(mapShortcut({ key: 'z', ctrlKey: true }), 'undo');
  assert.equal(mapShortcut({ key: 'Z', metaKey: true }), 'undo');
  assert.equal(mapShortcut({ key: 'z', ctrlKey: true, shiftKey: true }), null); // Ctrl+Shift+Z is not undo
  assert.equal(mapShortcut({ key: 'Delete', ctrlKey: true }), null);
  assert.equal(mapShortcut({ key: 'z' }), null);
});
test('1.7 the free reroll button has its FR/EN name', () => bothLangs(['freeReroll', 'freeRerollHint']));

// ---------------------------------------------------------------- 1.8 fold a floating window
import { toggleFold, sizeToSave } from '../public/layout.js';
test('1.8 a double click on a floating window\'s title folds it and back; it unfolds to its size (not saved while folded)', () => {
  const open = { x: 10, y: 20, w: 400, h: 500, open: true };
  const folded = toggleFold(open);
  assert.equal(folded.folded, true); assert.equal(folded.h, 500); assert.equal(folded.w, 400);
  assert.equal(toggleFold(folded).folded, false);
  assert.equal(toggleFold(undefined).folded, true);
  assert.equal(sizeToSave(true, 400, 32), null);
  assert.deepEqual(sizeToSave(false, 400, 500), { w: 400, h: 500 });
  bothLangs(['foldHint']);
});
test('2.3 the manual mode box has its FR/EN name and hint', () => bothLangs(['manualMode', 'manualHint']));
test('2.4 the item lock button has its FR/EN names', () => bothLangs(['unlockItem', 'lockItem', 'edit', 'save']));

// ---------------------------------------------------------------- 2.5 place a token at the pointer
import { placeAt } from '../public/select.js';
test('2.5 a token being placed lands on the grid by the snapping mode (cell centres, half cells, or free)', () => {
  const sc = { grid: 50, ox: 0, oy: 0 };
  assert.deepEqual(placeAt(sc, 1, 61, 140, 'grid'), { x: 75, y: 125 });
  assert.deepEqual(placeAt(sc, 2, 61, 140, 'grid'), { x: 50, y: 150 }); // a 2x2 token sits on a cell corner
  assert.deepEqual(placeAt(sc, 1, 61, 140, 'half'), { x: 50, y: 150 });
  assert.deepEqual(placeAt(sc, 1, 61.4, 140.6, 'off'), { x: 61, y: 141 });
  assert.deepEqual(placeAt({ grid: 50, ox: 10, oy: 0 }, 1, 61, 140, 'grid'), { x: 85, y: 125 });
  bothLangs(['placeToken', 'placeTokenHint']);
});

// ---------------------------------------------------------------- 2.6 PC / NPC sections
import { splitSheets, isPC } from '../public/sheets.js';
test('2.6 the GM\'s sheets split by themselves: PC = a player can edit it, NPC = the others (view only does not make a PC)', () => {
  const actors = [{ id: 1, name: 'zed', perms: { 3: 'view' } }, { id: 2, name: 'Ann', perms: { 3: 'edit' } }, { id: 3, name: 'bob', perms: {} }, { id: 4, name: 'Cid', perms: { 3: 'view', 4: 'edit' } }];
  const { pcs, npcs } = splitSheets(actors);
  assert.deepEqual(pcs.map((a) => a.id), [2, 4]); assert.deepEqual(npcs.map((a) => a.id), [3, 1]); // by name, case-insensitive
  assert.equal(isPC({}), false);
  bothLangs(['pcs', 'npcs', 'tokenShort']);
});

// ---------------------------------------------------------------- 2.7 sheets in their own windows
import { sheetFloatId, floatTarget } from '../public/layout.js';
test('2.7 a sheet opens in its own window (several at once): window ids tell sheets and tabs apart', () => {
  assert.equal(sheetFloatId(12), 'sheet:12');
  assert.deepEqual(floatTarget('sheet:12'), { kind: 'sheet', actorId: 12 });
  assert.deepEqual(floatTarget('journal'), { kind: 'tab', tab: 'journal' });
  assert.deepEqual(floatTarget('sheet:x'), { kind: 'tab', tab: 'sheet:x' });
  assert.notEqual(sheetFloatId(1), sheetFloatId(2));
  bothLangs(['popOutSheet']);
});
test('2.8 the bio label editor has its FR/EN texts', () => bothLangs(['race', 'cls', 'element', 'level', 'bioLabels', 'bioLabelsHint']));
test('3.2 the journal group texts exist in FR/EN', () => bothLangs(['journal', 'openJournal', 'journalVisibleHint']));

// ---------------------------------------------------------------- 3.3 folding groups
import { isGroupOpen, toggleGroup } from '../public/layout.js';
test('3.3 compendium groups are folded by default, a click opens / closes one, a search opens them all', () => {
  let st = {};
  assert.equal(isGroupOpen(st, 'cat:weapon'), false);
  st = toggleGroup(st, 'cat:weapon');
  assert.equal(isGroupOpen(st, 'cat:weapon'), true); assert.equal(isGroupOpen(st, 'npcs'), false);
  assert.equal(isGroupOpen(st, 'npcs', true), true);
  st = toggleGroup(st, 'cat:weapon');
  assert.deepEqual(st, {});
  assert.equal(isGroupOpen(null, 'x'), false);
});
test('3.4 the eye button has its icon (square placeholder) and FR/EN texts', () => {
  squareSvg('eye');
  bothLangs(['showTo', 'alsoInCompendium', 'eyeNpcHint', 'eyeJournalHint', 'shownTo', 'zoomImage', 'everyone', 'showPlayers']);
});

// ---------------------------------------------------------------- 4.1 YouTube
import { youtubeId, youtubeUrl } from '../public/media.js';
test('4.1 YouTube links of every usual shape give the video id; anything else is refused', () => {
  const id = 'dQw4w9WgXcQ';
  for (const u of [`https://www.youtube.com/watch?v=${id}&t=42s`, `https://youtu.be/${id}?si=x`, `https://m.youtube.com/watch?v=${id}`, `https://music.youtube.com/watch?v=${id}&list=RD`,
    `https://www.youtube.com/embed/${id}`, `https://www.youtube.com/shorts/${id}`, `https://www.youtube-nocookie.com/embed/${id}`, `http://youtube.com/live/${id}`]) assert.equal(youtubeId(u), id, u);
  for (const u of ['', 'not a url', `https://evil.example/watch?v=${id}`, `https://www.youtube.com.evil.example/watch?v=${id}`, 'https://www.youtube.com/watch?v=short', `javascript:alert(1)//youtube.com/watch?v=${id}`, `https://www.youtube.com/channel/${id}`])
    assert.equal(youtubeId(u), null, u);
  assert.equal(youtubeUrl(id), `https://www.youtube.com/watch?v=${id}`);
  bothLangs(['youtubeUrl', 'youtubeSound', 'youtubeHint']);
});

// ---------------------------------------------------------------- 4.2 sound groups
import { cleanGroup, cleanTags, searchSounds, sortSounds, groupSounds } from '../public/sounds.js';
const snd = [
  { id: 1, name: 'Rain', group: '', subgroup: '', tags: ['calme'], created: 3 },
  { id: 2, name: 'Battle drums', group: 'Combat', subgroup: 'Boss', tags: ['épique'], created: 1 },
  { id: 3, name: 'arrows', group: 'Combat', subgroup: '', tags: [], created: 2 },
  { id: 4, name: 'Tavern', group: 'Ambiance', subgroup: 'Ville', tags: ['Calme', 'foule'], created: 4 },
];
test('4.2 sounds are grouped in groups and sub-groups, "No group" first', () => {
  const g = groupSounds(snd);
  assert.deepEqual(g.map((x) => x.group), ['', 'Ambiance', 'Combat']);
  assert.deepEqual(g[2].subgroups.map((x) => [x.subgroup, x.sounds.map((s) => s.id)]), [['', [3]], ['Boss', [2]]]);
  assert.deepEqual(groupSounds([{ id: 9, name: 'x', group: '', subgroup: 'orphan' }])[0].subgroups[0].subgroup, ''); // no sub-group without a group
  bothLangs(['noGroup', 'sortBy', 'sortName', 'sortDate', 'searchSounds', 'soundOrganize', 'soundGroup', 'soundSubgroup', 'soundTags', 'soundTagsHint']);
});
test('4.2 search looks in names, groups, sub-groups and tags (accents and case ignored); sort by name or date added', () => {
  assert.deepEqual(searchSounds(snd, 'calme').map((s) => s.id), [1, 4]);
  assert.deepEqual(searchSounds(snd, 'EPIQUE').map((s) => s.id), [2]);
  assert.deepEqual(searchSounds(snd, 'combat boss').map((s) => s.id), [2]);
  assert.equal(searchSounds(snd, '  ').length, 4);
  assert.deepEqual(sortSounds(snd, 'name').map((s) => s.id), [3, 2, 1, 4]);
  assert.deepEqual(sortSounds(snd, 'date').map((s) => s.id), [4, 1, 3, 2]); // last added first
});
test('4.2 group names and tags are cleaned', () => {
  assert.equal(cleanGroup('  Big   fight '), 'Big fight'); assert.equal(cleanGroup('x'.repeat(50)).length, 40); assert.equal(cleanGroup(null), '');
  assert.deepEqual(cleanTags(' calme, Calme ,, foule '), ['calme', 'foule']);
  assert.equal(cleanTags(Array.from({ length: 30 }, (_, i) => 't' + i)).length, 20);
});
test('5 the backup and pack buttons have their FR/EN texts', () => bothLangs(['exportTable', 'exportTableHint', 'importTable', 'importTableHint', 'importing', 'imported', 'makePack', 'makePackHint', 'packSystem', 'download',
  'packs', 'importPack', 'importPackHint', 'applyPackSystem', 'applyPackSystemHint', ...['items', 'spells', 'actors', 'scenes', 'journals', 'sounds'].map((k) => 'pack_' + k)]));
test('ROADMAP 4 §6.1 the wall tool makes tangible and opaque walls by default', () => {
  assert.deepEqual(wallToolFlags('line', {}), { door: false, move: true, sight: true });
  assert.deepEqual(wallToolFlags('rect', undefined), { door: false, move: true, sight: true });
  assert.deepEqual(wallToolFlags('line', { move: false }), { door: false, move: false, sight: true });
});
