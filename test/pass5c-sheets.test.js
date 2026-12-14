// Pass 5 part C, section 6: sheets and interface (pure logic).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSystem, sanitizeActorData, actorContext } from '../server/rules.js';
import { evalEquipSlotsExpr } from '../public/slots.js';

const sys = validateSystem(JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8')));

test('6.5 a weapon may take armor slots in its slot expression: no restriction by category', () => {
  const { options, errors } = evalEquipSlotsExpr('[weapons] | larm | torso + belt');
  assert.deepEqual(errors, []);
  assert.deepEqual(options, [['weapon1'], ['weapon2'], ['weapon3'], ['larm'], ['torso', 'belt']]);
  const str = sys.stats[0].id;
  const data = sanitizeActorData({ items: [
    { name: 'Shield-sword', type: 'weapon', equipExpr: '[weapons] | larm', usedSlots: ['larm'], bonuses: { [str]: 2 } },
    { name: 'Spiked plate', type: 'weapon', equipExpr: 'torso + belt', usedSlots: ['torso', 'belt'] },
  ] }, sys);
  assert.deepEqual(data.items.map((i) => [i.type, i.usedSlots]), [['weapon', ['larm']], ['weapon', ['torso', 'belt']]]);
  assert.equal(actorContext(sys, data).stats[str].item, 2); // equipped in an armor slot, its bonuses count
});

test('6.7 moveNear: a row dropped before or after another; items move within their section', async () => {
  const { moveNear } = await import('../public/format.js');
  const [a, b, c, d] = ['a', 'b', 'c', 'd'];
  assert.deepEqual(moveNear([a, b, c, d], d, a), [d, a, b, c]);
  assert.deepEqual(moveNear([a, b, c, d], a, c), [b, a, c, d]);
  assert.deepEqual(moveNear([a, b, c, d], a, d, true), [b, c, d, a]);
  assert.deepEqual(moveNear([a, b, c, d], b, b), [a, b, c, d]);
  assert.deepEqual(moveNear([a, b], 'x', a), [a, b]);
  const list = [a, b]; assert.notEqual(moveNear(list, b, a), list); // a new array
  // items: the weapons' section is [w1, w2]; the armor in between keeps its place among the others
  const w1 = { type: 'weapon' }, ar = { type: 'armor' }, w2 = { type: 'weapon' }, ar2 = { type: 'armor' };
  const items = moveNear([w1, ar, w2, ar2], w2, w1);
  assert.deepEqual(items.filter((i) => i.type === 'weapon'), [w2, w1]);
  assert.deepEqual(items.filter((i) => i.type === 'armor'), [ar, ar2]);
});

test('6.7 the order of spells, items and talents is the order of the sheet data: kept as sent', () => {
  const data = sanitizeActorData({ spells: [{ id: 's2', name: 'B' }, { id: 's1', name: 'A' }], talents: [{ id: 't2', name: 'Y' }, { id: 't1', name: 'X' }],
    items: [{ id: 'i2', name: 'Two', type: 'weapon' }, { id: 'i1', name: 'One', type: 'weapon' }] }, sys);
  assert.deepEqual(data.spells.map((x) => x.id), ['s2', 's1']);
  assert.deepEqual(data.talents.map((x) => x.id), ['t2', 't1']);
  assert.deepEqual(data.items.map((x) => x.id), ['i2', 'i1']);
});

test('6.8 the stats are locked unless the sheet was unlocked (older sheets: locked)', () => {
  assert.equal(sanitizeActorData({}, sys).statsLocked, true);
  assert.equal(sanitizeActorData({ statsLocked: true }, sys).statsLocked, true);
  assert.equal(sanitizeActorData({ statsLocked: false }, sys).statsLocked, false);
  assert.equal(sanitizeActorData({ statsLocked: 'no' }, sys).statsLocked, true);
});

test('6.12 an image line is shown only for our own uploads; insertImage puts it on a line of its own', async () => {
  const { imageLine, imageTag, insertImage } = await import('../public/textedit.js');
  const src = '/uploads/' + 'a'.repeat(64) + '.png';
  assert.deepEqual(imageLine(`![Map of the cave](${src})`), { alt: 'Map of the cave', src });
  assert.deepEqual(imageLine(`  ![](${src})  `), { alt: '', src });
  for (const bad of ['![x](https://evil.example/a.png)', '![x](/uploads/../foxy.db)', `![x](${src.replace('.png', '.svg')})`, '![x](javascript:alert(1))',
    `text ![x](${src})`, `![x](${src}) text`, `![x](/uploads/${'a'.repeat(63)}.png)`, '![x](//evil/a.png)']) assert.equal(imageLine(bad), null, bad);
  assert.equal(imageTag('a [b]', src), `![a  b](${src})`);
  assert.deepEqual(insertImage('ab', 1, 1, 'i', src), { value: `a\n![i](${src})\nb`, start: 2 + `![i](${src})\n`.length, end: 2 + `![i](${src})\n`.length });
  assert.equal(insertImage('', 0, 0, '', src).value, `![](${src})\n`);
  assert.equal(insertImage('x\n', 2, 2, '', src).value, `x\n![](${src})\n`);
});

test('6.14 a rest puts HP and mana back to their maximum; undoing it puts back exactly the values before', async () => {
  const { restActor, undoRest, resourceMaxes, fillResources } = await import('../server/rules.js');
  const data = fillResources(sys, sanitizeActorData({}, sys)), max = resourceMaxes(sys, data);
  assert.ok(max.hp > 3 && max.mp > 1);
  data.hp.cur = 3; data.mp.cur = 1; data.fav.cur = 0; data.hp.temp = 2;
  const { data: rested, rest } = restActor(sys, data);
  assert.deepEqual([rested.hp.cur, rested.mp.cur], [max.hp, max.mp]);
  assert.deepEqual(rest, { hp: max.hp - 3, mp: max.mp - 1, before: { hp: 3, mp: 1 }, after: { hp: max.hp, mp: max.mp } });
  assert.equal(rested.fav.cur, 0); assert.equal(rested.hp.temp, 2); // favors and temporary HP are not part of it
  assert.equal(data.hp.cur, 3); // the data given is left alone
  rested.hp.cur -= 5; // hurt after the rest: the undo still goes back to the values before it
  const back = undoRest(rested, rest);
  assert.deepEqual([back.hp.cur, back.mp.cur], [3, 1]);
  data.hp.cur = max.hp + 4; // above the maximum (a manual change): left as it is
  assert.equal(restActor(sys, data).data.hp.cur, max.hp + 4); assert.equal(restActor(sys, data).rest.hp, 0);
});

test('rerolls: every earlier attempt is kept, oldest first (older cards: what they kept)', async () => {
  const { rerollHistory, resultSummary } = await import('../public/format.js');
  assert.deepEqual(rerollHistory({ rerolls: 0 }), []);
  assert.deepEqual(rerollHistory({ rerolls: 2, previous: [[{ total: 3 }], [{ total: 9, outcome: 'fail' }]] }), [[{ total: 3 }], [{ total: 9, outcome: 'fail' }]]);
  assert.deepEqual(rerollHistory({ rerolls: 3, count: 1, original: [{ total: 4, outcome: 'success' }], history: [4, 12, 7] }), [[{ total: 4, outcome: 'success' }], [{ total: 12 }], [{ total: 7 }]]);
  assert.deepEqual(rerollHistory({ rerolls: 2, count: 2, original: [{ total: 1 }, { total: 2 }], history: [3, 5] }), [[{ total: 1 }, { total: 2 }]]);
  assert.deepEqual(resultSummary([{ total: 5, dice: [], outcome: 'crit' }, { total: 2, dice: [] }]), [{ total: 5, outcome: 'crit' }, { total: 2 }]);
});
