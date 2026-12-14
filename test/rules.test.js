import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateSystem, defaultActorData, sanitizeActorData, actorContext, executeRoll, applyRoll, undoApply, castSpell, pointBudget } from '../server/rules.js';
import { parseCommand } from '../server/engine.js';

const sys = validateSystem(JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8')));
const fixed = (v) => () => v;
const roll = (line, actor, rng) => executeRoll(sys, parseCommand(line), actor, rng);
const make = (patch = {}) => {
  const a = defaultActorData(sys);
  for (const [k, v] of Object.entries(patch.stats ?? {})) a.stats[k].base = v;
  Object.assign(a.bio, patch.bio ?? {}); a.items = patch.items ?? [];
  return sanitizeActorData(a, sys);
};

test('default system validates', () => assert.equal(sys.stats.length, 7));

test('new level-1 character: stats 5, derived values', () => {
  const c = actorContext(sys, make());
  assert.equal(c.derived.maxhp, 5 * 2);               // con*(lvl+1)
  assert.equal(c.derived.maxmp, Math.round(10 * 0.75 + 0.25)); // 8
  assert.equal(c.derived.maxfav, 1);
  assert.equal(c.derived.act, 1);
});

test('favor table from the PDF: levels 1,3,6,9 -> 1,2,3,4', () => {
  const f = (lvl) => actorContext(sys, make({ bio: { level: lvl } })).derived.maxfav;
  assert.deepEqual([1, 2, 3, 5, 6, 8, 9].map(f), [1, 1, 2, 2, 3, 3, 4]);
});

test('stat check outcomes incl. nat 1 / nat 20', () => {
  const a = make({ stats: { intelligence: 18 } });
  assert.equal(roll('/int', a, fixed(18)).results[0].outcome, 'success');       // equal passes
  assert.equal(roll('/int', a, fixed(19)).results[0].outcome, 'failure');
  assert.equal(roll('/int', a, fixed(1)).results[0].outcome, 'critSuccess');
  assert.equal(roll('/int', a, fixed(20)).results[0].outcome, 'critFailure');
  // nat 1 with a malus that makes the roll fail is still a plain success
  const low = make({ stats: { intelligence: 1 } });
  assert.equal(roll('/int +5', low, fixed(1)).results[0].outcome, 'success');
  // malus: +3 turns a 16 into 19 against 18
  assert.equal(roll('/int +3', a, fixed(16)).results[0].outcome, 'failure');
  // talent bonus: -1
  assert.equal(roll('/int -1', a, fixed(19)).results[0].outcome, 'success');
});

test('stat check needs a character; multi-roll; damage sums', () => {
  assert.throws(() => roll('/str', null), /character/);
  const b = roll('/pdmg 3 2d4', null, fixed(2));
  assert.equal(b.results.length, 3); assert.equal(b.sum, 12);
});

test('physical damage uses pdef per roll, magical uses mdef, true ignores both', () => {
  const a = make({ stats: { constitution: 15 }, items: [{ id: 'x', name: 'Plate', usedSlots: ['torso'], pdef: 6, mdef: 2 }] });
  assert.equal(actorContext(sys, a).pdef, 6);
  const phys = roll('/pdmg 10', a, fixed(1)); phys.results[0].total = 10; phys.sum = 10; phys.dtype = 'physical';
  assert.equal(applyRoll(sys, a, phys).report.dealt, 4);
  const small = { ...phys, results: [{ total: 3 }], sum: 3 };
  assert.equal(applyRoll(sys, a, small).report.dealt, 0);
  const magic = { ...phys, dtype: 'magical' }; assert.equal(applyRoll(sys, a, magic).report.dealt, 8);
  const tru = { ...phys, dtype: 'true' }; assert.equal(applyRoll(sys, a, tru).report.dealt, 10);
});

test('armor comes off each roll separately (never below 0), then the rolls add up; the report details them', () => {
  const a = make({ stats: { constitution: 20 }, items: [{ id: 'x', name: 'Plate', usedSlots: ['torso'], pdef: 5, mdef: 3 }] });
  a.hp.cur = 40;
  const body = { kind: 'damage', dtype: 'physical', results: [{ total: 12 }, { total: 3 }, { total: 8 }], sum: 23 }; // "pdmg 3 2d20"
  const { data, report } = applyRoll(sys, a, body);
  assert.deepEqual(report.rolls, [{ raw: 12, armor: 5, dealt: 7 }, { raw: 3, armor: 3, dealt: 0 }, { raw: 8, armor: 5, dealt: 3 }]);
  assert.equal(report.dealt, 10); assert.equal(data.hp.cur, 30); // not 23 - 5 = 18
  assert.deepEqual(applyRoll(sys, a, { ...body, dtype: 'magical' }).report.rolls.map((r) => r.dealt), [9, 0, 5]);
  assert.equal(applyRoll(sys, a, { ...body, dtype: 'true' }).report.dealt, 23);
  assert.equal(undoApply(sys, data, report.delta).hp.cur, 40); // undo gives back exactly the state before
});

test('weapons keep their damage line (roll buttons), cut to 300 characters', () => {
  const d = sanitizeActorData({ items: [{ name: 'Sword', type: 'weapon', damage: '[pdmg 2d30 | physique][mdmg 2d30 | magique]' }, { name: 'Long', type: 'weapon', damage: 'x'.repeat(400) }, { name: 'Rope' }] }, sys);
  assert.equal(d.items[0].damage, '[pdmg 2d30 | physique][mdmg 2d30 | magique]');
  assert.equal(d.items[1].damage.length, 300); assert.equal(d.items[2].damage, '');
});

test('temp HP absorbs first; KO at 0', () => {
  const a = make({ stats: { constitution: 5 } }); a.hp.cur = 10; a.hp.temp = 4;
  const body = { kind: 'damage', dtype: 'true', results: [{ total: 6 }], sum: 6 };
  const { data, report } = applyRoll(sys, a, body);
  assert.equal(data.hp.temp, 0); assert.equal(data.hp.cur, 8); assert.equal(report.tempLost, 4);
  const ko = applyRoll(sys, a, { ...body, results: [{ total: 99 }], sum: 99 });
  assert.equal(ko.data.hp.cur, 0); assert.equal(ko.report.ko, true);
});

test('heal is capped at max HP; mana at max MP', () => {
  const a = make(); a.hp.cur = 3;
  assert.equal(applyRoll(sys, a, { kind: 'heal', results: [{ total: 99 }], sum: 99 }).data.hp.cur, 10);
});

test('spells spend mana, then life at 0 mana', () => {
  const a = make(); a.mp.cur = 1; a.hp.cur = 10;
  a.spells = [{ id: 's1', name: 'Bolt', cost: 3, costType: 'mp' }];
  const r = castSpell(sys, a, 's1');
  assert.equal(r.data.mp.cur, 0); assert.equal(r.data.hp.cur, 8);
});

test('point budget: 30 at level 1; 1 point per step to 20, 2 per step 21-30', () => {
  const a = make({ stats: { strength: 15, agility: 15, perception: 15 } }); // 3 stats * 10 steps
  assert.deepEqual(pointBudget(sys, a), { budget: 30, spent: 30 });
  assert.equal(pointBudget(sys, make({ stats: { strength: 22 } })).spent, 15 + 2 * 2);
  assert.equal(pointBudget(sys, make({ bio: { level: 10 } })).budget, 30 + 45);
});

test('validation rejects bad systems', () => {
  const base = JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8'));
  const bad = (m) => { const s = structuredClone(base); m(s); return () => validateSystem(s); };
  assert.throws(bad((s) => { s.derived[0].formula = '1d6'; }), /Dice/);
  assert.throws(bad((s) => { s.derived[0].formula = 'con*'; }), /maxhp/);
  assert.throws(bad((s) => { s.stats[1].aliases.push('con'); }), /both/);
  assert.throws(bad((s) => { s.derived = s.derived.filter((d) => d.id !== 'act'); }), /"act" is required/);
});

test('equipment: only items in a slot count; "other" counts too; one item per slot', () => {
  const a = make({ items: [
    { id: 'a', name: 'Helm', usedSlots: ['hat'], pdef: 2, bonuses: { strength: 1 } },
    { id: 'b', name: 'Another helm', usedSlots: ['hat'], pdef: 5 },            // same slot: loses it
    { id: 'c', name: 'Tattoo', usedSlots: ['other'], mdef: 3, bonuses: { strength: 2 } },
    { id: 'd', name: 'Backpack stuff', pdef: 9 },                              // carried, not equipped
    { id: 'e', name: 'Old save', equipped: true, pdef: 1 },                    // pre-slot sheet: becomes "other"
  ] });
  assert.deepEqual(a.items.map((i) => i.usedSlots), [['hat'], [], ['other'], [], ['other']]);
  const c = actorContext(sys, a);
  assert.equal(c.pdef, 2 + 1); assert.equal(c.mdef, 3); assert.equal(c.stats.strength.item, 3);
  assert.equal(sanitizeActorData({ items: [{ name: 'W', type: 'weapon' }] }, sys).items[0].equipExpr, '[weapons]');
  assert.deepEqual(sanitizeActorData({ items: [{ name: 'X', usedSlots: ['Chapeau', 'épauleD', 'nonsense'] }] }, sys).items[0].usedSlots, ['hat', 'rshoulder']);
});

test('nat grading follows the plugin: first die min/max shifts the grade, any die size, comparators', () => {
  const a = make({ stats: { strength: 10 } });
  assert.equal(roll('/str', a, fixed(1)).results[0].outcome, 'critSuccess');
  assert.equal(roll('/roll 1d20 < 10', null, fixed(1)).results[0].outcome, 'critSuccess');   // min on "<" raises
  assert.equal(roll('/roll 1d20 < 10', null, fixed(20)).results[0].outcome, 'critFailure');  // max on "<" lowers
  assert.equal(roll('/roll 1d20 > 15', null, fixed(1)).results[0].outcome, 'critFailure');   // reversed for ">"
  assert.equal(roll('/roll 1d20 > 15', null, fixed(20)).results[0].outcome, 'critSuccess');
  assert.equal(roll('/roll 1d6 < 3', null, fixed(6)).results[0].outcome, 'critFailure');      // any die size, not only d20
  assert.equal(roll('/str +2', a, fixed(5)).translated, '1d20+2');
  assert.equal(roll('/pdmg 1d6+str', a, fixed(3)).translated, '1d6+10');
});

test('resources follow their maximum: +delta when it rises, capped when it falls', async () => {
  const { resourceMaxes, followMax, fillResources } = await import('../server/rules.js');
  const a = make({ stats: { constitution: 5 } });           // level 1: maxhp 10
  assert.deepEqual([a.hp.cur, a.mp.cur, a.fav.cur], Object.values(resourceMaxes(sys, a))); // created full
  const before = resourceMaxes(sys, a);
  a.hp.cur = 4;                                              // wounded: 4/10
  a.bio.level = 2;                                           // maxhp 15, maxfav 1
  followMax(before, resourceMaxes(sys, a), a);
  assert.equal(a.hp.cur, 9);                                 // +5, not refilled
  const full = make(); const b0 = resourceMaxes(sys, full);
  full.bio.level = 3; followMax(b0, resourceMaxes(sys, full), full);
  assert.equal(full.hp.cur, 20); assert.equal(full.fav.cur, 2); // 10/10 -> 20/20, favors 1 -> 2
  assert.equal(full.mp.cur, resourceMaxes(sys, full).mp);
  const b1 = resourceMaxes(sys, full);
  full.bio.level = 1; followMax(b1, resourceMaxes(sys, full), full);
  assert.equal(full.hp.cur, 10); assert.equal(full.fav.cur, 1); // falls: capped at the new max
  const low = make(); low.hp.cur = 3; const b2 = resourceMaxes(sys, low);
  low.bio.level = 1; followMax(b2, resourceMaxes(sys, low), low);
  assert.equal(low.hp.cur, 3);                               // unchanged max: untouched
  const raw = { stats: {}, bio: { level: 1 } };              // raw stored data with no resources yet
  followMax({ hp: 10 }, { hp: 12 }, raw); assert.equal(raw.hp.cur, 2);
  assert.equal(fillResources(sys, sanitizeActorData({ bio: { level: 2 } }, sys)).hp.cur, 15);
});

test('undoApply reverses only one application', () => {
  const a = make({ stats: { constitution: 10 } }); a.hp.cur = 20; // 20/20
  a.hp.temp = 3;
  const dmg = { kind: 'damage', dtype: 'true', results: [{ total: 5 }], sum: 5 };
  const one = applyRoll(sys, a, dmg);                          // temp 3 -> 0, hp 20 -> 18
  const two = applyRoll(sys, one.data, dmg);                   // hp 18 -> 13
  assert.deepEqual(one.report.delta, { hp: -2, temp: -3, mp: 0 });
  const back = undoApply(sys, two.data, one.report.delta);
  assert.equal(back.hp.cur, 15); assert.equal(back.hp.temp, 3); // the second hit stays
  const heal = applyRoll(sys, back, { kind: 'heal', results: [{ total: 4 }], sum: 4 });
  assert.equal(heal.data.hp.cur, 19);
  assert.equal(undoApply(sys, heal.data, heal.report.delta).hp.cur, 15);
  const theal = applyRoll(sys, back, { kind: 'theal', results: [{ total: 6 }], sum: 6 });
  assert.equal(undoApply(sys, theal.data, theal.report.delta).hp.temp, 3);
  const full = make({ stats: { constitution: 10 } }); full.hp.cur = 20;
  const hit = applyRoll(sys, full, dmg);
  const healed = applyRoll(sys, hit.data, { kind: 'heal', results: [{ total: 9 }], sum: 9 }); // back to 20/20
  assert.equal(undoApply(sys, healed.data, hit.report.delta).hp.cur, 20); // never above max
});

test('ticked talents add their tier modifier to stat checks only, summed', async () => {
  const { talentModifier } = await import('../server/rules.js');
  const a = make({ stats: { constitution: 12 } });
  a.talents = sanitizeActorData({ talents: [{ name: 'Survivaliste', tier: 4, enabled: true }, { name: 'Boussole', tier: 2, enabled: true }, { name: 'Off', tier: 3, enabled: false }, { name: 'Zero', tier: 0, enabled: true }] }, sys).talents;
  assert.deepEqual(talentModifier(sys, a), { total: -13, names: ['Survivaliste', 'Boussole'] }); // T4 -10 + T2 -3; unticked and T0 count for nothing
  const check = roll('/con +1', a, fixed(11));
  assert.equal(check.formula, '1d20+1-13'); assert.equal(check.results[0].total, -1); // 11 + 1 - 13: well under CON 12
  assert.equal(check.results[0].outcome, 'success');
  assert.deepEqual(check.talents, { total: -13, names: ['Survivaliste', 'Boussole'] });
  assert.equal(check.cmd.formula, '+1'); // a reroll recomputes with the talents ticked at that time
  const dmg = roll('/pdmg 2d6', a, fixed(3));
  assert.equal(dmg.formula, '2d6'); assert.equal(dmg.talents, undefined); // damage, heals, free rolls: untouched
  assert.equal(sanitizeActorData({ talents: [{ name: 'x' }] }, sys).talents[0].enabled, false); // new talents start unticked
  assert.equal(sanitizeActorData({ talents: [{ name: 'x', tier: 0, description: 'd'.repeat(5000) }] }, sys).talents[0].description.length, 4000);
});

test('a spell description can be locked (saved) and is kept as is', () => {
  const sp = sanitizeActorData({ spells: [{ name: 'Spark', effect: 'Fire', locked: true }, { name: 'Ward' }] }, sys).spells;
  assert.equal(sp[0].locked, true); assert.equal(sp[0].effect, 'Fire'); assert.equal(sp[1].locked, false);
});

test('pass 5 §1.6: a quick roll with a modifier adds it to its formula; dice still replace it; stats and spells keep theirs', () => {
  const a = make({ stats: { agility: 25 } });
  assert.equal(roll('/speed +3', a, fixed(0)).formula, '1d6 + agi%5 + bonspe+3');
  assert.equal(roll('/speed -2', a, fixed(0)).formula, '1d6 + agi%5 + bonspe-2');
  assert.equal(roll('/speed', a, fixed(0)).formula, '1d6 + agi%5 + bonspe');
  assert.equal(roll('/speed 2d6', a, fixed(0)).formula, '2d6');
  assert.equal(roll('/speed +3', a, fixed(0)).results[0].total, roll('/speed', a, fixed(0)).results[0].total + 3); // the formula and the modifier
  assert.equal(roll('/agi -3|Fireball', a, fixed(0)).formula, '1d20-3'); // a spell roll (a stat check) keeps its d20
  assert.equal(roll('/str +2', a, fixed(0)).formula, '1d20+2');
});

test('pass 5 §2.3: the token speed is part of the rules; tables saved before have none and get 6 cells a second', () => {
  const raw = JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8'));
  assert.equal(validateSystem(raw).moveSpeed, 6);
  delete raw.moveSpeed; assert.equal(validateSystem(raw).moveSpeed, 6);   // an older table
  assert.equal(validateSystem({ ...raw, moveSpeed: 3.5 }).moveSpeed, 3.5);
  assert.equal(validateSystem({ ...raw, moveSpeed: 500 }).moveSpeed, 60);
  assert.equal(validateSystem({ ...raw, moveSpeed: 0 }).moveSpeed, 0.5);
  assert.equal(validateSystem({ ...raw, moveSpeed: 'fast' }).moveSpeed, 6);
});

test('pass 5 §5.2 apply with a multiplier: each hit multiplied (rounded up), then the defense comes off; ignoring defenses; heals too', async () => {
  const { cleanMult } = await import('../server/rules.js');
  const { damageText } = await import('../public/format.js');
  const sys = validateSystem(JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8')));
  const a = defaultActorData(sys);
  a.items = [{ name: 'Mail', type: 'armor', pdef: 5, usedSlots: ['torso'] }];
  const d = sanitizeActorData(a, sys);
  const hit = { kind: 'damage', dtype: 'physical', results: [{ total: 21 }, { total: 3 }], sum: 24 };
  const half = applyRoll(sys, d, hit, { mult: 0.5 }).report;
  assert.deepEqual(half.rolls.map((r) => [r.base, r.raw, r.armor, r.dealt]), [[21, 11, 5, 6], [3, 2, 2, 0]]);
  assert.equal(half.dealt, 6); assert.equal(half.mult, 0.5);
  assert.equal(damageText(half, (n) => `took ${n}`), 'took 6 (21×0.5=11−5 + 3×0.5=2−2)');
  assert.equal(applyRoll(sys, d, hit, { mult: 0 }).report.dealt, 0); // immune
  assert.equal(applyRoll(sys, d, hit, { mult: 2 }).report.dealt, 37 + 1); // 42-5 + 6-5
  const raw = applyRoll(sys, d, hit, { ignoreDefense: true }).report;
  assert.equal(raw.dealt, 24); assert.equal(raw.noDefense, true);
  d.hp.cur = 1;
  assert.equal(applyRoll(sys, d, { kind: 'heal', results: [{ total: 3 }], sum: 3 }, { mult: 1.5 }).report.healed, 5);
  assert.deepEqual([cleanMult('x'), cleanMult(''), cleanMult('0'), cleanMult(-2), cleanMult('0.5')], [1, 1, 0, 0, 0.5]);
});

test('pass 5 §5.5 bio fields: added, renamed, deleted; level stays; deleted values are kept in the data', async () => {
  const { formulaUses } = await import('../server/rules.js');
  const base = JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8'));
  const old = validateSystem(base);
  assert.deepEqual(old.bio.map((f) => f.id), ['race', 'class', 'element', 'level']);
  const next = validateSystem({ ...base, bio: [{ id: 'level' }, { id: 'race' }, { id: 'age', label: { fr: 'Âge', en: 'Age' } }], labels: { bio: { level: { fr: 'Rang' } } } });
  assert.deepEqual(next.bio.map((f) => f.id), ['level', 'race', 'age']);
  assert.equal(next.labels.bio.level.fr, 'Rang'); assert.equal(next.labels.bio.level.en, 'Level'); assert.equal(next.labels.bio.age.fr, 'Âge');
  assert.throws(() => validateSystem({ ...base, bio: [{ id: 'race' }] }), /level/);
  assert.throws(() => validateSystem({ ...base, bio: [{ id: 'level' }, { id: 'level' }] }), /twice/);
  assert.throws(() => validateSystem({ ...base, bio: [{ id: 'level' }, { id: 'bad id!' }] }), /letters/);
  const d = sanitizeActorData({ bio: { race: 'Elf', class: 'Mage', element: 'Fire', level: 4 } }, next);
  assert.deepEqual(d.bio, { level: 4, race: 'Elf', age: '', class: 'Mage', element: 'Fire' }); // class and element are no longer fields: kept
  assert.equal(defaultActorData(next).bio.age, '');
  assert.deepEqual(formulaUses(next, 'level'), ['derived maxhp', 'derived maxmp', 'derived maxfav', 'derived act']);
  assert.deepEqual(formulaUses(validateSystem({ ...base, derived: [...base.derived, { id: 'x', formula: 'race + 1' }] }), 'race'), ['derived x']);
  assert.deepEqual(formulaUses(next, 'race'), []);
});

test('pass 5 §5.6 passives in half points: kept as halves, the stat total rounded down', () => {
  const sys = validateSystem(JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8')));
  const d = sanitizeActorData({ stats: { strength: { base: 10, passive: 1.5 }, agility: { base: 10, passive: '0,5' }, focus: { base: 10, passive: 1.3 }, social: { base: 10, passive: -0.5 } } }, sys);
  assert.equal(d.stats.strength.passive, 1.5); assert.equal(d.stats.agility.passive, 0.5); assert.equal(d.stats.focus.passive, 1.5);
  const c = actorContext(sys, d);
  assert.equal(c.stats.strength.total, 11); assert.equal(c.stats.agility.total, 10); assert.equal(c.stats.social.total, 9);
  assert.equal(c.vars.str, 11);
  d.stats.agility.passive = 1;
  assert.equal(actorContext(sys, d).stats.agility.total, 11); // the second half point makes one
});

test('pass 5 §5.7 manual mode, relative: +X / -X (or a formula with a sign) is added to the computed value; a plain value replaces it', async () => {
  const { relativeManual } = await import('../server/rules.js');
  const sys = validateSystem(JSON.parse(readFileSync(new URL('../system/foxyverse.json', import.meta.url), 'utf8')));
  const a = defaultActorData(sys); a.bio.level = 3;
  a.items = [{ name: 'Mail', type: 'armor', pdef: 4, usedSlots: ['torso'] }];
  const base = actorContext(sys, sanitizeActorData(a, sys));
  const withM = (manual) => actorContext(sys, sanitizeActorData({ ...a, manual: { on: true, ...manual } }, sys));
  assert.equal(withM({ maxhp: '+5' }).derived.maxhp, base.derived.maxhp + 5);
  assert.equal(withM({ maxhp: '−5' }).derived.maxhp, base.derived.maxhp - 5); // a typographic minus works too
  assert.equal(withM({ maxhp: '+lvl*2' }).derived.maxhp, base.derived.maxhp + 6);
  assert.equal(withM({ maxhp: 50 }).derived.maxhp, 50);
  assert.equal(withM({ pdef: '-1' }).pdef, 3); assert.equal(withM({ pdef: '-10' }).pdef, 0); // never below the field's minimum
  assert.equal(withM({ act: '+1' }).derived.act, base.derived.act + 1);
  assert.equal(sanitizeActorData({ manual: { on: true, maxhp: '-3' } }, sys).manual.maxhp, '-3');
  assert.equal(sanitizeActorData({ manual: { on: true, maxhp: '+1d6' } }, sys).manual.maxhp, null); // no dice
  assert.equal(sanitizeActorData({ manual: { on: true, maxhp: '12' } }, sys).manual.maxhp, 12);
  assert.equal(relativeManual('+'), null); assert.equal(relativeManual('5'), null);
});
