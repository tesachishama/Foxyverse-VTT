import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, accessSync, constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSystem, ACT_FORMULA, withCurrentActions, withoutBonact, legacyMoveSpeed, formulaUses } from './rules.js';
import { uniqueAlias } from './narration.js';
import { repeatedBlock, looksDoubled } from '../public/textedit.js';
import { rollRows } from './rollstats.js';

export const DATA_DIR = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const UPLOAD_DIR = join(DATA_DIR, 'uploads');
try {
  mkdirSync(UPLOAD_DIR, { recursive: true });
  accessSync(DATA_DIR, constants.W_OK);
} catch (e) {
  console.error(`\nFoxyverse VTT cannot write to its data folder ${DATA_DIR} (${e.code}).\n` +
    `If this is a Docker bind mount, give it to the container user (uid 1000, "node"):\n  sudo chown -R 1000:1000 <your data folder>\n` +
    `or use a named volume instead (the default in docker-compose.yml).\n`);
  process.exit(1);
}

export const db = new DatabaseSync(join(DATA_DIR, 'foxy.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
-- users / sessions are v1 accounts, unused since v2 (kept so old foreign keys stay valid).
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'player', color TEXT NOT NULL DEFAULT '#eba5ff', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scenes (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, image TEXT, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
  grid INTEGER NOT NULL DEFAULT 70, ox INTEGER NOT NULL DEFAULT 0, oy INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS actors (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  data TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (
  id INTEGER PRIMARY KEY, scene_id INTEGER NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, name TEXT NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL, size REAL NOT NULL DEFAULT 1, image TEXT, color TEXT NOT NULL DEFAULT '#eba5ff',
  actor_id INTEGER REFERENCES actors(id) ON DELETE SET NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY, user_id INTEGER, user_name TEXT NOT NULL, actor_id INTEGER, whisper TEXT,
  body TEXT NOT NULL, ts INTEGER NOT NULL);
`);

// Additive migrations so databases created by earlier versions keep working. Returns true when the column was just added.
function addColumn(table, name, ddl) {
  if (db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  return true;
}
addColumn('scenes', 'fog', 'INTEGER NOT NULL DEFAULT 0');
addColumn('scenes', 'dark', 'INTEGER NOT NULL DEFAULT 0');
addColumn('scenes', 'walls', "TEXT NOT NULL DEFAULT '[]'");
addColumn('scenes', 'lights', "TEXT NOT NULL DEFAULT '[]'");
addColumn('scenes', 'reveal', "TEXT NOT NULL DEFAULT '[]'");
addColumn('tokens', 'vision', 'REAL NOT NULL DEFAULT 100'); // cells; 0 = no vision (see the "vision100" migration below)
addColumn('tokens', 'light', 'REAL NOT NULL DEFAULT 0');
addColumn('tokens', 'sight', 'INTEGER NOT NULL DEFAULT 0');
addColumn('tokens', 'life', "TEXT NOT NULL DEFAULT 'auto'"); // auto (from the sheet's HP) | dead | alive: the GM can force the look
db.exec(`
CREATE TABLE IF NOT EXISTS sounds (id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, loop INTEGER NOT NULL DEFAULT 0, volume REAL NOT NULL DEFAULT 1, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS journals (id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', image TEXT, visibility TEXT NOT NULL DEFAULT '"gm"', created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS compendium (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL);
`);

const DEFAULT_SYSTEM_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'system', 'foxyverse.json');
export const loadDefaultSystem = () => validateSystem(JSON.parse(readFileSync(DEFAULT_SYSTEM_PATH, 'utf8')));

// ---- tables (v2): a table is one game "save": its own scenes, sheets, chat, journals, sounds, compendium, rules and players.
// Scenes with no table_id are the GM's map library (outside any table).
db.exec(`
CREATE TABLE IF NOT EXISTS game_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, listed INTEGER NOT NULL DEFAULT 1,
  system TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, table_id INTEGER NOT NULL REFERENCES game_tables(id) ON DELETE CASCADE,
  name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#eba5ff', session TEXT, seen INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS actor_perms (
  actor_id INTEGER NOT NULL REFERENCES actors(id) ON DELETE CASCADE, slot_id INTEGER NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  level TEXT NOT NULL, PRIMARY KEY (actor_id, slot_id));
`);
const OWNED = ['scenes', 'actors', 'chat', 'journals', 'sounds', 'compendium'];
const added = OWNED.map((t) => addColumn(t, 'table_id', 'INTEGER REFERENCES game_tables(id) ON DELETE CASCADE')).some(Boolean);
for (const t of OWNED) db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_table ON ${t}(table_id)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_slots_table ON slots(table_id)');

// v1 -> v2: everything was global. It all moves into a first table "test"; v1 accounts are not kept (no GM accounts any more,
// players pick a slot the GM creates).
if (added && OWNED.some((t) => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get())) {
  const legacy = db.prepare('SELECT value FROM settings WHERE key = ?').get('system');
  let sys; try { sys = legacy ? validateSystem(JSON.parse(legacy.value)) : loadDefaultSystem(); } catch { sys = loadDefaultSystem(); }
  db.exec('BEGIN');
  const id = Number(db.prepare('INSERT INTO game_tables (slug, name, listed, system, created) VALUES (?,?,?,?,?)').run('test', 'test', 1, JSON.stringify(sys), Date.now()).lastInsertRowid);
  for (const t of OWNED) db.prepare(`UPDATE ${t} SET table_id = ? WHERE table_id IS NULL`).run(id);
  db.exec('UPDATE actors SET owner_id = NULL; DELETE FROM sessions; DELETE FROM users;');
  db.exec('COMMIT');
  console.log('Migrated v1 data into the table "test".');
}

// ---- v2 Phase B: campaigns (reference tags across tables), a library of saved systems, a richer compendium.
db.exec(`
CREATE TABLE IF NOT EXISTS systems (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, system_id INTEGER REFERENCES systems(id) ON DELETE SET NULL, created INTEGER NOT NULL);
`);
const CAMPAIGN = 'INTEGER REFERENCES campaigns(id) ON DELETE SET NULL';
addColumn('game_tables', 'campaign_id', CAMPAIGN);
addColumn('actors', 'campaign_id', CAMPAIGN);
addColumn('actors', 'shown', 'INTEGER NOT NULL DEFAULT 0');        // listed to players in the compendium's NPC list (name + picture only)
addColumn('compendium', 'campaign_id', CAMPAIGN);
const richer = addColumn('compendium', 'visible', 'INTEGER NOT NULL DEFAULT 0'); // the GM's "show" toggle
addColumn('compendium', 'auto', 'INTEGER NOT NULL DEFAULT 0');      // created from a sheet and not touched by the GM since
addColumn('compendium', 'updated', 'INTEGER NOT NULL DEFAULT 0');
addColumn('compendium', 'source_id', 'INTEGER');                     // copied from this entry (no foreign key: the original may go)
addColumn('compendium', 'source_updated', 'INTEGER');                // ...as it was at that time
if (richer) {
  // NPCs are sheets now and talents stay on sheets: their old compendium entries go.
  db.exec("DELETE FROM compendium WHERE kind NOT IN ('item', 'spell'); UPDATE compendium SET updated = created;");
}

// ---- ROADMAP 2: "@" aliases (no spaces, unique per table, GM-only). alias_auto: still follows the sheet's name.
addColumn('actors', 'alias', 'TEXT');
addColumn('journals', 'campaign_id', CAMPAIGN);
// ROADMAP 3 §4.2: sounds in groups and sub-groups, with tags. Existing sounds land in "No group" (the empty group).
addColumn('sounds', 'grp', "TEXT NOT NULL DEFAULT ''");
addColumn('sounds', 'subgrp', "TEXT NOT NULL DEFAULT ''");
addColumn('sounds', 'tags', "TEXT NOT NULL DEFAULT '[]'"); // ROADMAP 3 §3.1: a journal entry belongs to a table (or none) and to a campaign (optional)
addColumn('sounds', 'live', 'INTEGER NOT NULL DEFAULT 0'); // ROADMAP 4 §8: a YouTube live stream (a radio), relayed by ffmpeg, never downloaded
addColumn('sounds', 'origin', 'TEXT'); // the YouTube link a downloaded sound came from
addColumn('actors', 'alias_auto', 'INTEGER NOT NULL DEFAULT 1');
for (const a of db.prepare('SELECT id, table_id, name FROM actors WHERE alias IS NULL ORDER BY id').all()) {
  const taken = db.prepare('SELECT alias FROM actors WHERE table_id IS ? AND alias IS NOT NULL').all(a.table_id).map((r) => r.alias);
  db.prepare('UPDATE actors SET alias = ? WHERE id = ?').run(uniqueAlias(a.name, taken), a.id);
}

// ---- ROADMAP 2 §4: vision. Scene options "shared vision" and exploration memory; what each player slot has explored per scene.
addColumn('scenes', 'shared', 'INTEGER NOT NULL DEFAULT 0');
addColumn('scenes', 'explore', 'INTEGER NOT NULL DEFAULT 1');
db.exec(`CREATE TABLE IF NOT EXISTS explored (
  scene_id INTEGER NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, slot_id INTEGER NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
  cols INTEGER NOT NULL, rows INTEGER NOT NULL, bits BLOB NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (scene_id, slot_id))`);
addColumn('scenes', 'tps', "TEXT NOT NULL DEFAULT '[]'"); // teleport cells [{ id, x, y, group }] (public/tp.js)
addColumn('explored', 'color', 'BLOB'); // the half cells seen in colour (the others were seen only through darkvision: they stay black and white)
// notes (ROADMAP 4 §5.2): owner 'shared' (every player and the GM), 'gm' (the GM's private notes), 'slot:<id>' (a player's private notes).
// rev goes up on every save: the shared notes are only saved over the version the page started from (no silent overwrite).
db.exec(`CREATE TABLE IF NOT EXISTS notes (table_id INTEGER NOT NULL REFERENCES game_tables(id) ON DELETE CASCADE, owner TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', rev INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0, by_name TEXT, PRIMARY KEY (table_id, owner))`);
// 0.6.0: a bug doubled the shared notes (an editor that had opened on an empty text "merged" the text with itself on save). Repair, once:
// a note that is only the same block (2+ lines) said N times keeps one copy. Anything less certain is only listed in the log, never changed.
export function repairDoubledNotes(database) {
  if (database.prepare("SELECT 1 FROM settings WHERE key = 'r5notesDedup'").get()) return null;
  let repaired = 0; const doubtful = [];
  database.exec('BEGIN');
  for (const n of database.prepare('SELECT n.table_id, n.owner, n.body, t.slug FROM notes n LEFT JOIN game_tables t ON t.id = n.table_id').all()) {
    const r = repeatedBlock(n.body);
    if (r) { database.prepare('UPDATE notes SET body = ? WHERE table_id = ? AND owner = ?').run(r.block, n.table_id, n.owner); repaired++; }
    else if (looksDoubled(n.body)) doubtful.push(`table "${n.slug}", ${n.owner === 'shared' ? 'shared notes' : n.owner === 'gm' ? "GM's notes" : `notes of player slot ${n.owner.slice(5)}`}`);
  }
  database.prepare("INSERT INTO settings (key, value) VALUES ('r5notesDedup', '1')").run();
  database.exec('COMMIT');
  console.log(`Notes repaired (doubled by the 0.5 notes bug): ${repaired}.`);
  if (doubtful.length) console.log(`Notes that may have been doubled but were left as they are (check them by hand): ${doubtful.join('; ')}.`);
  return { repaired, doubtful };
}
repairDoubledNotes(db);
// ROADMAP 4 §6: a scene without a drawn grid (it still works the same), several background images (switched by the GM), the tokens' order
// (front / back), and the GM's freeze (players cannot move their tokens)
addColumn('scenes', 'nogrid', 'INTEGER NOT NULL DEFAULT 0');
addColumn('scenes', 'images', "TEXT NOT NULL DEFAULT '[]'");
addColumn('tokens', 'z', 'REAL NOT NULL DEFAULT 0');
addColumn('game_tables', 'frozen', 'INTEGER NOT NULL DEFAULT 0');
// A token vision of 0 used to mean "unlimited"; now 0 is "no vision". Existing tokens at 0 become 100 cells (once).
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'vision100'").get()) {
  db.exec("UPDATE tokens SET vision = 100 WHERE vision = 0; INSERT INTO settings (key, value) VALUES ('vision100', '1');");
}

// ---- ROADMAP 3 §2.1: "elemental" is gone (optional rule modules will come later). The default formulas lose it, but only where a
// formula is still exactly the old default (a formula the GM changed is never touched; an unknown variable is 0 anyway, so old
// formulas keep working). A table where a sheet was ticked "elemental" keeps its rules as they are, and the log says so. Once.
export const OLD_DEFAULTS = { maxhp: 'con*(lvl+1)*(1-elemental) + elemental', maxmp: '((int+foc)*3+lvl^2)/4 + elemental*(con*(lvl+1)-1)*3/4' };
export const NEW_DEFAULTS = { maxhp: 'con*(lvl+1)', maxmp: '((int+foc)*3+lvl^2)/4' };
/** The system with the old default formulas replaced (a new object), or null when nothing changes. */
export function withoutElemental(sys) {
  let changed = false;
  const derived = (sys?.derived ?? []).map((d) => (OLD_DEFAULTS[d.id] !== undefined && d.formula === OLD_DEFAULTS[d.id] ? ((changed = true), { ...d, formula: NEW_DEFAULTS[d.id] }) : d));
  return changed ? { ...sys, derived } : null;
}
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'r3noElemental'").get()) {
  db.exec('BEGIN');
  for (const t of db.prepare('SELECT id, slug, system FROM game_tables').all()) {
    let sys; try { sys = JSON.parse(t.system); } catch { continue; }
    const next = withoutElemental(sys); if (!next) continue;
    const elementals = db.prepare('SELECT name, data FROM actors WHERE table_id = ?').all(t.id).filter((a) => { try { return JSON.parse(a.data).elemental === true; } catch { return false; } });
    if (elementals.length) { console.log(`Table "${t.slug}": rules not migrated (no more "elemental"), because these sheets were elemental: ${elementals.map((a) => a.name).join(', ')}. Edit its HP / mana formulas by hand if needed.`); continue; }
    db.prepare('UPDATE game_tables SET system = ? WHERE id = ?').run(JSON.stringify(next), t.id);
    console.log(`Table "${t.slug}": default HP / mana formulas updated (no more "elemental").`);
  }
  for (const s of db.prepare('SELECT id, data FROM systems').all()) { // saved systems (library) too: they have no sheets
    let sys; try { sys = JSON.parse(s.data); } catch { continue; }
    const next = withoutElemental(sys); if (next) db.prepare('UPDATE systems SET data = ? WHERE id = ?').run(JSON.stringify(next), s.id);
  }
  db.prepare("INSERT INTO settings (key, value) VALUES ('r3noElemental', '1')").run();
  db.exec('COMMIT');
}

// ---- 0.6.0: the default actions formula becomes max(1, lvl\5) + agi\10 + bonact (the minimum of 1 is on the level part only). Each table
// has its own copy of the rules: the formula changes only where it is still exactly the old default (an edited formula is never touched). Once.
export const OLD_ACT = 'max(1, lvl\\5 + agi\\10) + bonact', NEW_ACT = 'max(1, lvl\\5) + agi\\10 + bonact';
/** The system with the old default actions formula replaced (a new object), or null when nothing changes. */
export function withNewActions(sys) {
  if (!(sys?.derived ?? []).some((d) => d.id === 'act' && d.formula === OLD_ACT)) return null;
  return { ...sys, derived: sys.derived.map((d) => (d.id === 'act' && d.formula === OLD_ACT ? { ...d, formula: NEW_ACT } : d)) };
}
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'r5actions'").get()) {
  db.exec('BEGIN');
  for (const t of db.prepare('SELECT id, slug, system FROM game_tables').all()) {
    let sys; try { sys = JSON.parse(t.system); } catch { continue; }
    const next = withNewActions(sys); if (!next) continue;
    db.prepare('UPDATE game_tables SET system = ? WHERE id = ?').run(JSON.stringify(next), t.id);
    console.log(`Table "${t.slug}": default actions formula updated to ${NEW_ACT}.`);
  }
  for (const s of db.prepare('SELECT id, data FROM systems').all()) { // saved systems (library) too
    let sys; try { sys = JSON.parse(s.data); } catch { continue; }
    const next = withNewActions(sys); if (next) db.prepare('UPDATE systems SET data = ? WHERE id = ?').run(JSON.stringify(next), s.id);
  }
  db.prepare("INSERT INTO settings (key, value) VALUES ('r5actions', '1')").run();
  db.exec('COMMIT');
}

// pass 5 §3.6-3.8: journal entries pinned on a map (scene "pins"), a default token size for journal entries, and who sees an NPC token's HP bar
addColumn('scenes', 'pins', "TEXT NOT NULL DEFAULT '[]'");
addColumn('journals', 'token_size', 'REAL NOT NULL DEFAULT 1');
addColumn('tokens', 'hpbar', "TEXT NOT NULL DEFAULT 'gm'"); // 'gm' (GM only, and players who can see the sheet) | 'all'
// pass 5 §3.3: a map of the library (a scene outside tables) can belong to one or more campaigns
db.exec(`CREATE TABLE IF NOT EXISTS scene_campaigns (scene_id INTEGER NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, PRIMARY KEY (scene_id, campaign_id))`);

// pass 5 §5.8: every roll result, recorded when rolled (server/rollstats.js); kept with the table, not with the chat message (a roll deleted
// from the chat stays in the statistics). chat_id has no foreign key on purpose.
db.exec(`CREATE TABLE IF NOT EXISTS rolls (id INTEGER PRIMARY KEY, table_id INTEGER NOT NULL REFERENCES game_tables(id) ON DELETE CASCADE,
  chat_id INTEGER, ts INTEGER NOT NULL, user_id INTEGER, user_name TEXT NOT NULL DEFAULT '', actor_id INTEGER, actor_name TEXT,
  type TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '', formula TEXT NOT NULL DEFAULT '',
  total REAL NOT NULL DEFAULT 0, first INTEGER, faces INTEGER, outcome TEXT, reroll INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_rolls_table ON rolls(table_id, ts);
CREATE INDEX IF NOT EXISTS idx_rolls_chat ON rolls(chat_id);`);
const ROLL_COLS = ['table_id', 'chat_id', 'ts', 'user_id', 'user_name', 'actor_id', 'actor_name', 'type', 'kind', 'label', 'formula', 'total', 'first', 'faces', 'outcome', 'reroll'];
const rollCols = (database) => { const have = new Set(database.prepare('PRAGMA table_info(rolls)').all().map((c) => c.name)); return [...ROLL_COLS, ...['whisper', 'attempt'].filter((k) => have.has(k))]; };
/** Record roll rows (rollstats.rollRows). */
export function insertRolls(database, rows) {
  const cols = rollCols(database), ins = database.prepare(`INSERT INTO rolls (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`);
  for (const r of rows) ins.run(...cols.map((k) => r[k] ?? (k === 'whisper' || k === 'attempt' ? 0 : null)));
  return rows.length;
}
/** The roll rows a chat message makes, with the sheet's current name when it still exists. */
export function rowsOfChat(database, m) {
  let body; try { body = JSON.parse(m.body); } catch { return []; }
  if (body?.t !== 'roll') return [];
  const actor = m.actor_id ? database.prepare('SELECT name FROM actors WHERE id = ?').get(m.actor_id) : null;
  return rollRows(body, { tableId: m.table_id, chatId: m.id, ts: m.ts, userId: m.user_id, userName: m.user_name, actorId: m.actor_id, actorName: actor?.name ?? body.actorName ?? null, reroll: (body.rerolls ?? 0) > 0, whisper: !!m.whisper, attempt: body.rerolls ?? 0 });
}
/**
 * Once (pass 5 §5.8): the rolls already in the chats fill the statistics. Idempotent: a chat message that already has rows is skipped,
 * so running it again adds nothing. Returns how many rows were added.
 */
export function fillRollsFromChat(database, { force = false } = {}) {
  if (!force && database.prepare("SELECT 1 FROM settings WHERE key = 'r6rollStats'").get()) return 0;
  let n = 0;
  database.exec('BEGIN');
  try {
    const has = database.prepare('SELECT 1 FROM rolls WHERE chat_id = ? LIMIT 1');
    for (const m of database.prepare("SELECT * FROM chat WHERE table_id IS NOT NULL AND body LIKE '%\"t\":\"roll\"%' ORDER BY id").all()) {
      if (has.get(m.id)) continue;
      n += insertRolls(database, rowsOfChat(database, m));
    }
    database.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('r6rollStats', '1')").run();
    database.exec('COMMIT');
  } catch (e) { database.exec('ROLLBACK'); throw e; }
  if (n) console.log(`Roll statistics: ${n} rolls taken from the chat history.`);
  return n;
}
fillRollsFromChat(db);

// ---- 0.6.4: (1) the default actions formula becomes max(1, lvl\5 + agi\10) where it is still one of the earlier defaults (an edited one is
// never touched; if it still reads bonact, the log says so and the sheets show a clear error); (2) the sheets' actions bonus (bonact) is
// gone: a bonus other than 0 becomes a relative manual value "+bonact" on the actions (added to the one there); (3) the token speed leaves
// the rules for the table's settings: a speed that was changed is kept, the old default (6) becomes the new one (2.5). Once.
addColumn('game_tables', 'move_speed', 'REAL NOT NULL DEFAULT 2.5');
/** Run the 0.6.4 migration (once: the settings key r7actions). Returns what changed, for the tests. */
export function migrate064(database) {
  if (database.prepare("SELECT 1 FROM settings WHERE key = 'r7actions'").get()) return null;
  const out = { tables: 0, systems: 0, sheets: 0 };
  database.exec('BEGIN');
  try {
    for (const t of database.prepare('SELECT id, slug, system FROM game_tables').all()) {
      let sys; try { sys = JSON.parse(t.system); } catch { continue; }
      const speed = legacyMoveSpeed(sys), next = { ...(withCurrentActions(sys) ?? sys) };
      if (next !== sys && next.derived !== sys.derived) console.log(`Table "${t.slug}": default actions formula updated to ${ACT_FORMULA}.`);
      delete next.moveSpeed;
      database.prepare('UPDATE game_tables SET system = ?, move_speed = ? WHERE id = ?').run(JSON.stringify(next), speed, t.id);
      if (sys.moveSpeed != null && speed !== 2.5) console.log(`Table "${t.slug}": token speed ${speed} cells a second kept (now in the table's settings).`);
      if (formulaUses(next, 'bonact').length || formulaUses(next, 'actbon').length) console.log(`Table "${t.slug}": a formula of its rules still uses "bonact", which no longer exists (${[...formulaUses(next, 'bonact'), ...formulaUses(next, 'actbon')].join(', ')}): edit it in the System tab (sheets show an error until then).`);
      out.tables++;
    }
    for (const s of database.prepare('SELECT id, data FROM systems').all()) { // saved systems (library) too
      let sys; try { sys = JSON.parse(s.data); } catch { continue; }
      const next = { ...(withCurrentActions(sys) ?? sys) }; delete next.moveSpeed;
      database.prepare('UPDATE systems SET data = ? WHERE id = ?').run(JSON.stringify(next), s.id); out.systems++;
    }
    for (const a of database.prepare('SELECT id, data FROM actors').all()) { // every sheet, those of the global compendium too
      let data; try { data = JSON.parse(a.data); } catch { continue; }
      const next = withoutBonact(data); if (!next) continue;
      database.prepare('UPDATE actors SET data = ? WHERE id = ?').run(JSON.stringify(next), a.id); out.sheets++;
    }
    database.prepare("INSERT INTO settings (key, value) VALUES ('r7actions', '1')").run();
    database.exec('COMMIT');
  } catch (e) { database.exec('ROLLBACK'); throw e; }
  return out;
}
migrate064(db);

// ---- 0.6.4: a sheet has one owner (a player slot; none = the GM's sheet): its tokens' ring and its chat picture take the owner's colour.
// Chosen in Player rights. Once: the slot that has the Edit right becomes the owner (the first one if there were several).
addColumn('actors', 'owner_slot', 'INTEGER REFERENCES slots(id) ON DELETE SET NULL');
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'r7owner'").get()) {
  db.exec(`UPDATE actors SET owner_slot = (SELECT min(slot_id) FROM actor_perms WHERE actor_id = actors.id AND level = 'edit') WHERE owner_slot IS NULL;
    INSERT INTO settings (key, value) VALUES ('r7owner', '1');`);
}

// ---- 0.6.5 (pass 6B): (1) journal pins become tokens (a token with journal_id: its entry, and style 'pin' | 'token'), so they move, go to
// the front or back, hide, copy and paste like the others; the pins kept in a scene's list become tokens of that scene, above the others;
// (2) the roll statistics remember whether the roll was whispered to the GM (players see statistics since 0.6.5, never of those) and
// which reroll a row comes from (attempt: 0 = the first roll; undoing a reroll takes its rows out). Once.
addColumn('tokens', 'journal_id', 'INTEGER REFERENCES journals(id) ON DELETE CASCADE');
addColumn('tokens', 'style', 'TEXT');
addColumn('rolls', 'whisper', 'INTEGER NOT NULL DEFAULT 0');
addColumn('rolls', 'attempt', 'INTEGER NOT NULL DEFAULT 0');
/** Run the 0.6.5 migration (once: the settings key r8pins). Returns what changed, for the tests. */
export function migrate065(database) {
  if (database.prepare("SELECT 1 FROM settings WHERE key = 'r8pins'").get()) return null;
  const out = { pins: 0, whispered: 0 };
  database.exec('BEGIN');
  try {
    for (const sc of database.prepare("SELECT id, pins FROM scenes WHERE pins IS NOT NULL AND pins != '[]'").all()) {
      let pins; try { pins = JSON.parse(sc.pins); } catch { pins = []; }
      let z = database.prepare('SELECT coalesce(max(z), 0) AS z FROM tokens WHERE scene_id = ?').get(sc.id).z;
      for (const p of Array.isArray(pins) ? pins : []) {
        const j = database.prepare('SELECT id, title, image FROM journals WHERE id = ?').get(Number(p?.journalId));
        if (!j) continue; // its entry is gone: the pin goes too
        const style = p.style === 'token' ? 'token' : 'pin', size = Math.min(10, Math.max(0.25, Number(p.size) || 1));
        const r = database.prepare("INSERT INTO tokens (scene_id, name, x, y, size, image, color, actor_id, hidden, vision, light, sight, life) VALUES (?,?,?,?,?,?,'#3a0023',NULL,0,0,0,0,'auto')")
          .run(sc.id, String(j.title ?? 'Pin').slice(0, 60), Number(p.x) || 0, Number(p.y) || 0, size, style === 'token' ? j.image ?? null : null);
        database.prepare('UPDATE tokens SET journal_id = ?, style = ?, z = ? WHERE id = ?').run(j.id, style, ++z, r.lastInsertRowid);
        out.pins++;
      }
      database.prepare("UPDATE scenes SET pins = '[]' WHERE id = ?").run(sc.id);
    }
    // rolls whispered to the GM; a roll whose message was deleted cannot be told: kept from players, to be safe
    database.prepare(`UPDATE rolls SET whisper = CASE WHEN chat_id IS NOT NULL AND EXISTS (SELECT 1 FROM chat c WHERE c.id = rolls.chat_id AND c.whisper IS NULL) THEN 0 ELSE 1 END`).run();
    out.whispered = database.prepare('SELECT count(*) AS n FROM rolls WHERE whisper = 1').get().n;
    database.prepare("INSERT INTO settings (key, value) VALUES ('r8pins', '1')").run();
    database.exec('COMMIT');
  } catch (e) { database.exec('ROLLBACK'); throw e; }
  if (out.pins) console.log(`Journal pins: ${out.pins} pins became tokens.`);
  return out;
}
migrate065(db);

// ---- 0.6.6 (pass 6C): (1) creatures: a sheet marked "creature" is a model; each token put down from it is a copy, a sheet of its own
// (copy = 1, template_id: its model, copy_no: its number, copy_base: the name it is numbered from), never listed, deleted with its token.
// Every sheet that exists stays a PC or an NPC (the columns start at 0 / NULL). (2) Each person's layout of the page, per table, kept by the
// server (owner 'slot:<id>', 'gm' or 'gm:<Remote-User>'). (3) Journal entries and compendium entries can hide their name, picture and / or
// text from players (the server masks them).
addColumn('actors', 'creature', 'INTEGER NOT NULL DEFAULT 0');
addColumn('actors', 'copy', 'INTEGER NOT NULL DEFAULT 0');
addColumn('actors', 'template_id', 'INTEGER'); // no foreign key: a copy outlives its model (its number keeps counting from it)
addColumn('actors', 'copy_no', 'INTEGER');
addColumn('actors', 'copy_base', 'TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS layouts (table_id INTEGER NOT NULL REFERENCES game_tables(id) ON DELETE CASCADE, owner TEXT NOT NULL,
  data TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (table_id, owner))`);
db.exec(`CREATE TABLE IF NOT EXISTS images (file TEXT NOT NULL, table_id INTEGER NOT NULL REFERENCES game_tables(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, PRIMARY KEY (file, table_id))`); // (4) the images sent in a table, with their file's name (the GM's gallery)
for (const t of ['journals', 'compendium']) {
  addColumn(t, 'hide_name', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(t, 'hide_image', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(t, 'hide_body', 'INTEGER NOT NULL DEFAULT 0');
}

const systems = new Map(); // table id -> parsed system (cache)
export function getSystem(tableId) {
  if (!systems.has(tableId)) {
    const row = db.prepare('SELECT system FROM game_tables WHERE id = ?').get(tableId);
    // validated on load: fields added since the system was saved get their defaults (e.g. the bio labels, ROADMAP 3 §2.8)
    let sys = row ? JSON.parse(row.system) : loadDefaultSystem();
    try { sys = validateSystem(sys, { lenient: true }); } catch { /* keep it as it was stored */ }
    systems.set(tableId, sys);
  }
  return systems.get(tableId);
}
export function setSystem(tableId, sys) {
  db.prepare('UPDATE game_tables SET system = ? WHERE id = ?').run(JSON.stringify(sys), tableId);
  systems.set(tableId, sys);
}
export const forgetSystem = (tableId) => systems.delete(tableId);
