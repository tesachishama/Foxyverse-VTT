// 0.6.3: a spell names the stat it is cast with; the points gained at each level come from a formula of the rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSystem, sanitizeActorData, pointBudget, levelPointsUpTo } from '../server/rules.js';

const raw = JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8'));
const sys = validateSystem(raw);
const statOf = (a) => sys.stats.find((s) => s.id === a || s.aliases.includes(a)).id;

test('a spell keeps the stat it is cast with; older spells: armed → the armed stat, unarmed → the unarmed one; new ones: the default', () => {
  const d = sanitizeActorData({ spells: [{ name: 'A', armed: true }, { name: 'B', armed: false }, { name: 'C' }, { name: 'D', stat: 'agi' }, { name: 'E', stat: 'nope' }] }, sys);
  assert.deepEqual(d.spells.map((s) => s.stat), [statOf('foc'), statOf('int'), statOf(sys.spells.defaultStat), statOf('agi'), statOf(sys.spells.defaultStat)]);
  assert.equal('armed' in d.spells[0], false);
  // a system saved before 0.6.3 (no defaultStat): new spells take its unarmed stat
  const old = validateSystem({ ...raw, spells: { armedStat: 'foc', unarmedStat: 'agi' } });
  assert.equal(old.spells.defaultStat, 'agi');
  assert.throws(() => validateSystem({ ...raw, spells: { defaultStat: 'zzz' } }), /not a stat/);
});

test('points to spend: startPoints at level 1, plus the levelPoints formula at each level reached (default: the old rule)', () => {
  assert.equal(sys.character.levelPoints, 'lvl - 1');
  const budget = (s, lvl) => pointBudget(s, { bio: { level: lvl }, stats: {} }).budget;
  for (const lvl of [1, 2, 5, 10]) assert.equal(budget(sys, lvl), sys.character.startPoints + (lvl * (lvl - 1)) / 2); // unchanged by default
  const flat = validateSystem({ ...raw, character: { ...raw.character, startPoints: 20, levelPoints: '3' } });
  assert.deepEqual([1, 2, 3, 10].map((l) => budget(flat, l)), [20, 23, 26, 47]);
  const half = validateSystem({ ...raw, character: { ...raw.character, levelPoints: 'lvl\\2 + 1' } });
  assert.equal(levelPointsUpTo(half, 4), (1 + 1) + (1 + 1) + (2 + 1));
  const older = validateSystem({ ...raw, character: { baseStat: 5, startPoints: 30, startMaxStat: 15 } }); // saved before 0.6.3
  assert.equal(older.character.levelPoints, 'lvl - 1');
  assert.throws(() => validateSystem({ ...raw, character: { ...raw.character, levelPoints: 'lvl +' } }), /levelPoints/);
  assert.throws(() => validateSystem({ ...raw, character: { ...raw.character, levelPoints: '1d6' } }), /levelPoints: .*[Dd]ice/);
});
