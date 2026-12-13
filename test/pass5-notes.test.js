// Pass 5 §1.1: saving the shared notes doubled them. The editor follows a newer text when nothing was typed (pure, textedit.js),
// and a one-time migration repairs notes that are only the same block said N times (anything less certain is only logged).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { editorFollow, repeatedBlock, looksDoubled, mergeText } from '../public/textedit.js';
import { startServer } from './helpers.js';

test('an untouched editor follows the newer text; an editor opened on an empty text goes back to reading; a typed draft stays', () => {
  // the bug: opened by itself on an empty note, somebody saves "A\nB", the page shows it in the editor over the empty base
  assert.equal(editorFollow({ base: '', draft: null, auto: true }, 'A\nB'), 'read');
  assert.equal(editorFollow({ base: 'A', draft: null, auto: false }, 'A\nB'), 'rebase');
  assert.equal(editorFollow({ base: 'A', draft: 'A', auto: false }, 'A\nB'), 'rebase'); // opened with ✎, nothing typed yet
  assert.equal(editorFollow({ base: '', draft: null, auto: true }, ''), 'keep');
  assert.equal(editorFollow({ base: 'A', draft: 'A\nmine', auto: false }, 'A\nB'), 'keep'); // typed: saving merges
  // what saving did before: a merge over the wrong (empty) base doubles the text
  assert.equal(mergeText('', 'A\nB\nC', 'A\nB').text, 'A\nB\nA\nB\nC');
  assert.equal(mergeText('A\nB', 'A\nB\nC', 'A\nB').text, 'A\nB\nC'); // over the right base: nothing doubled
});

test('repeatedBlock: only a text that is whole copies of one block of 2+ lines', () => {
  assert.equal(repeatedBlock('Buy rope\nAsk the innkeeper'), null);                      // a plain note
  assert.deepEqual(repeatedBlock('a\nb\na\nb'), { block: 'a\nb', times: 2 });            // doubled
  assert.deepEqual(repeatedBlock('a\nb\nc\na\nb\nc\na\nb\nc'), { block: 'a\nb\nc', times: 3 }); // three times
  assert.deepEqual(repeatedBlock('a\n\nb\na\n\nb'), { block: 'a\n\nb', times: 2 });      // blank lines inside the block
  assert.equal(repeatedBlock('- potion\n- potion'), null);   // the same line twice, meant so
  assert.equal(repeatedBlock('Gold: 10\nnote\nGold: 10'), null); // the same line twice in a note
  assert.equal(repeatedBlock('a\nb\na\nb\nc'), null);       // copies and more: not certain
  assert.equal(repeatedBlock('a\nb\na\nB'), null);          // slightly different
  assert.equal(repeatedBlock('\n\n\n'), null); assert.equal(repeatedBlock(''), null);
  assert.equal(looksDoubled('a\nb\na\nb\nc'), true);        // listed for a look by hand
  assert.equal(looksDoubled('Hello\nHello'), true);
  assert.equal(looksDoubled('a\nb\na\nb'), false);          // repaired, not listed
  assert.equal(looksDoubled('Gold: 10\nnote\nGold: 10'), false);
  assert.equal(looksDoubled('a\nb\na\nB'), false);
});

test('migration: doubled notes keep one copy, once; doubtful ones are left as they are and logged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'foxy-notes-'));
  try {
    const one = await startServer({ DATA_DIR: dir });
    await one.call('POST', '/admin/api/tables', { slug: 'n5' });
    await one.stop();
    const db = new DatabaseSync(join(dir, 'foxy.db'));
    const tid = db.prepare("SELECT id FROM game_tables WHERE slug = 'n5'").get().id;
    const put = db.prepare('INSERT OR REPLACE INTO notes (table_id, owner, body, rev, updated) VALUES (?,?,?,1,1)');
    put.run(tid, 'shared', 'a\nb\na\nb\na\nb');  // three times
    put.run(tid, 'gm', 'plan\nmore\nplan\nmore'); // twice
    put.run(tid, 'slot:1', 'x\ny\nx\ny\nz');      // partial: left, logged
    put.run(tid, 'slot:2', 'Hello\nHello');       // the same line twice: left, logged
    put.run(tid, 'slot:3', 'simple note');
    db.prepare("DELETE FROM settings WHERE key = 'r5notesDedup'").run();
    db.close();
    const two = await startServer({ DATA_DIR: dir });
    const notes = (await two.call('GET', '/admin/api/t/n5/notes')).body;
    assert.equal(notes.shared.body, 'a\nb'); assert.equal(notes.mine.body, 'plan\nmore');
    assert.match(two.logs(), /Notes repaired \(doubled by the 0\.5 notes bug\): 2\./);
    assert.match(two.logs(), /check them by hand\): table "n5", notes of player slot 1; table "n5", notes of player slot 2\./);
    await two.stop();
    const check = new DatabaseSync(join(dir, 'foxy.db'));
    assert.equal(check.prepare("SELECT body FROM notes WHERE owner = 'slot:1'").get().body, 'x\ny\nx\ny\nz');
    assert.equal(check.prepare("SELECT body FROM notes WHERE owner = 'slot:3'").get().body, 'simple note');
    check.prepare("UPDATE notes SET body = 'k\nl\nk\nl' WHERE owner = 'shared'").run(); // doubled again later: not touched, it ran once
    check.close();
    const three = await startServer({ DATA_DIR: dir });
    assert.equal((await three.call('GET', '/admin/api/t/n5/notes')).body.shared.body, 'k\nl\nk\nl');
    assert.doesNotMatch(three.logs(), /Notes repaired/);
    await three.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
