// Pass 5 §5.8: roll statistics (server/rollstats.js, pure).
import test from 'node:test';
import assert from 'node:assert/strict';
import { rollRows, rowMatches, rollStats } from '../server/rollstats.js';

const card = (type, kind, results) => ({ t: 'roll', type, kind, label: '', title: type, formula: '1d20', results });
const r20 = (first, total, outcome) => ({ total, dice: [{ count: 1, faces: 20, results: [first] }], ...(outcome ? { outcome } : {}) });

test('a roll card makes one row per result, with its first die', () => {
  const rows = rollRows(card('pdmg', 'damage', [r20(3, 5), { total: 4, dice: [{ count: 0, faces: 6, results: [] }, { count: 1, faces: 6, results: [4] }] }]), { tableId: 1, chatId: 9, ts: 100, userId: 2, userName: 'Pip', actorId: 7, actorName: 'Hero' });
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].first, rows[0].faces, rows[0].total, rows[0].chat_id], [3, 20, 5, 9]);
  assert.deepEqual([rows[1].first, rows[1].faces], [4, 6]);
  assert.deepEqual(rollRows({ t: 'text' }, {}), []);
});

test('filters: dates, player, sheet, type', () => {
  const row = { ts: 50, user_id: 2, actor_id: 7, type: 'str' };
  assert.ok(rowMatches(row, {}));
  assert.ok(rowMatches(row, { from: 50, to: 50, userId: 2, actorId: 7, type: 'str' }));
  assert.ok(!rowMatches(row, { from: 51 })); assert.ok(!rowMatches(row, { to: 49 }));
  assert.ok(!rowMatches(row, { userId: 3 })); assert.ok(!rowMatches(row, { actorId: 1 })); assert.ok(!rowMatches(row, { type: 'agi' }));
});

test('statistics: count, average, the first die\'s results, rates of the stat checks', () => {
  const meta = { tableId: 1, ts: 1 };
  const rows = [
    ...rollRows(card('strength', 'stat', [r20(1, 1, 'critSuccess'), r20(10, 10, 'success'), r20(15, 15, 'failure'), r20(20, 20, 'critFailure')]), meta),
    ...rollRows(card('roll', 'generic', [r20(10, 12)]), { ...meta, reroll: true }),
  ];
  const s = rollStats(rows);
  assert.equal(s.count, 5); assert.equal(s.average, 11.6); assert.equal(s.rerolls, 1);
  assert.equal(s.firstDice[0].faces, 20); assert.equal(s.firstDice[0].count, 5); assert.deepEqual(s.firstDice[0].counts, { 1: 1, 10: 2, 15: 1, 20: 1 });
  assert.equal(s.firstDice[0].average, 11.2); assert.equal(s.firstDice[0].expected, 10.5);
  assert.deepEqual(s.checks, { count: 4, success: 50, failure: 50, critSuccess: 25, critFailure: 25 });
  assert.deepEqual(rollStats([]).checks, { count: 0, success: 0, failure: 0, critSuccess: 0, critFailure: 0 });
});
