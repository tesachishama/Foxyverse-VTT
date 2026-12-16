// Applies a system definition (system/foxyverse.json, editable in-app) to actors and rolls.
import { cleanAmmo } from '../public/ammo.js';
import { evaluate, evaluateStatic, parseFormula, parseCommand, hasDice, norm, translate, annotate, FormulaError, defaultRng, REMOVED_VARS } from './engine.js';
import { canonizeSlotToken } from '../public/slots.js';
import { MOVE_SPEED, OLD_MOVE_SPEED, cleanMoveSpeed } from '../public/walls.js';
import { randomBytes } from 'node:crypto';

const WORD = /^[a-z_]+$/;
const KINDS = ['damage', 'heal', 'theal', 'mana', 'generic'];
// Variable names the app itself provides to every formula.
const BUILTIN = {
  lvl: ['lvl', 'niv'], bonspe: ['bonspe', 'spebon', 'vitbon', 'bonvit'],
  pdef: ['pdef', 'defp'], mdef: ['mdef', 'defm'],
  curhp: ['curhp', 'hpcur', 'pvact', 'actpv'],
  temhp: ['temhp', 'hptem', 'pvtem', 'tempv', 'temphp', 'hptemp', 'temppv', 'pvtemp'],
  curmp: ['curmp', 'mpcur', 'pmact', 'actpm'], curfav: ['curfav', 'favcur', 'favact', 'actfav'],
};
const REQUIRED_DERIVED = ['maxhp', 'maxmp', 'maxfav', 'act'];
/**
 * The actions formula (0.6.4): the minimum of 1 is on the whole total. The two earlier defaults (before 0.6.0, then 0.6.0 to 0.6.3) used
 * "bonact", the actions bonus of the sheet, which is gone: the GM adjusts actions with the manual mode ("+X").
 */
export const ACT_FORMULA = 'max(1, lvl\\5 + agi\\10)';
export const LEGACY_ACT_FORMULAS = ['max(1, lvl\\5 + agi\\10) + bonact', 'max(1, lvl\\5) + agi\\10 + bonact'];
/**
 * A system whose actions formula is still exactly one of the earlier defaults gets the current one (a new object), else null. An edited
 * formula is never touched (if it still reads bonact, it fails with a clear message: see REMOVED_VARS).
 */
export function withCurrentActions(sys) {
  if (!(sys?.derived ?? []).some((d) => d?.id === 'act' && LEGACY_ACT_FORMULAS.includes(d.formula))) return null;
  return { ...sys, derived: sys.derived.map((d) => (d?.id === 'act' && LEGACY_ACT_FORMULAS.includes(d.formula) ? { ...d, formula: ACT_FORMULA } : d)) };
}
/**
 * A sheet's old actions bonus (bonact, gone in 0.6.4) as a relative manual value on its actions: "+bonact" added to the adjustment already
 * there ("+1" and bonact 2 give "+3"; "+lvl" gives "+lvl+2"). The manual mode is turned on for it; when it was off, the values it kept were
 * not in use: they are cleared so that they do not come back into play. A typed value without a sign (it replaced the formula, so the bonus
 * did not count) is kept as it is. Returns the new data (bonact removed) or null when the sheet has no bonact field.
 */
export function withoutBonact(data) {
  if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'bonact')) return null;
  const { bonact, ...rest } = data, n = Math.trunc(Number(bonact)) || 0;
  if (!n) return rest;
  const was = rest.manual && typeof rest.manual === 'object' ? rest.manual : {};
  const manual = was.on === true ? { ...was } : { on: true, ...Object.fromEntries(Object.keys(MANUAL_FIELDS).map((k) => [k, null])) };
  const cur = was.on === true ? manual.act : null;
  const rel = relativeManual(cur);
  if (cur != null && cur !== '' && rel == null && Number.isFinite(Number(cur))) return { ...rest, manual }; // a plain typed value: the bonus never counted
  const sign = (v) => (v < 0 ? `${v}` : `+${v}`);
  if (rel == null) manual.act = sign(n);
  else if (/^[+-]\d+$/.test(rel)) manual.act = sign(Number(rel) + n);
  else manual.act = `${rel}${sign(n)}`;
  return { ...rest, manual };
}
/**
 * The token speed of a table (0.6.4: a table setting, no longer in the rules) from rules saved before: a speed that was changed is kept;
 * none, or the old default (6), gives the new default (2.5).
 */
export function legacyMoveSpeed(sys) {
  const v = sys?.moveSpeed;
  if (v == null || v === '' || !Number.isFinite(Number(v))) return MOVE_SPEED;
  const c = cleanMoveSpeed(v);
  return c === OLD_MOVE_SPEED ? MOVE_SPEED : c;
}
/** The bio part of a sheet and its labels, renamed per language in the system editor (ROADMAP 3 §2.8). */
export const BIO_FIELDS = ['race', 'class', 'element', 'level'];
export const BIO_LABELS = { race: { fr: 'Race', en: 'Race' }, class: { fr: 'Classe', en: 'Class' }, element: { fr: 'Élément', en: 'Element' }, level: { fr: 'Niveau', en: 'Level' } };
/**
 * The bio fields of the system (pass 5 §5.5): the GM adds, renames and deletes them. raw.bio is the list (order and ids); their names in
 * each language are in raw.labels.bio (ROADMAP 3 §2.8; a name given in the list is used when labels has none). "level" is always there
 * (formulas read it as lvl): it can be renamed, never deleted. Systems saved before have no list: race, class, element, level.
 * Returns { bio: [{ id, label: { fr, en } }], labels: { bio: { id: { fr, en } } } }.
 */
function cleanBio(raw) {
  const list = Array.isArray(raw.bio) ? raw.bio : BIO_FIELDS.map((id) => ({ id }));
  if (list.length > 20) throw new Error('bio: at most 20 fields');
  const seen = new Set(), bio = [];
  for (const f of list) {
    const id = norm(typeof f === 'string' ? f : f?.id ?? '').trim();
    if (!WORD.test(id) || id.length > 30) throw new Error(`bio field "${id}": names use letters and underscores only (30 at most)`);
    if (seen.has(id)) throw new Error(`bio field "${id}" is there twice`);
    seen.add(id);
    const label = Object.fromEntries(['fr', 'en'].map((l) => [l, str(raw.labels?.bio?.[id]?.[l], 40).trim() || str(f?.label?.[l], 40).trim() || BIO_LABELS[id]?.[l] || id]));
    bio.push({ id, label });
  }
  if (!seen.has('level')) throw new Error('bio: the "level" field cannot be deleted (formulas use it as lvl); rename it instead');
  return { bio, labels: { bio: Object.fromEntries(bio.map((f) => [f.id, f.label])) } };
}
/**
 * The GM's manual mode (ROADMAP 3 §2.3): per sheet, typed values win over the formulas. null = the formula.
 * Speed is already free (bonspe) and stats are typed anyway.
 */
export const MANUAL_FIELDS = { maxhp: [0, 999999], maxmp: [0, 999999], maxfav: [0, 999], act: [0, 99], pdef: [0, 9999], mdef: [0, 9999] };
function cleanManual(m) {
  const out = { on: m?.on === true };
  for (const [k, [lo, hi]] of Object.entries(MANUAL_FIELDS)) {
    const v = m?.[k];
    out[k] = relativeManual(v) ?? (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : int(v, lo, hi));
  }
  return out;
}
/**
 * Relative manual values (pass 5 §5.7): "+2", "-3" or a formula starting with + or − ("+lvl", "-agi\10") is added to the value the formula
 * gives; a value without a sign replaces it (as before). "-X" is always relative. Returns the cleaned text, or null when it is not one.
 */
export function relativeManual(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/^[−–]/, '-').slice(0, 100);
  if (!/^[+-]/.test(s) || s.length < 2) return null;
  try { const p = parseFormula('0' + s); if (hasDice(p.main) || p.cmp || p.clamps.length) return null; } catch { return null; }
  return s;
}
/** A manual field as it acts on the computed value: undefined (the formula), a typed value, or the computed value plus a relative one. */
function withManual(data, key, computed, vars) {
  if (!data?.manual?.on || data.manual[key] == null) return computed;
  const v = data.manual[key], [lo, hi] = MANUAL_FIELDS[key] ?? [-1e6, 1e6];
  if (typeof v === 'string') { let add = 0; try { add = evaluateStatic('0' + v, vars); } catch { /* a bad one adds nothing */ } return Math.min(hi, Math.max(lo, computed + add)); }
  return Number(v);
}
const newId = () => randomBytes(4).toString('hex');
export const LEVEL_POINTS = 'lvl - 1';
/** The id of the stat a name or alias means, else null. */
export const statIdOf = (sys, name) => { const n = norm(String(name ?? '')); return n ? sys.stats.find((x) => x.id === n || x.aliases.includes(n))?.id ?? null : null; };
/** The stat a spell is cast with (0.6.3): its own, else (older spells) the system's armed / unarmed stat, else the default one. */
export const spellStatOf = (sys, sp) => statIdOf(sys, sp?.stat) ?? statIdOf(sys, sp?.armed ? sys.spells?.armedStat : sp?.armed === false ? sys.spells?.unarmedStat : sys.spells?.defaultStat)
  ?? statIdOf(sys, sys.spells?.defaultStat) ?? sys.stats[0]?.id ?? '';
const int = (v, lo = -1e6, hi = 1e6) => Math.min(hi, Math.max(lo, Math.trunc(Number(v)) || 0));
const str = (v, n = 200) => String(v ?? '').slice(0, n);
/** A number in half points (pass 5 §5.6: two trainings make a point), within bounds. */
const half = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round((Number(String(v ?? '').replace(',', '.')) || 0) * 2) / 2));
/** One item per slot: when several claim the same slot the first keeps it ("other" can hold any number). */
function dedupeSlots(items) {
  const taken = new Set();
  for (const it of items) it.usedSlots = it.usedSlots.filter((sl) => sl === 'other' || (!taken.has(sl) && taken.add(sl)));
  return items;
}
/** The picture of a character on the map, in the chat and the NPC list: its token, else its portrait. */
export const tokenImage = (data) => data?.token || data?.portrait || null;
/** The whole picture (the sheet, the compendium, the pop-ups: pass 5 §6.3): its portrait, else its token. */
export const fullImage = (data) => data?.portrait || data?.token || null;
export const isEquipped = (it) => (it.usedSlots?.length ?? 0) > 0;
const setAll = (vars, names, v) => names.forEach((n) => { vars[n] = v; });

// ---------------------------------------------------------------- system
/**
 * Check and clean a system. opts.lenient (rules already stored, loaded again): a formula still reading a removed name (bonact) does not
 * stop the loading; it fails on the sheets with a clear message. Saving and importing are strict, except that the earlier default actions
 * formulas become the current one (withCurrentActions). moveSpeed is no longer part of the rules (0.6.4: a table setting): it is dropped.
 */
export function validateSystem(raw, opts = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('System must be a JSON object');
  raw = withCurrentActions(raw) ?? raw;
  if (JSON.stringify(raw).length > 300_000) throw new Error('System definition is too large');
  const used = new Map(); // variable name -> owner
  const claim = (name, owner) => {
    if (!WORD.test(name) || name === 'd') throw new Error(`"${name}" (${owner}): names use letters and underscores only, and cannot be "d"`);
    if (used.has(name)) throw new Error(`"${name}" is used by both ${used.get(name)} and ${owner}`);
    used.set(name, owner);
  };
  Object.values(BUILTIN).flat().forEach((n) => claim(n, 'built-in'));

  if (!Array.isArray(raw.stats) || !raw.stats.length || raw.stats.length > 30) throw new Error('stats: provide 1 to 30 stats');
  const stats = raw.stats.map((s) => {
    const id = norm(s.id ?? '');
    const aliases = (s.aliases ?? []).map(norm);
    [id, ...aliases].forEach((n) => claim(n, `stat ${id}`));
    return { id, label: str(s.label || id, 40), aliases };
  });

  const derived = (raw.derived ?? []).map((d) => {
    const id = norm(d.id ?? ''), aliases = (d.aliases ?? []).map(norm);
    [id, ...aliases].forEach((n) => claim(n, `derived ${id}`));
    return { id, label: str(d.label || id, 40), aliases, formula: str(d.formula, 500) };
  });
  for (const r of REQUIRED_DERIVED) if (!derived.some((d) => d.id === r)) throw new Error(`derived: "${r}" is required (the app uses it for resources and actions)`);
  const probe = {};
  stats.forEach((s) => setAll(probe, [s.id, ...s.aliases], 10));
  Object.values(BUILTIN).forEach((names) => setAll(probe, names, 1));
  if (opts.lenient) Object.keys(REMOVED_VARS).forEach((n) => { if (!Object.hasOwn(probe, n)) probe[n] = 0; });
  for (const d of derived) {
    try { setAll(probe, [d.id, ...d.aliases], evaluateStatic(d.formula, probe)); }
    catch (e) { throw new Error(`derived ${d.id}: ${e.message}`); }
  }

  const quickRolls = (raw.quickRolls ?? []).map((q) => {
    const id = norm(q.id ?? ''); if (!WORD.test(id)) throw new Error(`quickRoll id "${id}" is invalid`);
    try { parseFormula(q.formula); } catch (e) { throw new Error(`quickRoll ${id}: ${e.message}`); }
    return { id, label: str(q.label || id, 40), formula: str(q.formula, 500) };
  });

  const rollTypes = (raw.rollTypes ?? []).map((t) => {
    if (!KINDS.includes(t.kind)) throw new Error(`rollType ${t.id}: kind must be one of ${KINDS.join(', ')}`);
    if (t.kind === 'damage' && !['physical', 'magical', 'true'].includes(t.dtype)) throw new Error(`rollType ${t.id}: dtype must be physical, magical or true`);
    return { id: norm(t.id), kind: t.kind, dtype: t.dtype, label: str(t.label || t.id, 40), aliases: (t.aliases ?? []).map(norm) };
  });

  const tiers = {};
  for (const [k, v] of Object.entries(raw.knowledgeTiers ?? {})) tiers[int(k, 0, 20)] = int(v, -100, 100); // tier 0 counts as 0 when absent

  const character = {
    baseStat: int(raw.character?.baseStat ?? 5, 0, 100), startPoints: int(raw.character?.startPoints ?? 30, 0, 1000),
    startMaxStat: int(raw.character?.startMaxStat ?? 15, 1, 100), note: str(raw.character?.note, 400),
    // 0.6.3: the points gained at each level (lvl = the level reached), added to startPoints from level 2 on; "lvl - 1" is the old fixed rule
    levelPoints: str(raw.character?.levelPoints ?? LEVEL_POINTS, 200).trim() || LEVEL_POINTS,
  };
  try { evaluateStatic(character.levelPoints, Object.fromEntries(BUILTIN.lvl.map((n) => [n, 2]))); } catch (e) { throw new Error(`character.levelPoints: ${e.message}`); }
  if (hasDice(parseFormula(character.levelPoints).main)) throw new Error('character.levelPoints: no dice in this formula');
  const statNames = new Set(stats.flatMap((x) => [x.id, ...x.aliases]));
  const spellStat = (v, fallback) => { const n = norm(v ?? fallback); if (!statNames.has(n)) throw new Error(`spells: "${n}" is not a stat id or alias`); return n; };
  // 0.6.3: each spell names the stat it is cast with; defaultStat is a new spell's. armedStat / unarmedStat only place older spells ("armed" box)
  const spells = { defaultStat: spellStat(raw.spells?.defaultStat, raw.spells?.unarmedStat ?? 'int'), armedStat: spellStat(raw.spells?.armedStat, 'foc'), unarmedStat: spellStat(raw.spells?.unarmedStat, 'int') };
  const rules = (raw.rules ?? []).slice(0, 100).map((r) => ({ title: str(r.title, 100), body: str(r.body, 20000) }));
  const { bio, labels } = cleanBio(raw);
  return { id: norm(raw.id || 'custom'), name: str(raw.name || 'Custom system', 60), version: int(raw.version ?? 1, 0, 1e6), stats, character, spells, derived, quickRolls, rollTypes, knowledgeTiers: tiers, rules, bio, labels };
}

/**
 * Where the system's formulas use a name (pass 5 §5.5: a bio field used in a formula cannot be deleted): ["derived maxhp", "quick roll speed"].
 * "level" counts as used by every formula reading lvl (and its aliases).
 */
export function formulaUses(sys, name) {
  const want = name === 'level' ? new Set(BUILTIN.lvl) : new Set([norm(name)]), where = [];
  const uses = (f) => { try { const p = parseFormula(f); return namesIn([p.main, p.cmp?.rhs, ...p.clamps.map((c) => c.e)]).some((n) => want.has(n)); } catch { return false; } };
  for (const d of sys.derived ?? []) if (uses(d.formula)) where.push(`derived ${d.id}`);
  for (const q of sys.quickRolls ?? []) if (uses(q.formula)) where.push(`quick roll ${q.id}`);
  return where;
}
/** The variable names of parsed formula nodes. */
function namesIn(nodes, out = []) {
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    if (Array.isArray(n)) { namesIn(n, out); continue; }
    if (n.k === 'var') out.push(n.name);
    namesIn(Object.values(n), out);
  }
  return out;
}

// ---------------------------------------------------------------- actors
export function defaultActorData(sys) {
  const stats = {};
  sys.stats.forEach((s) => { stats[s.id] = { base: sys.character.baseStat, passive: 0 }; });
  const data = { bio: Object.fromEntries((sys.bio ?? BIO_FIELDS.map((id) => ({ id }))).map((f) => [f.id, f.id === 'level' ? 1 : ''])), stats, hp: { cur: 0, temp: 0 }, mp: { cur: 0 }, fav: { cur: 0 },
    bonspe: 0, darkvision: false, hideName: false, hideImage: false, talents: [], spells: [], items: [], currency: { pc: 0, pa: 0, po: 0 }, notes: '' };
  return fillResources(sys, data);
}

// Current HP / mana / favors follow their maximum: see resourceMaxes() and followMax().
const RESOURCES = { hp: 'maxhp', mp: 'maxmp', fav: 'maxfav' };
/** { hp, mp, fav } maxima of a character under a system. */
export function resourceMaxes(sys, data) {
  const d = actorContext(sys, data).derived;
  return Object.fromEntries(Object.entries(RESOURCES).map(([k, m]) => [k, Number(d[m]) || 0]));
}
/** A new character starts with full HP, mana and favors (mutates and returns data). */
export function fillResources(sys, data) {
  const max = resourceMaxes(sys, data);
  for (const k of Object.keys(RESOURCES)) { data[k] ??= {}; data[k].cur = max[k]; }
  return data;
}
/**
 * When a maximum goes up (level, stat, gear, system formula...), the current value goes up by the same amount
 * (10/10 -> 20/20); when it goes down, the current value is capped at the new maximum. Mutates and returns data.
 * Only touches data.hp.cur / data.mp.cur / data.fav.cur, so it is safe on raw stored data.
 */
export function followMax(before, after, data) {
  for (const k of Object.keys(RESOURCES)) {
    const delta = (after[k] ?? 0) - (before[k] ?? 0);
    if (!delta) continue;
    data[k] ??= {};
    const cur = Number(data[k].cur) || 0;
    data[k].cur = delta > 0 ? cur + delta : Math.min(cur, after[k]);
  }
  return data;
}

export function sanitizeActorData(raw, sys) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const stats = {};
  sys.stats.forEach((s) => { stats[s.id] = { base: int(r.stats?.[s.id]?.base ?? sys.character.baseStat, 0, 999), passive: half(r.stats?.[s.id]?.passive, -999, 999) }; }); // passives in half points (pass 5 §5.6)
  const list = (a, fn) => (Array.isArray(a) ? a.slice(0, 200).map(fn) : []);
  const statIds = new Set(sys.stats.map((s) => s.id));
  return {
    bio: cleanActorBio(r.bio, sys),
    portrait: /^\/uploads\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(r.portrait ?? '') ? r.portrait : '',
    token: /^\/uploads\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(r.token ?? '') ? r.token : '', // round framed picture for the map and chat (default: cropped from the portrait)
    stats,
    hp: { cur: int(r.hp?.cur, -9999, 999999), temp: int(r.hp?.temp, 0, 999999) },
    mp: { cur: int(r.mp?.cur, 0, 999999) },
    fav: { cur: int(r.fav?.cur, 0, 999) },
    bonspe: int(r.bonspe, -999, 999), // bonact (the actions bonus) is gone since 0.6.4: see withoutBonact
    tokenSize: Math.min(10, Math.max(0.25, Number(r.tokenSize) || 1)), // the size of its tokens when placed, in cells (pass 5 §3.7)
    darkvision: r.darkvision === true, // sees its whole vision zone without light (in black and white where it is dark)
    hideName: r.hideName === true, hideImage: r.hideImage === true, // the GM hides this NPC's name / picture from players (ROADMAP 4 §4.5-4.6; only the GM changes them)
    statsLocked: r.statsLocked !== false, // the padlock of the stats section (pass 5 §6.8): locked unless unlocked, so a stray click changes nothing
    manual: cleanManual(r.manual), // the GM's manual mode: typed maxima, actions and defenses (only the GM changes it, see server/index.js)
    // a ticked talent is a passive modifier on every stat check (see talentModifier)
    talents: list(r.talents, (t) => ({ id: str(t?.id, 16) || newId(), name: str(t?.name, 80), tier: int(t?.tier ?? 0, 0, 20), enabled: t?.enabled === true, description: str(t?.description, 4000) })),
    spells: list(r.spells, (s) => ({ id: str(s?.id, 16) || newId(), name: str(s?.name, 80), effect: str(s?.effect, 2000), cost: int(s?.cost, 0, 99999),
      costType: s?.costType === 'hp' ? 'hp' : 'mp', stat: spellStatOf(sys, s), continuous: !!s?.continuous, locked: !!s?.locked,
      buttons: str(s?.buttons, 500) })), // 0.6.5: the spell's roll buttons, shown under its name (like a weapon's Damage) // locked: description saved, read-only until unlocked
    items: dedupeSlots(list(r.items, (i) => {
      const bonuses = {};
      for (const k of Object.keys(i?.bonuses ?? {})) if (statIds.has(k)) bonuses[k] = int(i.bonuses[k], -999, 999);
      const type = ['weapon', 'armor', 'consumable', 'bag', 'other'].includes(i?.type) ? i.type : 'other';
      let used = Array.isArray(i?.usedSlots) ? [...new Set(i.usedSlots.map((x) => canonizeSlotToken(x)).filter(Boolean))] : [];
      if (!used.length && i?.equipped) used = ['other']; // sheets from before slots existed
      return { id: str(i?.id, 16) || newId(), name: str(i?.name, 80), type, qty: int(i?.qty ?? 1, 0, 99999), bonuses, pdef: int(i?.pdef, 0, 9999), mdef: int(i?.mdef, 0, 9999),
        notes: str(i?.notes, 2000), damage: str(i?.damage, 300), // a weapon's roll buttons, e.g. "[pdmg 2d30 | physique]" (shown for weapons only)
        ammo: cleanAmmo(i?.ammo), // 0.6.5: magazine and reserve (public/ammo.js), used when ticked
        equipExpr: i?.equipExpr !== undefined ? str(i.equipExpr, 300) : type === 'weapon' ? '[weapons]' : '', usedSlots: used,
        locked: i?.locked !== false }; // ROADMAP 3 §2.4: an item's fields are locked (read-only) until "edit", so a stray click changes nothing
    })),
    currency: { pc: int(r.currency?.pc, 0, 1e12), pa: int(r.currency?.pa, 0, 1e12), po: int(r.currency?.po, 0, 1e12) },
    notes: str(r.notes, 20000),
  };
}

/**
 * A sheet's bio (pass 5 §5.5): the system's fields, plus the values of fields the GM deleted since (kept in the data, not shown, so that
 * nothing is lost if the field comes back). level is a whole number; the others are text.
 */
function cleanActorBio(raw, sys) {
  const r = raw && typeof raw === 'object' ? raw : {}, out = {};
  for (const f of sys.bio ?? BIO_FIELDS.map((id) => ({ id }))) out[f.id] = f.id === 'level' ? int(r.level ?? 1, 1, 999) : str(r[f.id], 60);
  out.level ??= int(r.level ?? 1, 1, 999);
  for (const [k, v] of Object.entries(r).slice(0, 40)) if (!(k in out) && WORD.test(k) && (typeof v === 'string' || typeof v === 'number')) out[k] = str(v, 60);
  return out;
}

/** Stat totals, defenses, derived values and the variable table formulas run against. */
export function actorContext(sys, data) {
  const vars = {}, stats = {}, equipped = (data.items ?? []).filter(isEquipped);
  for (const s of sys.stats) {
    const base = Number(data.stats?.[s.id]?.base) || 0, passive = Number(data.stats?.[s.id]?.passive) || 0;
    const item = equipped.reduce((a, i) => a + (Number(i.bonuses?.[s.id]) || 0), 0);
    stats[s.id] = { base, passive, item, total: Math.floor(base + passive + item) }; // a half point counts once there are two
    setAll(vars, [s.id, ...s.aliases], stats[s.id].total);
  }
  setAll(vars, BUILTIN.lvl, Number(data.bio?.level) || 1);
  setAll(vars, BUILTIN.bonspe, Number(data.bonspe) || 0);
  const pdef = withManual(data, 'pdef', equipped.reduce((a, i) => a + (Number(i.pdef) || 0), 0), vars);
  const mdef = withManual(data, 'mdef', equipped.reduce((a, i) => a + (Number(i.mdef) || 0), 0), vars);
  setAll(vars, BUILTIN.pdef, pdef); setAll(vars, BUILTIN.mdef, mdef);
  const derived = {}, errors = {};
  for (const d of sys.derived) {
    let v = 0;
    const typed = data?.manual?.on && data.manual[d.id] != null && typeof data.manual[d.id] !== 'string'; // a plain typed value: no formula at all
    if (!typed) { try { v = evaluateStatic(d.formula, vars); } catch (e) { errors[d.id] = e.message; } }
    v = withManual(data, d.id, v, vars);
    if (d.id === 'act') v = Math.max(1, v); // 0.6.4: never fewer than 1 action, whatever the formula or the manual mode give
    derived[d.id] = v; setAll(vars, [d.id, ...d.aliases], v);
  }
  setAll(vars, BUILTIN.curhp, Number(data.hp?.cur) || 0);
  setAll(vars, BUILTIN.temhp, Number(data.hp?.temp) || 0);
  setAll(vars, BUILTIN.curmp, Number(data.mp?.cur) || 0);
  setAll(vars, BUILTIN.curfav, Number(data.fav?.cur) || 0);
  return { vars, stats, derived, errors, pdef, mdef };
}

/** The points gained from level 2 up to level lvl (system.character.levelPoints, counted once per level; a bad formula gives 0). */
export function levelPointsUpTo(sys, lvl) {
  const f = sys.character?.levelPoints || LEVEL_POINTS;
  let total = 0;
  for (let l = 2; l <= Math.min(999, Number(lvl) || 1); l++) { try { total += evaluateStatic(f, Object.fromEntries(BUILTIN.lvl.map((n) => [n, l]))); } catch { /* 0 */ } }
  return total;
}
/** Points a character should have spent, vs. have spent (see system.character). */
export function pointBudget(sys, data) {
  const lvl = Number(data.bio?.level) || 1;
  const budget = sys.character.startPoints + levelPointsUpTo(sys, lvl);
  const step = (v) => Math.max(1, Math.floor((v - 1) / 10)); // 1 up to 20, 2 for 21-30, 3 for 31-40...
  let spent = 0;
  for (const s of sys.stats) for (let v = sys.character.baseStat + 1; v <= (Number(data.stats?.[s.id]?.base) || 0); v++) spent += step(v);
  return { budget, spent };
}

// ---------------------------------------------------------------- rolls
/** Sum of the ticked talents' tier modifiers (system.knowledgeTiers, roll terms: -3 makes a roll-under check easier). */
export function talentModifier(sys, data) {
  const used = (data?.talents ?? []).filter((t) => t.enabled && Number(sys.knowledgeTiers?.[t.tier] ?? 0) !== 0);
  return { total: used.reduce((a, t) => a + Number(sys.knowledgeTiers[t.tier]), 0), names: used.map((t) => t.name || '?') };
}
const firstDie = (dice) => { const g = dice.find((d) => d.results.length); return g ? { roll: g.results[0], faces: g.faces } : null; };
/** Success grade: base pass/fail, then the first die rolling its minimum (+1) or maximum (-1) shifts it (reversed for ">" comparisons). */
function gradeOutcome(base, first, op) {
  let level = base ? 1 : 0;
  if (first) {
    const min = first.roll === 1, max = first.roll === first.faces;
    if (op === '>') { if (min) level--; if (max) level++; } else { if (min) level++; if (max) level--; }
  }
  return level >= 2 ? 'critSuccess' : level === 1 ? 'success' : level === 0 ? 'failure' : 'critFailure';
}
export function resolveType(sys, typeName) {
  const t = norm(typeName);
  for (const s of sys.stats) if (s.id === t || s.aliases.includes(t)) return { kind: 'stat', stat: s, label: s.label, id: s.id };
  for (const r of sys.rollTypes) if (r.id === t || r.aliases.includes(t)) return { ...r };
  const q = sys.quickRolls.find((x) => x.id === t);
  if (q) return { kind: 'generic', id: q.id, label: q.label, preset: q.formula };
  return null;
}

/**
 * Run a parsed command. Returns a chat body or throws Error with a user-facing message.
 * actorData may be null for rolls that do not need a character.
 */
export function executeRoll(sys, cmd, actorData, rng = defaultRng) {
  const type = resolveType(sys, cmd.type);
  if (!type) throw new Error(`Unknown roll type "${cmd.type}"`);
  const ctx = actorData ? actorContext(sys, actorData) : { vars: {}, stats: {} };
  let formula = cmd.formula || type.preset || '', talents = null;
  // a quick roll with a modifier (the sheet's +3 / -2, or "/speed +2"): added to its formula, which used to be replaced by the modifier alone.
  // A formula with dice still replaces it ("/speed 2d6").
  if (type.preset && cmd.formula && !hasDice(parseFormula(cmd.formula).main)) formula = /^[+-]/.test(cmd.formula.trim()) ? `${type.preset}${cmd.formula.trim()}` : `${type.preset}+${cmd.formula.trim()}`;
  if (type.kind === 'stat') {
    if (!actorData) throw new Error('Pick a character first to roll a stat');
    if (!formula) formula = '1d20';
    else if (!hasDice(parseFormula(formula).main)) formula = /^[+-]/.test(formula) ? `1d20${formula}` : `1d20+${formula}`;
    talents = talentModifier(sys, actorData);
    if (talents.total) formula = `${formula}${talents.total > 0 ? '+' : ''}${talents.total}`;
  }
  if (!formula) throw new Error('Formula is empty');
  parseFormula(formula); // surface syntax errors before rolling

  const results = [];
  for (let i = 0; i < cmd.count; i++) {
    const r = evaluate(formula, ctx.vars, rng);
    const out = { total: r.total, dice: r.dice };
    const first = firstDie(r.dice);
    if (type.kind === 'stat') {
      const target = ctx.stats[type.id].total;
      out.target = target; out.margin = target - r.total; out.nat = first?.roll;
      out.outcome = gradeOutcome(r.total <= target, first, '<');
    } else if (r.success !== undefined) {
      out.target = r.target; out.nat = first?.roll; out.outcome = gradeOutcome(r.success, first, r.cmpOp);
    }
    results.push(out);
  }
  return {
    kind: type.kind, type: type.id, label: cmd.label || '', title: type.label, dtype: type.dtype, formula, translated: translate(formula, ctx.vars), annotated: annotate(formula, ctx.vars), // "1d20 + str (14)" (pass 5 §4.6)
    count: cmd.count, results, sum: results.reduce((a, r) => a + r.total, 0), talents: talents?.total ? talents : undefined,
    cmd: { type: cmd.type, formula: cmd.formula, count: cmd.count, label: cmd.label },
  };
}

/** A multiplier typed next to "Apply" (pass 5 §5.2): 0 (immune), 0.5 (resistant), 1, 2 (weak spot)...; anything else is 1. */
export const cleanMult = (v) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) ? 1 : Math.min(100, Math.max(0, Math.round(n * 1000) / 1000)); };
/**
 * Apply the effect of a roll body (damage/heal/...) to actor data. Returns { data, report }.
 * opts (pass 5 §5.2): mult multiplies each roll first (rounded up), then the defense comes off (never below 0); ignoreDefense: no DP / DM.
 */
export function applyRoll(sys, data, body, { mult = 1, ignoreDefense = false } = {}) {
  const next = structuredClone(data);
  const c = actorContext(sys, next);
  const maxhp = c.derived.maxhp, maxmp = c.derived.maxmp;
  const k = cleanMult(mult);
  const amounts = body.results.map((r) => Math.ceil(Math.max(0, r.total) * k - 1e-9));
  const report = { kind: body.kind, ...(k !== 1 ? { mult: k } : {}) };
  const sum = k === 1 ? body.sum : amounts.reduce((n, a) => n + a, 0); // heals: each roll multiplied (rounded up), then added

  if (body.kind === 'damage') {
    // "pdmg 3 2d20" is three rolls: the armor (DP or DM) comes off each roll on its own (never below 0), then they add up.
    const armor = ignoreDefense ? 0 : body.dtype === 'physical' ? c.pdef : body.dtype === 'magical' ? c.mdef : 0;
    if (ignoreDefense && body.dtype !== 'true') report.noDefense = true;
    const rolls = amounts.map((a, i) => ({ ...(k !== 1 ? { base: Math.max(0, body.results[i].total) } : {}), raw: a, armor: Math.min(a, armor), dealt: Math.max(0, a - armor) }));
    const dealt = rolls.reduce((n, r) => n + r.dealt, 0);
    report.rolls = rolls;
    const tempLost = Math.min(next.hp.temp, dealt); next.hp.temp -= tempLost;
    const rest = dealt - tempLost, hpLost = Math.min(Math.max(0, next.hp.cur), rest);
    next.hp.cur = Math.max(0, next.hp.cur - rest);
    Object.assign(report, { dealt, tempLost, hpLost, hp: next.hp.cur, ko: next.hp.cur <= 0 });
  } else if (body.kind === 'heal') {
    const before = next.hp.cur; next.hp.cur = Math.min(maxhp, next.hp.cur + sum);
    Object.assign(report, { healed: next.hp.cur - before, hp: next.hp.cur });
  } else if (body.kind === 'theal') {
    next.hp.temp += sum; report.temp = next.hp.temp;
  } else if (body.kind === 'mana') {
    const before = next.mp.cur; next.mp.cur = Math.min(maxmp, next.mp.cur + sum);
    Object.assign(report, { restored: next.mp.cur - before, mp: next.mp.cur });
  } else throw new Error('This roll has nothing to apply');
  // Exact changes made, so this one application can be undone later without touching anything else (see undoApply).
  report.delta = { hp: next.hp.cur - data.hp.cur, temp: next.hp.temp - data.hp.temp, mp: next.mp.cur - data.mp.cur };
  return { data: next, report };
}

/** Reverse one application (its report.delta). Later changes to the character are kept. */
export function undoApply(sys, data, delta) {
  const next = structuredClone(data);
  const { derived } = actorContext(sys, next);
  next.hp.cur -= Number(delta?.hp) || 0;
  next.hp.temp = Math.max(0, next.hp.temp - (Number(delta?.temp) || 0));
  next.mp.cur = Math.max(0, next.mp.cur - (Number(delta?.mp) || 0));
  if (delta?.hp < 0) next.hp.cur = Math.min(next.hp.cur, derived.maxhp); // giving back lost HP never goes above the max
  if (delta?.mp < 0) next.mp.cur = Math.min(next.mp.cur, derived.maxmp);
  return next;
}

/** Spend a spell's cost. At 0 mana the remainder comes out of HP (heals cast this way cannot refund it). */
export function castSpell(sys, data, spellId) {
  const sp = data.spells.find((s) => s.id === spellId);
  if (!sp) throw new Error('Unknown spell');
  const next = structuredClone(data);
  let mpSpent = 0, hpSpent = 0;
  if (sp.costType === 'hp') { hpSpent = sp.cost; next.hp.cur = Math.max(0, next.hp.cur - hpSpent); }
  else { mpSpent = Math.min(next.mp.cur, sp.cost); next.mp.cur -= mpSpent; hpSpent = sp.cost - mpSpent; next.hp.cur = Math.max(0, next.hp.cur - hpSpent); }
  return { data: next, spell: sp, mpSpent, hpSpent };
}

export { FormulaError, parseCommand };

/**
 * A rest (pass 5 §6.14, the sheet's bed): HP and mana back to their maximum (one already above it is left as it is). Returns the new
 * data and { hp, mp } gained, with the values before and after, so that the rest can be undone exactly.
 */
export function restActor(sys, data) {
  const next = structuredClone(data), max = resourceMaxes(sys, data);
  const before = { hp: Number(data.hp?.cur) || 0, mp: Number(data.mp?.cur) || 0 };
  next.hp.cur = Math.max(before.hp, max.hp); next.mp.cur = Math.max(before.mp, max.mp);
  const after = { hp: next.hp.cur, mp: next.mp.cur };
  return { data: next, rest: { hp: after.hp - before.hp, mp: after.mp - before.mp, before, after } };
}
/** Undo a rest: HP and mana go back exactly to what they were before it, whatever happened since. */
export function undoRest(data, rest) {
  const next = structuredClone(data);
  next.hp.cur = Number(rest?.before?.hp) || 0; next.mp.cur = Math.max(0, Number(rest?.before?.mp) || 0);
  return next;
}
