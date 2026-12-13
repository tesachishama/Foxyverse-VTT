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
