// Display rules of the page (public/format.js is pure, so it runs here).
import test from 'node:test';
import assert from 'node:assert/strict';
import { signed, tierLabel, damageDetail, damageText, matchesSearch } from '../public/format.js';
import { isTokenDead } from '../public/vision.js';
import { DEAD_ALPHA } from '../public/map.js';

test('1.2 talent tiers are shown as signed maluses: T0 -0, T1 -1, T2 -3, T3 -5, T4 -10', () => {
  const tiers = { 1: -1, 2: -3, 3: -5, 4: -10 };
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => tierLabel(tiers, n)), ['T0 -0', 'T1 -1', 'T2 -3', 'T3 -5', 'T4 -10']);
  assert.equal(signed(-4), '-4'); assert.equal(signed(2), '+2'); assert.equal(signed(0), '-0');
});

test('1.1 an application gives the total received, then each roll with the armor taken off it', () => {
  const took = (n) => `a pris ${n} dégâts`;
  assert.equal(damageText({ dealt: 25, rolls: [{ raw: 20, armor: 5, dealt: 15 }, { raw: 15, armor: 5, dealt: 10 }] }, took), 'a pris 25 dégâts (20−5 + 15−5)');
  assert.equal(damageText({ dealt: 6, rolls: [{ raw: 6, armor: 0, dealt: 6 }] }, took), 'a pris 6 dégâts'); // one roll, no armor: nothing to explain
  assert.equal(damageDetail([{ raw: 6, armor: 0, dealt: 6 }, { raw: 2, armor: 0, dealt: 2 }]), '6 + 2');
  assert.equal(damageDetail([{ raw: 3, armor: 3, dealt: 0 }, { raw: 9, armor: 3, dealt: 6 }]), '3−3 + 9−3');
  assert.equal(damageText({ dealt: 4 }, took), 'a pris 4 dégâts'); // applications saved before the detail existed
});

test('1.5 compendium search: live name filter, case and accents ignored', () => {
  assert.ok(matchesSearch('Épée longue', 'epee')); assert.ok(matchesSearch('Épée longue', 'LONG'));
  assert.ok(!matchesSearch('Bouclier', 'epee')); assert.ok(matchesSearch('Bouclier', '  '));
});

test('1.8 a dead token: 50 % opacity, forced by the GM or from the sheet HP', () => {
  assert.equal(DEAD_ALPHA, 0.5);
  assert.equal(isTokenDead({ life: 'auto' }, 0), true); assert.equal(isTokenDead({ life: 'auto' }, 3), false);
  assert.equal(isTokenDead({ life: 'alive' }, -2), false); assert.equal(isTokenDead({ life: 'dead' }, 10), true);
  assert.equal(isTokenDead({ life: 'auto', dead: true }), true); // no sheet on this page: what the server says
});

test('ROADMAP 4 §4.4 quick modifier buttons add to the modifier; §4.2 the sheet search looks in names and aliases', async () => {
  const { bumpMod, MOD_STEPS, sheetMatches } = await import('../public/format.js');
  assert.equal(bumpMod('', 3), '+3');
  assert.equal(bumpMod('+3', -5), '-2');
  assert.equal(bumpMod('-2', 2), '');
  assert.equal(bumpMod('1d4', 5), '1d4+5');
  assert.equal(bumpMod('1d4', -1), '1d4-1');
  assert.deepEqual(MOD_STEPS, [-10, -5, -3, -1, 1, 3, 5, 10]);
  assert.ok(sheetMatches({ name: 'Gwendoline', alias: 'Gwen' }, 'doli'));
  assert.ok(sheetMatches({ name: 'Le Roi', alias: 'Roi' }, '@roi'));
  assert.ok(!sheetMatches({ name: 'Le Roi', alias: 'Roi' }, 'gwen'));
});

test('ROADMAP 4 §7.1 compendium order: A to Z, Z to A (accents ignored), newest or oldest first', async () => {
  const { sortEntries } = await import('../public/format.js');
  const list = [{ name: 'épée', created: 2 }, { title: 'Arc', created: 3 }, { name: 'dague', created: 1 }];
  const names = (l) => l.map((x) => x.name ?? x.title);
  assert.deepEqual(names(sortEntries(list, 'az')), ['Arc', 'dague', 'épée']);
  assert.deepEqual(names(sortEntries(list, 'za')), ['épée', 'dague', 'Arc']);
  assert.deepEqual(names(sortEntries(list, 'new')), ['Arc', 'épée', 'dague']);
  assert.deepEqual(names(sortEntries(list, 'old')), ['dague', 'épée', 'Arc']);
  assert.equal(list[0].name, 'épée'); // the list itself is not changed
});

test('pass 5 §4.2 chat timestamps: the time today, the day before, the year when it is another one', async () => {
  const { stampText } = await import('../public/format.js');
  const now = new Date(2026, 11, 13, 18, 0).getTime();
  assert.equal(stampText(new Date(2026, 11, 13, 9, 5).getTime(), now), '09:05');
  assert.equal(stampText(new Date(2026, 11, 12, 23, 59).getTime(), now, 'fr'), '12/12 23:59');
  assert.equal(stampText(new Date(2026, 11, 12, 23, 59).getTime(), now, 'en'), 'Dec 12 23:59');
  assert.equal(stampText(new Date(2025, 0, 2, 8, 0).getTime(), now, 'fr'), '02/01/2025 08:00');
});

test('pass 5 §4.5 a roll card shows the label and the type of the roll', async () => {
  const { rollHeading } = await import('../public/format.js');
  assert.equal(rollHeading({ label: "Coup d'épée", title: 'Dégâts physiques' }), "Coup d'épée — Dégâts physiques");
  assert.equal(rollHeading({ label: '', title: 'Force' }), 'Force');
  assert.equal(rollHeading({ label: 'force', title: 'Force' }), 'force');
});

test('pass 5 §5.1 the modifier buttons: one at a time, a second click turns it off, the free field adds to it', async () => {
  const { pickStep, rollModifier, MOD_BONUS, MOD_MALUS } = await import('../public/format.js');
  assert.deepEqual(MOD_BONUS, [-1, -3, -5, -10]); assert.deepEqual(MOD_MALUS, [1, 3, 5, 10]);
  assert.equal(pickStep(0, -3), -3); assert.equal(pickStep(-3, 5), 5); assert.equal(pickStep(5, 5), 0);
  assert.equal(rollModifier(0, ''), ''); assert.equal(rollModifier(-3, ''), '-3'); assert.equal(rollModifier(5, ''), '+5');
  assert.equal(rollModifier(-3, '+2'), '-1'); assert.equal(rollModifier(-3, '3'), '');
  assert.equal(rollModifier(0, '+str'), '+str'); assert.equal(rollModifier(3, 'str'), '+3+str'); assert.equal(rollModifier(-1, '-1d4'), '-1-1d4');
});
