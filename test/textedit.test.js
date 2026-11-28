// ROADMAP 4 §5.1: the text editor's rules (public/textedit.js is pure).
import test from 'node:test';
import assert from 'node:assert/strict';
import { surround, prefixLines, enterInList, rollTag, insertAt, mergeText } from '../public/textedit.js';

test('toolbar marks wrap the selection, or go in at the caret; the same button takes them off again', () => {
  assert.deepEqual(surround('a word b', 2, 6, '**'), { value: 'a **word** b', start: 4, end: 8 });
  assert.deepEqual(surround('a **word** b', 4, 8, '**'), { value: 'a word b', start: 2, end: 6 });
  assert.deepEqual(surround('a **word** b', 2, 10, '**'), { value: 'a word b', start: 2, end: 6 });
  assert.deepEqual(surround('ab', 1, 1, '__'), { value: 'a____b', start: 3, end: 3 });
  assert.deepEqual(surround('x *y* z', 3, 4, '*'), { value: 'x y z', start: 2, end: 3 });
  assert.deepEqual(surround('x **y** z', 4, 5, '*'), { value: 'x ***y*** z', start: 5, end: 6 }); // italic inside bold, not "un-bold"
});

test('heading, bullet and numbered lines; again takes them off; a bullet list becomes numbered', () => {
  assert.equal(prefixLines('one\ntwo', 0, 7, 'bullet').value, '- one\n- two');
  assert.equal(prefixLines('- one\n- two', 0, 11, 'bullet').value, 'one\ntwo');
  assert.equal(prefixLines('- one\n- two', 0, 11, 'numbered').value, '1. one\n2. two');
  assert.equal(prefixLines('x\ntitle\ny', 3, 3, 'heading').value, 'x\n# title\ny');
});

test('Enter in a list continues it (the next number); on an empty item it leaves the list; elsewhere it is a plain Enter', () => {
  assert.deepEqual(enterInList('- milk', 6), { value: '- milk\n- ', start: 9, end: 9 });
  assert.deepEqual(enterInList('1. eggs', 7), { value: '1. eggs\n2. ', start: 11, end: 11 });
  assert.deepEqual(enterInList('- milk\n- ', 9), { value: '- milk\n', start: 7, end: 7 });
  assert.equal(enterInList('plain', 5), null);
  assert.equal(enterInList('- milk', 3), null); // not at the end of the line
});

test('roll button text and insertion', () => {
  assert.equal(rollTag('pdmg', '2d6', 'Fire'), '[pdmg 2d6 | Fire]');
  assert.equal(rollTag('str', '+2', ''), '[str +2]');
  assert.equal(rollTag('pdmg', '2d6]|x', 'a]b'), '[pdmg 2d6x | ab]'); // no way to break out of the button
  assert.deepEqual(insertAt('ab', 1, 1, 'X'), { value: 'aXb', start: 2, end: 2 });
});

test('merging a shared note: changes on one side are taken, both sides changed keeps both (theirs, then mine), nothing is lost', () => {
  const base = 'title\nline 1\nline 2\nline 3';
  assert.deepEqual(mergeText(base, 'title\nline 1 mine\nline 2\nline 3', 'title\nline 1\nline 2\nline 3 theirs'),
    { text: 'title\nline 1 mine\nline 2\nline 3 theirs', conflicts: 0 });
  const both = mergeText(base, 'title\nline 1 MINE\nline 2\nline 3', 'title\nline 1 THEIRS\nline 2\nline 3');
  assert.equal(both.conflicts, 1);
  assert.equal(both.text, 'title\nline 1 THEIRS\nline 1 MINE\nline 2\nline 3');
  assert.deepEqual(mergeText(base, base + '\nadded by me', base), { text: base + '\nadded by me', conflicts: 0 });
  assert.deepEqual(mergeText('', 'mine', ''), { text: 'mine', conflicts: 0 });
  assert.equal(mergeText(base, 'x', 'y').conflicts, 1);
});
