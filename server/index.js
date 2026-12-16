// Foxyverse VTT server. Zero dependencies: node:http + node:sqlite + Server-Sent Events.
//
// Two doors, told apart by URL path (a reverse proxy such as Caddy + Authelia guards the second one):
//   /api/...        players: list of tables, pick a player slot, then play at /api/t/<slug>/... with player rights only
//   /admin/api/...  the GM: every table (/admin/api/t/<slug>/...), the map library, table management.
// The app has no GM accounts: whoever reaches /admin is the GM. ADMIN_SECRET makes sure nobody reaches it around the proxy.
import { createServer } from 'node:http';
import { existsSync, writeFileSync, createReadStream, createWriteStream, statSync, readdirSync, readFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, dirname, extname, sep, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { db, UPLOAD_DIR, DATA_DIR, getSystem, setSystem, forgetSystem, loadDefaultSystem, insertRolls, rowsOfChat } from './db.js';
import { rollRows, rollStats, rowMatches, playerMaySee } from './rollstats.js';
import { parseCommand, evaluate, evaluateStatic, FormulaError } from './engine.js';
import { resultSummary, rerollHistory } from '../public/format.js';
import { validateSystem, formulaUses, defaultActorData, sanitizeActorData, actorContext, pointBudget, executeRoll, applyRoll, castSpell, undoApply, restActor, undoRest, tokenImage, fullImage, levelPointsUpTo, resourceMaxes, followMax, fillResources, withoutBonact, legacyMoveSpeed } from './rules.js';
import { logServerError } from './log.js';
import { diffSystems } from './sysdiff.js';
import { parseNarration, uniqueAlias, aliasFrom, NARRATOR } from './narration.js';
import { normWall, moveBlocked, pathBlocked, cleanPath, radiusStep, W, cleanMoveSpeed } from '../public/walls.js';
import { exploreDims } from '../public/vision.js';
import { ghostStart } from '../public/tp.js';
import { cleanRulerPts, rulerAllowed } from '../public/ruler.js';
import { fetchGuarded } from './netguard.js';
import { createYoutube } from './ytdlp.js';
import { parseUvtt } from './uvtt.js';
import { headerImageSize, mapTooBig, MAP_ADVISED_SIDE } from '../public/imagesize.js';
import { youtubeId, youtubeUrl } from '../public/media.js';
import { cleanGroup, cleanTags } from '../public/sounds.js';
import { zipWriter, openZip, ZipError } from './zip.js';
import { fireAmmo, reloadAmmo } from '../public/ammo.js';
import { nextCopyNumber, copyName, modelNameFor } from '../public/creatures.js';

const PORT = process.env.PORT === '0' ? 0 : Number(process.env.PORT) || 3000; // 0: any free port (tests)
const HOST = process.env.HOST || '0.0.0.0';
const MAX_UPLOAD = (Number(process.env.UPLOAD_MAX_MB) || 25) * 1024 * 1024;
const ADMIN_SECRET = process.env.ADMIN_SECRET || '';
const GRACE = Number(process.env.SLOT_GRACE_MS) || 60_000; // a player slot stays taken this long after its page closed (reload, network blip)
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const now = () => Date.now();
const GM = Object.freeze({ id: 0, name: 'MJ', role: 'gm', color: '#ff9a4d' });

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new HttpError(400, m);
const forbidden = (m = 'Not allowed') => new HttpError(403, m);
const notFound = (m = 'Not found') => new HttpError(404, m);
const STREAM = Symbol('stream'); // a handler that took over the response (Server-Sent Events)

// ------------------------------------------------------------------ helpers & serializers
const jparse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const idOf = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : -1);
const getRow = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(idOf(id));
const inTable = (table, id, tableId) => { const r = getRow(table, id); return r && r.table_id === tableId ? r : null; };
const tokenInTable = (id, tableId) => db.prepare('SELECT t.* FROM tokens t JOIN scenes s ON s.id = t.scene_id WHERE t.id = ? AND s.table_id = ?').get(idOf(id), tableId);
const tableBySlug = (slug) => db.prepare('SELECT * FROM game_tables WHERE slug = ?').get(String(slug ?? ''));
const tableView = (t) => ({ slug: t.slug, name: t.name, listed: !!t.listed, frozen: !!t.frozen, moveSpeed: cleanMoveSpeed(t.move_speed) }); // moveSpeed: the token speed (0.6.4, cells a second)
/** The campaigns a library map belongs to (pass 5 §3.3). */
const mapCampaignIds = (sceneId) => db.prepare('SELECT campaign_id FROM scene_campaigns WHERE scene_id = ? ORDER BY campaign_id').all(sceneId).map((r) => r.campaign_id);
function setMapCampaigns(sceneId, list) {
  const known = new Set(db.prepare('SELECT id FROM campaigns').all().map((r) => r.id));
  db.prepare('DELETE FROM scene_campaigns WHERE scene_id = ?').run(sceneId);
  for (const id of new Set((Array.isArray(list) ? list : []).map(idOf))) if (known.has(id)) db.prepare('INSERT INTO scene_campaigns (scene_id, campaign_id) VALUES (?,?)').run(sceneId, id);
}
const sceneView = (s, u = GM) => ({ id: s.id, name: s.name, ...(s.table_id == null ? { campaignIds: mapCampaignIds(s.id) } : {}), image: s.image, width: s.width, height: s.height, grid: s.grid, ox: s.ox, oy: s.oy, active: !!s.active,
  nogrid: !!s.nogrid, images: jparse(s.images, []),
  fog: !!s.fog, dark: !!s.dark, sharedVision: !!s.shared, explore: !!s.explore, tps: jparse(s.tps, []), walls: jparse(s.walls, []).map(normWall), lights: jparse(s.lights, []).map((l) => ({ kind: 'light', playersWin: false, ...l })), reveal: jparse(s.reveal, []) }); // 0.6.5: journal pins are tokens now (tokens.journal_id)
/**
 * May u see token t (0.6.5)? The GM always; a player not when it is hidden, and a journal entry's token (a pin) only when they may read the
 * entry (pass 5 §3.6: the server sends players only the pins of entries they may read).
 */
function canSeeToken(u, t) {
  if (u.role === 'gm') return true;
  if (t.hidden) return false;
  if (t.journal_id == null) return true;
  const j = getRow('journals', t.journal_id);
  return !!j && canSeeJournal(u, j);
}
/** Shown dead (black and white, 50 %, no vision) for everyone: forced by the GM, or automatically when the linked sheet is at 0 HP or less. */
function tokenDead(t) {
  if (t.life === 'dead') return true;
  if (t.life === 'alive' || !t.actor_id) return false;
  const a = getRow('actors', t.actor_id);
  return !!a && Number(jparse(a.data, {}).hp?.cur ?? 1) <= 0;
}
/** Darkvision comes from the linked sheet (a toggle on the sheet). */
const tokenDarkvision = (t) => !!t.actor_id && jparse(getRow('actors', t.actor_id)?.data, {}).darkvision === true;
/** A token as u may see it: a hidden NPC name shows "???", a hidden picture the app's default one (ROADMAP 4 §4.5-4.6). */
function tokenView(t, u = GM) {
  const k = t.actor_id && u?.role !== 'gm' ? maskOf(u, getRow('actors', t.actor_id)) : NO_MASK;
  if (t.journal_id != null) { // a journal entry on the map (0.6.5: a token): its title and picture are the entry's, as they are now
    const j = getRow('journals', t.journal_id);
    const jv = j ? journalView(j, u) : null; // its title and picture as u may see them (0.6.6)
    return { id: t.id, sceneId: t.scene_id, name: jv?.title ?? t.name, x: t.x, y: t.y, z: t.z ?? 0, size: t.size, image: jv?.image ?? null, color: t.color, actorId: null, journalId: t.journal_id,
      style: t.style === 'token' ? 'token' : 'pin', hidden: !!t.hidden, vision: 0, light: 0, sight: false, life: 'auto', dead: false, pc: false, darkvision: false, hpbar: 'gm' };
  }
  return { id: t.id, sceneId: t.scene_id, name: k.name ? UNKNOWN_NAME : t.name, x: t.x, y: t.y, z: t.z ?? 0, size: t.size, image: k.image ? UNKNOWN_IMAGE : t.image, color: t.color, actorId: t.actor_id, hidden: !!t.hidden, vision: t.vision, light: t.light, sight: !!t.sight,
    life: t.life ?? 'auto', dead: tokenDead(t), pc: isPlayerCharacter(t), ...(t.actor_id ? { ring: ringOf(getRow('actors', t.actor_id)) } : {}), darkvision: tokenDarkvision(t), hpbar: t.hpbar === 'all' ? 'all' : 'gm', ...tokenHp(t, u) };
}
/**
 * The HP bar of a token (pass 5 §3.8). The GM chooses who sees it: "gm" (the GM, and players who can see the sheet: their page has its HP
 * anyway) or "all". The HP go with the token only to players allowed by "all" who cannot see the sheet; never otherwise.
 */
function tokenHp(t, u) {
  if (u?.role === 'gm' || t.hpbar !== 'all' || !t.actor_id) return {};
  const a = getRow('actors', t.actor_id); if (!a || canSeeActor(u, a)) return {};
  const sys = getSystem(a.table_id), data = sanitizeActorData(jparse(a.data, {}), sys);
  return { hp: { cur: data.hp.cur, max: Number(actorContext(sys, data).derived.maxhp) || 0 } };
}
/** A player's token: some player has the edit right on its sheet (its light can beat an anti-light, see public/walls.js). */
const isPlayerCharacter = (t) => !!t.actor_id && !!db.prepare("SELECT 1 FROM actor_perms WHERE actor_id = ? AND level = 'edit'").get(t.actor_id);
/**
 * kind: 'file' (an uploaded or downloaded sound), 'radio' (a YouTube live stream, relayed by the server: ROADMAP 4 §8), or 'youtube' (a link
 * kept from the old embedded player, not playable any more: the GM downloads it once with one click).
 */
const soundView = (s) => { const yt = youtubeId(s.url), kind = !yt ? 'file' : s.live ? 'radio' : 'youtube';
  return { id: s.id, name: s.name, url: kind === 'file' ? s.url : youtubeUrl(yt), loop: !!s.loop, volume: s.volume, kind, ...(s.origin ? { origin: s.origin } : {}),
    group: s.grp ?? '', subgroup: s.subgrp ?? '', tags: jparse(s.tags, []), created: s.created }; };
/**
 * Journal and compendium entries can hide their name, picture and / or text from players (0.6.6), like an NPC: "???", the default picture,
 * no text. The server masks them in everything it sends to a player; the GM (and backups) keep the real ones, with the boxes.
 */
const hideOf = (row) => ({ name: !!row.hide_name, image: !!row.hide_image, body: !!row.hide_body });
const cleanHide = (v, cur = {}) => ({ name: v?.name !== undefined ? (v.name ? 1 : 0) : cur.hide_name ?? 0, image: v?.image !== undefined ? (v.image ? 1 : 0) : cur.hide_image ?? 0, body: v?.body !== undefined ? (v.body ? 1 : 0) : cur.hide_body ?? 0 });
function setHide(table, id, v, cur) { const x = cleanHide(v, cur); db.prepare(`UPDATE ${table} SET hide_name = ?, hide_image = ?, hide_body = ? WHERE id = ?`).run(x.name, x.image, x.body, id); }
const journalView = (j, u = GM) => {
  const gm = u.role === 'gm', k = gm ? NO_HIDE : hideOf(j);
  return { id: j.id, title: k.name ? UNKNOWN_NAME : j.title, body: k.body ? '' : j.body, image: k.image ? UNKNOWN_IMAGE : j.image, tokenSize: j.token_size ?? 1, visibility: jparse(j.visibility, 'gm'), created: j.created, updated: j.updated,
    ...(gm ? { campaignId: j.campaign_id ?? null, hide: hideOf(j) } : k.body ? { bodyHidden: true } : {}) };
};
const NO_HIDE = Object.freeze({ name: false, image: false, body: false });
const canSeeJournal = (u, j) => { const v = jparse(j.visibility, 'gm'); return u.role === 'gm' || v === 'all' || (Array.isArray(v) && v.includes(u.id)); };
// ---- compendium entries (items and spells). They link to sheets by kind + name, case-insensitive.
const compKey = (name) => String(name ?? '').trim().toLowerCase();
function compView(c, u = GM) {
  const data = jparse(c.data, {});
  const v = { id: c.id, kind: c.kind, name: c.name, category: c.kind === 'item' ? data.type ?? 'other' : 'spell', data, created: c.created };
  if (u.role !== 'gm') { // hidden from players (0.6.6): its name, its picture, its text (description, effect)
    const k = hideOf(c);
    if (k.name) { v.name = UNKNOWN_NAME; data.name = UNKNOWN_NAME; }
    if (k.image && data.image) data.image = UNKNOWN_IMAGE;
    if (k.body) { delete data.notes; delete data.effect; v.bodyHidden = true; }
    return v;
  }
  v.hide = hideOf(c);
  const src = c.source_id ? getRow('compendium', c.source_id) : null;
  return { ...v, visible: !!c.visible, auto: !!c.auto, campaignId: c.campaign_id ?? null, updated: c.updated,
    // a copy of an entry from outside any table that changed since: the GM may want to update the copy
    source: c.source_id ? { id: c.source_id, exists: !!src, stale: !!src && src.table_id == null && src.updated > (c.source_updated ?? 0) } : null };
}
/** "kind:name" of every item and spell on the sheets this user can see. */
function namesSeenBy(u, tableId) {
  const names = new Set();
  for (const a of db.prepare('SELECT id, data FROM actors WHERE table_id = ?').all(tableId)) {
    if (!canSeeActor(u, a)) continue;
    const d = jparse(a.data, {});
    for (const x of Array.isArray(d.items) ? d.items : []) names.add('item:' + compKey(x?.name));
    for (const x of Array.isArray(d.spells) ? d.spells : []) names.add('spell:' + compKey(x?.name));
  }
  return names;
}
/** Players see an entry when the GM ticked "visible", or when it is on a sheet they can edit or view. */
const canSeeComp = (u, c, names) => u.role === 'gm' || !!c.visible || (names ?? namesSeenBy(u, c.table_id)).has(`${c.kind}:${compKey(c.name)}`);
/** A player character: some player slot may edit the sheet (public/sheets.js isPC). Never in the NPC lists. */
const isPCRow = (actorId) => !!db.prepare("SELECT 1 FROM actor_perms WHERE actor_id = ? AND level = 'edit'").get(actorId);
/**
 * The sheets of the compendium's lists, as u may see them (name and whole picture, masked by the server: pass 5 §6.3, ROADMAP 4 §4.5).
 * NPCs: the ones the GM lists (shown). 0.6.4: a player also gets the player characters (pc: true) under the same reading rules as the
 * sheets: those they may see (Edit or View only), plus those the GM lists. The GM's list stays the NPCs.
 */
const npcsOf = (tableId, u = GM) => db.prepare('SELECT * FROM actors WHERE table_id = ? ORDER BY name COLLATE NOCASE').all(tableId)
  .filter((a) => !a.copy) // a creature's copy is never listed (0.6.6): it opens from its token
  .map((a) => ({ a, pc: isPCRow(a.id) }))
  .filter(({ a, pc }) => (pc ? u.role !== 'gm' && (!!a.shown || canSeeActor(u, a)) : !!a.shown))
  .map(({ a, pc }) => { const k = maskOf(u, a); return { id: a.id, name: k.name ? UNKNOWN_NAME : a.name, portrait: k.image ? UNKNOWN_IMAGE : fullImage(jparse(a.data, {})), created: a.created, ...(pc ? { pc: true } : {}) }; });
/**
 * A chat message as u may see it. The speaker's name and picture come from the sheet (by id) when the message is sent, not from what was
 * stored: a renamed sheet shows its new name, and a hidden NPC name or picture is masked in the past messages too (ROADMAP 4 §4.5).
 */
function chatView(m, u = GM) {
  const body = JSON.parse(m.body), sheets = new Map();
  const sheet = (id) => { if (!id) return null; if (!sheets.has(id)) { const r = getRow('actors', id); sheets.set(id, r && r.table_id === m.table_id ? r : null); } return sheets.get(id); };
  // a sheet deleted since (0.6.6: a creature's copy goes with its token): the name and picture it had then, kept in the message (goneLook)
  const look = (id, gone) => { const r = sheet(id); return r ? lookOf(u, r) : gone ? goneLook(u, gone) : null; };
  const own = look(m.actor_id, body.gone);
  if (body.t === 'roll') {
    if (own) { body.actorName = own.name; body.avatar = own.avatar; body.ring = own.ring; } else body.actorName ??= m.user_name;
  } else if (body.t === 'text') {
    if (own) { body.name = own.name; body.avatar = own.avatar; body.ring = own.ring; }
  } else if (body.t === 'narration') {
    for (const p of body.parts ?? []) {
      const l = !p.narration && look(p.actorId, p.gone);
      if (l) { p.name = l.name; p.avatar = l.avatar; p.ring = l.ring; } else if (!p.narration) p.name ??= p.actorId ? '—' : m.user_name;
    }
  } else if (body.t === 'info') {
    if (body.cast) { // "X casts Y (cost)": built when sent, with the name u may see
      const c = body.cast;
      c.name = own?.name ?? m.user_name; // the page words it in its language (0.6.4: "uses", no longer "casts"); text is for the exports
      body.text = `${c.name} uses ${c.spell} (${c.cost || 'free'})${c.stat ? ` [${c.stat}]` : c.armed ? ' [armed]' : ''}`;
    } else if (body.rest) { // a rest (pass 5 §6.14): the page words it; the values before stay on the server (for its undo)
      body.name = own?.name ?? m.user_name; const { hp, mp, undone } = body.rest; body.rest = { hp, mp, ...(undone ? { undone } : {}) };
    } else if (own?.mask.name) body.text = String(body.text ?? '').split(sheet(m.actor_id)?.name ?? body.gone?.name ?? UNKNOWN_NAME).join(UNKNOWN_NAME); // older messages kept the name in their text
  }
  for (const a of body.applied ?? []) { const l = look(a.actorId, a.gone); if (l) a.name = l.name; delete a.gone; } // "Gwen: took 5 damage"
  delete body.gone; for (const p of body.parts ?? []) delete p.gone;
  if (body.undo) { body.rerollUndo = Array.isArray(body.undo) ? body.undo.length : 0; delete body.undo; } // the cards before each reroll stay on the server (0.6.5)
  if (body.cast?.actorId) body.cast = { cancelled: !!body.cast.cancelled, mp: body.cast.mp, hp: body.cast.hp }; // a cancellable cast (0.6.5)
  return { id: m.id, userId: m.user_id, userName: m.user_name, byGm: m.user_id === GM.id, actorId: m.actor_id, whisper: m.whisper, body, ts: m.ts };
}
const canSeeChat = (u, m) => !m.whisper || u.role === 'gm' || m.user_id === u.id;

// ---- per-sheet rights: for each player slot of the table, "edit", "view" or nothing (invisible). The GM can do everything.
const PERM_LEVELS = ['edit', 'view'];
/**
 * The colour of a sheet (0.6.4): its owner's (one player slot, chosen in Player rights), else the GM's. The ring of its tokens on the map
 * and of its picture in the chat.
 */
const GM_COLOR = '#ff9a4d';
const ringOf = (row) => (row?.owner_slot ? getRow('slots', row.owner_slot)?.color : null) ?? GM_COLOR;
const permsOf = (actorId) => Object.fromEntries(db.prepare('SELECT slot_id, level FROM actor_perms WHERE actor_id = ?').all(actorId).map((p) => [p.slot_id, p.level]));
const permOf = (u, actorId) => (u.role === 'gm' ? 'edit' : db.prepare('SELECT level FROM actor_perms WHERE actor_id = ? AND slot_id = ?').get(actorId, u.id)?.level ?? 'none');
const canSeeActor = (u, row) => permOf(u, row.id) !== 'none';
const canEditActor = (u, row) => permOf(u, row.id) === 'edit';
// ---- hidden NPC names and pictures (ROADMAP 4 §4.5-4.6). Applied when each piece of data is sent to a player (history, live events,
// compendium, pop-ups, tokens), from the sheet's id: what is stored never holds the masked name, and a box ticked later also covers the past.
// Players with the edit right on the sheet are not concerned (it is theirs); the GM always sees everything.
const UNKNOWN_NAME = '???', UNKNOWN_IMAGE = '/icons/unknown.svg';
const NO_MASK = Object.freeze({ name: false, image: false });
function maskOf(u, row) {
  if (!row || !u || u.role === 'gm') return NO_MASK;
  const d = jparse(row.data, {});
  if (!d.hideName && !d.hideImage) return NO_MASK;
  if (permOf(u, row.id) === 'edit') return NO_MASK;
  return { name: !!d.hideName, image: !!d.hideImage };
}
/** A sheet's name and chat picture as player u may see them. */
const lookOf = (u, row) => { const k = maskOf(u, row); return { name: k.name ? UNKNOWN_NAME : row.name, avatar: k.image ? UNKNOWN_IMAGE : avatarOf(row), mask: k, ring: ringOf(row) }; }; // ring: the sheet's colour (0.6.4)
/**
 * What a chat message keeps of a sheet when the sheet is deleted (0.6.6: "the past messages keep its name"): its name, chat picture and ring,
 * its masks, and who could edit it (they are not masked, as before).
 */
const goneOf = (row) => { const d = jparse(row.data, {}); return { name: row.name, avatar: avatarOf(row), ring: ringOf(row), hideName: !!d.hideName, hideImage: !!d.hideImage,
  editors: db.prepare("SELECT slot_id FROM actor_perms WHERE actor_id = ? AND level = 'edit'").all(row.id).map((r) => r.slot_id) }; };
function goneLook(u, g) {
  const open = u.role === 'gm' || (g.editors ?? []).includes(u.id), k = { name: !open && !!g.hideName, image: !open && !!g.hideImage };
  return { name: k.name ? UNKNOWN_NAME : String(g.name ?? '—'), avatar: k.image ? UNKNOWN_IMAGE : g.avatar ?? null, mask: k, ring: g.ring ?? GM_COLOR };
}
/** Before a sheet is deleted: the chat messages that name it keep what goneOf() gives (the message, its narration lines, its "took 5 damage"). */
function keepNameInChat(row) {
  const gone = goneOf(row), needle = `"actorId":${row.id}`;
  for (const m of db.prepare('SELECT id, actor_id, body FROM chat WHERE table_id IS ? AND (actor_id = ? OR instr(body, ?) > 0)').all(row.table_id, row.id, needle)) {
    const b = jparse(m.body, null); if (!b) continue;
    let changed = false;
    if (m.actor_id === row.id) { b.gone = gone; changed = true; }
    for (const x of [...(Array.isArray(b.parts) ? b.parts : []), ...(Array.isArray(b.applied) ? b.applied : [])]) if (x && x.actorId === row.id) { x.gone = gone; changed = true; }
    if (changed) db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(b), m.id);
  }
}
function actorView(row, u) {
  const sys = getSystem(row.table_id);
  const data = sanitizeActorData(JSON.parse(row.data), sys);
  const c = actorContext(sys, data);
  const gm = u.role === 'gm', k = maskOf(u, row);
  if (k.image) { data.portrait = UNKNOWN_IMAGE; data.token = UNKNOWN_IMAGE; }
  return { id: row.id, created: row.created, name: k.name ? UNKNOWN_NAME : row.name, perm: permOf(u, row.id), perms: gm ? permsOf(row.id) : undefined, owner: row.owner_slot ?? null, ring: ringOf(row), alias: gm ? row.alias ?? '' : undefined, shown: gm ? !!row.shown : undefined, campaignId: gm ? row.campaign_id ?? null : undefined,
    creature: !!row.creature, copy: !!row.copy, ...(row.copy ? { templateId: row.template_id ?? null, copyNo: row.copy_no ?? null } : {}), data, // creatures (0.6.6)
    computed: { stats: c.stats, derived: c.derived, errors: c.errors, pdef: c.pdef, mdef: c.mdef, points: pointBudget(sys, data) } };
}

// ------------------------------------------------------------------ player slots & presence
const live = new Map(); // slot id -> number of open event streams
const isOnline = (s) => !!s.session && ((live.get(s.id) ?? 0) > 0 || now() - s.seen < GRACE);
const slotView = (s) => ({ id: s.id, name: s.name, color: s.color, role: 'player', online: isOnline(s) });
const slotsOf = (tableId) => db.prepare('SELECT * FROM slots WHERE table_id = ? ORDER BY id').all(tableId);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, v.join('=')]));
const playerToken = (req) => parseCookies(req.headers.cookie).fvp;
// The player cookie is scoped to one table's API path, so the same browser can sit at two tables in two tabs.
function setPlayerCookie(req, res, slug, token) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', token ? `fvp=${token}; HttpOnly; SameSite=Lax; Path=/api/t/${slug}; Max-Age=${30 * 86400}${secure}`
    : `fvp=; HttpOnly; SameSite=Lax; Path=/api/t/${slug}; Max-Age=0`);
}
function playerFor(req, table) {
  const token = playerToken(req); if (!token) return null;
  const s = db.prepare('SELECT * FROM slots WHERE table_id = ? AND session = ?').get(table.id, sha(token));
  if (!s) return null;
  db.prepare('UPDATE slots SET seen = ? WHERE id = ?').run(now(), s.id);
  return { id: s.id, name: s.name, color: s.color, role: 'player' };
}

// ------------------------------------------------------------------ realtime (SSE), one channel per table
const clients = new Set(); // { res, tableId, user, cid }
const send = (c, ev) => c.res.write(`data: ${JSON.stringify(ev)}\n\n`);
/** event may be a function of the receiving user (per-user views); return null to skip that user. */
function broadcast(tableId, event, allow = () => true) {
  for (const c of clients) {
    if (c.tableId !== tableId || !allow(c.user)) continue;
    const ev = typeof event === 'function' ? event(c.user) : event;
    if (ev) send(c, ev);
  }
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25_000).unref();
const pushSlot = (id) => { const s = getRow('slots', id); if (s) broadcast(s.table_id, { type: 'user', op: 'upsert', data: slotView(s) }); };
/** Last message, then hang up. Removed from the list first so that nothing writes to the closed stream. */
const hangUp = (c, ev) => { clients.delete(c); send(c, ev); c.res.end(); };
/** Close a player's open pages (kick, slot deleted, table deleted). */
function dropPlayer(slotId, reason = 'kicked') {
  for (const c of [...clients]) if (c.user.role === 'player' && c.user.id === slotId) hangUp(c, { type: reason });
}
// token id -> the look last sent (dead, darkvision), so a sheet change only re-sends the tokens whose look changed. 0.6.4: every push of a
// token records it, and a deleted token's entry goes (SQLite gives a deleted token's id to the next one: a token put down while its sheet
// was at 0 HP could find the "alive" look of an older token there, and then a heal sent nothing to the players, who kept seeing it dead)
const lookShown = new Map();
const tokenLook = (t) => `${tokenDead(t)}|${tokenDarkvision(t)}${t.hpbar === 'all' ? '|' + JSON.stringify(tokenHp(t, { role: 'player', id: -1 })) : ''}`; // a bar shown to all: its HP
const pushActor = (row, by) => {
  broadcast(row.table_id, (u) => (canSeeActor(u, row) ? { type: 'actor', op: 'upsert', data: actorView(row, u), by } : null));
  for (const t of db.prepare('SELECT * FROM tokens WHERE actor_id = ?').all(row.id)) {
    if (lookShown.get(t.id) !== tokenLook(t)) pushToken(t, null); // no echo id: every page, the sender's included, updates the look
  }
};
const sceneOf = (id) => getRow('scenes', id);
/** path: [[x, y]...] the way the token went (start first), so that every page animates it along that way (not through walls). */
const pushToken = (row, by, path = null) => {
  const sc = sceneOf(row.scene_id); if (!sc?.table_id) return;
  lookShown.set(row.id, tokenLook(row));
  const shown = (u) => u.role === 'gm' || (!!sc.active && canSeeToken(u, row)); // a pin: only to the players who may read its entry
  broadcast(sc.table_id, (u) => (shown(u) ? { type: 'token', op: 'upsert', data: tokenView(row, u), by, ...(path ? { path } : {}) } : { type: 'token', op: 'delete', data: { id: row.id }, by }));
};
const pushJournal = (row) => { if (row.table_id != null) broadcast(row.table_id, (u) => (canSeeJournal(u, row) ? { type: 'journal', op: 'upsert', data: journalView(row, u) } : { type: 'journal', op: 'delete', data: { id: row.id } })); };
const pushComp = (row) => broadcast(row.table_id, (u) => (canSeeComp(u, row) ? { type: 'comp', op: 'upsert', data: compView(row, u) } : { type: 'comp', op: 'delete', data: { id: row.id } }));
const pushNpcs = (tableId) => broadcast(tableId, (u) => ({ type: 'npcs', data: npcsOf(tableId, u) }));
const pushChat = (row) => broadcast(row.table_id, (u) => ({ type: 'chat', op: 'upsert', data: chatView(row, u) }), (u) => canSeeChat(u, row));
const playingByTable = new Map(); // table id -> Map(sound id -> { startedAt })
const playingOf = (tableId) => { if (!playingByTable.has(tableId)) playingByTable.set(tableId, new Map()); return playingByTable.get(tableId); };
const pausedByTable = new Map(); // table id -> Map(sound id -> ms already played): a paused sound starts again from there (pass 5 §4.9)
const pausedOf = (tableId) => { if (!pausedByTable.has(tableId)) pausedByTable.set(tableId, new Map()); return pausedByTable.get(tableId); };

// ------------------------------------------------------------------ http helpers
const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
/**
 * The body, up to `limit` bytes. A body over the limit is read to its end and thrown away, then refused with a clean 413:
 * answering (and closing) while the browser is still sending made it see a network error instead of "File too large".
 * Far over the limit (a broken or hostile client), the connection is cut without reading the rest.
 */
function readBody(req, limit) {
  const hardCap = Math.max(limit * 4, limit + 50 * 1024 * 1024);
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
      else if (chunks.length) chunks.length = 0; // over the limit: keep reading, keep nothing
      if (size > hardCap) { reject(Object.assign(new HttpError(413, 'File too large'), { cut: true })); req.destroy(); }
    });
    req.on('end', () => (size > limit ? reject(new HttpError(413, 'File too large')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req, 2 * 1024 * 1024);
  if (!buf.length) return {};
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw bad('Expected application/json');
  try { return JSON.parse(buf.toString('utf8')); } catch { throw bad('Invalid JSON'); }
}
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const imgUrl = (v) => (v == null || v === '' ? null : /^\/uploads\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(v) ? v : (() => { throw bad('Invalid image URL'); })());
const color = (v, d = '#eba5ff') => (/^#[0-9a-f]{6}$/i.test(v ?? '') ? v : d);
const digest = (s) => createHash('sha256').update(String(s)).digest();
const secretOk = (req) => !ADMIN_SECRET || timingSafeEqual(digest(req.headers['x-admin-secret'] ?? ''), digest(ADMIN_SECRET));
const isAdminPath = (p) => p === '/admin' || p.startsWith('/admin/');

// ------------------------------------------------------------------ routes
// Scopes: "public" (no identity), "player" (/api/t/<slug>/..., a player who picked a slot), "gm" (/admin/api/t/<slug>/...), "admin" (/admin/api/...).
const routes = [];
function addRoute(method, pattern, scope, handler) {
  const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, scope, handler, raw: pattern.endsWith('/upload') || pattern.endsWith('/archive') || pattern.endsWith('/uvtt') }); // raw: the body is a file, read by the handler
}
const pub = (m, p, fn) => addRoute(m, '/api' + p, 'public', fn);
const admin = (m, p, fn) => addRoute(m, '/admin/api' + p, 'admin', fn);
/** A table route. "player" routes exist on both doors (the handler checks the finer rights); "gm" routes only behind /admin. */
const tbl = (m, p, access, fn) => {
  if (access === 'player') addRoute(m, '/api/t/:slug' + p, 'player', fn);
  addRoute(m, '/admin/api/t/:slug' + p, 'gm', fn);
};

// ---- player door: tables, lobby, picking a slot
pub('GET', '/tables', () => ({ tables: db.prepare('SELECT * FROM game_tables WHERE listed = 1 ORDER BY name').all().map(tableView) }));
pub('GET', '/t/:slug/lobby', ({ req, params }) => {
  const table = tableBySlug(params.slug); if (!table) throw notFound('No table at this address');
  const token = playerToken(req);
  const me = token ? db.prepare('SELECT id FROM slots WHERE table_id = ? AND session = ?').get(table.id, sha(token))?.id ?? null : null;
  return { table: tableView(table), slots: slotsOf(table.id).map(slotView), me };
});
pub('POST', '/t/:slug/join', ({ req, res, params, body }) => {
  const table = tableBySlug(params.slug); if (!table) throw notFound('No table at this address');
  const slot = db.prepare('SELECT * FROM slots WHERE id = ? AND table_id = ?').get(idOf(body.slotId), table.id);
  if (!slot) throw notFound('Unknown player');
  const old = playerToken(req), token = old || randomBytes(32).toString('hex');
  const mine = !!old && slot.session === sha(old);
  if (!mine && isOnline(slot)) throw new HttpError(409, 'Someone is already playing as this player');
  if (old) for (const s of db.prepare('SELECT id FROM slots WHERE table_id = ? AND session = ? AND id != ?').all(table.id, sha(old), slot.id)) {
    db.prepare('UPDATE slots SET session = NULL, seen = 0 WHERE id = ?').run(s.id); pushSlot(s.id); // switching player frees the previous one
  }
  db.prepare('UPDATE slots SET session = ?, seen = ? WHERE id = ?').run(sha(token), now(), slot.id);
  setPlayerCookie(req, res, table.slug, token);
  pushSlot(slot.id);
  return { me: slotView(getRow('slots', slot.id)) };
});
pub('POST', '/t/:slug/leave', ({ req, res, params }) => {
  const table = tableBySlug(params.slug); if (!table) throw notFound();
  const token = playerToken(req);
  if (token) for (const s of db.prepare('SELECT id FROM slots WHERE table_id = ? AND session = ?').all(table.id, sha(token))) {
    db.prepare('UPDATE slots SET session = NULL, seen = 0 WHERE id = ?').run(s.id); dropPlayer(s.id, 'left'); pushSlot(s.id);
  }
  setPlayerCookie(req, res, table.slug, null);
  return { ok: true };
});

// ---- GM: tables
const RESERVED = new Set(['admin', 'api', 'assets', 'icons', 'uploads', 'index', 'static', ...readdirSync(PUBLIC).filter((n) => !n.includes('.'))]);
function cleanSlug(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(s)) throw bad('Address: 1-40 lowercase letters, digits or -, not starting or ending with -');
  if (RESERVED.has(s)) throw bad(`"${s}" is reserved, pick another address`);
  return s;
}
const tableName = (v, d) => String(v ?? d ?? '').trim().slice(0, 60) || d || 'Table';
const adminTableView = (t) => {
  const slots = slotsOf(t.id);
  return { ...tableView(t), campaignId: t.campaign_id ?? null, players: slots.length, online: slots.filter(isOnline).length };
};
admin('GET', '/tables', () => ({ tables: db.prepare('SELECT * FROM game_tables ORDER BY name').all().map(adminTableView), devMode: !ADMIN_SECRET }));
admin('POST', '/tables', ({ body }) => {
  const slug = cleanSlug(body.slug);
  if (tableBySlug(slug)) throw bad('That address is taken');
  // a table of a campaign starts with the campaign's system, otherwise with the default rules
  const camp = campaignId(body.campaignId), linked = camp ? getRow('systems', getRow('campaigns', camp).system_id) : null;
  db.prepare('INSERT INTO game_tables (slug, name, listed, system, created, campaign_id) VALUES (?,?,?,?,?,?)').run(slug, tableName(body.name, slug), body.listed === false ? 0 : 1, linked ? linked.data : JSON.stringify(loadDefaultSystem()), now(), camp);
  return adminTableView(tableBySlug(slug));
});
admin('PATCH', '/tables/:slug', ({ params, body }) => {
  const cur = tableBySlug(params.slug); if (!cur) throw notFound();
  const slug = body.slug !== undefined ? cleanSlug(body.slug) : cur.slug;
  if (slug !== cur.slug && tableBySlug(slug)) throw bad('That address is taken');
  db.prepare('UPDATE game_tables SET slug = ?, name = ?, listed = ?, campaign_id = ?, move_speed = ? WHERE id = ?').run(slug, body.name !== undefined ? tableName(body.name, cur.name) : cur.name,
    body.listed !== undefined ? (body.listed ? 1 : 0) : cur.listed, body.campaignId !== undefined ? campaignId(body.campaignId) : cur.campaign_id,
    body.moveSpeed !== undefined ? cleanMoveSpeed(body.moveSpeed) : cur.move_speed, cur.id); // the token speed (0.6.4): a table setting
  const row = getRow('game_tables', cur.id);
  broadcast(cur.id, { type: 'table', data: tableView(row) }); // a new address sends everyone to it
  return adminTableView(row);
});
admin('DELETE', '/tables/:slug', ({ params }) => {
  const cur = tableBySlug(params.slug); if (!cur) throw notFound();
  for (const s of slotsOf(cur.id)) dropPlayer(s.id, 'gone');
  db.prepare('DELETE FROM game_tables WHERE id = ?').run(cur.id); // everything in it goes too (ON DELETE CASCADE)
  forgetSystem(cur.id); playingByTable.delete(cur.id); pausedByTable.delete(cur.id);
  for (const c of [...clients]) if (c.tableId === cur.id) hangUp(c, { type: 'gone' });
  return { ok: true };
});

// ---- uploads (images for everyone up to 5 MB, larger images and audio for the GM)
const MAX_AUDIO = (Number(process.env.AUDIO_MAX_MB) || 60) * 1024 * 1024;
const MAX_PLAYER_IMG = 5 * 1024 * 1024;
const MEDIA = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'application/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/webm': 'webm',
};
const SNIFF = {
  png: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47, jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  gif: (b) => b.toString('latin1', 0, 4) === 'GIF8', webp: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  mp3: (b) => b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0), ogg: (b) => b.toString('latin1', 0, 4) === 'OggS',
  wav: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE', m4a: (b) => b.toString('latin1', 4, 8) === 'ftyp',
  flac: (b) => b.toString('latin1', 0, 4) === 'fLaC', webm: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
};
/** An uploaded image remembers its file's name and the table it was sent from (0.6.6: the GM's gallery searches by name). */
function noteImage(table, file, name) {
  if (!table || !/\.(png|jpg|webp|gif)$/.test(file)) return;
  const clean = String(name ?? '').replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 120);
  db.prepare('INSERT INTO images (file, table_id, name, created) VALUES (?,?,?,?) ON CONFLICT (file, table_id) DO UPDATE SET name = CASE WHEN excluded.name != \'\' THEN excluded.name ELSE images.name END').run(file, table.id, clean, now());
}
const headerName = (req) => { try { return decodeURIComponent(String(req.headers['x-file-name'] ?? '')); } catch { return ''; } };
async function handleUpload({ req, user, table }) {
  const ext = MEDIA[(req.headers['content-type'] || '').split(';')[0]];
  if (!ext) throw bad('Unsupported file type (PNG, JPEG, WebP, GIF, MP3, OGG, WAV, M4A, FLAC, WebM)');
  const audio = !['png', 'jpg', 'webp', 'gif'].includes(ext);
  if (user.role !== 'gm' && audio) throw forbidden('Only the GM uploads audio');
  const buf = await readBody(req, user.role !== 'gm' ? MAX_PLAYER_IMG : audio ? MAX_AUDIO : MAX_UPLOAD);
  if (!SNIFF[ext](buf)) throw bad('File content does not match its type');
  const name = `${createHash('sha256').update(buf).digest('hex')}.${ext}`;
  if (!existsSync(join(UPLOAD_DIR, name))) writeFileSync(join(UPLOAD_DIR, name), buf);
  noteImage(table, name, headerName(req));
  return { url: `/uploads/${name}`, kind: audio ? 'audio' : 'image' };
}
tbl('POST', '/upload', 'player', handleUpload);
admin('POST', '/upload', handleUpload);
/**
 * An image from a link (ROADMAP 4 §6.8): the server downloads it and keeps it as an uploaded file (so it never breaks when the link goes,
 * and it is in the backups). Same checks as an upload (type by its content, size limit by role), and no request into the local or
 * private network (server/netguard.js). ALLOW_PRIVATE_FETCH=1 lifts that last rule: for the tests only.
 */
const ALLOW_PRIVATE_FETCH = process.env.ALLOW_PRIVATE_FETCH === '1';
/** A map image browsers cannot open (public/imagesize.js): refused before anything is kept, with the size found (the page words the message). */
function checkMapImage(buf, fallback = {}) {
  const dim = headerImageSize(buf) ?? (fallback.w && fallback.h ? fallback : null);
  const big = dim && mapTooBig(dim.w, dim.h);
  if (big) throw Object.assign(bad(`This map image is too big for browsers (${big.w} × ${big.h} px): make it about ${MAP_ADVISED_SIDE} px on its longest side`), { data: { code: 'mapTooBig', w: big.w, h: big.h } });
  return dim;
}
async function handleUploadUrl({ user, body, table }) {
  let got;
  try { got = await fetchGuarded(body.url, { maxBytes: user.role !== 'gm' ? MAX_PLAYER_IMG : MAX_UPLOAD, allowPrivate: ALLOW_PRIVATE_FETCH }); }
  catch (e) { throw bad(e.message); }
  const images = ['png', 'jpg', 'webp', 'gif'];
  const ext = images.includes(MEDIA[got.type]) && SNIFF[MEDIA[got.type]](got.buf) ? MEDIA[got.type] : images.find((x) => SNIFF[x](got.buf)); // many sites say "octet-stream"
  if (!ext) throw bad('That link is not a PNG, JPEG, WebP or GIF image');
  const dim = body.map ? checkMapImage(got.buf) : headerImageSize(got.buf); // a map: refused when browsers cannot open it
  const name = `${createHash('sha256').update(got.buf).digest('hex')}.${ext}`;
  if (!existsSync(join(UPLOAD_DIR, name))) writeFileSync(join(UPLOAD_DIR, name), got.buf);
  noteImage(table, name, safe(() => decodeURIComponent(new URL(body.url).pathname.split('/').pop())) ?? '');
  return { url: `/uploads/${name}`, kind: 'image', width: dim?.w ?? null, height: dim?.h ?? null };
}
tbl('POST', '/upload-url', 'player', handleUploadUrl);
admin('POST', '/upload-url', handleUploadUrl);
/**
 * The GM's gallery (0.6.6): the images already sent in this table or in its campaign (its other tables, the library maps, the sheets, journal
 * entries and compendium entries of the campaign), to pick one again instead of sending it again. Never another campaign's. Each image comes
 * with names to search by: its file's name when it was sent, and where it is used (a sheet, a scene, a journal entry, a text's image).
 */
const IMG_RE = /\/uploads\/([a-f0-9]{64}\.(?:png|jpg|webp|gif))/g;
tbl('GET', '/images', 'gm', ({ table }) => {
  const camp = table.campaign_id ?? null;
  const tableIds = camp == null ? [table.id] : db.prepare('SELECT id FROM game_tables WHERE id = ? OR campaign_id = ?').all(table.id, camp).map((r) => r.id);
  const inT = (sql) => db.prepare(sql.replace('(?)', `(${tableIds.map(() => '?').join(',')})`)).all(...tableIds);
  const found = new Map(); // file -> Set of names
  const add = (text, name) => { for (const m of String(text ?? '').matchAll(IMG_RE)) { if (!found.has(m[1])) found.set(m[1], new Set()); if (name) found.get(m[1]).add(String(name).slice(0, 120)); } };
  const addAlt = (text) => { for (const m of String(text ?? '').matchAll(/!\[([^\]]*)\]\((\/uploads\/[a-f0-9]{64}\.(?:png|jpg|webp|gif))\)/g)) add(m[2], m[1]); };
  for (const r of inT('SELECT file, name FROM images WHERE table_id IN (?)')) add(`/uploads/${r.file}`, r.name);
  const scenes = [...inT('SELECT name, image, images FROM scenes WHERE table_id IN (?)'), ...(camp == null ? [] : db.prepare('SELECT s.name, s.image, s.images FROM scenes s JOIN scene_campaigns c ON c.scene_id = s.id WHERE s.table_id IS NULL AND c.campaign_id = ?').all(camp))];
  for (const sc of scenes) { add(sc.image, sc.name); for (const im of jparse(sc.images, [])) add(im?.url, im?.name || sc.name); }
  const actors = [...inT('SELECT name, data FROM actors WHERE table_id IN (?) AND copy = 0'), ...(camp == null ? [] : db.prepare('SELECT name, data FROM actors WHERE table_id IS NULL AND campaign_id = ?').all(camp))];
  for (const a of actors) { add(a.data, a.name); addAlt(jparse(a.data, {}).notes); }
  for (const tk of inT('SELECT t.name, t.image FROM tokens t JOIN scenes s ON s.id = t.scene_id WHERE s.table_id IN (?)')) add(tk.image, tk.name);
  const journals = [...inT('SELECT title, body, image FROM journals WHERE table_id IN (?)'), ...(camp == null ? [] : db.prepare('SELECT title, body, image FROM journals WHERE table_id IS NULL AND campaign_id = ?').all(camp))];
  for (const j of journals) { add(j.image, j.title); add(j.body, j.title); addAlt(j.body); }
  for (const c of [...inT('SELECT name, data FROM compendium WHERE table_id IN (?)'), ...(camp == null ? [] : db.prepare('SELECT name, data FROM compendium WHERE table_id IS NULL AND campaign_id = ?').all(camp))]) add(c.data, c.name);
  for (const n of inT('SELECT body FROM notes WHERE table_id IN (?)')) { addAlt(n.body); add(n.body, null); }
  const images = [...found].filter(([file]) => existsSync(join(UPLOAD_DIR, file))).map(([file, names]) => ({ url: `/uploads/${file}`, names: [...names].filter(Boolean) }));
  return { images };
});

// ---- table state & realtime
tbl('GET', '/state', 'player', ({ user, table }) => {
  const gm = user.role === 'gm';
  const scene = db.prepare('SELECT * FROM scenes WHERE active = 1 AND table_id = ?').get(table.id);
  const chat = chatPage(user, table, Infinity, CHAT_PAGE * 2);
  return {
    me: user, table: tableView(table),
    users: slotsOf(table.id).map(slotView),
    system: getSystem(table.id),
    scene: scene ? sceneView(scene, user) : null,
    scenes: gm ? db.prepare('SELECT * FROM scenes WHERE table_id = ? ORDER BY id').all(table.id).map((s) => sceneView(s)) : [],
    tokens: gm ? db.prepare('SELECT t.* FROM tokens t JOIN scenes s ON s.id = t.scene_id WHERE s.table_id = ? ORDER BY t.z, t.id').all(table.id).map((t) => tokenView(t))
      : scene ? db.prepare('SELECT * FROM tokens WHERE scene_id = ? ORDER BY z, id').all(scene.id).filter((t) => canSeeToken(user, t)).map((t) => tokenView(t, user)) : [],
    sounds: db.prepare('SELECT * FROM sounds WHERE table_id = ? ORDER BY name').all(table.id).map(soundView),
    playing: [...playingOf(table.id)].map(([id, v]) => ({ id, startedAt: v.startedAt })), paused: [...pausedOf(table.id).keys()],
    serverTime: now(),
    journals: db.prepare('SELECT * FROM journals WHERE table_id = ? ORDER BY title').all(table.id).filter((j) => canSeeJournal(user, j)).map((j) => journalView(j, user)),
    compendium: (() => { const names = gm ? null : namesSeenBy(user, table.id); return db.prepare('SELECT * FROM compendium WHERE table_id = ? ORDER BY kind, name COLLATE NOCASE').all(table.id).filter((c) => canSeeComp(user, c, names)).map((c) => compView(c, user)); })(),
    npcs: npcsOf(table.id, user),
    actors: db.prepare('SELECT * FROM actors WHERE table_id = ? ORDER BY name').all(table.id).filter((a) => canSeeActor(user, a)).map((a) => actorView(a, user)),
    chat: chat.list.map((m) => chatView(m, user)), chatMore: chat.more, // older messages: GET /chat?before=<id> (pass 5 §4.1)
  };
});
// ---- the chat's history (pass 5 §4.1): nothing is ever deleted but by the GM; the page loads the last messages, then older ones by pages
// as the reader scrolls up, down to the very first.
const CHAT_PAGE = 50;
/** Up to n messages u may see, older than message id "before", oldest first; more: are there older ones still? */
function chatPage(u, table, before, n) {
  const out = []; let cursor = Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER;
  for (;;) { // whispers to the GM are skipped for players: read by chunks until the page is full
    const rows = db.prepare('SELECT * FROM chat WHERE table_id = ? AND id < ? ORDER BY id DESC LIMIT ?').all(table.id, cursor, n * 2);
    for (const m of rows) { if (canSeeChat(u, m)) out.push(m); if (out.length > n) break; }
    if (out.length > n || rows.length < n * 2) break;
    cursor = rows[rows.length - 1].id;
  }
  return { list: out.slice(0, n).reverse(), more: out.length > n };
}
tbl('GET', '/chat', 'player', ({ user, table, url }) => {
  const before = Number(url.searchParams.get('before')), n = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || CHAT_PAGE));
  const page = chatPage(user, table, Number.isSafeInteger(before) && before > 0 ? before : Infinity, n);
  return { messages: page.list.map((m) => chatView(m, user)), more: page.more };
});
// The GM downloads the whole history as JSON, with the real names (like the table backup); players cannot (GM door only).
tbl('GET', '/chat/export', 'gm', ({ res, table }) => {
  const messages = db.prepare('SELECT * FROM chat WHERE table_id = ? ORDER BY id').all(table.id).map((m) => {
    const v = chatView(m, GM);
    return { id: v.id, ts: v.ts, date: new Date(v.ts).toISOString(), user: v.byGm ? GM.name : v.userName, actorId: v.actorId, actor: v.actorId ? getRow('actors', v.actorId)?.name ?? null : null, whisper: v.whisper, body: v.body };
  });
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${table.slug}-chat-${new Date().toISOString().slice(0, 10)}.json"`, 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ table: table.name, exported: new Date().toISOString(), count: messages.length, messages }, null, 1));
  return STREAM;
});
tbl('GET', '/events', 'player', ({ res, user, table, by }) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 2000\n\n');
  const client = { res, user, tableId: table.id, cid: by };
  clients.add(client);
  res.on('error', () => clients.delete(client)); // a page that vanished mid-write must never take the server down
  if (user.role === 'player') { live.set(user.id, (live.get(user.id) ?? 0) + 1); pushSlot(user.id); }
  let closed = false;
  res.on('close', () => {
    if (closed) return; closed = true;
    clients.delete(client);
    stopTyping(by);
    if (user.role !== 'player') return;
    const n = (live.get(user.id) ?? 1) - 1;
    if (n > 0) { live.set(user.id, n); return; }
    live.delete(user.id);
    db.prepare('UPDATE slots SET seen = ? WHERE id = ?').run(now(), user.id); // the grace period starts now
    setTimeout(() => pushSlot(user.id), GRACE + 50).unref();
  });
  return STREAM;
});

// ---- the page's layout (0.6.6): widths, windows, folded sections... kept by the server per table and per person, so it follows them from
// one device to another. A player: one per slot (their own only: the owner comes from their cookie, never from the request). The GM: the app
// has no GM accounts; behind Authelia, the Remote-User header that Caddy copies (copy_headers Remote-User) names the GM: one layout each;
// without it, one layout shared by the GMs of the table. Only trusted on the GM door (which checks X-Admin-Secret). No cookie for the GM.
const LAYOUT_MAX = 64 * 1024;
const layoutOwner = (user, req) => {
  if (user.role !== 'gm') return `slot:${user.id}`;
  const who = String(req?.headers?.['remote-user'] ?? '').trim().slice(0, 120);
  return who ? `gm:${who}` : 'gm';
};
tbl('GET', '/layout', 'player', ({ req, user, table }) => {
  const row = db.prepare('SELECT data, updated FROM layouts WHERE table_id = ? AND owner = ?').get(table.id, layoutOwner(user, req));
  return { layout: row ? jparse(row.data, null) : null, updated: row?.updated ?? null };
});
tbl('PUT', '/layout', 'player', ({ req, user, table, body }) => {
  const layout = body?.layout;
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw bad('Bad layout');
  const text = JSON.stringify(layout); if (text.length > LAYOUT_MAX) throw bad('Layout too big');
  db.prepare('INSERT OR REPLACE INTO layouts (table_id, owner, data, updated) VALUES (?,?,?,?)').run(table.id, layoutOwner(user, req), text, now());
  return { ok: true };
});

// ---- player slots (GM)
const slotName = (v, d) => String(v ?? d ?? '').trim().slice(0, 40) || d || 'Player';
const slotIn = (table, id) => { const s = db.prepare('SELECT * FROM slots WHERE id = ? AND table_id = ?').get(idOf(id), table.id); if (!s) throw notFound('Unknown player'); return s; };
tbl('POST', '/slots', 'gm', ({ table, body }) => {
  const r = db.prepare('INSERT INTO slots (table_id, name, color, created) VALUES (?,?,?,?)').run(table.id, slotName(body.name, 'Player'), color(body.color), now());
  pushSlot(Number(r.lastInsertRowid));
  return slotView(getRow('slots', r.lastInsertRowid));
});
tbl('PATCH', '/slots/:id', 'gm', ({ table, params, body }) => {
  const s = slotIn(table, params.id);
  db.prepare('UPDATE slots SET name = ?, color = ? WHERE id = ?').run(body.name !== undefined ? slotName(body.name, s.name) : s.name, body.color !== undefined ? color(body.color, s.color) : s.color, s.id);
  pushSlot(s.id);
  if (getRow('slots', s.id).color !== s.color) broadcast(table.id, { type: 'refresh' }); // the rings of the sheets this player owns (0.6.4)
  return slotView(getRow('slots', s.id));
});
tbl('POST', '/slots/:id/kick', 'gm', ({ table, params }) => {
  const s = slotIn(table, params.id);
  db.prepare('UPDATE slots SET session = NULL, seen = 0 WHERE id = ?').run(s.id);
  dropPlayer(s.id, 'kicked');
  pushSlot(s.id);
  return slotView(getRow('slots', s.id));
});
tbl('DELETE', '/slots/:id', 'gm', ({ table, params }) => {
  const s = slotIn(table, params.id);
  dropPlayer(s.id, 'kicked');
  db.prepare('DELETE FROM slots WHERE id = ?').run(s.id); // its sheet rights go with it
  db.prepare('DELETE FROM notes WHERE table_id = ? AND owner = ?').run(table.id, `slot:${s.id}`); // and its private notes
  db.prepare('DELETE FROM layouts WHERE table_id = ? AND owner = ?').run(table.id, `slot:${s.id}`); // and its layout (0.6.6)
  broadcast(table.id, { type: 'refresh' });
  return { ok: true };
});

// ---- scenes (in a table, or in the GM's map library when table_id is NULL)
/** pass 5 §3.1: new scenes and library maps get 100 px cells (a Universal VTT import keeps its file's grid). */
const DEFAULT_GRID = 100;
const fin = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 10) / 10 : 0);
// walls: [x1, y1, x2, y2, door, open, locked, move, sight] (see public/walls.js); older 6-value walls keep blocking sight only
const cleanWalls = (a) => (Array.isArray(a) ? a.slice(0, 4000).filter(Array.isArray).map((w) => normWall([fin(w[0]), fin(w[1]), fin(w[2]), fin(w[3]), w[4], w[5], w[6], w[7], w[8]])) : []);
// lights are small GM tokens: a light, or an anti-light (removes light; "playersWin": the lights of players' tokens still win)
const cleanLights = (a) => (Array.isArray(a) ? a.slice(0, 300).map((l) => {
  const anti = l?.kind === 'anti';
  return { id: String(l?.id || randomBytes(3).toString('hex')).slice(0, 12), x: fin(l?.x), y: fin(l?.y), radius: radiusStep(l?.radius), kind: anti ? 'anti' : 'light', playersWin: anti && !!l?.playersWin };
}) : []);
// teleport cells: the centre of a grid cell and a group (cells of a group are linked); see public/tp.js
const cleanTps = (a) => (Array.isArray(a) ? a.slice(0, 200).map((c) => ({ id: String(c?.id || randomBytes(3).toString('hex')).slice(0, 12), x: fin(c?.x), y: fin(c?.y), group: String(c?.group ?? '').trim().slice(0, 12) || '1' })) : []);
// revealed areas: a rectangle [x, y, w, h], or a polygon { poly: [[x, y], ...] } (3 to 500 points) drawn with the lasso / polygon tools
const cleanReveal = (a) => (Array.isArray(a) ? a.slice(0, 500).map((r) => {
  if (Array.isArray(r)) return [fin(r[0]), fin(r[1]), Math.abs(fin(r[2])), Math.abs(fin(r[3]))];
  const pts = Array.isArray(r?.poly) ? r.poly.slice(0, 500).filter((p) => Array.isArray(p)).map((p) => [fin(p[0]), fin(p[1])]) : [];
  return pts.length >= 3 ? { poly: pts } : null;
}).filter(Boolean) : []);
const sceneFields = (b, cur = {}) => ({
  fog: b.fog !== undefined ? (b.fog ? 1 : 0) : cur.fog ?? 0, dark: b.dark !== undefined ? (b.dark ? 1 : 0) : cur.dark ?? 0,
  shared: b.sharedVision !== undefined ? (b.sharedVision ? 1 : 0) : cur.shared ?? 0, explore: b.explore !== undefined ? (b.explore ? 1 : 0) : cur.explore ?? 1,
  walls: b.walls !== undefined ? JSON.stringify(cleanWalls(b.walls)) : cur.walls ?? '[]',
  lights: b.lights !== undefined ? JSON.stringify(cleanLights(b.lights)) : cur.lights ?? '[]',
  reveal: b.reveal !== undefined ? JSON.stringify(cleanReveal(b.reveal)) : cur.reveal ?? '[]',
  tps: b.tps !== undefined ? JSON.stringify(cleanTps(b.tps)) : cur.tps ?? '[]',
  name: String(b.name ?? cur.name ?? 'Scene').slice(0, 80) || 'Scene',
  image: b.image !== undefined ? imgUrl(b.image) : cur.image ?? null,
  width: Math.max(0, Math.trunc(num(b.width, cur.width ?? 0))), height: Math.max(0, Math.trunc(num(b.height, cur.height ?? 0))),
  grid: Math.min(500, Math.max(10, Math.trunc(num(b.grid, cur.grid ?? DEFAULT_GRID)))),
  ox: Math.trunc(num(b.ox, cur.ox ?? 0)), oy: Math.trunc(num(b.oy, cur.oy ?? 0)),
  nogrid: b.nogrid !== undefined ? (b.nogrid ? 1 : 0) : cur.nogrid ?? 0, // the grid is not drawn; it still works the same
  images: sceneImages(b, cur),
  pins: b.pins !== undefined ? JSON.stringify(cleanPins(b.pins)) : cur.pins ?? '[]', // only archives still bring pins here (remapPins makes them tokens)
});
/**
 * The background images of a scene (ROADMAP 4 §6.7): [{ url, name }], at most 20 uploaded images; the one shown is "image", always in the list.
 * Walls, lights and tokens stay the same whichever image is shown.
 */
function sceneImages(b, cur) {
  const list = b.images !== undefined ? (Array.isArray(b.images) ? b.images : []).slice(0, 20).map((x) => ({ url: imgUrl(x?.url), name: String(x?.name ?? '').trim().slice(0, 40) })).filter((x) => x.url) : jparse(cur.images, []);
  const image = b.image !== undefined ? imgUrl(b.image) : cur.image ?? null, seen = new Set(), out = [];
  for (const x of [...(image && !list.some((y) => y.url === image) ? [{ url: image, name: '' }] : []), ...list]) if (!seen.has(x.url)) { seen.add(x.url); out.push(x); }
  return JSON.stringify(out.length > 1 ? out : []); // one image (or none): no list to choose from
}
function insertScene(tableId, f) {
  const first = tableId != null && !db.prepare('SELECT 1 FROM scenes WHERE table_id = ?').get(tableId);
  const r = db.prepare('INSERT INTO scenes (table_id, name, image, width, height, grid, ox, oy, active, created, fog, dark, walls, lights, reveal, shared, explore, tps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(tableId, f.name, f.image, f.width, f.height, f.grid, f.ox, f.oy, first ? 1 : 0, now(), f.fog, f.dark, f.walls, f.lights, f.reveal, f.shared, f.explore, f.tps);
  db.prepare('UPDATE scenes SET nogrid = ?, images = ?, pins = ? WHERE id = ?').run(f.nogrid, f.images, f.pins, r.lastInsertRowid);
  if (first) broadcast(tableId, { type: 'refresh' });
  return getRow('scenes', r.lastInsertRowid);
}
function updateScene(cur, body, user = GM) {
  const f = sceneFields(body, cur);
  db.prepare('UPDATE scenes SET name=?, image=?, width=?, height=?, grid=?, ox=?, oy=?, fog=?, dark=?, walls=?, lights=?, reveal=?, shared=?, explore=?, tps=?, nogrid=?, images=?, pins=? WHERE id=?').run(f.name, f.image, f.width, f.height, f.grid, f.ox, f.oy, f.fog, f.dark, f.walls, f.lights, f.reveal, f.shared, f.explore, f.tps, f.nogrid, f.images, f.pins, cur.id);
  const row = getRow('scenes', cur.id);
  pushScene(row);
  return sceneView(row, user);
}
/** A scene to the pages of its table: the GM's pages, and the players' when it is the active one (each with the pins they may see). */
const pushScene = (row) => { if (row.table_id != null) broadcast(row.table_id, (u) => ({ type: 'scene', op: 'upsert', data: sceneView(row, u) }), (u) => u.role === 'gm' || !!row.active); };
/** Pins of journal entries: a scene's list as sent ({ id, x, y, journalId, style: 'pin' | 'token', size }), at most 200. */
const cleanPins = (a) => (Array.isArray(a) ? a.slice(0, 200).filter((p) => Number.isSafeInteger(Number(p?.journalId))).map((p) => ({
  id: String(p?.id || randomBytes(3).toString('hex')).slice(0, 12), x: fin(p?.x), y: fin(p?.y), journalId: Number(p.journalId),
  style: p?.style === 'token' ? 'token' : 'pin', size: Math.min(10, Math.max(0.25, num(p?.size, 1))), ...(p?.hidden ? { hidden: true } : {}), ...(p?.z != null ? { z: num(p.z) } : {}) })) : []);
tbl('POST', '/scenes', 'gm', ({ table, body }) => sceneView(insertScene(table.id, sceneFields({ ...body, pins: [] }))));
tbl('PATCH', '/scenes/:id', 'gm', ({ table, params, body }) => { const cur = inTable('scenes', params.id, table.id); if (!cur) throw notFound(); const { pins, ...rest } = body; return updateScene(cur, rest); }); // eslint-disable-line no-unused-vars
tbl('POST', '/scenes/:id/activate', 'gm', ({ table, params }) => {
  const sc = inTable('scenes', params.id, table.id); if (!sc) throw notFound();
  db.prepare('UPDATE scenes SET active = 0 WHERE table_id = ?').run(table.id); db.prepare('UPDATE scenes SET active = 1 WHERE id = ?').run(sc.id);
  broadcast(table.id, { type: 'refresh', scene: sc.id }); // 0.6.4: every GM page goes to that scene too (scene), not only the players
  return { ok: true };
});
// Doors: anyone at the table opens or closes them (on the active scene); a locked door only by the GM.
// The door is found by its ends (x1, y1, x2, y2), so a stale list on the page cannot toggle the wrong wall.
tbl('POST', '/scenes/:id/door', 'player', ({ user, table, params, body }) => {
  const sc = inTable('scenes', params.id, table.id); if (!sc) throw notFound();
  const gm = user.role === 'gm';
  if (!gm && !sc.active) throw notFound();
  const walls = jparse(sc.walls, []).map(normWall);
  const at = Array.isArray(body.at) ? body.at.map(fin) : [];
  const i = walls.findIndex((w) => w[W.door] && at.length === 4 && w.slice(0, 4).every((v, k) => Math.abs(v - at[k]) < 0.05));
  if (i < 0) throw bad('No door there');
  if (walls[i][W.locked] && !gm) throw forbidden('This door is locked');
  walls[i][W.open] = body.open === undefined ? (walls[i][W.open] ? 0 : 1) : body.open ? 1 : 0;
  return updateScene(sc, { walls }, user);
});
/// ---- exploration memory ("dynamic fog"): what each player slot has seen of a scene, as half-cell bitmaps (public/vision.js):
// "bits" = seen at all, "color" = seen in colour (a half cell seen only through darkvision stays black and white in the memory).
// Pages OR what they see into it; the server ORs again, so nothing seen is ever lost. The GM resets it, per player or for all.
const exploreRow = (sceneId, slotId) => db.prepare('SELECT * FROM explored WHERE scene_id = ? AND slot_id = ?').get(sceneId, slotId);
function exploredOf(sc, slotId) {
  const d = exploreDims(sc), row = exploreRow(sc.id, slotId);
  const fits = row && row.cols === d.cols && row.rows === d.rows; // the map changed size or grid since: start over
  const b64 = (v) => Buffer.from(v).toString('base64');
  return { ...d, bits: fits ? b64(row.bits) : '', color: fits ? b64(row.color ?? row.bits) : '' }; // memories from before colour: all in colour
}
tbl('GET', '/scenes/:id/explored', 'player', ({ user, table, params, url }) => {
  const sc = inTable('scenes', params.id, table.id); if (!sc) throw notFound();
  if (user.role === 'gm') return exploredOf(sc, slotIn(table, url.searchParams.get('slot')).id); // the GM looking as a player
  if (!sc.active) throw notFound();
  return exploredOf(sc, user.id);
});
tbl('POST', '/scenes/:id/explored', 'player', ({ user, table, params, body }) => {
  if (user.role === 'gm') throw bad('Only players explore');
  const sc = inTable('scenes', params.id, table.id); if (!sc || !sc.active) throw notFound();
  if (!sc.explore) return exploredOf(sc, user.id); // memory off on this scene: nothing is kept
  const d = exploreDims(sc), size = Math.ceil((d.cols * d.rows) / 8);
  if (d.cols * d.rows > 4_000_000) throw bad('Map too large for the exploration memory');
  if (body.cols !== d.cols || body.rows !== d.rows) throw new HttpError(409, 'The map changed, reload');
  const incoming = Buffer.from(String(body.bits ?? ''), 'base64');
  const inColor = body.color === undefined ? incoming : Buffer.from(String(body.color), 'base64');
  if (incoming.length !== size || inColor.length !== size) throw bad('Bad exploration bitmap');
  const row = exploreRow(sc.id, user.id), bits = Buffer.alloc(size), color = Buffer.alloc(size);
  if (row && row.cols === d.cols && row.rows === d.rows) { Buffer.from(row.bits).copy(bits); Buffer.from(row.color ?? row.bits).copy(color); }
  for (let i = 0; i < size; i++) { bits[i] |= incoming[i] | inColor[i]; color[i] |= inColor[i]; }
  db.prepare('INSERT INTO explored (scene_id, slot_id, cols, rows, bits, color, updated) VALUES (?,?,?,?,?,?,?) ON CONFLICT(scene_id, slot_id) DO UPDATE SET cols = excluded.cols, rows = excluded.rows, bits = excluded.bits, color = excluded.color, updated = excluded.updated')
    .run(sc.id, user.id, d.cols, d.rows, bits, color, now());
  return { ...d, bits: bits.toString('base64'), color: color.toString('base64') };
});
tbl('DELETE', '/scenes/:id/explored', 'gm', ({ table, params, url }) => {
  const sc = inTable('scenes', params.id, table.id); if (!sc) throw notFound();
  const slot = url.searchParams.get('slot') ? slotIn(table, url.searchParams.get('slot')) : null;
  if (slot) db.prepare('DELETE FROM explored WHERE scene_id = ? AND slot_id = ?').run(sc.id, slot.id);
  else db.prepare('DELETE FROM explored WHERE scene_id = ?').run(sc.id);
  broadcast(table.id, { type: 'explored', sceneId: sc.id }, (u) => u.role === 'player' && (!slot || u.id === slot.id)); // their pages forget too
  return { ok: true };
});
tbl('DELETE', '/scenes/:id', 'gm', ({ table, params }) => {
  const sc = inTable('scenes', params.id, table.id); if (!sc) throw notFound();
  const linked = db.prepare('SELECT actor_id FROM tokens WHERE scene_id = ? AND actor_id IS NOT NULL').all(sc.id).map((r) => r.actor_id);
  db.prepare('DELETE FROM scenes WHERE id = ?').run(sc.id);
  dropLoneCopies(table, linked); // the copies of the creatures put on it go with their tokens (0.6.6)
  broadcast(table.id, { type: 'refresh' });
  return { ok: true };
});
/**
 * A Universal VTT map (.uvtt, .dd2vtt, .df2vtt): a new scene with its image (kept like an upload), its grid, its walls (tangible and opaque)
 * and its doors. The body is the file itself; ?name= names the scene. A table scene, or a map of the library (tableId null).
 */
async function importUvtt(req, url, tableId) {
  const text = (await readBody(req, Math.ceil(MAX_UPLOAD * 1.4) + 1024 * 1024)).toString('utf8'); // the image is inside, in base64
  let map;
  try { map = parseUvtt(JSON.parse(text)); } catch (e) { throw bad(e instanceof SyntaxError ? 'Not a Universal VTT file (not JSON)' : e.message); }
  let image = null;
  if (map.image) {
    if (map.image.buf.length > MAX_UPLOAD) throw bad(`The map image is too big (max ${Math.round(MAX_UPLOAD / 1048576)} MB)`);
    checkMapImage(map.image.buf, { w: map.width, h: map.height });
    const file = `${createHash('sha256').update(map.image.buf).digest('hex')}.${map.image.ext}`;
    if (!existsSync(join(UPLOAD_DIR, file))) writeFileSync(join(UPLOAD_DIR, file), map.image.buf);
    image = `/uploads/${file}`;
  }
  const name = String(url.searchParams.get('name') ?? '').trim() || 'Universal VTT';
  return sceneView(insertScene(tableId, sceneFields({ name, image, width: map.width, height: map.height, grid: map.grid, ox: 0, oy: 0, walls: map.walls })));
}
tbl('POST', '/scenes/uvtt', 'gm', ({ req, url, table }) => importUvtt(req, url, table.id));
admin('POST', '/library/scenes/uvtt', ({ req, url }) => importUvtt(req, url, null));
// The map library: maps prepared outside any table (walls, lights...), copied into tables.
const libScene = (id) => { const s = getRow('scenes', id); if (!s || s.table_id != null) throw notFound(); return s; };
admin('GET', '/library', () => ({ scenes: db.prepare('SELECT * FROM scenes WHERE table_id IS NULL ORDER BY name').all().map((s) => sceneView(s)) }));
admin('POST', '/library/scenes', ({ body }) => { const s = insertScene(null, sceneFields(body)); if (body.campaignIds !== undefined) setMapCampaigns(s.id, body.campaignIds); return sceneView(s); });
admin('PATCH', '/library/scenes/:id', ({ params, body }) => { const s = libScene(params.id); if (body.campaignIds !== undefined) setMapCampaigns(s.id, body.campaignIds); return updateScene(s, body); });
admin('DELETE', '/library/scenes/:id', ({ params }) => { db.prepare('DELETE FROM scenes WHERE id = ?').run(libScene(params.id).id); return { ok: true }; });
/** Copy any map (library or table) into a table, or into the library when "table" is empty. Tokens are not copied. */
admin('POST', '/scenes/:id/copy', ({ params, body }) => {
  const src = getRow('scenes', params.id); if (!src) throw notFound();
  const target = body.table ? tableBySlug(body.table) : null;
  if (body.table && !target) throw bad('Unknown table');
  const made = insertScene(target?.id ?? null, sceneFields({ name: body.name, ...(target?.id !== src.table_id || !target ? { pins: [] } : {}) }, src)); // pins point to the table's journal
  // into the library: it keeps the campaigns of the library map it was copied from, or takes the campaign of the table it comes from
  if (!target) setMapCampaigns(made.id, src.table_id == null ? mapCampaignIds(src.id) : [getRow('game_tables', src.table_id)?.campaign_id].filter((x) => x != null));
  return sceneView(made);
});

// ---- tokens
tbl('POST', '/tokens', 'gm', ({ table, by, body }) => {
  const scene = inTable('scenes', body.sceneId, table.id); if (!scene) throw bad('Unknown scene');
  let actor = body.actorId ? inTable('actors', body.actorId, table.id) : null;
  // creatures (0.6.6): a model's token, or a copy's token pasted, gets a new copy (the next number); "restore" puts back a copy deleted with
  // its token (the GM's undo), with its name, number, state and rights
  if (actor && (actor.creature || actor.copy)) {
    const r = body.restore && typeof body.restore === 'object' ? body.restore : null;
    actor = makeCopy(table, actor, r ? { name: String(r.name ?? '').slice(0, 80) || null, data: r.data, perms: r.perms, owner: r.owner != null ? idOf(r.owner) : null, number: Number.isSafeInteger(r.copyNo) && !copiesOf(table.id, actor.copy ? actor.template_id : actor.id).includes(r.copyNo) ? r.copyNo : null } : {});
    body.name = actor.name;
    pushActor(actor, null); syncCompendium(table);
  }
  const journal = !actor && body.journalId != null ? inTable('journals', body.journalId, table.id) : null; // a journal entry on the map (0.6.5)
  if (body.journalId != null && !actor && !journal) throw bad('Unknown journal entry');
  const portrait = actor ? tokenImage(jparse(actor.data, {})) : null;
  if (body.size === undefined && actor) body.size = jparse(actor.data, {}).tokenSize ?? 1; // the sheet's token size (pass 5 §3.7)
  if (journal) Object.assign(body, { name: journal.title, image: null, vision: 0, light: 0, sight: false, color: '#3a0023' });
  const r = db.prepare('INSERT INTO tokens (scene_id, name, x, y, size, image, color, actor_id, hidden, vision, light, sight, life) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    scene.id, String(body.name ?? actor?.name ?? 'Token').slice(0, 60), num(body.x, scene.width / 2), num(body.y, scene.height / 2),
    Math.min(10, Math.max(0.25, num(body.size, 1))), imgUrl(body.image) ?? portrait, color(body.color), actor?.id ?? null, body.hidden ? 1 : 0,
    Math.min(100, Math.max(0, num(body.vision, 100))), Math.min(100, Math.max(0, num(body.light, 0))), body.sight ? 1 : 0, ['dead', 'alive'].includes(body.life) ? body.life : 'auto'); // vision in cells: 0 = none, 100 by default
  db.prepare('UPDATE tokens SET z = (SELECT coalesce(max(z), 0) FROM tokens WHERE scene_id = ?), hpbar = ? WHERE id = ?').run(scene.id, body.hpbar === 'all' ? 'all' : 'gm', r.lastInsertRowid); // a new token goes on top; its HP bar: the GM's by default
  if (journal) db.prepare('UPDATE tokens SET journal_id = ?, style = ? WHERE id = ?').run(journal.id, body.style === 'token' ? 'token' : 'pin', r.lastInsertRowid);
  const row = getRow('tokens', r.lastInsertRowid);
  pushToken(row, by);
  return { ...tokenView(row), ...(actor?.copy ? { actor: actorView(actor, GM) } : {}) }; // a new copy: its sheet comes with it
});
// The GM's freeze (ROADMAP 4 §6.2): while it is on, the server refuses every move of a player's token (the GM still moves everything).
tbl('POST', '/freeze', 'gm', ({ table, body }) => {
  db.prepare('UPDATE game_tables SET frozen = ? WHERE id = ?').run(body.on ? 1 : 0, table.id);
  const view = tableView(getRow('game_tables', table.id));
  broadcast(table.id, { type: 'table', data: view });
  return view;
});
// A ping (ROADMAP 4 §6.3): a short animation at a spot, for everybody, in the colour of whoever made it. Nothing is stored.
const pingTimes = new Map(); // page id -> times of its last pings
tbl('POST', '/ping', 'player', ({ user, table, by, body }) => {
  const t = now(), recent = (pingTimes.get(by ?? user.id) ?? []).filter((x) => t - x < 3000);
  if (recent.length >= 5) return { ok: false }; // not a flood
  recent.push(t); pingTimes.set(by ?? user.id, recent);
  const sc = user.role === 'gm' && body.sceneId ? inTable('scenes', body.sceneId, table.id) : db.prepare('SELECT * FROM scenes WHERE active = 1 AND table_id = ?').get(table.id);
  if (!sc) throw bad('No scene');
  broadcast(table.id, { type: 'ping', sceneId: sc.id, x: fin(body.x), y: fin(body.y), color: user.role === 'gm' ? GM.color : user.color, name: whoName(user) },
    (u) => u.role === 'gm' || !!sc.active);
  return { ok: true };
});
// The ruler (pass 5 §3.5): where a page is measuring, relayed live to the others of the table (their page drops it a few seconds after the
// last news). One ruler per page (a new one replaces the old); nothing is stored; at most ~10 updates a second per page get through.
const rulerTimes = new Map(); // page id -> times of its recent updates
tbl('POST', '/ruler', 'player', ({ user, table, by, body }) => {
  if (!by) throw bad('Missing X-Client');
  const times = rulerTimes.get(by) ?? []; rulerTimes.set(by, times);
  if (!rulerAllowed(times, now())) return { ok: false }; // too fast: dropped (the next one carries the new position)
  const sc = user.role === 'gm' && body.sceneId ? inTable('scenes', body.sceneId, table.id) : db.prepare('SELECT * FROM scenes WHERE active = 1 AND table_id = ?').get(table.id);
  if (!sc) throw bad('No scene');
  const pts = body.pts === null ? null : cleanRulerPts(body.pts);
  if (body.pts !== null && !pts) throw bad('Bad ruler');
  broadcast(table.id, { type: 'ruler', key: by, sceneId: sc.id, pts, color: user.role === 'gm' ? GM.color : user.color, name: whoName(user) }, (u) => u.role === 'gm' || !!sc.active);
  return { ok: true };
});
setInterval(() => { const t = now(); for (const [k, v] of rulerTimes) if (!v.length || t - v[v.length - 1] > 5000) rulerTimes.delete(k); }, 60_000).unref();
tbl('PATCH', '/tokens/:id', 'player', ({ user, table, by, params, body }) => {
  const cur = tokenInTable(params.id, table.id); if (!cur) throw notFound();
  const actor = cur.actor_id ? getRow('actors', cur.actor_id) : null;
  const gm = user.role === 'gm';
  if (!gm && !(actor && canEditActor(user, actor) && !cur.hidden)) throw forbidden(); // players move the tokens of sheets they can edit
  // the GM's freeze (ROADMAP 4 §6.2): players' tokens stay put; the GM moves anything
  if (!gm && table.frozen && ((body.x !== undefined && num(body.x, cur.x) !== cur.x) || (body.y !== undefined && num(body.y, cur.y) !== cur.y) || (body.via != null))) {
    throw Object.assign(new HttpError(423, 'The GM has frozen the tokens'), { data: { token: tokenView(cur, user), frozen: true } });
  }
  const n = { x: num(body.x, cur.x), y: num(body.y, cur.y), image: body.image !== undefined ? imgUrl(body.image) : cur.image };
  // A move may start from a ghost ("via" a TP cell linked to the one the token stands on): the token teleports there first.
  const sc = sceneOf(cur.scene_id), from = { x: cur.x, y: cur.y };
  if (body.via !== undefined && body.via !== null) {
    const start = ghostStart(jparse(sc?.tps, []), sc?.grid || 70, cur, String(body.via));
    if (!start) throw Object.assign(new HttpError(409, 'This token is not on a linked teleport cell'), { data: { token: tokenView(cur, user) } });
    Object.assign(from, start);
  }
  // players cannot walk through tangible walls or closed doors (the GM always can). The page sends a move once, on release, with the
  // way the token went ("path": its waypoints, without the start and the end): every segment is checked; one blocked segment refuses it all.
  const waypoints = body.path !== undefined && body.path !== null ? cleanPath(body.path) : [];
  if (!waypoints) throw bad('Bad path');
  // a way that comes back where it started (pass 5 §2.5) is a move too: checked, animated, and it reveals what is seen on it
  const way = n.x !== from.x || n.y !== from.y || waypoints.length ? [from, ...waypoints, { x: n.x, y: n.y }] : null;
  if (!gm && way && pathBlocked(jparse(sc?.walls, []).map(normWall), way)) {
    throw Object.assign(new HttpError(409, 'A wall is in the way'), { data: { token: tokenView(cur, user) } }); // the page snaps back to it
  }
  if (gm) {
    n.name = body.name !== undefined ? String(body.name).slice(0, 60) : cur.name;
    n.size = body.size !== undefined ? Math.min(10, Math.max(0.25, num(body.size, 1))) : cur.size;
    n.vision = body.vision !== undefined ? Math.min(100, Math.max(0, num(body.vision, 0))) : cur.vision;
    n.light = body.light !== undefined ? Math.min(100, Math.max(0, num(body.light, 0))) : cur.light;
    n.sight = body.sight !== undefined ? (body.sight ? 1 : 0) : cur.sight;
    n.color = body.color !== undefined ? color(body.color) : cur.color;
    n.hidden = body.hidden !== undefined ? (body.hidden ? 1 : 0) : cur.hidden;
    n.life = body.life !== undefined ? (['auto', 'dead', 'alive'].includes(body.life) ? body.life : 'auto') : cur.life;
    n.hpbar = body.hpbar !== undefined ? (body.hpbar === 'all' ? 'all' : 'gm') : cur.hpbar; // who sees its HP bar (pass 5 §3.8)
    n.actor_id = cur.journal_id != null ? null : body.actorId !== undefined ? (body.actorId ? inTable('actors', body.actorId, table.id)?.id ?? null : null) : cur.actor_id;
    if (n.actor_id != null && n.actor_id !== cur.actor_id) { // linked to a creature (0.6.6): to a new copy of it, never to the model or another token's copy
      const target = getRow('actors', n.actor_id);
      if (target.creature || target.copy) { const c = makeCopy(table, target); n.actor_id = c.id; n.name = c.name; pushActor(c, null); syncCompendium(table); }
    }
    n.style = cur.journal_id == null ? null : body.style !== undefined ? (body.style === 'token' ? 'token' : 'pin') : cur.style; // a pin, or a token with the entry's picture
    // the order of the tokens (ROADMAP 4 §6.4): to the front (above every other token of the scene) or to the back
    if (body.order === 'front' || body.order === 'back') {
      const r = db.prepare('SELECT max(z) AS hi, min(z) AS lo FROM tokens WHERE scene_id = ? AND id != ?').get(cur.scene_id, cur.id);
      n.z = body.order === 'front' ? (r.hi ?? 0) + 1 : (r.lo ?? 0) - 1;
    }
  }
  const m = { ...cur, ...n };
  db.prepare('UPDATE tokens SET name=?, x=?, y=?, size=?, image=?, color=?, actor_id=?, hidden=?, vision=?, light=?, sight=?, life=?, z=?, hpbar=?, style=? WHERE id=?').run(m.name, m.x, m.y, m.size, m.image, m.color, m.actor_id, m.hidden, m.vision, m.light, m.sight, m.life ?? 'auto', m.z ?? 0, m.hpbar === 'all' ? 'all' : 'gm', m.style ?? null, cur.id);
  const row = getRow('tokens', cur.id), path = way?.map((p) => [p.x, p.y]) ?? null;
  pushToken(row, by, path);
  if (cur.actor_id !== row.actor_id) dropLoneCopies(table, [cur.actor_id]); // its former copy, now linked to nothing
  return { ...tokenView(row, user), ...(path ? { path } : {}) };
});
tbl('DELETE', '/tokens/:id', 'gm', ({ table, by, params }) => {
  const row = tokenInTable(params.id, table.id); if (!row) throw notFound();
  const pub = !!sceneOf(row.scene_id)?.active;
  db.prepare('DELETE FROM tokens WHERE id = ?').run(row.id);
  lookShown.delete(row.id);
  broadcast(table.id, { type: 'token', op: 'delete', data: { id: row.id }, by }, (u) => u.role === 'gm' || pub);
  dropLoneCopies(table, [row.actor_id]); // a creature's copy goes with its token (0.6.6)
  return { ok: true };
});

// ---- actors (sheets). Only the GM creates and deletes them; players edit the ones they have the "edit" right on.
/** Aliases already used in a table, but the one of the sheet "except". */
const aliasesOf = (tableId, except = -1) => db.prepare('SELECT alias FROM actors WHERE table_id = ? AND id != ? AND alias IS NOT NULL').all(tableId, except).map((r) => r.alias);
function insertActor(table, name, data, { sync = true } = {}) {
  const t = now(), clean = String(name ?? 'New character').slice(0, 80) || 'New character';
  const r = db.prepare('INSERT INTO actors (table_id, name, owner_id, data, created, updated, campaign_id, alias, alias_auto) VALUES (?,?,?,?,?,?,?,?,1)')
    .run(table.id, clean, null, JSON.stringify(data), t, t, table.campaign_id ?? null, uniqueAlias(clean, aliasesOf(table.id)));
  if (sync) syncCompendium(table);
  return getRow('actors', r.lastInsertRowid);
}
// ---- creatures (0.6.6). A model (creature = 1) is never put on the map itself: each token put down from it gets a copy, a sheet of its own
// made from the model as it is at that moment, then independent. Its number is the next one of its model, chosen here (one request at a
// time: no two copies get the same number). The copy takes the model's player rights and owner. A copy lives as long as a token is linked
// to it: deleting the token (alone, several, or with its scene) deletes it.
const copiesOf = (tableId, templateId) => db.prepare('SELECT copy_no FROM actors WHERE table_id = ? AND copy = 1 AND template_id IS ?').all(tableId, templateId).map((r) => r.copy_no);
/** A new copy of sheet src (a model, or another copy: then of the same model, with the state of that copy). Returns the new row. */
function makeCopy(table, src, { name = null, data = null, perms = null, owner, number = null } = {}) {
  const templateId = src.copy ? src.template_id : src.id;
  const base = src.copy ? src.copy_base || src.name.replace(/\s+\d+$/, '') : src.name;
  const n = number ?? nextCopyNumber(copiesOf(table.id, templateId));
  const sys = getSystem(table.id), cleanData = sanitizeActorData(data ?? jparse(src.data, {}), sys);
  const row = insertActor(table, name ?? copyName(base, n), cleanData, { sync: false });
  db.prepare('UPDATE actors SET copy = 1, creature = 0, template_id = ?, copy_no = ?, copy_base = ?, owner_slot = ?, campaign_id = ? WHERE id = ?')
    .run(templateId, n, base.slice(0, 80), owner !== undefined ? owner : src.owner_slot ?? null, src.campaign_id ?? table.campaign_id ?? null, row.id);
  const slots = new Set(slotsOf(table.id).map((x) => x.id));
  for (const [sid, lvl] of Object.entries(perms ?? permsOf(src.id))) if (slots.has(idOf(sid)) && PERM_LEVELS.includes(lvl)) db.prepare('INSERT OR IGNORE INTO actor_perms (actor_id, slot_id, level) VALUES (?,?,?)').run(row.id, idOf(sid), lvl);
  db.prepare("UPDATE actors SET owner_slot = NULL WHERE id = ? AND owner_slot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM actor_perms WHERE actor_id = ? AND slot_id = actors.owner_slot AND level = 'edit')").run(row.id, row.id);
  return getRow('actors', row.id);
}
/** Delete a sheet (and tell the pages): the chat keeps its name. */
function deleteActor(table, row) {
  keepNameInChat(row);
  db.prepare('DELETE FROM actors WHERE id = ?').run(row.id);
  broadcast(table.id, { type: 'actor', op: 'delete', data: { id: row.id } });
}
/** The copies among these sheet ids that no token is linked to any more go (0.6.6). Returns how many. */
function dropLoneCopies(table, actorIds) {
  let n = 0;
  for (const id of new Set(actorIds.filter((x) => x != null))) {
    const row = getRow('actors', id);
    if (!row || !row.copy || row.table_id !== table.id || db.prepare('SELECT 1 FROM tokens WHERE actor_id = ?').get(id)) continue;
    deleteActor(table, row); n++;
  }
  if (n) { syncCompendium(table); pushNpcs(table.id); }
  return n;
}
tbl('POST', '/actors', 'gm', ({ table, by, body }) => {
  const sys = getSystem(table.id);
  const data = body.data ? fillResources(sys, sanitizeActorData(body.data, sys)) : defaultActorData(sys); // new characters start full
  const row = insertActor(table, body.name, data);
  pushActor(row, by);
  return actorView(row, GM);
});
function editableActor(user, table, id) {
  const row = inTable('actors', id, table.id); if (!row) throw notFound();
  if (!canEditActor(user, row)) throw forbidden();
  return row;
}
tbl('PATCH', '/actors/:id', 'player', ({ user, table, by, params, body }) => {
  const cur = editableActor(user, table, params.id), sys = getSystem(table.id);
  const name = body.name !== undefined ? String(body.name).slice(0, 80) || cur.name : cur.name;
  let data = JSON.parse(cur.data), masksChanged = false;
  if (body.data) { // a higher max (level, stats, gear) raises current HP/mana/favors by the same amount
    const next = sanitizeActorData(body.data, sys);
    const was = sanitizeActorData(data, sys);
    if (user.role !== 'gm') { next.manual = was.manual; next.hideName = was.hideName; next.hideImage = was.hideImage; } // the manual mode and the masks are the GM's alone
    else if (next.hideName !== was.hideName || next.hideImage !== was.hideImage) masksChanged = true;
    data = followMax(resourceMaxes(sys, sanitizeActorData(data, sys)), resourceMaxes(sys, next), next);
  }
  if (body.creature !== undefined) { // a creature model (0.6.6): the GM's; a copy never becomes one (see save-creature)
    if (user.role !== 'gm') throw forbidden();
    if (cur.copy) throw bad("A creature's copy cannot be a model: save it as a new creature sheet");
    db.prepare('UPDATE actors SET creature = ? WHERE id = ?').run(body.creature ? 1 : 0, cur.id);
  }
  if (body.shown !== undefined) { // list it to players in the compendium (name + picture only)
    if (user.role !== 'gm') throw forbidden();
    db.prepare('UPDATE actors SET shown = ? WHERE id = ?').run(body.shown ? 1 : 0, cur.id);
  }
  // "@" alias: the GM's alone. Empty = follow the name again. A taken alias gets a number; "mj" / "gm" are reserved.
  if (body.alias !== undefined) {
    if (user.role !== 'gm') throw forbidden();
    const want = aliasFrom(body.alias);
    if (NARRATOR.includes(want.toLowerCase())) throw bad('"@mj" and "@gm" are reserved for narration');
    db.prepare('UPDATE actors SET alias = ?, alias_auto = ? WHERE id = ?').run(uniqueAlias(want || name, aliasesOf(table.id, cur.id)), want ? 0 : 1, cur.id);
  } else if (name !== cur.name && cur.alias_auto) db.prepare('UPDATE actors SET alias = ? WHERE id = ?').run(uniqueAlias(name, aliasesOf(table.id, cur.id)), cur.id);
  db.prepare('UPDATE actors SET name=?, data=?, updated=? WHERE id=?').run(name, JSON.stringify(data), now(), cur.id);
  const row = getRow('actors', cur.id);
  pushActor(row, by);
  if (body.data) syncCompendium(table);
  if (row.shown || cur.shown || isPCRow(row.id)) pushNpcs(table.id); // a player character is in the players' lists too (0.6.4)
  if (masksChanged) broadcast(table.id, { type: 'refresh' }, (u) => u.role === 'player'); // tokens, chat, compendium, sheets: everything is sent again, masked
  const oldPortrait = tokenImage(jparse(cur.data, {})), newPortrait = tokenImage(data); // the map tokens follow the sheet's picture
  if (body.data && oldPortrait !== newPortrait) {
    db.prepare('UPDATE tokens SET image = ? WHERE actor_id = ?').run(newPortrait, cur.id);
    for (const t of db.prepare('SELECT * FROM tokens WHERE actor_id = ?').all(cur.id)) pushToken(t, by);
  }
  return actorView(row, user);
});
// "Save as a creature sheet" (0.6.6): a new model made from a copy as it is now (its state and rights); the model it came from is not touched.
tbl('POST', '/actors/:id/save-creature', 'gm', ({ table, by, params, body }) => {
  const cur = inTable('actors', params.id, table.id); if (!cur) throw notFound();
  if (!cur.copy) throw bad('Only the sheet of a creature token can be saved as a creature sheet');
  const models = db.prepare('SELECT name FROM actors WHERE table_id = ? AND creature = 1').all(table.id).map((r) => r.name);
  const name = String(body.name ?? '').trim().slice(0, 80) || modelNameFor(cur.name, cur.copy_base, models);
  const row = insertActor(table, name, sanitizeActorData(jparse(cur.data, {}), getSystem(table.id)));
  db.prepare('UPDATE actors SET creature = 1, owner_slot = ?, campaign_id = ? WHERE id = ?').run(cur.owner_slot ?? null, cur.campaign_id ?? null, row.id);
  for (const [sid, lvl] of Object.entries(permsOf(cur.id))) db.prepare('INSERT INTO actor_perms (actor_id, slot_id, level) VALUES (?,?,?)').run(row.id, idOf(sid), lvl);
  const fresh = getRow('actors', row.id);
  pushActor(fresh, by);
  return actorView(fresh, GM);
});
// The GM's "reset favors" (pass 5 §5.4): every sheet of the table, PCs and NPCs, back to its maximum of favors.
tbl('POST', '/actors/favors/reset', 'gm', ({ table, by }) => {
  const sys = getSystem(table.id); let n = 0;
  for (const row of db.prepare('SELECT * FROM actors WHERE table_id = ?').all(table.id)) {
    const raw = jparse(row.data, {}), max = resourceMaxes(sys, sanitizeActorData(raw, sys)).fav;
    if ((raw.fav?.cur ?? 0) === max) continue;
    raw.fav = { ...(raw.fav ?? {}), cur: max }; n++;
    db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(raw), now(), row.id);
    pushActor(getRow('actors', row.id), by);
  }
  return { ok: true, changed: n };
});
tbl('PUT', '/actors/:id/perms', 'gm', ({ table, by, params, body }) => {
  const row = inTable('actors', params.id, table.id); if (!row) throw notFound();
  const slots = new Set(slotsOf(table.id).map((s) => s.id));
  const wanted = Object.entries(body.perms && typeof body.perms === 'object' ? body.perms : {}).map(([k, v]) => [idOf(k), v]).filter(([sid, lvl]) => slots.has(sid) && PERM_LEVELS.includes(lvl));
  db.exec('BEGIN');
  try {
    // 0.6.4: one owner per sheet (a slot of this table, or none: the GM's). The owner always has the Edit right; an owner who loses it is no
    // longer the owner. Without "owner" in the body, the owner stays (if they still have Edit).
    const ownerWanted = body.owner === undefined ? row.owner_slot : body.owner == null || body.owner === '' ? null : idOf(body.owner);
    const owner = ownerWanted != null && slots.has(ownerWanted) ? ownerWanted : null;
    const levels = new Map(wanted);
    if (owner != null && body.owner !== undefined) levels.set(owner, 'edit');
    db.prepare('DELETE FROM actor_perms WHERE actor_id = ?').run(row.id);
    for (const [sid, lvl] of levels) db.prepare('INSERT INTO actor_perms (actor_id, slot_id, level) VALUES (?,?,?)').run(row.id, sid, lvl);
    db.prepare('UPDATE actors SET owner_slot = ? WHERE id = ?').run(owner != null && levels.get(owner) === 'edit' ? owner : null, row.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  broadcast(table.id, { type: 'refresh' }, (u) => u.role !== 'gm'); // what each player can see changed
  const fresh = getRow('actors', row.id);
  pushActor(fresh, by);
  for (const t of db.prepare('SELECT * FROM tokens WHERE actor_id = ?').all(row.id)) pushToken(t, null); // "player's token" and its ring may have changed
  return actorView(fresh, GM);
});
tbl('DELETE', '/actors/:id', 'gm', ({ table, params }) => {
  const cur = inTable('actors', params.id, table.id); if (!cur) throw notFound();
  const tokens = cur.copy ? db.prepare('SELECT t.id, s.active FROM tokens t JOIN scenes s ON s.id = t.scene_id WHERE t.actor_id = ?').all(cur.id) : [];
  deleteActor(table, cur);
  for (const tk of tokens) { // a creature's copy and its token go together (0.6.6), whichever is deleted
    db.prepare('DELETE FROM tokens WHERE id = ?').run(tk.id); lookShown.delete(tk.id);
    broadcast(table.id, { type: 'token', op: 'delete', data: { id: tk.id } }, (u) => u.role === 'gm' || !!tk.active);
  }
  syncCompendium(table);
  pushNpcs(table.id); // listed, or a player character in a player's list (0.6.4)
  return { ok: true };
});
tbl('POST', '/actors/:id/cast', 'player', ({ user, table, by, params, body }) => {
  const cur = editableActor(user, table, params.id), sys = getSystem(table.id);
  // 0.6.5: the roll card of this cast (its "chatId"), the page's own, keeps who paid and how much, so that the cast can be cancelled
  const card = body.chatId != null ? inTable('chat', body.chatId, table.id) : null, cardBody = card ? jparse(card.body, {}) : null;
  const castCard = card && card.user_id === user.id && card.actor_id === cur.id && cardBody?.t === 'roll' && !cardBody.cast ? card : null;
  const before = sanitizeActorData(JSON.parse(cur.data), sys);
  const { data, spell, mpSpent, hpSpent } = castSpell(sys, before, body.spellId);
  db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(data), now(), cur.id);
  const row = getRow('actors', cur.id);
  pushActor(row, by);
  const cost = [mpSpent && `${mpSpent} mana`, hpSpent && `${hpSpent} HP`].filter(Boolean).join(' + ') || 'free';
  const stat = sys.stats.find((x) => x.id === spell.stat)?.label ?? spell.stat; // the stat it is cast with (0.6.3)
  const info = postChat(table, user, cur.id, null, { t: 'info', cast: { spell: spell.name, cost, stat } }); // the text is made by chatView(), with the name each page may see
  if (castCard) { // what was really taken (HP never go under 0)
    cardBody.cast = { actorId: cur.id, mp: before.mp.cur - data.mp.cur, hp: before.hp.cur - data.hp.cur, infoId: info.id };
    db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(cardBody), castCard.id); pushChat(getRow('chat', castCard.id));
  }
  return actorView(row, user);
});

// A weapon's magazine (0.6.5): a shot takes one round out (refused when the magazine is empty), a reload fills it from the reserve. The
// server does it, for the GM or a player who may edit the sheet; the page never writes these numbers for a shot or a reload.
for (const op of ['fire', 'reload']) tbl('POST', `/actors/:id/items/:item/${op}`, 'player', ({ user, table, by, params }) => {
  const cur = editableActor(user, table, params.id), sys = getSystem(table.id), data = sanitizeActorData(JSON.parse(cur.data), sys);
  const it = data.items.find((x) => x.id === String(params.item));
  if (!it || it.type !== 'weapon' || !it.ammo.on) throw bad('This weapon has no magazine');
  const r = op === 'fire' ? fireAmmo(it.ammo) : reloadAmmo(it.ammo);
  if (r.error === 'empty') throw Object.assign(bad('The magazine is empty: reload'), { data: { code: 'magEmpty' } });
  if (op === 'reload' && !r.moved) throw Object.assign(bad(it.ammo.mag >= it.ammo.magMax ? 'The magazine is already full' : 'No ammunition left'), { data: { code: it.ammo.mag >= it.ammo.magMax ? 'magFull' : 'noAmmo' } });
  it.ammo = r.ammo;
  db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(data), now(), cur.id);
  const row = getRow('actors', cur.id); pushActor(row, by);
  return actorView(row, user);
});
// The sheet's bed (pass 5 §6.14): HP and mana back to their maximum, for the GM or a player who may edit the sheet. A message in the
// chat says what was gained, with an "undo" that puts back exactly the values before (same right needed).
tbl('POST', '/actors/:id/rest', 'player', ({ user, table, by, params }) => {
  const cur = editableActor(user, table, params.id), sys = getSystem(table.id);
  const { data, rest } = restActor(sys, sanitizeActorData(JSON.parse(cur.data), sys));
  db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(data), now(), cur.id);
  const row = getRow('actors', cur.id);
  pushActor(row, by);
  postChat(table, user, cur.id, null, { t: 'info', rest }); // the words are the page's (its language), the name the one each page may see
  return actorView(row, user);
});
tbl('POST', '/chat/:id/rest-undo', 'player', ({ user, table, by, params }) => {
  const msg = chatIn(user, table, params.id), body = JSON.parse(msg.body);
  if (body.t !== 'info' || !body.rest) throw bad('Not a rest');
  if (body.rest.undone) throw bad('Already undone');
  const actor = msg.actor_id ? inTable('actors', msg.actor_id, table.id) : null; if (!actor) throw bad('That character no longer exists');
  if (!canEditActor(user, actor)) throw forbidden('You can only undo on your own characters');
  const sys = getSystem(table.id);
  db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(undoRest(sanitizeActorData(JSON.parse(actor.data), sys), body.rest)), now(), actor.id);
  pushActor(getRow('actors', actor.id), by);
  body.rest.undone = true;
  db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(body), msg.id);
  const row = getRow('chat', msg.id); pushChat(row);
  return chatView(row, user);
});

// ---- chat & rolls
function postChat(table, user, actorId, whisper, body) {
  const r = db.prepare('INSERT INTO chat (table_id, user_id, user_name, actor_id, whisper, body, ts) VALUES (?,?,?,?,?,?,?)').run(table.id, user.id, user.name, actorId ?? null, whisper, JSON.stringify(body), now());
  const row = getRow('chat', r.lastInsertRowid);
  pushChat(row);
  return row;
}
function actorForRoll(user, table, actorId) {
  if (!actorId) return null;
  const row = inTable('actors', actorId, table.id); if (!row) throw bad('Unknown character');
  if (!canEditActor(user, row)) throw forbidden('You cannot act as this character');
  return row;
}
/** The sheet of a token, for a roll made as it (0.6.5): it must have one, and the user must be allowed to edit it. */
function actorOfToken(user, table, tokenId) {
  const tok = tokenInTable(tokenId, table.id);
  if (!tok || (user.role !== 'gm' && tok.hidden)) throw bad('Unknown token');
  if (!tok.actor_id) throw bad('This token has no sheet to roll with');
  const row = inTable('actors', tok.actor_id, table.id);
  if (!row || !canEditActor(user, row)) throw forbidden("You cannot roll with this token's sheet");
  return row;
}
const avatarOf = (row) => (row ? tokenImage(jparse(row.data, {})) : null); // shown left of the name in the chat
tbl('POST', '/chat', 'player', ({ user, table, by, body }) => {
  if (by) stopTyping(by); // sending ends "is typing"
  let text = String(body.text ?? '').trim().slice(0, 6000);
  if (!text) throw bad('Empty message');
  let whisper = null;
  if (/^\/gm\s/i.test(text)) { whisper = 'gm'; text = text.slice(4).trim(); }
  const sys = getSystem(table.id);
  if (text.startsWith('/')) {
    const cmd = parseCommand(text); if (!cmd) throw bad('Bad command');
    // 0.6.5: a roll button (a description, the journal, the chat) rolls for the token selected on the page, when it has a sheet the user may edit
    const actor = body.tokenId != null ? actorOfToken(user, table, body.tokenId) : actorForRoll(user, table, body.actorId);
    let result;
    try { result = executeRoll(sys, cmd, actor ? sanitizeActorData(JSON.parse(actor.data), sys) : null); }
    catch (e) { if (e instanceof FormulaError || e instanceof Error) throw bad(e.message); throw e; }
    // casting a spell (ROADMAP 4 §2.1): the card keeps the spell's effect as it was written then, shown under the result whatever the outcome
    const sp = actor && body.spellId ? sanitizeActorData(JSON.parse(actor.data), sys).spells.find((s) => s.id === String(body.spellId)) : null;
    const spell = sp ? { name: sp.name, effect: sp.effect } : undefined;
    // no name nor picture is stored for a sheet: chatView() takes them from the sheet when sending (ROADMAP 4 §4.5)
    const row = postChat(table, user, actor?.id, whisper, { t: 'roll', ...(actor ? {} : { actorName: user.name }), ...result, ...(spell ? { spell } : {}) });
    insertRolls(db, rowsOfChat(db, row)); // the roll statistics (pass 5 §5.8)
    return chatView(row, user);
  }
  const speaker = actorForRoll(user, table, body.actorId);
  if (user.role === 'gm') { // narration: "@Sheet text" lines and "@mj" narration, all in one message
    const actors = db.prepare('SELECT id, name, alias, data FROM actors WHERE table_id = ?').all(table.id);
    const parts = parseNarration(text, actors);
    if (parts && !parts.length) throw bad('Empty message'); // only "@Someone": nothing is said
    if (parts) {
      return chatView(postChat(table, user, speaker?.id, whisper, { t: 'narration', parts: parts.map((p) =>
        p.kind === 'narration' ? { narration: true, text: p.text }
          : p.kind === 'actor' ? { actorId: p.actorId, text: p.text }
            // the text before the first mention: said by the chosen sheet; 0.6.4: when the GM speaks as themselves, it is the GM's
            // narration, as if it began with "@mj" (it showed as a line titled "MJ" with no colour)
            : speaker ? { actorId: speaker.id, text: p.text } : { narration: true, text: p.text }) }), user);
    }
  }
  return chatView(postChat(table, user, speaker?.id, whisper, { t: 'text', text }), user);
});
// "Someone is typing…" (ROADMAP 4 §2.4): one event when a page starts typing, one when it stops (or sends, or closes). Nothing is stored.
const typing = new Map(); // page id -> { tableId, name, color }
const typingEvent = (cid, t, on) => ({ type: 'typing', key: cid, name: t.name, color: t.color, on });
tbl('POST', '/typing', 'player', ({ user, table, by, body }) => {
  if (!by) throw bad('Missing X-Client');
  const on = !!body.on, was = typing.get(by);
  if (on === !!was) return { ok: true }; // nothing changed: nothing sent
  const who = { tableId: table.id, name: user.role === 'gm' ? GM.name : user.name, color: user.color ?? GM.color };
  if (on) typing.set(by, who); else typing.delete(by);
  broadcast(table.id, typingEvent(by, who, on)); // its own page ignores it (key)
  return { ok: true };
});
// ---- notes (ROADMAP 4 §5.2): each player's private notes (by player slot, so they follow the player to another device), the GM's own
// (one for every GM of the table), and the shared notes of the whole table. Shared notes are saved only over the version the page started
// from ("rev"); otherwise 409 with the current text, and the page offers to merge or reload: nobody's text is ever overwritten silently.
const NOTE_MAX = 100_000;
const noteOwner = (u) => (u.role === 'gm' ? 'gm' : `slot:${u.id}`);
const noteRow = (tableId, owner) => db.prepare('SELECT * FROM notes WHERE table_id = ? AND owner = ?').get(tableId, owner);
const noteView = (r) => ({ body: r?.body ?? '', rev: r?.rev ?? 0, updated: r?.updated ?? null, by: r?.by_name ?? null });
function writeNote(tableId, owner, text, byName) {
  const cur = noteRow(tableId, owner), rev = (cur?.rev ?? 0) + 1;
  db.prepare('INSERT INTO notes (table_id, owner, body, rev, updated, by_name) VALUES (?,?,?,?,?,?) ON CONFLICT(table_id, owner) DO UPDATE SET body = excluded.body, rev = excluded.rev, updated = excluded.updated, by_name = excluded.by_name')
    .run(tableId, owner, String(text ?? '').slice(0, NOTE_MAX), rev, now(), byName);
  return noteRow(tableId, owner);
}
const whoName = (u) => (u.role === 'gm' ? GM.name : u.name);
tbl('GET', '/notes', 'player', ({ user, table }) => ({ mine: noteView(noteRow(table.id, noteOwner(user))), shared: noteView(noteRow(table.id, 'shared')) }));
tbl('PUT', '/notes/mine', 'player', ({ user, table, by, body }) => {
  const view = noteView(writeNote(table.id, noteOwner(user), body.body, whoName(user)));
  // the same player (or another GM) on another page sees it too; nobody else
  broadcast(table.id, { type: 'note', scope: 'mine', data: view, by }, (u) => u.role === user.role && (u.role === 'gm' || u.id === user.id));
  return view;
});
tbl('PUT', '/notes/shared', 'player', ({ user, table, by, body }) => {
  const cur = noteRow(table.id, 'shared');
  if (Number(body.rev) !== (cur?.rev ?? 0)) throw Object.assign(new HttpError(409, 'Someone changed the shared notes meanwhile'), { data: { note: noteView(cur) } });
  const view = noteView(writeNote(table.id, 'shared', body.body, whoName(user)));
  broadcast(table.id, { type: 'note', scope: 'shared', data: view, by });
  return view;
});
/** A page closed while typing: tell the others it stopped. */
function stopTyping(cid) { const t = typing.get(cid); if (t) { typing.delete(cid); broadcast(t.tableId, typingEvent(cid, t, false)); } }
const chatIn = (user, table, id) => { const m = inTable('chat', id, table.id); if (!m || !canSeeChat(user, m)) throw notFound(); return m; };
tbl('POST', '/chat/:id/reroll', 'player', ({ user, table, by, params, body: req }) => {
  const msg = chatIn(user, table, params.id);
  const body = JSON.parse(msg.body);
  if (body.t !== 'roll') throw bad('Only rolls can be rerolled');
  const sys = getSystem(table.id), gm = user.role === 'gm';
  const actorRow = msg.actor_id ? inTable('actors', msg.actor_id, table.id) : null;
  const data = actorRow ? sanitizeActorData(JSON.parse(actorRow.data), sys) : null;
  // A reroll always costs a favor. The GM: the rolling character's (a GM roll with no character is free), or nothing with the GM's
  // "free reroll" (ROADMAP 3 §1.7), which players cannot use. A player: their own roll's character; otherwise (someone else's roll, or a
  // roll with no character: pass 5 §5.3) the sheet of the token they selected, if they may edit it. Nothing is spent when it fails.
  const free = req.free === true;
  if (free && !gm) throw forbidden('Only the GM rerolls without a favor');
  let payer = null; // { row, data }
  // 0.6.4: the GM follows the players' rule: their own roll is paid by its character (free with none), anyone else's by the sheet of the
  // token the GM selected (it used to be always the rolling character's).
  if (free) { /* nothing to pay */ } else if (gm && msg.user_id === user.id) { if (actorRow) payer = { row: actorRow, data }; }
  else if (!gm && msg.user_id === user.id && actorRow && canEditActor(user, actorRow)) payer = { row: actorRow, data };
  else {
    const tok = req.payerTokenId != null ? tokenInTable(req.payerTokenId, table.id) : null;
    const row = tok && (gm || !tok.hidden) && tok.actor_id ? getRow('actors', tok.actor_id) : null;
    if (!tok) throw bad('Select one of your tokens: its sheet pays the favor');
    if (!row || !canEditActor(user, row)) throw forbidden('The favor must come from a sheet you can edit');
    payer = { row, data: row.id === actorRow?.id ? data : sanitizeActorData(JSON.parse(row.data), sys) };
  }
  if (payer) {
    if (payer.data.fav.cur < 1) throw bad(`No favor left (${payer.row.name})`);
    payer.data.fav.cur -= 1;
  }
  const result = executeRoll(sys, body.cmd, data);
  // the first result stays on the card, struck through (pass 5 §4.4)
  const original = body.original ?? resultSummary(body.results);
  const previous = [...rerollHistory(body), resultSummary(body.results)]; // every attempt before this one, each shown on its own line
  // 0.6.5: the card as it was before this reroll, and who paid it, so that the GM can undo it (one reroll at a time, back to the first roll)
  const { undo: undoStack = [], ...before } = body;
  const next = { ...body, ...result, original, previous, rerolls: (body.rerolls ?? 0) + 1, freeRerolls: (body.freeRerolls ?? 0) + (free ? 1 : 0), history: [...(body.history ?? []), body.sum], applied: [],
    undo: [...undoStack, { body: before, payer: payer?.row.id ?? null, by: user.id }].slice(-20) };
  db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(next), msg.id);
  // a reroll counts as a roll of its own, for whoever rerolled (the sheet stays the roll's)
  insertRolls(db, rollRows(next, { tableId: table.id, chatId: msg.id, ts: now(), userId: user.id, userName: whoName(user), actorId: msg.actor_id, actorName: actorRow?.name ?? body.actorName, reroll: true, whisper: !!msg.whisper, attempt: next.rerolls }));
  if (payer) { db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(payer.data), now(), payer.row.id); pushActor(getRow('actors', payer.row.id), by); }
  const row = getRow('chat', msg.id); pushChat(row);
  return chatView(row, user);
});
// Undo the last reroll of a roll (0.6.5, the GM's): the card goes back to how it was before it, the favor it cost goes back to the sheet that
// paid it, and its rows leave the statistics. Each call goes one reroll further back, down to the first roll. Not while the reroll has
// applications that are not undone (they changed sheets: undo them first).
tbl('POST', '/chat/:id/reroll-undo', 'gm', ({ table, by, params }) => {
  const msg = chatIn(GM, table, params.id), body = JSON.parse(msg.body);
  if (body.t !== 'roll') throw bad('Not a roll');
  const stack = Array.isArray(body.undo) ? body.undo : [];
  const last = stack[stack.length - 1];
  if (!last?.body) throw bad('Nothing to undo');
  if ((body.applied ?? []).some((a) => a.actorId && !a.undone)) throw bad('Undo the applications of this reroll first');
  const attempt = body.rerolls ?? stack.length;
  const prev = { ...last.body, ...(stack.length > 1 ? { undo: stack.slice(0, -1) } : {}), ...(body.cast ? { cast: body.cast } : {}) }; // a cast keeps its state (cancelled: once)
  if (!prev.undo) delete prev.undo;
  db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(prev), msg.id);
  db.prepare('DELETE FROM rolls WHERE chat_id = ? AND reroll = 1 AND attempt = ?').run(msg.id, attempt);
  const payer = last.payer != null ? inTable('actors', last.payer, table.id) : null;
  if (payer) {
    const raw = jparse(payer.data, {}); raw.fav = { ...(raw.fav ?? {}), cur: (Number(raw.fav?.cur) || 0) + 1 };
    db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(raw), now(), payer.id);
    pushActor(getRow('actors', payer.id), by);
  }
  const row = getRow('chat', msg.id); pushChat(row);
  return chatView(row, GM);
});
// Cancel a spell's cast (0.6.5): the cost it took (mana, HP) goes back to the sheet that paid, once. The server kept who paid and how much on
// the roll card; the card stays in the chat, struck through. The caster (who sent it) and the GM may do it.
tbl('POST', '/chat/:id/cast-cancel', 'player', ({ user, table, by, params }) => {
  const msg = chatIn(user, table, params.id), body = JSON.parse(msg.body);
  if (body.t !== 'roll' || !body.cast) throw bad('Not a spell cast');
  if (user.role !== 'gm' && msg.user_id !== user.id) throw forbidden('Only the caster or the GM can cancel it');
  if (body.cast.cancelled) throw bad('Already cancelled');
  const actor = inTable('actors', body.cast.actorId, table.id);
  if (actor) {
    const raw = jparse(actor.data, {});
    raw.mp = { ...(raw.mp ?? {}), cur: (Number(raw.mp?.cur) || 0) + (Number(body.cast.mp) || 0) };
    raw.hp = { ...(raw.hp ?? {}), cur: (Number(raw.hp?.cur) || 0) + (Number(body.cast.hp) || 0) };
    db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(raw), now(), actor.id);
    pushActor(getRow('actors', actor.id), by);
  }
  body.cast.cancelled = true;
  db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(body), msg.id);
  const info = body.cast.infoId ? inTable('chat', body.cast.infoId, table.id) : null; // "X uses Y (cost)": struck through too
  if (info) { const ib = jparse(info.body, {}); if (ib.cast) { ib.cast.cancelled = true; db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(ib), info.id); pushChat(getRow('chat', info.id)); } }
  const row = getRow('chat', msg.id); pushChat(row);
  return chatView(row, user);
});
tbl('POST', '/chat/:id/apply', 'player', ({ user, table, by, params, body }) => {
  const msg = chatIn(user, table, params.id);
  const roll = JSON.parse(msg.body);
  if (roll.t !== 'roll' || !['damage', 'heal', 'theal', 'mana'].includes(roll.kind)) throw bad('Nothing to apply');
  const sys = getSystem(table.id), gm = user.role === 'gm';
  const targets = [];
  const ids = Array.isArray(body.tokenIds) ? body.tokenIds.slice(0, 50) : [];
  if (ids.length) {
    for (const id of ids) {
      const t = tokenInTable(id, table.id); const a = t?.actor_id ? getRow('actors', t.actor_id) : null;
      // a player only applies to the tokens of sheets they can edit (every target is checked before anything changes)
      if (!gm && (!t || t.hidden || !a || !canEditActor(user, a))) throw forbidden('You can only apply effects to your own tokens');
      targets.push({ name: t?.name ?? '?', tokenId: t?.id ?? null, actor: a });
    }
  } else {
    const a = msg.actor_id ? inTable('actors', msg.actor_id, table.id) : null;
    if (!a || roll.kind === 'damage' || !canEditActor(user, a)) throw bad('Select a target token first');
    targets.push({ name: a.name, tokenId: null, actor: a });
  }
  roll.applied ??= [];
  for (const tg of targets) {
    if (!tg.actor) { roll.applied.push({ name: tg.name, note: 'no character linked' }); continue; }
    // pass 5 §5.2: a multiplier (each hit, rounded up, before the defense) and "ignore defenses", for anyone who may apply
    const { data, report } = applyRoll(sys, sanitizeActorData(JSON.parse(tg.actor.data), sys), roll, { mult: body.mult, ignoreDefense: body.ignoreDefense === true && roll.kind === 'damage' });
    db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(data), now(), tg.actor.id);
    pushActor(getRow('actors', tg.actor.id), by);
    roll.applied.push({ id: randomBytes(4).toString('hex'), name: tg.name, actorId: tg.actor.id, ...report });
  }
  db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(roll), msg.id);
  const row = getRow('chat', msg.id); pushChat(row);
  return chatView(row, user);
});
// Undo one application: gives back exactly what it took (or takes back what it gave); the same roll can be applied again.
tbl('POST', '/chat/:id/undo', 'player', ({ user, table, by, params, body }) => {
  const msg = chatIn(user, table, params.id);
  const roll = JSON.parse(msg.body);
  const entry = (roll.applied ?? []).find((x) => x.id && x.id === body.entryId);
  if (!entry || !entry.actorId) throw notFound('Unknown application');
  if (entry.undone) throw bad('Already undone');
  const actor = inTable('actors', entry.actorId, table.id); if (!actor) throw bad('That character no longer exists');
  if (!canEditActor(user, actor)) throw forbidden('You can only undo on your own characters'); // the GM can edit every sheet
  const sys = getSystem(table.id);
  const data = undoApply(sys, sanitizeActorData(JSON.parse(actor.data), sys), entry.delta);
  db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(data), now(), actor.id);
  pushActor(getRow('actors', actor.id), by);
  entry.undone = true;
  db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(roll), msg.id);
  const row = getRow('chat', msg.id); pushChat(row);
  return chatView(row, user);
});
tbl('DELETE', '/chat/:id', 'gm', ({ table, params }) => {
  const m = inTable('chat', params.id, table.id); if (!m) throw notFound();
  db.prepare('DELETE FROM chat WHERE id = ?').run(m.id);
  broadcast(table.id, { type: 'chat', op: 'delete', data: { id: m.id } });
  return { ok: true };
});

// ---- roll statistics (pass 5 §5.8): filters by dates, player, sheet and type of roll; first rolls only or rerolls too (0.6.5). Since 0.6.5
// players see them too, but only the stat checks of the PCs and of the sheets they may see (not whispered, the name not hidden from them):
// the rows are filtered here before anything is counted, so no total, average or list holds anything else.
const dayMs = (v, end = false) => { if (!v) return null; const t = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(v + (end ? 'T23:59:59.999' : 'T00:00:00')) : Number(v); return Number.isFinite(t) ? t : null; };
/** The sheets whose stat checks player u may count: the PCs and the sheets u may see, minus those whose name is hidden from u. */
function statsSheetsFor(u, tableId) {
  const ok = new Map(); // actor id -> may it be listed (u may see it)?
  for (const a of db.prepare('SELECT * FROM actors WHERE table_id = ?').all(tableId)) {
    if (maskOf(u, a).name) continue;
    const see = canSeeActor(u, a);
    if (see || isPCRow(a.id)) ok.set(a.id, see);
  }
  return ok;
}
tbl('GET', '/rolls/stats', 'player', ({ user, table, url }) => {
  const q = (k) => url.searchParams.get(k) || null, gm = user.role === 'gm';
  const all = db.prepare('SELECT * FROM rolls WHERE table_id = ?').all(table.id);
  const sheets = gm ? null : statsSheetsFor(user, table.id);
  const mine = gm ? all : all.filter((r) => playerMaySee(r, (id) => sheets.has(id)));
  const f = { from: dayMs(q('from')), to: dayMs(q('to'), true), userId: q('user') != null ? idOf(q('user')) : null, actorId: q('actor') != null ? idOf(q('actor')) : null,
    type: q('type'), rerolls: q('rerolls') !== '0' };
  const rows = mine.filter((r) => rowMatches(r, f));
  const group = (key, name) => { const m = new Map(); for (const r of mine) if (r[key] != null && !m.has(r[key])) m.set(r[key], name(r)); return [...m].map(([id, n]) => ({ id, name: n })).sort((a, b) => String(a.name).localeCompare(String(b.name))); };
  const out = {
    stats: rollStats(rows), checksOnly: !gm,
    users: group('user_id', (r) => (r.user_id === GM.id ? GM.name : getRow('slots', r.user_id)?.name ?? r.user_name)),
    // a player lists only the sheets they may see (a PC they cannot see still counts in the totals, it is not listed)
    actors: group('actor_id', (r) => getRow('actors', r.actor_id)?.name ?? r.actor_name ?? '?').filter((a) => gm || sheets.get(a.id)),
    types: [...new Map(mine.filter((r) => r.type).map((r) => [r.type, { id: r.type, label: r.label, kind: r.kind }])).values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
  // per character (0.6.5): the same statistics for each sheet of the list (a player: the sheets they may see), with the filters applied
  out.byActor = out.actors.map((a) => ({ id: a.id, name: a.name, stats: rollStats(rows.filter((r) => r.actor_id === a.id)) })).filter((x) => x.stats.count);
  return out;
});

// ---- rules (each table has its own copy of a system)
/** Swap a table's rules; every character's current HP/mana/favors follow the change of their maximum. */
function changeSystem(table, next) {
  const prev = getSystem(table.id);
  db.exec('BEGIN');
  try {
    for (const row of db.prepare('SELECT id, data FROM actors WHERE table_id = ?').all(table.id)) {
      const raw = jparse(row.data, {});
      const before = JSON.stringify(raw);
      followMax(resourceMaxes(prev, sanitizeActorData(raw, prev)), resourceMaxes(next, sanitizeActorData(raw, next)), raw);
      if (JSON.stringify(raw) !== before) db.prepare('UPDATE actors SET data=?, updated=? WHERE id=?').run(JSON.stringify(raw), now(), row.id);
    }
    setSystem(table.id, next);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); forgetSystem(table.id); throw e; }
  broadcast(table.id, { type: 'refresh' });
  return next;
}
tbl('GET', '/system', 'player', ({ table }) => getSystem(table.id));
tbl('PUT', '/system', 'gm', ({ table, body }) => {
  let sys; try { sys = validateSystem(body); } catch (e) { throw bad(e.message); }
  // pass 5 §5.5: a bio field the system's formulas use cannot be deleted (the sheets keep the values of the others in their data)
  const kept = new Set(sys.bio.map((f) => f.id));
  for (const f of getSystem(table.id).bio ?? []) {
    if (kept.has(f.id)) continue;
    const where = formulaUses(sys, f.id);
    if (where.length) throw bad(`The bio field "${f.id}" cannot be deleted: it is used in ${where.join(', ')}`);
  }
  return changeSystem(table, sys);
});
tbl('POST', '/system/reset', 'gm', ({ table }) => changeSystem(table, loadDefaultSystem()));
// The points a character has to spend at each level (0.6.3), for the System editor: startPoints and the levelPoints formula being typed.
tbl('POST', '/system/points', 'gm', ({ body }) => {
  const levels = [1, 2, 3, 4, 5, 10, 15, 20];
  try {
    const sys = validateSystem({ ...loadDefaultSystem(), character: { startPoints: body.startPoints, levelPoints: body.levelPoints } });
    return { ok: true, levels: levels.map((lvl) => ({ lvl, gain: lvl > 1 ? levelPointsUpTo(sys, lvl) - levelPointsUpTo(sys, lvl - 1) : 0, total: sys.character.startPoints + levelPointsUpTo(sys, lvl) })) };
  } catch (e) { return { ok: false, error: e.message }; }
});
tbl('POST', '/system/test', 'gm', ({ table, body }) => {
  const sys = getSystem(table.id);
  const row = body.actorId ? inTable('actors', body.actorId, table.id) : db.prepare('SELECT * FROM actors WHERE table_id = ? LIMIT 1').get(table.id);
  const vars = row ? actorContext(sys, sanitizeActorData(JSON.parse(row.data), sys)).vars : {};
  try {
    const r = body.dice ? evaluate(String(body.formula), vars) : { total: evaluateStatic(String(body.formula), vars), dice: [] };
    return { ok: true, total: r.total, dice: r.dice, success: r.success, target: r.target, actor: row?.name ?? null };
  } catch (e) { return { ok: false, error: e.message }; }
});

// ---- audio
const audioUrl = (v) => (/^\/uploads\/[a-f0-9]{64}\.(mp3|ogg|wav|m4a|flac|webm)$/.test(v ?? '') ? v : (() => { throw bad('Invalid audio URL'); })());
const soundIn = (table, id) => { const s = inTable('sounds', id, table.id); if (!s) throw notFound(); return s; };
/** An uploaded file. YouTube links go through /sounds/youtube (downloaded, or relayed when live). */
const soundUrl = (body) => audioUrl(body.url);

// ---- YouTube through yt-dlp and ffmpeg (ROADMAP 4 §8; server/ytdlp.js)
const yt = createYoutube({ dataDir: DATA_DIR, log: (m) => console.log(m) });
yt.boot();
const ytJobs = new Map(); // job id -> { id, tableId, url, state: 'probing' | 'downloading' | 'saving' | 'done' | 'error', progress, error, soundId, title }
const jobView = (j) => ({ id: j.id, url: j.url, state: j.state, progress: j.progress, error: j.error, soundId: j.soundId, title: j.title, replace: j.replace ?? null });
const pushJob = (j) => broadcast(j.tableId, { type: 'ytjob', data: jobView(j) }, (u) => u.role === 'gm');
function insertSoundRow(tableId, f) {
  const grp = cleanGroup(f.group);
  const r = db.prepare('INSERT INTO sounds (table_id, name, url, loop, volume, created, grp, subgrp, tags, live, origin) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(tableId, String(f.name ?? 'Sound').slice(0, 80) || 'Sound', f.url,
    f.loop ? 1 : 0, Math.min(1, Math.max(0, num(f.volume, 1))), Number(f.created) || now(), grp, grp ? cleanGroup(f.subgroup) : '', JSON.stringify(cleanTags(f.tags)), f.live ? 1 : 0, f.origin ?? null);
  return getRow('sounds', r.lastInsertRowid);
}
/** Paste a YouTube link: a live stream becomes a radio (nothing downloaded), a video is downloaded (audio only) and becomes a sound. */
async function runYoutubeJob(j, opts) {
  const step = (patch) => { Object.assign(j, patch); pushJob(j); };
  try {
    const info = await yt.probe(j.url);
    step({ title: info.title });
    if (info.live) {
      if (j.replace) throw new Error('This video is now a live stream: add it again as a radio');
      const row = insertSoundRow(j.tableId, { ...opts, name: opts.name || info.title, url: j.url, live: true, loop: true });
      broadcast(j.tableId, { type: 'sound', op: 'upsert', data: soundView(row) });
      return step({ state: 'done', progress: 100, soundId: row.id, live: true });
    }
    step({ state: 'downloading', progress: 0 });
    let last = 0;
    const got = await yt.download(j.url, { maxBytes: MAX_AUDIO, onProgress: (p) => { if (p - last >= 2 || p === 100) { last = p; step({ progress: Math.round(p) }); } } });
    try {
      step({ state: 'saving' });
      const buf = readFileSync(got.file);
      if (!SNIFF.m4a(buf)) throw new Error('The downloaded file is not an M4A audio file');
      const name = `${createHash('sha256').update(buf).digest('hex')}.m4a`;
      if (!existsSync(join(UPLOAD_DIR, name))) writeFileSync(join(UPLOAD_DIR, name), buf);
      const url = `/uploads/${name}`;
      let row;
      const old = j.replace ? inTable('sounds', j.replace, j.tableId) : null;
      if (old) { db.prepare('UPDATE sounds SET url = ?, origin = ?, live = 0 WHERE id = ?').run(url, j.url, old.id); row = getRow('sounds', old.id); }
      else row = insertSoundRow(j.tableId, { ...opts, name: opts.name || info.title, url, origin: j.url });
      broadcast(j.tableId, { type: 'sound', op: 'upsert', data: soundView(row) });
      step({ state: 'done', progress: 100, soundId: row.id });
    } finally { got.cleanup(); }
  } catch (e) {
    step({ state: 'error', error: e.message || String(e) });
  } finally {
    setTimeout(() => ytJobs.delete(j.id), 10 * 60_000).unref(); // the page shows the result, then it is forgotten
  }
}
tbl('POST', '/sounds/youtube', 'gm', ({ table, body }) => {
  const id = youtubeId(body.url); if (!id) throw bad('Not a YouTube video link');
  const replace = body.replace != null ? soundIn(table, body.replace).id : null; // an old embedded sound, downloaded now
  const j = { id: randomBytes(4).toString('hex'), tableId: table.id, url: youtubeUrl(id), state: 'probing', progress: 0, error: null, soundId: null, title: null, replace };
  ytJobs.set(j.id, j);
  runYoutubeJob(j, { name: body.name ? String(body.name) : '', group: body.group, subgroup: body.subgroup, tags: body.tags, loop: body.loop, volume: body.volume });
  return jobView(j);
});
tbl('GET', '/sounds/jobs', 'gm', ({ table }) => [...ytJobs.values()].filter((j) => j.tableId === table.id).map(jobView));
tbl('GET', '/ytdlp', 'gm', () => yt.status());
tbl('POST', '/ytdlp/update', 'gm', async () => { await yt.update(); return yt.status(); });
/**
 * A radio (a YouTube live stream) for the pages of the table: one ffmpeg per radio, whatever the number of listeners. Only while the GM
 * plays it; it stops when the GM stops it, or when nobody listens any more.
 */
tbl('GET', '/radio/:id', 'player', ({ res, table, params }) => {
  const sd = soundIn(table, params.id);
  if (!sd.live) throw notFound();
  if (!playingOf(table.id).has(sd.id)) throw new HttpError(409, 'This radio is off');
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
  yt.listen(sd.id, youtubeUrl(youtubeId(sd.url)), res);
  return STREAM;
});
tbl('POST', '/sounds', 'gm', ({ table, body }) => {
  const grp = cleanGroup(body.group);
  const r = db.prepare('INSERT INTO sounds (table_id, name, url, loop, volume, created, grp, subgrp, tags) VALUES (?,?,?,?,?,?,?,?,?)').run(table.id, String(body.name ?? 'Sound').slice(0, 80) || 'Sound', soundUrl(body), body.loop ? 1 : 0, Math.min(1, Math.max(0, num(body.volume, 1))), now(),
    grp, grp ? cleanGroup(body.subgroup) : '', JSON.stringify(cleanTags(body.tags)));
  const row = getRow('sounds', r.lastInsertRowid);
  broadcast(table.id, { type: 'sound', op: 'upsert', data: soundView(row) });
  return soundView(row);
});
tbl('PATCH', '/sounds/:id', 'gm', ({ table, params, body }) => {
  const cur = soundIn(table, params.id);
  const grp = body.group !== undefined ? cleanGroup(body.group) : cur.grp ?? '';
  const sub = !grp ? '' : body.subgroup !== undefined ? cleanGroup(body.subgroup) : cur.subgrp ?? ''; // a sub-group lives in a group
  db.prepare('UPDATE sounds SET name=?, loop=?, volume=?, grp=?, subgrp=?, tags=? WHERE id=?').run(body.name !== undefined ? String(body.name).slice(0, 80) : cur.name, body.loop !== undefined ? (body.loop ? 1 : 0) : cur.loop,
    body.volume !== undefined ? Math.min(1, Math.max(0, num(body.volume, 1))) : cur.volume, grp, sub, body.tags !== undefined ? JSON.stringify(cleanTags(body.tags)) : cur.tags ?? '[]', cur.id);
  const row = getRow('sounds', cur.id);
  broadcast(table.id, { type: 'sound', op: 'upsert', data: soundView(row) });
  return soundView(row);
});
tbl('DELETE', '/sounds/:id', 'gm', ({ table, params }) => {
  const { id } = soundIn(table, params.id);
  db.prepare('DELETE FROM sounds WHERE id = ?').run(id);
  yt.stopRadio(id);
  if (playingOf(table.id).delete(id)) broadcast(table.id, { type: 'audio', op: 'stop', id });
  broadcast(table.id, { type: 'sound', op: 'delete', data: { id } });
  return { ok: true };
});
tbl('POST', '/sounds/:id/play', 'gm', ({ table, params }) => {
  const s = soundIn(table, params.id), playing = playingOf(table.id);
  if (!s.live && youtubeId(s.url)) throw new HttpError(409, 'Download this YouTube sound first (⤓)');
  const startedAt = now() - (s.live ? 0 : pausedOf(table.id).get(s.id) ?? 0); playing.set(s.id, { startedAt }); pausedOf(table.id).delete(s.id); // a paused sound goes on
  if (!s.loop && !s.live) setTimeout(() => { if (playing.get(s.id)?.startedAt === startedAt) playing.delete(s.id); }, 15 * 60_000).unref();
  broadcast(table.id, { type: 'audio', op: 'play', id: s.id, startedAt });
  return { ok: true, startedAt };
});
// Pause (pass 5 §4.9): the sound stops everywhere and remembers where it was; "play" goes on from there, "stop" forgets it. Radios only stop.
tbl('POST', '/sounds/:id/pause', 'gm', ({ table, params }) => {
  const s = soundIn(table, params.id), cur = playingOf(table.id).get(s.id);
  if (!cur) return { ok: true, paused: pausedOf(table.id).has(s.id) };
  playingOf(table.id).delete(s.id);
  if (s.live) { yt.stopRadio(s.id); broadcast(table.id, { type: 'audio', op: 'stop', id: s.id }); return { ok: true, paused: false }; }
  const offset = Math.max(0, now() - cur.startedAt); pausedOf(table.id).set(s.id, offset);
  broadcast(table.id, { type: 'audio', op: 'pause', id: s.id, offset });
  return { ok: true, paused: true, offset };
});
tbl('POST', '/sounds/:id/stop', 'gm', ({ table, params }) => { const id = idOf(params.id); playingOf(table.id).delete(id); pausedOf(table.id).delete(id); yt.stopRadio(id); broadcast(table.id, { type: 'audio', op: 'stop', id }); return { ok: true }; });
tbl('POST', '/audio/stop', 'gm', ({ table }) => { for (const id of playingOf(table.id).keys()) yt.stopRadio(id); playingOf(table.id).clear(); pausedOf(table.id).clear(); broadcast(table.id, { type: 'audio', op: 'stopall' }); return { ok: true }; });

// ---- journal & handouts
const cleanVis = (v) => (v === 'all' ? 'all' : Array.isArray(v) ? v.map(Number).filter(Number.isInteger).slice(0, 100) : 'gm');
const journalIn = (table, id) => { const j = inTable('journals', id, table.id); if (!j) throw notFound(); return j; };
tbl('POST', '/journals', 'gm', ({ table, body }) => {
  const t = now();
  const r = db.prepare('INSERT INTO journals (table_id, title, body, image, visibility, created, updated, campaign_id) VALUES (?,?,?,?,?,?,?,?)').run(table.id, String(body.title ?? 'Untitled').slice(0, 120) || 'Untitled', String(body.body ?? '').slice(0, 50000), imgUrl(body.image), JSON.stringify(cleanVis(body.visibility)), t, t,
    body.campaignId !== undefined ? campaignId(body.campaignId) : table.campaign_id ?? null); // tagged with the table's campaign unless told otherwise
  if (body.tokenSize !== undefined) db.prepare('UPDATE journals SET token_size = ? WHERE id = ?').run(tokenSizeOf(body.tokenSize), r.lastInsertRowid);
  const row = getRow('journals', r.lastInsertRowid); pushJournal(row);
  return journalView(row);
});
const tokenSizeOf = (v, d = 1) => Math.min(10, Math.max(0.25, num(v, d)));
function patchJournal(cur, body) {
  if (body.hide !== undefined) setHide('journals', cur.id, body.hide, cur); // 0.6.6
  if (body.tokenSize !== undefined) db.prepare('UPDATE journals SET token_size = ? WHERE id = ?').run(tokenSizeOf(body.tokenSize), cur.id); // pass 5 §3.7
  db.prepare('UPDATE journals SET title=?, body=?, image=?, visibility=?, campaign_id=?, updated=? WHERE id=?').run(
    body.title !== undefined ? String(body.title).slice(0, 120) || cur.title : cur.title, body.body !== undefined ? String(body.body).slice(0, 50000) : cur.body,
    body.image !== undefined ? imgUrl(body.image) : cur.image, body.visibility !== undefined ? JSON.stringify(cleanVis(body.visibility)) : cur.visibility,
    body.campaignId !== undefined ? campaignId(body.campaignId) : cur.campaign_id, now(), cur.id);
  const row = getRow('journals', cur.id); pushJournal(row);
  repushPins(row.id); // its pins: title, picture, and who may see them
  return row;
}
/** The tokens of a journal entry (its pins, 0.6.5) sent again: each player gets them if they may read the entry now, else loses them. */
function repushPins(journalId) { for (const t of db.prepare('SELECT * FROM tokens WHERE journal_id = ?').all(journalId)) pushToken(t, null); }
/** A journal entry about to be deleted takes its pins off the maps (call it before the delete). */
function dropPins(tableId, journalId) {
  const ids = db.prepare('SELECT id FROM tokens WHERE journal_id = ?').all(journalId).map((r) => r.id);
  db.prepare('DELETE FROM tokens WHERE journal_id = ?').run(journalId);
  if (tableId != null) for (const id of ids) { lookShown.delete(id); broadcast(tableId, { type: 'token', op: 'delete', data: { id } }); }
}
tbl('PATCH', '/journals/:id', 'gm', ({ table, params, body }) => journalView(patchJournal(journalIn(table, params.id), body)));
/** Copy a journal entry (of another table, or outside tables) into this table: a copy, GM only until shown. */
tbl('POST', '/journals/import', 'gm', ({ table, body }) => {
  const src = getRow('journals', body.id); if (!src) throw notFound();
  if (src.table_id === table.id) throw bad('Already in this table');
  const t = now();
  const r = db.prepare('INSERT INTO journals (table_id, title, body, image, visibility, created, updated, campaign_id) VALUES (?,?,?,?,?,?,?,?)').run(table.id, src.title, src.body, src.image, '"gm"', t, t, src.campaign_id ?? table.campaign_id ?? null);
  db.prepare('UPDATE journals SET token_size = ? WHERE id = ?').run(src.token_size ?? 1, r.lastInsertRowid);
  setHide('journals', r.lastInsertRowid, hideOf(src)); // what it hides from players comes along (0.6.6)
  const row = getRow('journals', r.lastInsertRowid); pushJournal(row);
  return journalView(row);
});
// The GM's journal entries outside any table (like the compendium's): list them with every table's, create, edit, delete.
const globalJournal = (id) => { const j = getRow('journals', id); if (!j) throw notFound(); return j; };
admin('POST', '/journals', ({ body }) => {
  const t = now();
  const r = db.prepare('INSERT INTO journals (table_id, title, body, image, visibility, created, updated, campaign_id) VALUES (NULL,?,?,?,?,?,?,?)').run(String(body.title ?? 'Untitled').slice(0, 120) || 'Untitled', String(body.body ?? '').slice(0, 50000), imgUrl(body.image), '"gm"', t, t, campaignId(body.campaignId));
  return journalView(getRow('journals', r.lastInsertRowid));
});
admin('PATCH', '/journals/:id', ({ params, body }) => journalView(patchJournal(globalJournal(params.id), body)));
admin('DELETE', '/journals/:id', ({ params }) => {
  const j = globalJournal(params.id);
  dropPins(j.table_id, j.id);
  db.prepare('DELETE FROM journals WHERE id = ?').run(j.id);
  if (j.table_id != null) broadcast(j.table_id, { type: 'journal', op: 'delete', data: { id: j.id } });
  return { ok: true };
});
tbl('DELETE', '/journals/:id', 'gm', ({ table, params }) => {
  const { id } = journalIn(table, params.id);
  dropPins(table.id, id);
  db.prepare('DELETE FROM journals WHERE id = ?').run(id);
  broadcast(table.id, { type: 'journal', op: 'delete', data: { id } });
  return { ok: true };
});
// ---- the GM's "eye" (ROADMAP 3 §3.4): show a journal entry or an NPC to chosen players, as a pop-up they close themselves.
// The event goes to the chosen players' pages ONLY (never broadcast and filtered on the page); nothing is kept, so a reload forgets it.
// "reveal" also makes it visible in the players' compendium for good.
/** The player slots of this table a "show" goes to: "all", or a list of slot ids (unknown ones are dropped). */
function showTargets(table, slots) {
  const ids = slotsOf(table.id).map((s) => s.id);
  if (slots === 'all') return new Set(ids);
  return new Set((Array.isArray(slots) ? slots : []).map(idOf).filter((id) => ids.includes(id)));
}
// gm: the GM's pages get it too (ROADMAP 4 §7.4: the GM sees the pop-up as the players do)
const showTo = (table, targets, ev, gm = false) => broadcast(table.id, ev, (u) => (u.role === 'player' && targets.has(u.id)) || (gm && u.role === 'gm'));
tbl('POST', '/journals/:id/show', 'gm', ({ table, params, body }) => {
  let row = journalIn(table, params.id);
  const targets = showTargets(table, body.slots ?? 'all');
  if (body.reveal === true && jparse(row.visibility, 'gm') !== 'all') {
    db.prepare('UPDATE journals SET visibility = ? WHERE id = ?').run('"all"', row.id); row = getRow('journals', row.id); pushJournal(row); repushPins(row.id);
  }
  showTo(table, targets, { type: 'show', kind: 'journal', data: journalView(row, { role: 'player' }) }, body.gm === true);
  return { ...journalView(row), shownTo: [...targets] };
});
tbl('POST', '/actors/:id/show', 'gm', ({ table, params, body }) => { // an NPC: its portrait and its name, nothing else
  let row = inTable('actors', params.id, table.id); if (!row) throw notFound();
  const targets = showTargets(table, body.slots ?? 'all');
  if (body.reveal === true && !row.shown) { db.prepare('UPDATE actors SET shown = 1 WHERE id = ?').run(row.id); row = getRow('actors', row.id); pushNpcs(table.id); }
  const d = jparse(row.data, {});
  showTo(table, targets, (u) => { const k = maskOf(u, row); return { type: 'show', kind: 'npc', data: { id: row.id, name: k.name ? UNKNOWN_NAME : row.name, portrait: k.image ? UNKNOWN_IMAGE : fullImage(d) } }; }, body.gm === true);
  return { ok: true, shown: !!row.shown, shownTo: [...targets] };
});

// ---- compendium: the items and spells of a table, plus the GM's global view across tables and outside them.
// Everything named on a sheet gets an entry by itself ("auto"); it follows the last saved sheet until the GM edits it,
// and goes away when no sheet carries it any more (unless the GM made it visible).
const COMP_KINDS = ['item', 'spell'];
function cleanComp(sys, kind, data) {
  if (!COMP_KINDS.includes(kind)) throw bad('Bad kind');
  const key = { item: 'items', spell: 'spells' }[kind];
  const e = sanitizeActorData({ [key]: [data && typeof data === 'object' ? data : {}] }, sys)[key][0];
  delete e.id;
  if (kind === 'item') { e.usedSlots = []; delete e.locked; } // a template is never "equipped"; locking is the sheet's business
  return e;
}
const compName = (v, d) => String(v ?? d ?? '').trim().slice(0, 80) || d || 'Entry';
const compInTableByName = (tableId, kind, name) => db.prepare('SELECT * FROM compendium WHERE table_id IS ? AND kind = ? AND lower(trim(name)) = ?').get(tableId, kind, compKey(name));
function insertComp(tableId, kind, name, data, { visible = 0, auto = 0, campaignId = null, sourceId = null, sourceUpdated = null } = {}) {
  const t = now();
  const r = db.prepare('INSERT INTO compendium (table_id, kind, name, data, created, updated, visible, auto, campaign_id, source_id, source_updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(tableId, kind, name, JSON.stringify(data), t, t, visible ? 1 : 0, auto ? 1 : 0, campaignId, sourceId, sourceUpdated);
  return getRow('compendium', r.lastInsertRowid);
}
function syncCompendium(table) {
  const sys = getSystem(table.id);
  const onSheets = new Map(); // "kind:name" -> the item / spell on the most recently saved sheet
  for (const a of db.prepare('SELECT data FROM actors WHERE table_id = ? ORDER BY updated, id').all(table.id)) {
    const d = jparse(a.data, {});
    for (const [kind, list] of [['item', d.items], ['spell', d.spells]]) for (const x of Array.isArray(list) ? list : []) {
      const k = compKey(x?.name); if (k) onSheets.set(`${kind}:${k}`, { kind, name: compName(x.name), data: x });
    }
  }
  const rows = db.prepare('SELECT * FROM compendium WHERE table_id = ?').all(table.id);
  const byKey = new Map(rows.map((r) => [`${r.kind}:${compKey(r.name)}`, r]));
  for (const [key, v] of onSheets) {
    const r = byKey.get(key), data = JSON.stringify(cleanComp(sys, v.kind, v.data));
    if (!r) pushComp(insertComp(table.id, v.kind, v.name, JSON.parse(data), { auto: 1, campaignId: table.campaign_id ?? null }));
    else if (r.auto && (r.data !== data || r.name !== v.name)) {
      db.prepare('UPDATE compendium SET name = ?, data = ?, updated = ? WHERE id = ?').run(v.name, data, now(), r.id);
      pushComp(getRow('compendium', r.id));
    }
  }
  for (const r of rows) if (r.auto && !r.visible && !onSheets.has(`${r.kind}:${compKey(r.name)}`)) {
    db.prepare('DELETE FROM compendium WHERE id = ?').run(r.id);
    broadcast(table.id, { type: 'comp', op: 'delete', data: { id: r.id } });
  }
}
const compIn = (table, id) => { const c = inTable('compendium', id, table.id); if (!c) throw notFound(); return c; };
function patchComp(cur, body, sys) {
  const name = body.name !== undefined ? compName(body.name, cur.name) : cur.name;
  if (compKey(name) !== compKey(cur.name) && compInTableByName(cur.table_id, cur.kind, name)) throw bad('An entry of that name already exists');
  const edited = body.name !== undefined || body.data !== undefined; // the GM's own version from now on
  if (body.hide !== undefined) setHide('compendium', cur.id, body.hide, cur); // 0.6.6
  db.prepare('UPDATE compendium SET name = ?, data = ?, visible = ?, campaign_id = ?, auto = ?, updated = ? WHERE id = ?').run(
    name, body.data !== undefined ? JSON.stringify(cleanComp(sys, cur.kind, body.data)) : cur.data,
    body.visible !== undefined ? (body.visible ? 1 : 0) : cur.visible, body.campaignId !== undefined ? campaignId(body.campaignId) : cur.campaign_id,
    edited ? 0 : cur.auto, edited ? now() : cur.updated, cur.id);
  const row = getRow('compendium', cur.id);
  if (row.table_id != null) pushComp(row);
  return row;
}
tbl('GET', '/compendium', 'player', ({ user, table }) => { // a player's fresh view (what their sheets carry changes all the time)
  const names = user.role === 'gm' ? null : namesSeenBy(user, table.id);
  return { entries: db.prepare('SELECT * FROM compendium WHERE table_id = ? ORDER BY kind, name COLLATE NOCASE').all(table.id).filter((c) => canSeeComp(user, c, names)).map((c) => compView(c, user)), npcs: npcsOf(table.id, user) };
});
/** A new item is created only with its type (0.6.6: the new item window has none until the GM picks one). */
const ITEM_TYPES = ['weapon', 'armor', 'consumable', 'bag', 'other'];
function needType(kind, data) { if (kind === 'item' && !ITEM_TYPES.includes(data?.type)) throw Object.assign(bad('Choose the type of the item first'), { data: { code: 'itemType' } }); }
tbl('POST', '/compendium', 'gm', ({ table, body }) => {
  const kind = body.kind, name = compName(body.name, body.data?.name);
  needType(kind, body.data);
  const data = cleanComp(getSystem(table.id), kind, { ...(body.data ?? {}), name });
  if (compInTableByName(table.id, kind, name)) throw bad('An entry of that name already exists');
  let row = insertComp(table.id, kind, name, data, { visible: body.visible, campaignId: table.campaign_id ?? null });
  if (body.hide !== undefined) { setHide('compendium', row.id, body.hide, row); row = getRow('compendium', row.id); }
  pushComp(row);
  return compView(row);
});
tbl('PATCH', '/compendium/:id', 'gm', ({ table, params, body }) => compView(patchComp(compIn(table, params.id), body, getSystem(table.id))));
tbl('DELETE', '/compendium/:id', 'gm', ({ table, params }) => {
  const { id } = compIn(table, params.id);
  db.prepare('DELETE FROM compendium WHERE id = ?').run(id);
  broadcast(table.id, { type: 'comp', op: 'delete', data: { id } });
  return { ok: true };
});
/** "Add to the current table": a copy (not a live link) that remembers its original. Replaces an entry of the same name. */
tbl('POST', '/compendium/import', 'gm', ({ table, body }) => {
  const src = getRow('compendium', body.id); if (!src) throw notFound();
  if (src.table_id === table.id) throw bad('Already in this table');
  const data = cleanComp(getSystem(table.id), src.kind, jparse(src.data, {}));
  const same = compInTableByName(table.id, src.kind, src.name);
  let row;
  if (same) {
    db.prepare('UPDATE compendium SET name = ?, data = ?, auto = 0, source_id = ?, source_updated = ?, updated = ? WHERE id = ?').run(src.name, JSON.stringify(data), src.id, src.updated, now(), same.id);
    row = getRow('compendium', same.id);
  } else row = insertComp(table.id, src.kind, src.name, data, { campaignId: table.campaign_id ?? null, sourceId: src.id, sourceUpdated: src.updated });
  setHide('compendium', row.id, hideOf(src)); row = getRow('compendium', row.id); // 0.6.6
  pushComp(row);
  return compView(row);
});
tbl('POST', '/compendium/:id/refresh', 'gm', ({ table, params }) => { // take the original's current version
  const cur = compIn(table, params.id);
  const src = cur.source_id ? getRow('compendium', cur.source_id) : null; if (!src) throw bad('The original no longer exists');
  db.prepare('UPDATE compendium SET name = ?, data = ?, auto = 0, source_updated = ?, updated = ? WHERE id = ?').run(src.name, JSON.stringify(cleanComp(getSystem(table.id), cur.kind, jparse(src.data, {}))), src.updated, now(), cur.id);
  const row = getRow('compendium', cur.id); pushComp(row);
  return compView(row);
});
tbl('POST', '/actors/import', 'gm', ({ table, by, body }) => { // copy an NPC (any table's sheet) into this table
  const src = getRow('actors', body.id); if (!src || src.table_id == null) throw notFound();
  const sys = getSystem(table.id);
  const row = insertActor(table, src.name, sanitizeActorData(jparse(src.data, {}), sys));
  pushActor(row, by);
  return actorView(row, GM);
});

// The GM's global compendium: every entry of every table and outside tables, and every sheet (NPCs), with filters on the client.
const slugOf = (tableId) => (tableId == null ? null : getRow('game_tables', tableId)?.slug ?? null);
admin('GET', '/compendium', () => ({
  entries: db.prepare('SELECT * FROM compendium ORDER BY kind, name COLLATE NOCASE').all().map((c) => ({ ...compView(c), table: slugOf(c.table_id) })),
  journals: db.prepare('SELECT * FROM journals ORDER BY title COLLATE NOCASE').all().map((j) => ({ ...journalView(j), table: slugOf(j.table_id) })),
  npcs: db.prepare('SELECT id, name, data, table_id, campaign_id FROM actors WHERE table_id IS NOT NULL ORDER BY name COLLATE NOCASE').all()
    .map((a) => { const d = jparse(a.data, {}); return { id: a.id, name: a.name, portrait: fullImage(d), level: d.bio?.level ?? 1, table: slugOf(a.table_id), campaignId: a.campaign_id ?? null, pc: isPCRow(a.id) }; }),
  tables: db.prepare('SELECT slug, name FROM game_tables ORDER BY name COLLATE NOCASE').all(),
  campaigns: campaignList(),
}));
/** Entries outside any table. Bonuses are checked against the rules of the table the GM is looking from ("table"), or the default rules. */
const contextSystem = (slug) => { const t = slug ? tableBySlug(slug) : null; return t ? getSystem(t.id) : loadDefaultSystem(); };
const globalComp = (id) => { const c = getRow('compendium', id); if (!c) throw notFound(); return c; };
admin('POST', '/compendium', ({ body }) => {
  const name = compName(body.name, body.data?.name);
  needType(body.kind, body.data);
  const data = cleanComp(contextSystem(body.table), body.kind, { ...(body.data ?? {}), name });
  if (compInTableByName(null, body.kind, name)) throw bad('An entry of that name already exists');
  return compView(insertComp(null, body.kind, name, data, { campaignId: campaignId(body.campaignId) }));
});
admin('PATCH', '/compendium/:id', ({ body, params }) => { const c = globalComp(params.id); return compView(patchComp(c, body, c.table_id != null ? getSystem(c.table_id) : contextSystem(body.table))); });
admin('DELETE', '/compendium/:id', ({ params }) => {
  const c = globalComp(params.id);
  db.prepare('DELETE FROM compendium WHERE id = ?').run(c.id);
  if (c.table_id != null) broadcast(c.table_id, { type: 'comp', op: 'delete', data: { id: c.id } });
  return { ok: true };
});

// ---- campaigns: a tag for a story / world, outside tables. A table may have one; what it creates is tagged with it.
const campaignView = (c) => ({ id: c.id, name: c.name, systemId: c.system_id ?? null });
const campaignList = () => db.prepare('SELECT * FROM campaigns ORDER BY name COLLATE NOCASE').all().map(campaignView);
function campaignId(v) { if (v == null || v === '') return null; const c = getRow('campaigns', v); if (!c) throw bad('Unknown campaign'); return c.id; }
function systemId(v) { if (v == null || v === '') return null; const s = getRow('systems', v); if (!s) throw bad('Unknown system'); return s.id; }
const campaignName = (v, d) => String(v ?? d ?? '').trim().slice(0, 60) || d || 'Campaign';
admin('GET', '/campaigns', () => ({ campaigns: campaignList() }));
admin('POST', '/campaigns', ({ body }) => {
  const r = db.prepare('INSERT INTO campaigns (name, system_id, created) VALUES (?,?,?)').run(campaignName(body.name, 'Campaign'), systemId(body.systemId), now());
  return campaignView(getRow('campaigns', r.lastInsertRowid));
});
admin('PATCH', '/campaigns/:id', ({ params, body }) => {
  const c = getRow('campaigns', params.id); if (!c) throw notFound();
  db.prepare('UPDATE campaigns SET name = ?, system_id = ? WHERE id = ?').run(body.name !== undefined ? campaignName(body.name, c.name) : c.name, body.systemId !== undefined ? systemId(body.systemId) : c.system_id, c.id);
  return campaignView(getRow('campaigns', c.id));
});
admin('DELETE', '/campaigns/:id', ({ params }) => { db.prepare('DELETE FROM campaigns WHERE id = ?').run(idOf(params.id)); return { ok: true }; });

// ---- system library: a table's rules saved under a name, to apply (after a preview of the differences) to other tables.
const systemView = (s) => ({ id: s.id, name: s.name, updated: s.updated, systemName: jparse(s.data, {}).name ?? '',
  campaigns: db.prepare('SELECT id FROM campaigns WHERE system_id = ?').all(s.id).map((c) => c.id) });
const savedSystem = (id) => { const s = getRow('systems', id); if (!s) throw notFound('Unknown system'); return s; };
const systemName = (v, d) => String(v ?? d ?? '').trim().slice(0, 60) || d || 'System';
const systemFromTable = (slug) => { const t = tableBySlug(slug); if (!t) throw bad('Unknown table'); return JSON.stringify(getSystem(t.id)); };
admin('GET', '/systems', () => ({ systems: db.prepare('SELECT * FROM systems ORDER BY name COLLATE NOCASE').all().map(systemView) }));
admin('POST', '/systems', ({ body }) => {
  const t = now();
  const r = db.prepare('INSERT INTO systems (name, data, created, updated) VALUES (?,?,?,?)').run(systemName(body.name), systemFromTable(body.table), t, t);
  return systemView(getRow('systems', r.lastInsertRowid));
});
admin('PATCH', '/systems/:id', ({ params, body }) => { // rename, and/or overwrite with a table's current rules
  const s = savedSystem(params.id);
  db.prepare('UPDATE systems SET name = ?, data = ?, updated = ? WHERE id = ?').run(body.name !== undefined ? systemName(body.name, s.name) : s.name, body.table ? systemFromTable(body.table) : s.data, body.table ? now() : s.updated, s.id);
  return systemView(getRow('systems', s.id));
});
admin('DELETE', '/systems/:id', ({ params }) => { db.prepare('DELETE FROM systems WHERE id = ?').run(savedSystem(params.id).id); return { ok: true }; });
tbl('GET', '/system/diff/:id', 'gm', ({ table, params }) => {
  const s = savedSystem(params.id);
  return { name: s.name, diff: diffSystems(getSystem(table.id), jparse(s.data, {})) };
});
tbl('POST', '/system/apply/:id', 'gm', ({ table, params }) => {
  let sys; try { sys = validateSystem(jparse(savedSystem(params.id).data, {})); } catch (e) { throw bad(e.message); }
  return changeSystem(table, sys);
});

// ------------------------------------------------------------------ ROADMAP 3 §5: table backups and campaign packs
// One ZIP file (server/zip.js), read and written in streams:
//   manifest.json  { format: "foxyverse-vtt", formatVersion, kind: "table" | "pack", name, created, appVersion }
//   data.json      everything else (see tableData / packData)
//   files/<sha256>.<ext>  every uploaded file the data points to (maps, portraits, tokens, handouts, sounds)
// formatVersion goes up when the content changes in a way an older server cannot read: a newer file is refused with a clear message.
const FORMAT = 'foxyverse-vtt', FORMAT_VERSION = 2; // 2 (0.6.1): library maps, journal pins, token sizes, HP bars, bio fields, roll statistics; version 1 files still import
const APP_VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
const TMP_DIR = join(DATA_DIR, 'tmp');
const MAX_IMPORT = (Number(process.env.IMPORT_MAX_MB) || 4096) * 1024 * 1024;
const UPLOAD_FILE = /^[a-f0-9]{64}\.(png|jpg|webp|gif|mp3|ogg|wav|m4a|flac|webm)$/;
/** The uploaded files a piece of data points to. */
const filesIn = (obj) => [...new Set([...JSON.stringify(obj).matchAll(/\/uploads\/([a-f0-9]{64}\.(?:png|jpg|webp|gif|mp3|ogg|wav|m4a|flac|webm))/g)].map((m) => m[1]))];
/** fn(), or fallback when it throws (one bad field never stops an import). */
const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };
const campaignRefs = (ids) => [...new Set(ids.filter((x) => x != null))].map((id) => getRow('campaigns', id)).filter(Boolean).map((c) => ({ id: c.id, name: c.name }));

async function sendArchive(res, filename, kind, name, data) {
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`, 'Cache-Control': 'no-store' });
  const z = zipWriter(res);
  await z.add('manifest.json', Buffer.from(JSON.stringify({ format: FORMAT, formatVersion: FORMAT_VERSION, kind, name, created: new Date().toISOString(), appVersion: APP_VERSION }, null, 2)));
  await z.add('data.json', Buffer.from(JSON.stringify(data)));
  for (const f of filesIn(data)) if (existsSync(join(UPLOAD_DIR, f))) await z.addFile('files/' + f, join(UPLOAD_DIR, f), { level: 1 });
  await z.finish();
  res.end();
  return STREAM;
}
/** The request body, streamed into a temporary file (an archive can hold big maps and sounds). */
function receiveArchive(req) {
  mkdirSync(TMP_DIR, { recursive: true });
  const path = join(TMP_DIR, randomBytes(8).toString('hex') + '.zip');
  return new Promise((resolve, reject) => {
    const out = createWriteStream(path); let size = 0, failed = false;
    const fail = (e) => { if (failed) return; failed = true; out.destroy(); rmSync(path, { force: true }); reject(e); };
    req.on('data', (c) => { size += c.length; if (size > MAX_IMPORT) { fail(Object.assign(new HttpError(413, 'File too large'), { cut: true })); req.destroy(); } });
    req.on('error', fail); out.on('error', fail);
    req.pipe(out);
    out.on('finish', () => { if (!failed) resolve(path); });
  });
}
/** Open, check and unpack an archive: the files go to the uploads (each checked against its name's hash and type). Returns data.json. */
async function readArchive(path, kind) {
  let zip;
  try { zip = await openZip(path); } catch (e) { throw bad(e instanceof ZipError ? 'This file is not a Foxyverse VTT archive (or it is damaged)' : e.message); }
  try {
    if (!zip.has('manifest.json')) throw bad('This file is not a Foxyverse VTT archive (no manifest)');
    let m; try { m = JSON.parse((await zip.buffer('manifest.json', 64 * 1024)).toString('utf8')); } catch { throw bad('Damaged archive: unreadable manifest'); }
    if (m?.format !== FORMAT) throw bad('This file is not a Foxyverse VTT archive');
    if (!Number.isInteger(m.formatVersion) || m.formatVersion < 1) throw bad('Damaged archive: unknown format version');
    if (m.formatVersion > FORMAT_VERSION) throw bad(`This file was made by a newer Foxyverse VTT (format ${m.formatVersion}; this server reads up to ${FORMAT_VERSION}). Update the server first.`);
    if (m.kind !== kind) throw bad(kind === 'table' ? 'This is a campaign pack, not a table backup: import it from a table (Table tab)' : 'This is a table backup, not a campaign pack: import it from the GM home');
    let data; try { data = JSON.parse((await zip.buffer('data.json')).toString('utf8')); } catch (e) { throw e instanceof ZipError ? e : bad('Damaged archive: unreadable data'); }
    if (!data || typeof data !== 'object') throw bad('Damaged archive: no data');
    for (const name of zip.names) {
      const f = name.startsWith('files/') ? name.slice(6) : null; if (!f || !UPLOAD_FILE.test(f)) continue;
      const dest = join(UPLOAD_DIR, f); if (existsSync(dest)) continue; // the same content is already here
      const tmp = `${dest}.part-${randomBytes(4).toString('hex')}`, hash = createHash('sha256'); let head = null;
      try {
        await zip.extract(name, tmp, { max: Math.max(MAX_UPLOAD, MAX_AUDIO), onChunk: (c) => { hash.update(c); head ??= c; } });
        const ext = f.split('.')[1];
        if (hash.digest('hex') !== f.slice(0, 64) || !head || !SNIFF[ext](head)) throw new ZipError(`${f} does not match its name or type`);
        renameSync(tmp, dest);
      } finally { rmSync(tmp, { force: true }); }
    }
    return { manifest: m, data };
  } catch (e) {
    if (e instanceof ZipError) throw bad('Damaged archive: ' + e.message);
    throw e;
  } finally { await zip.close(); }
}
/** Campaigns of an archive, matched by name with this server's (created when missing). Returns old id -> local id. */
function mapCampaigns(refs) {
  const map = new Map();
  for (const c of Array.isArray(refs) ? refs : []) {
    const name = campaignName(c?.name, ''); if (!name) continue;
    const found = db.prepare('SELECT id FROM campaigns WHERE lower(name) = lower(?)').get(name);
    map.set(c.id, found?.id ?? Number(db.prepare('INSERT INTO campaigns (name, created) VALUES (?,?)').run(name, now()).lastInsertRowid));
  }
  return map;
}
/** A free address and name for an imported table: "-2", "(2)"... when taken. */
function freeSlug(want) {
  let base = String(want ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'table';
  if (RESERVED.has(base)) base += '-t';
  if (!tableBySlug(base)) return base;
  for (let n = 2; ; n++) if (!tableBySlug(`${base}-${n}`)) return `${base}-${n}`;
}
function freeTableName(want) {
  const base = tableName(want, 'Table'), taken = (n) => !!db.prepare('SELECT 1 FROM game_tables WHERE lower(name) = lower(?)').get(n);
  if (!taken(base)) return base;
  for (let n = 2; ; n++) { const x = `${base.slice(0, 54)} (${n})`; if (!taken(x)) return x; }
}
const soundSource = (url) => { const yt = youtubeId(url); return yt ? youtubeUrl(yt) : audioUrl(url); };

/** Library maps of a campaign, as kept in a backup or a pack (no id, the campaigns by id: see "campaigns"). */
const libraryMapsOf = (campaignId) => (campaignId == null ? [] : db.prepare('SELECT s.* FROM scenes s JOIN scene_campaigns c ON c.scene_id = s.id WHERE s.table_id IS NULL AND c.campaign_id = ? ORDER BY s.id').all(campaignId)
  .map((s) => { const { id, active, ...v } = sceneView(s); return v; })); // eslint-disable-line no-unused-vars
/** A library map from an archive: made in the library unless one with the same name and image is there; it joins the given campaigns. */
function restoreLibraryMap(m, campaignIds) {
  const image = safe(() => imgUrl(m?.image));
  const same = db.prepare('SELECT id FROM scenes WHERE table_id IS NULL AND name = ? AND image IS ?').get(String(m?.name ?? '').slice(0, 80), image);
  const id = same?.id ?? insertScene(null, sceneFields({ ...m, image })).id;
  setMapCampaigns(id, [...new Set([...mapCampaignIds(id), ...campaignIds.filter((x) => x != null)])]);
  return !same;
}
/** Everything of a table (a full backup). Exploration memories and who is connected are not part of it. */
function tableData(table) {
  const all = (sql) => db.prepare(sql).all(table.id);
  const actors = all('SELECT * FROM actors WHERE table_id = ? ORDER BY id'), journals = all('SELECT * FROM journals WHERE table_id = ? ORDER BY id');
  const comp = all('SELECT * FROM compendium WHERE table_id = ? ORDER BY id');
  return {
    table: { name: table.name, slug: table.slug, listed: !!table.listed, campaignId: table.campaign_id ?? null, moveSpeed: cleanMoveSpeed(table.move_speed) }, // the token speed: a table setting since 0.6.4
    campaigns: campaignRefs([table.campaign_id, ...libraryMapsOf(table.campaign_id).flatMap((m) => m.campaignIds), ...actors.map((a) => a.campaign_id), ...journals.map((j) => j.campaign_id), ...comp.map((c) => c.campaign_id)]),
    system: getSystem(table.id),
    slots: slotsOf(table.id).map((s) => ({ id: s.id, name: s.name, color: s.color })),
    scenes: all('SELECT * FROM scenes WHERE table_id = ? ORDER BY id').map((s) => ({ ...sceneView(s), pins: scenePins(s.id) })), // pins: the journal tokens, as 0.6.4 kept them
    tokens: all('SELECT t.* FROM tokens t JOIN scenes s ON s.id = t.scene_id WHERE s.table_id = ? AND t.journal_id IS NULL ORDER BY t.id').map(archivedToken),
    actors: actors.map((a) => ({ id: a.id, name: a.name, data: jparse(a.data, {}), owner: a.owner_slot ?? null, alias: a.alias, aliasAuto: !!a.alias_auto, shown: !!a.shown, campaignId: a.campaign_id ?? null, perms: permsOf(a.id), ...creatureFields(a) })),
    // pass 5 §5.8: the roll statistics (they outlive the chat messages)
    rolls: all('SELECT * FROM rolls WHERE table_id = ? ORDER BY id').map(({ id, table_id, ...r }) => r), // eslint-disable-line no-unused-vars
    chat: all('SELECT * FROM chat WHERE table_id = ? ORDER BY id').map((m) => ({ id: m.id, userId: m.user_id, userName: m.user_name, actorId: m.actor_id, whisper: m.whisper, body: jparse(m.body, {}), ts: m.ts })),
    journals: journals.map((j) => ({ id: j.id, title: j.title, body: j.body, image: j.image, tokenSize: j.token_size ?? 1, visibility: jparse(j.visibility, 'gm'), campaignId: j.campaign_id ?? null, created: j.created, updated: j.updated, hide: hideOf(j) })),
    compendium: comp.map((c) => ({ id: c.id, kind: c.kind, name: c.name, data: jparse(c.data, {}), visible: !!c.visible, auto: !!c.auto, campaignId: c.campaign_id ?? null, sourceId: c.source_id, sourceUpdated: c.source_updated, created: c.created, updated: c.updated, hide: hideOf(c) })),
    sounds: all('SELECT * FROM sounds WHERE table_id = ? ORDER BY id').map((s) => ({ name: s.name, url: s.url, loop: !!s.loop, volume: s.volume, group: s.grp ?? '', subgroup: s.subgrp ?? '', tags: jparse(s.tags, []), created: s.created, live: !!s.live, origin: s.origin ?? null })),
    // ROADMAP 4 §5.2: the shared notes, the GM's and every player's private notes (owner: 'shared', 'gm' or the slot id)
    // pass 5 §3.3: the library maps of the table's campaign, with their campaigns (put back in the library on restore when missing)
    libraryMaps: libraryMapsOf(table.campaign_id),
    notes: all('SELECT * FROM notes WHERE table_id = ? ORDER BY owner').map((n) => ({ owner: n.owner.startsWith('slot:') ? Number(n.owner.slice(5)) : n.owner, body: n.body, updated: n.updated, by: n.by_name })),
  };
}
const list = (v) => (Array.isArray(v) ? v : []);
/** A sheet's creature fields in an archive (0.6.6): a model, or a copy with its model's id, its number and the name it is numbered from. */
const creatureFields = (a) => (a.copy ? { copy: true, templateId: a.template_id ?? null, copyNo: a.copy_no ?? null, copyBase: a.copy_base ?? null } : a.creature ? { creature: true } : {});
/** The creature fields of the sheets of an archive, on their new sheets (old id -> new id); a copy's model is found again when it came too. */
function restoreCreatures(actors, actorMap) {
  for (const a of list(actors)) {
    const id = actorMap.get(a?.id); if (!id) continue;
    if (a.copy) db.prepare('UPDATE actors SET copy = 1, template_id = ?, copy_no = ?, copy_base = ? WHERE id = ?')
      .run(actorMap.get(a.templateId) ?? null, Number.isSafeInteger(a.copyNo) ? a.copyNo : null, a.copyBase != null ? String(a.copyBase).slice(0, 80) : null, id);
    else if (a.creature) db.prepare('UPDATE actors SET creature = 1 WHERE id = ?').run(id);
  }
}
/** A token of an archive into scene sceneId, linked to sheet actorId (or none). */
function insertArchivedToken(sceneId, t, actorId) {
  const r = db.prepare('INSERT INTO tokens (scene_id, name, x, y, size, image, color, actor_id, hidden, vision, light, sight, life) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(sceneId, String(t?.name ?? 'Token').slice(0, 60), num(t?.x), num(t?.y),
    Math.min(10, Math.max(0.25, num(t?.size, 1))), safe(() => imgUrl(t?.image)), color(t?.color), actorId ?? null, t?.hidden ? 1 : 0,
    Math.min(100, Math.max(0, num(t?.vision, 100))), Math.min(100, Math.max(0, num(t?.light, 0))), t?.sight ? 1 : 0, ['dead', 'alive'].includes(t?.life) ? t.life : 'auto');
  db.prepare('UPDATE tokens SET z = ?, hpbar = ? WHERE id = ?').run(num(t?.z, 0), t?.hpbar === 'all' ? 'all' : 'gm', r.lastInsertRowid);
}
const archivedToken = (t) => ({ id: t.id, sceneId: t.scene_id, actorId: t.actor_id, name: t.name, x: t.x, y: t.y, size: t.size,
  image: t.image, color: t.color, hidden: !!t.hidden, vision: t.vision, light: t.light, sight: !!t.sight, life: t.life ?? 'auto', z: t.z ?? 0, hpbar: t.hpbar === 'all' ? 'all' : 'gm' });
/** Sheets of an archive into a table: sanitised, with fresh unique aliases. Returns old id -> new id. */
function insertActors(tableId, sys, actors, campOf, { keepShown = true } = {}) {
  const map = new Map(), t = now();
  for (const a of list(actors)) {
    const name = String(a?.name ?? 'Character').slice(0, 80) || 'Character', data = sanitizeActorData(withoutBonact(a?.data) ?? a?.data, sys); // older files: the actions bonus becomes a manual "+X" (0.6.4)
    const r = db.prepare('INSERT INTO actors (table_id, name, owner_id, data, created, updated, campaign_id, alias, alias_auto, shown) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(tableId, name, null, JSON.stringify(data), t, t, campOf(a?.campaignId), uniqueAlias(aliasFrom(a?.alias ?? '') || name, aliasesOf(tableId)), a?.aliasAuto === false ? 0 : 1, keepShown && a?.shown ? 1 : 0);
    map.set(a?.id, Number(r.lastInsertRowid));
  }
  return map;
}
function insertJournal(tableId, j, visibility, campaign) {
  const t = now(), id = db.prepare('INSERT INTO journals (table_id, title, body, image, visibility, created, updated, campaign_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(tableId, String(j?.title ?? 'Untitled').slice(0, 120) || 'Untitled', String(j?.body ?? '').slice(0, 50000), safe(() => imgUrl(j?.image)), JSON.stringify(visibility), Number(j?.created) || t, Number(j?.updated) || t, campaign).lastInsertRowid;
  db.prepare('UPDATE journals SET token_size = ? WHERE id = ?').run(tokenSizeOf(j?.tokenSize), id); // older files have none: 1
  if (j?.hide) setHide('journals', id, j.hide); // 0.6.6: what is hidden from players (older files: nothing)
  return id;
}
function insertSound(tableId, s) {
  const url = safe(() => soundSource(s?.url)); if (!url) return;
  const origin = s?.origin && youtubeId(s.origin) ? youtubeUrl(youtubeId(s.origin)) : null;
  insertSoundRow(tableId, { name: s?.name, url, loop: s?.loop, volume: s?.volume, created: s?.created, group: s?.group, subgroup: s?.subgroup, tags: s?.tags, live: !!s?.live && !!youtubeId(url), origin });
}
/** A compendium entry's original, when it exists on this server (same kind and name): the copy remembers it. */
const localSource = (id, kind, name) => { const src = id != null ? getRow('compendium', id) : null; return src && src.kind === kind && compKey(src.name) === compKey(name) ? src : null; };

/**
 * The journal tokens of a scene as a list of pins, the way archives keep them (as 0.6.4 kept them in the scene, so an older server still
 * reads them): { id, x, y, journalId, style, size, hidden, z }.
 */
const scenePins = (sceneId) => db.prepare('SELECT * FROM tokens WHERE scene_id = ? AND journal_id IS NOT NULL ORDER BY z, id').all(sceneId)
  .map((t) => ({ id: String(t.id), x: t.x, y: t.y, journalId: t.journal_id, style: t.style === 'token' ? 'token' : 'pin', size: t.size, hidden: !!t.hidden, z: t.z ?? 0 }));
/**
 * The pins an archive put in new scenes (old scene id -> new id) become journal tokens (0.6.5), pointed to the new journal entries (old id ->
 * new id); pins of entries that are not there go.
 */
function remapPins(sceneMap, journalMap) {
  for (const id of sceneMap.values()) {
    const pins = jparse(getRow('scenes', id)?.pins, []); if (!pins.length) continue;
    let z = db.prepare('SELECT coalesce(max(z), 0) AS z FROM tokens WHERE scene_id = ?').get(id).z;
    for (const p of pins) {
      const j = journalMap.has(p.journalId) ? getRow('journals', journalMap.get(p.journalId)) : null; if (!j) continue;
      const r = db.prepare("INSERT INTO tokens (scene_id, name, x, y, size, image, color, actor_id, hidden, vision, light, sight, life) VALUES (?,?,?,?,?,NULL,'#3a0023',NULL,?,0,0,0,'auto')")
        .run(id, String(j.title).slice(0, 60), p.x, p.y, p.size, p.hidden ? 1 : 0);
      db.prepare('UPDATE tokens SET journal_id = ?, style = ?, z = ? WHERE id = ?').run(j.id, p.style, p.z != null ? p.z : ++z, r.lastInsertRowid);
    }
    db.prepare("UPDATE scenes SET pins = '[]' WHERE id = ?").run(id);
  }
}
/** A table backup into a new table; every id is remapped (slots, scenes, sheets, tokens, chat, journal visibility). */
function importTable(d, { name, slug }) {
  lookShown.clear(); // new tokens may take the ids of deleted ones: their looks are sent again on the next change
  // lenient: rules saved with a formula that still reads a removed name (bonact) import as they are; the sheets show the error (0.6.4)
  let sys; try { sys = validateSystem(d.system, { lenient: true }); } catch (e) { throw bad('Damaged archive: invalid rules (' + e.message + ')'); }
  // the token speed (0.6.4): the table's own, else (older files) the one of its rules when it was changed, else the default
  const speed = d.table?.moveSpeed != null ? cleanMoveSpeed(d.table.moveSpeed) : legacyMoveSpeed(d.system);
  db.exec('BEGIN');
  try {
    const campMap = mapCampaigns(d.campaigns), campOf = (id) => campMap.get(id) ?? null;
    const tSlug = freeSlug(slug || d.table?.slug), tName = freeTableName(name || d.table?.name || tSlug);
    const tableId = Number(db.prepare('INSERT INTO game_tables (slug, name, listed, system, created, campaign_id) VALUES (?,?,?,?,?,?)').run(tSlug, tName, d.table?.listed === false ? 0 : 1, JSON.stringify(sys), now(), campOf(d.table?.campaignId)).lastInsertRowid);
    db.prepare('UPDATE game_tables SET move_speed = ? WHERE id = ?').run(speed, tableId);
    const slotMap = new Map();
    for (const s of list(d.slots)) slotMap.set(s?.id, Number(db.prepare('INSERT INTO slots (table_id, name, color, created) VALUES (?,?,?,?)').run(tableId, slotName(s?.name, 'Player'), color(s?.color), now()).lastInsertRowid));
    const sceneMap = new Map();
    for (const s of list(d.scenes)) {
      const f = sceneFields({ ...s, image: safe(() => imgUrl(s?.image)) });
      const r = db.prepare('INSERT INTO scenes (table_id, name, image, width, height, grid, ox, oy, active, created, fog, dark, walls, lights, reveal, shared, explore, tps) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(tableId, f.name, f.image, f.width, f.height, f.grid, f.ox, f.oy, s?.active ? 1 : 0, now(), f.fog, f.dark, f.walls, f.lights, f.reveal, f.shared, f.explore, f.tps);
      db.prepare('UPDATE scenes SET nogrid = ?, images = ?, pins = ? WHERE id = ?').run(f.nogrid, f.images, f.pins, r.lastInsertRowid);
      sceneMap.set(s?.id, Number(r.lastInsertRowid));
    }
    if (sceneMap.size && !db.prepare('SELECT 1 FROM scenes WHERE table_id = ? AND active = 1').get(tableId)) db.prepare('UPDATE scenes SET active = 1 WHERE id = ?').run([...sceneMap.values()][0]);
    const actorMap = insertActors(tableId, sys, d.actors, campOf);
    restoreCreatures(d.actors, actorMap); // 0.6.6: models and copies (older files have none)
    for (const a of list(d.actors)) for (const [sid, lvl] of Object.entries(a?.perms ?? {})) {
      const slot = slotMap.get(Number(sid)), actor = actorMap.get(a?.id);
      if (slot && actor && PERM_LEVELS.includes(lvl)) db.prepare('INSERT OR IGNORE INTO actor_perms (actor_id, slot_id, level) VALUES (?,?,?)').run(actor, slot, lvl);
    }
    // the owner (0.6.4); older files have none: the slot with the Edit right, as the migration does
    for (const a of list(d.actors)) {
      const actor = actorMap.get(a?.id); if (!actor) continue;
      const owner = a?.owner != null ? slotMap.get(Number(a.owner)) : null;
      db.prepare("UPDATE actors SET owner_slot = coalesce(?, (SELECT min(slot_id) FROM actor_perms WHERE actor_id = ? AND level = 'edit')) WHERE id = ?").run(owner ?? null, actor, actor);
    }
    for (const t of list(d.tokens)) {
      const scene = sceneMap.get(t?.sceneId); if (!scene) continue;
      insertArchivedToken(scene, t, actorMap.get(t?.actorId));
    }
    const remapActor = (id) => (id == null ? null : actorMap.get(id) ?? null);
    const chatMap = new Map();
    for (const m of list(d.chat)) { // the whole history (pass 5 §4.1: no more limit of 5000)
      const body = m?.body && typeof m.body === 'object' ? structuredClone(m.body) : { t: 'info', text: '' };
      for (const p of list(body.parts)) if (p && 'actorId' in p) p.actorId = remapActor(p.actorId);
      for (const a of list(body.applied)) if (a && 'actorId' in a) a.actorId = remapActor(a.actorId);
      // 0.6.5: who paid a cast (cancel) and each reroll (undo) point to the new sheets; the cast's "uses" line is found again below
      if (body.cast && typeof body.cast === 'object' && 'actorId' in body.cast) body.cast.actorId = remapActor(body.cast.actorId);
      for (const u of list(body.undo)) if (u && typeof u === 'object') { u.payer = remapActor(u.payer); for (const a of list(u.body?.applied)) if (a && 'actorId' in a) a.actorId = remapActor(a.actorId); }
      const text = JSON.stringify(body); if (text.length > 200_000) continue;
      const user = m?.userId === 0 ? 0 : slotMap.get(m?.userId) ?? null;
      const cid = Number(db.prepare('INSERT INTO chat (table_id, user_id, user_name, actor_id, whisper, body, ts) VALUES (?,?,?,?,?,?,?)').run(tableId, user, String(m?.userName ?? '?').slice(0, 60), remapActor(m?.actorId), m?.whisper === 'gm' ? 'gm' : null, text, Number(m?.ts) || now()).lastInsertRowid);
      if (m?.id != null) chatMap.set(m.id, cid);
    }
    for (const [, cid] of chatMap) { // a cast's card names its "uses" line by id: the new one
      const row = getRow('chat', cid), b = jparse(row.body, {});
      if (b.t === 'roll' && b.cast?.infoId != null) { b.cast.infoId = chatMap.get(b.cast.infoId) ?? null; db.prepare('UPDATE chat SET body = ? WHERE id = ?').run(JSON.stringify(b), cid); }
    }
    if (Array.isArray(d.rolls)) { // the roll statistics, ids remapped (a roll whose message is gone keeps no message)
      insertRolls(db, d.rolls.filter((r) => r && typeof r === 'object').map((r) => ({ ...r, table_id: tableId, chat_id: chatMap.get(r.chat_id) ?? null,
        user_id: r.user_id === 0 ? 0 : slotMap.get(r.user_id) ?? null, actor_id: remapActor(r.actor_id), ts: Number(r.ts) || 0, total: Number(r.total) || 0,
        reroll: r.reroll ? 1 : 0, attempt: Math.max(0, Math.trunc(num(r.attempt, 0))),
        // whispered to the GM (0.6.5); an older file does not say: from its message, else kept from players to be safe
        whisper: r.whisper != null ? (r.whisper ? 1 : 0) : chatMap.has(r.chat_id) ? (getRow('chat', chatMap.get(r.chat_id))?.whisper ? 1 : 0) : 1, ...Object.fromEntries(['user_name', 'type', 'kind', 'label', 'formula'].map((k) => [k, String(r[k] ?? '').slice(0, 300)])) })));
    } else for (const m of db.prepare('SELECT * FROM chat WHERE table_id = ? ORDER BY id').all(tableId)) insertRolls(db, rowsOfChat(db, m)); // older backups: from their chat
    const journalMap = new Map();
    for (const j of list(d.journals)) {
      const v = cleanVis(j?.visibility);
      journalMap.set(j?.id, Number(insertJournal(tableId, j, Array.isArray(v) ? v.map((id) => slotMap.get(id)).filter(Boolean) : v, campOf(j?.campaignId))));
    }
    remapPins(sceneMap, journalMap); // pass 5 §3.6: pins point to the new journal entries
    const seen = new Set();
    for (const c of list(d.compendium)) {
      const data = safe(() => cleanComp(sys, c?.kind, c?.data)); if (!data) continue;
      const cname = compName(c?.name, 'Entry'), key = `${c.kind}:${compKey(cname)}`; if (seen.has(key)) continue; seen.add(key);
      const src = c?.sourceId != null ? localSource(c.sourceId, c.kind, cname) : null;
      const made = insertComp(tableId, c.kind, cname, data, { visible: c?.visible, auto: c?.auto, campaignId: campOf(c?.campaignId), sourceId: src?.id ?? null, sourceUpdated: src ? Number(c?.sourceUpdated) || null : null });
      if (c?.hide) setHide('compendium', made.id, c.hide); // 0.6.6
    }
    for (const s of list(d.sounds)) insertSound(tableId, s);
    for (const m of list(d.libraryMaps)) restoreLibraryMap(m, list(m?.campaignIds).map(campOf)); // older backups have none
    for (const n of list(d.notes)) { // older backups have none
      const owner = n?.owner === 'shared' || n?.owner === 'gm' ? n.owner : slotMap.has(n?.owner) ? `slot:${slotMap.get(n.owner)}` : null;
      if (owner && typeof n.body === 'string') db.prepare('INSERT OR REPLACE INTO notes (table_id, owner, body, rev, updated, by_name) VALUES (?,?,?,1,?,?)').run(tableId, owner, n.body.slice(0, NOTE_MAX), Number(n.updated) || now(), n.by ? String(n.by).slice(0, 60) : null);
    }
    db.exec('COMMIT');
    return adminTableView(getRow('game_tables', tableId));
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
admin('GET', '/tables/:slug/archive', ({ res, params }) => {
  const t = tableBySlug(params.slug); if (!t) throw notFound();
  return sendArchive(res, `${t.slug}-${new Date().toISOString().slice(0, 10)}.zip`, 'table', t.name, tableData(t));
});
admin('POST', '/tables/archive', async ({ req, url }) => {
  const path = await receiveArchive(req);
  try {
    const { data } = await readArchive(path, 'table');
    const made = importTable(data, { name: url.searchParams.get('name'), slug: url.searchParams.get('slug') });
    syncCompendium(tableBySlug(made.slug));
    return made;
  } finally { rmSync(path, { force: true }); }
});

// ---- campaign packs: the GM picks what goes in among what the campaign holds; imported into a table, everything is copied there
const ids = (v) => new Set(list(v).map(idOf));
function campaignContents(c) {
  const tables = db.prepare('SELECT id, slug, name FROM game_tables WHERE campaign_id = ?').all(c.id), tIds = tables.map((t) => t.id);
  const inT = (sql) => (tIds.length ? db.prepare(sql.replace('(?)', `(${tIds.map(() => '?').join(',')})`)).all(...tIds) : []);
  const sys = c.system_id ? getRow('systems', c.system_id) : null;
  const comp = db.prepare('SELECT * FROM compendium WHERE campaign_id = ? ORDER BY kind, name COLLATE NOCASE').all(c.id);
  return {
    campaign: campaignView(c), system: sys ? { id: sys.id, name: sys.name } : null,
    items: comp.filter((x) => x.kind === 'item'), spells: comp.filter((x) => x.kind === 'spell'),
    actors: db.prepare('SELECT * FROM actors WHERE campaign_id = ? AND copy = 0 ORDER BY name COLLATE NOCASE').all(c.id), // copies come with their tokens (0.6.6)
    scenes: [...inT('SELECT * FROM scenes WHERE table_id IN (?) ORDER BY name COLLATE NOCASE'), // and the library maps of the campaign (pass 5 §3.3)
      ...db.prepare('SELECT s.* FROM scenes s JOIN scene_campaigns c ON c.scene_id = s.id WHERE s.table_id IS NULL AND c.campaign_id = ? ORDER BY s.name COLLATE NOCASE').all(c.id)],
    journals: db.prepare('SELECT * FROM journals WHERE campaign_id = ? ORDER BY title COLLATE NOCASE').all(c.id),
    sounds: inT('SELECT * FROM sounds WHERE table_id IN (?) ORDER BY name COLLATE NOCASE'),
  };
}
const brief = (rows, label = (r) => r.name) => rows.map((r) => ({ id: r.id, name: label(r), table: slugOf(r.table_id) }));
admin('GET', '/campaigns/:id/contents', ({ params }) => {
  const c = getRow('campaigns', params.id); if (!c) throw notFound();
  const x = campaignContents(c);
  return { campaign: x.campaign, system: x.system, items: brief(x.items), spells: brief(x.spells), actors: brief(x.actors), scenes: brief(x.scenes), journals: brief(x.journals, (j) => j.title), sounds: brief(x.sounds) };
});
admin('POST', '/packs', ({ res, body }) => {
  const c = getRow('campaigns', body.campaignId); if (!c) throw bad('Unknown campaign');
  const x = campaignContents(c), pick = (rows, key) => { const want = ids(body[key]); return rows.filter((r) => want.has(r.id)); };
  const sys = body.system && x.system ? safe(() => validateSystem(jparse(getRow('systems', x.system.id).data, {}))) : null;
  const scenes = pick(x.scenes, 'scenes'), comp = [...pick(x.items, 'items'), ...pick(x.spells, 'spells')], actors = pick(x.actors, 'actors');
  // 0.6.6: a table scene carries its tokens whose sheet is in the pack (a creature's copy: when its model is), with the copies' sheets; a token
  // with no sheet comes too. The other tokens stay out (their sheet would be missing).
  const packed = new Set(actors.map((a) => a.id)), copies = new Map();
  const tokensOf = (sceneId) => db.prepare('SELECT * FROM tokens WHERE scene_id = ? AND journal_id IS NULL ORDER BY z, id').all(sceneId).filter((t) => {
    if (t.actor_id == null || packed.has(t.actor_id)) return true;
    const a = getRow('actors', t.actor_id);
    if (a?.copy && packed.has(a.template_id)) { copies.set(a.id, a); return true; }
    return false;
  }).map(archivedToken);
  const sceneTokens = new Map(scenes.filter((s) => s.table_id != null).map((s) => [s.id, tokensOf(s.id)]));
  const data = {
    name: String(body.name ?? c.name).slice(0, 60) || c.name, campaign: { name: c.name }, system: sys, // a pack never holds chat or player slots
    compendium: comp.map((e) => ({ id: e.id, kind: e.kind, name: e.name, data: jparse(e.data, {}), updated: e.updated, hide: hideOf(e) })),
    actors: [...actors, ...copies.values()].map((a) => ({ id: a.id, name: a.name, data: jparse(a.data, {}), alias: a.alias, aliasAuto: !!a.alias_auto, ...creatureFields(a) })),
    scenes: scenes.map((s) => { const { id, active, campaignIds, ...v } = sceneView(s); return s.table_id == null ? { ...v, library: true } : { ...v, pins: scenePins(s.id), tokens: sceneTokens.get(s.id) }; }), // eslint-disable-line no-unused-vars
    journals: pick(x.journals, 'journals').map((j) => ({ id: j.id, title: j.title, body: j.body, image: j.image, tokenSize: j.token_size ?? 1, hide: hideOf(j) })),
    sounds: pick(x.sounds, 'sounds').map((s) => ({ name: s.name, url: s.url, loop: !!s.loop, volume: s.volume, group: s.grp ?? '', subgroup: s.subgrp ?? '', tags: jparse(s.tags, []), live: !!s.live, origin: s.origin ?? null })),
  };
  return sendArchive(res, `${data.name}.pack.zip`, 'pack', data.name, data);
});
/** A pack into a table: copies, tagged with the pack's campaign; compendium copies remember their original (when it is on this server). */
function importPack(table, d, { applySystem = false } = {}) {
  lookShown.clear();
  const sys = getSystem(table.id), counts = { items: 0, spells: 0, actors: 0, scenes: 0, journals: 0, sounds: 0, system: false };
  let packSys = null;
  if (d.system) { try { packSys = validateSystem(d.system, { lenient: true }); } catch (e) { throw bad('Damaged pack: invalid rules (' + e.message + ')'); } }
  db.exec('BEGIN');
  try {
    const camp = d.campaign?.name ? mapCampaigns([{ id: 'pack', name: d.campaign.name }]).get('pack') : table.campaign_id ?? null;
    for (const c of list(d.compendium)) {
      const data = safe(() => cleanComp(sys, c?.kind, c?.data)); if (!data) continue;
      const cname = compName(c?.name, 'Entry'), src = localSource(c?.id, c.kind, cname), same = compInTableByName(table.id, c.kind, cname);
      if (same) db.prepare('UPDATE compendium SET name = ?, data = ?, auto = 0, campaign_id = ?, source_id = ?, source_updated = ?, updated = ? WHERE id = ?').run(cname, JSON.stringify(data), camp, src?.id ?? null, src ? src.updated : null, now(), same.id);
      const made = same ?? insertComp(table.id, c.kind, cname, data, { campaignId: camp, sourceId: src?.id ?? null, sourceUpdated: src ? src.updated : null });
      if (c?.hide) setHide('compendium', made.id, c.hide); // 0.6.6
      counts[c.kind === 'spell' ? 'spells' : 'items']++;
    }
    const actorMap = insertActors(table.id, sys, d.actors, () => camp, { keepShown: false });
    restoreCreatures(d.actors, actorMap); counts.actors = list(d.actors).filter((a) => !a?.copy).length;
    const packScenes = new Map();
    for (const s of list(d.scenes)) {
      const sid = insertScene(table.id, sceneFields({ ...s, image: safe(() => imgUrl(s?.image)) })).id;
      packScenes.set(packScenes.size, sid); counts.scenes++;
      for (const t of list(s?.tokens)) insertArchivedToken(sid, t, actorMap.get(t?.actorId)); // 0.6.6: its tokens, linked to the pack's sheets
      if (s?.library) restoreLibraryMap(s, [camp]); // a library map of the campaign: back in the library too, in the campaign (pass 5 §3.3)
    }
    const packJournals = new Map();
    for (const j of list(d.journals)) { packJournals.set(j?.id, Number(insertJournal(table.id, j, 'gm', camp))); counts.journals++; }
    remapPins(packScenes, packJournals); // pins of entries that are in the pack follow them; the others go
    for (const s of list(d.sounds)) { insertSound(table.id, s); counts.sounds++; }
    if (packSys) { // kept in the system library; linked to the campaign if it has none; applied to this table only when asked
      const t = now(), sid = Number(db.prepare('INSERT INTO systems (name, data, created, updated) VALUES (?,?,?,?)').run(systemName(`${d.name || d.campaign?.name || 'Pack'} (pack)`), JSON.stringify(packSys), t, t).lastInsertRowid);
      if (camp) db.prepare('UPDATE campaigns SET system_id = ? WHERE id = ? AND system_id IS NULL').run(sid, camp);
      counts.system = true;
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (packSys && applySystem) changeSystem(table, packSys); else broadcast(table.id, { type: 'refresh' });
  syncCompendium(table);
  return counts;
}
tbl('POST', '/packs/archive', 'gm', async ({ req, url, table }) => {
  const path = await receiveArchive(req);
  try {
    const { data } = await readArchive(path, 'pack');
    return importPack(table, data, { applySystem: url.searchParams.get('applySystem') === '1' });
  } finally { rmSync(path, { force: true }); }
});

// ------------------------------------------------------------------ server
const TYPES = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.webm': 'audio/webm', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon' };
function sendFile(req, res, file, extra = {}) {
  let st; try { st = statSync(file); if (!st.isFile()) throw 0; } catch { res.writeHead(404); return res.end('Not found'); }
  const base = { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', ...extra };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); // audio seeking (and Safari) needs Range support
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2])), end = m[1] && m[2] ? Number(m[2]) : st.size - 1;
    end = Math.min(end, st.size - 1);
    if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, 'Content-Length': st.size });
  createReadStream(file).pipe(res);
}
// Pages of the single-page client: "/", "/<table>", "/admin", "/admin/<table>".
const isPage = (p) => p === '/' || /^\/[a-z0-9-]+\/?$/.test(p) || /^\/admin(\/[a-z0-9-]*)?\/?$/.test(p);

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  // YouTube's embedded player (ROADMAP 3 §4.1): its script and its frame, nothing else from outside
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; media-src 'self'; connect-src 'self'; frame-ancestors 'none'");
  const url = new URL(req.url, 'http://x');
  let path = url.pathname, user = null;
  try {
    try { path = decodeURIComponent(url.pathname); } catch { throw bad('Malformed URL'); } // e.g. /%E0 used to crash the whole server
    if (isAdminPath(path) && !secretOk(req)) throw forbidden('GM area: missing or wrong X-Admin-Secret (requests must come through the reverse proxy)');
    if (req.method === 'GET' && path.startsWith('/uploads/')) {
      const name = path.slice(9);
      if (!/^[a-f0-9]{64}\.(png|jpg|webp|gif|mp3|ogg|wav|m4a|flac|webm)$/.test(name)) throw notFound();
      return sendFile(req, res, join(UPLOAD_DIR, name), { 'Cache-Control': 'public, max-age=31536000, immutable' });
    }
    if (path.startsWith('/api/') || path.startsWith('/admin/api/')) {
      if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw forbidden('Cross-origin request blocked');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(path); if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
        let table = null;
        if (r.scope === 'gm' || r.scope === 'player') { table = tableBySlug(params.slug); if (!table) throw notFound('No table at this address'); }
        if (r.scope === 'gm' || r.scope === 'admin') user = GM;
        if (r.scope === 'player') { user = playerFor(req, table); if (!user) throw new HttpError(401, 'Choose your player first'); }
        const body = req.method === 'GET' || req.method === 'DELETE' || r.raw ? {} : await readJson(req);
        const by = String(req.headers['x-client'] ?? url.searchParams.get('c') ?? '').slice(0, 40) || null; // echo id of the sending page
        const out = await r.handler({ req, res, url, user, table, params, body, by });
        if (out === STREAM) return;
        return json(res, 200, out);
      }
      throw notFound('Unknown endpoint');
    }
    // static client
    if (req.method !== 'GET') throw notFound();
    if (isPage(path)) return sendFile(req, res, join(PUBLIC, 'index.html'), { 'Cache-Control': 'no-cache' });
    const file = join(PUBLIC, normalize(path));
    if (!file.startsWith(PUBLIC + sep)) throw notFound();
    return sendFile(req, res, file, { 'Cache-Control': 'no-cache' });
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) {
      if (e.cut) return; // the oversized upload was cut off: nobody is listening for an answer
      return json(res, e.status, { ...(e.data ?? {}), error: e.message });
    }
    logServerError(e, { method: req.method, path, user });
    return json(res, 500, { error: 'Server error' });
  }
});

for (const t of db.prepare('SELECT * FROM game_tables').all()) syncCompendium(t); // sheets saved before automatic entries existed

server.listen(PORT, HOST, () => {
  console.log(`Foxyverse VTT listening on http://${HOST}:${server.address().port} (players: /, GM: /admin)`);
  if (!ADMIN_SECRET) console.warn('WARNING: ADMIN_SECRET is empty, so /admin is open to anyone who can reach this port (development mode). See README, "GM access".');
});
const stop = () => { yt.stopAll(); server.close(); db.close(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('unhandledRejection', (e) => logServerError(e, { method: 'async', path: '(unhandled rejection)' }));
