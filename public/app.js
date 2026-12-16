import { h, $, $$, api, request, setApiBase, eventsUrl, CLIENT_ID, upload, toast, debounce, t, setLang, getLang, inline, markdown, setKnownRollTypes, ask, choose } from './lib.js';
import { createEditor, dropEditor, editorState, withRollTool } from './editor.js';
import { mergeText } from './textedit.js';
import { createMap } from './map.js';
import { createAudio } from './audio.js';
import { inventoryView, icon } from './inventory.js';
import { sortable, dragHandle } from './dragsort.js';
import { openTokenCropper } from './tokencrop.js';
import { stampText, rollHeading, onlyMentions, signed, tierLabel, damageText, matchesSearch, MOD_BONUS, MOD_MALUS, pickStep, rollModifier, sheetMatches, sortEntries, COMP_SORTS, moveNear, rerollHistory } from './format.js';
import { isTokenDead, pickViewers, markSeen, orBits, bitsToBase64, bitsFromBase64 } from './vision.js';
import { radiusStep, moveBlocked, pathLength, pathSamples, pointAlong, animDuration, animRate, MOVE_SPEED, wallsFlag, setWallsFlag, W as WALL } from './walls.js';
import { ghostsOf, ghostLights, newGroup, tpGroups, ghostForStep } from './tp.js';
import { dingStart, tabColumns, clampRect, readJSON, writeJSON, createBubbles, keyStep, typingTarget, mapShortcut, toggleFold, sizeToSave, sideWidth, sheetFloatId, floatTarget, isGroupOpen, toggleGroup, pickLayout, applyLayout, sectionFloatId } from './layout.js';
import { TOOLS, TOOL_BUTTONS, REVEAL_MODES, WALL_SHAPES, WALL_FLAGS, iconUrl } from './tools.js';
import { defaultFilter, SELECT_KINDS, deleteItems, liveItems, placeAt, pastePositions } from './select.js';
import { splitSheets, isPC } from './sheets.js';
import { modelNameFor } from './creatures.js';
import { headerImageSize, mapTooBig, MAP_ADVISED_SIDE } from './imagesize.js';
import { searchSounds, sortSounds, groupSounds } from './sounds.js';
import { throttle, liveRulers, RULER_TTL } from './ruler.js';

const S = {
  me: null, users: [], system: null, scene: null, scenes: [], tokens: [], actors: [], chat: [], table: null, allTables: [], mapMode: false,
  tab: 'sheets', sheetId: null, selected: new Set(), rollMod: '', rollStep: 0, draft: null,
  sounds: [], playing: [], journals: [], compendium: [], npcs: [], compView: 'table', compGlobal: null, compFilter: { tables: null, campaigns: null }, campaigns: [], savedSystems: [], timeOffset: 0, viewId: null, tool: { name: 'select', radius: 6, snap: 'grid', filter: defaultFilter(), shape: 'line', wall: { move: true, sight: true, door: false } }, items: [], playerView: false, viewAs: 'players', undo: [],
  picked: null, // the GM's picked map item: { kind: 'wall', index } or { kind: 'light', id }
  journalId: null, journalEdit: false, modal: null, audioBlocked: false, openItems: new Set(),
  actorId: Number(localStorage.getItem('speakAs')) || null,
};
const app = document.getElementById('app');
const isGM = () => S.me?.role === 'gm';
const actorById = (id) => S.actors.find((a) => a.id === id);
const userById = (id) => S.users.find((u) => u.id === id);
// Native append/replaceChildren print false/null/undefined as text, so every dynamic child list goes through these.
const clean = (kids) => kids.flat(9).filter((k) => k != null && k !== false);
const fill = (el, ...kids) => { el.replaceChildren(...clean(kids)); return el; };
const add = (el, ...kids) => { el.append(...clean(kids)); return el; };
const upsert = (list, item) => { const i = list.findIndex((x) => x.id === item.id); if (i >= 0) list[i] = item; else list.push(item); };
const remove = (list, id) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) list.splice(i, 1); };
// an error without a message (an image the browser could not open gives a bare Event) still says something
const errText = (e) => (typeof e?.message === 'string' && e.message.trim() ? e.message : t('unknownError'));
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(errText(e)); } };
let map, dockEl, dockPane, bubblesEl, panelEl, chatEl, chatPane, chatList, chatInput, chatWho, inspectorEl, hudEl, topEl, footEl, fogNote, audio, editQueue = Promise.resolve();

// ------------------------------------------------------------------ boot & pages
// URLs: "/" tables, "/<table>" pick a player then play, "/admin" GM home, "/admin/<table>" GM at a table, "/admin?map=<id>" map library editor.
const ROUTE = (() => {
  const p = location.pathname.replace(/\/+$/, '') || '/';
  const g = /^\/admin(?:\/([a-z0-9-]+))?$/.exec(p);
  if (g) return { gm: true, slug: g[1] ?? null, map: g[1] ? null : Number(new URLSearchParams(location.search).get('map')) || null };
  const m = /^\/([a-z0-9-]+)$/.exec(p);
  return { gm: false, slug: m?.[1] ?? null, map: null };
})();
const slugify = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const langBtn = () => h('button', { class: 'quiet', title: 'FR / EN', onclick: () => { setLang(getLang() === 'fr' ? 'en' : 'fr'); location.reload(); } }, getLang().toUpperCase());
const copyText = guard(async (text) => { await navigator.clipboard.writeText(text); toast(t('copied'), false); });
const page = (...kids) => fill(app, h('main', { class: 'home' }, h('div', { class: 'line' }, h('h1', { class: 'grow' }, 'Foxyverse VTT'), langBtn()), ...kids));

async function boot() {
  if (ROUTE.gm && ROUTE.map) return mapEditor(ROUTE.map);
  if (ROUTE.gm && !ROUTE.slug) return adminHome();
  if (!ROUTE.slug) return playerHome();
  setApiBase(ROUTE.gm ? `/admin/api/t/${ROUTE.slug}` : `/api/t/${ROUTE.slug}`);
  try { await loadState(); } catch (e) {
    if (!ROUTE.gm && e.status === 401) return lobbyPage(ROUTE.slug);
    if (e.status === 404) return page(h('p', { class: 'hint' }, t('tableNotFound')), h('a', { href: ROUTE.gm ? '/admin' : '/' }, ROUTE.gm ? t('gmHome') : t('allTables')));
    throw e;
  }
  if (ROUTE.gm) { await loadGmLists(); S.table.campaignId = S.allTables.find((x) => x.slug === S.table.slug)?.campaignId ?? null; }
  document.title = `${S.table.name} · Foxyverse VTT`;
  await loadLayout(); // this person's layout of this table (0.6.6), before anything is drawn
  buildShell();
  connect();
}

async function loadGmLists() {
  const [{ tables }, { campaigns }, { systems }] = await Promise.all([request('GET', '/admin/api/tables'), request('GET', '/admin/api/campaigns'), request('GET', '/admin/api/systems')]);
  Object.assign(S, { allTables: tables, campaigns, savedSystems: systems });
}

/** "/": the listed tables. */
async function playerHome() {
  const { tables } = await request('GET', '/api/tables');
  page(h('h2', {}, t('chooseTable')),
    tables.length ? h('ul', { class: 'list' }, tables.map((x) => h('li', { class: 'card' }, h('a', { class: 'row', href: '/' + x.slug }, h('b', {}, x.name)))))
      : h('p', { class: 'hint' }, t('noTables')));
}

/** "/<table>" before playing: pick one of the player slots the GM created. Taken slots are greyed out; refreshed every few seconds. */
async function lobbyPage(slug) {
  let timer = null;
  const draw = async () => {
    let lb;
    try { lb = await request('GET', `/api/t/${slug}/lobby`); } catch (e) {
      clearInterval(timer);
      return page(h('p', { class: 'hint' }, e.status === 404 ? t('tableNotFound') : e.message), h('a', { href: '/' }, t('allTables')));
    }
    document.title = `${lb.table.name} · Foxyverse VTT`;
    const pick = guard(async (sl) => { await request('POST', `/api/t/${slug}/join`, { slotId: sl.id }); clearInterval(timer); await boot(); });
    page(h('h2', {}, lb.table.name, ' · ', t('pickPlayer')),
      !lb.slots.length && h('p', { class: 'hint' }, t('noSlots')),
      h('div', { class: 'slots' }, lb.slots.map((sl) => {
        const mine = sl.id === lb.me, busy = sl.online && !mine;
        return h('button', { class: 'slot' + (mine ? ' on' : ''), disabled: busy, onclick: () => pick(sl) },
          h('span', { class: 'dot', style: `background:${sl.color}` }), h('b', {}, sl.name),
          busy && h('span', { class: 'dim' }, t('taken')), mine && h('span', { class: 'dim' }, t('you')));
      })),
      h('a', { class: 'dim', href: '/' }, '← ' + t('allTables')));
  };
  await draw();
  timer = setInterval(draw, 5000);
}

/** "/admin": every table, a new table, and the map library. */
async function adminHome() {
  document.title = `${t('gmHome')} · Foxyverse VTT`;
  const [{ tables, devMode }, { scenes }, { campaigns }, { systems }] = await Promise.all([request('GET', '/admin/api/tables'), request('GET', '/admin/api/library'), request('GET', '/admin/api/campaigns'), request('GET', '/admin/api/systems')]);
  const reload = () => adminHome().catch((e) => toast(e.message));
  const name = h('input', { type: 'text', placeholder: t('tableName'), maxlength: 60 });
  const slug = h('input', { type: 'text', class: 'code', placeholder: t('tableAddress'), maxlength: 40 });
  let slugTouched = false;
  name.addEventListener('input', () => { if (!slugTouched) slug.value = slugify(name.value); });
  slug.addEventListener('input', () => { slugTouched = true; });
  const listed = h('input', { type: 'checkbox', checked: true });
  const campSel = (value, onchange, attrs = {}) => { const sel = h('select', { ...attrs, onchange }, h('option', { value: '' }, t('noCampaign')), campaigns.map((c) => h('option', { value: c.id }, c.name))); sel.value = value ?? ''; return sel; };
  const sysSel = (value, onchange) => { const sel = h('select', { title: t('linkedSystem'), onchange }, h('option', { value: '' }, t('noLinkedSystem')), systems.map((x) => h('option', { value: x.id }, x.name))); sel.value = value ?? ''; return sel; };
  const newCamp = campSel(null, null, { title: t('campaign') });
  const create = guard(async () => { const r = await request('POST', '/admin/api/tables', { name: name.value, slug: slug.value || slugify(name.value), listed: listed.checked, campaignId: newCamp.value ? Number(newCamp.value) : null }); location.assign('/admin/' + r.slug); });
  const campName = h('input', { type: 'text', placeholder: t('newCampaign'), maxlength: 60 });
  const addCamp = guard(async () => { if (!campName.value.trim()) return; await request('POST', '/admin/api/campaigns', { name: campName.value }); reload(); });
  const mapName = h('input', { type: 'text', placeholder: t('mapName'), maxlength: 80 });
  const mapFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
  const newMap = guard(async () => {
    setApiBase('/admin/api/library', '/admin/api/upload');
    const r = await api('POST', '/scenes', await newSceneBody(mapName.value || t('newMap'), mapFile.files[0]));
    location.assign('/admin?map=' + r.id);
  });
  const mapFilter = String(readJSON(storage(), 'mapCampaign', '') ?? '');
  const copySel = (m) => tables.length > 0 && h('select', { onchange: guard(async (e) => {
    if (!e.target.value) return;
    await request('POST', `/admin/api/scenes/${m.id}/copy`, { table: e.target.value });
    toast(`${t('copiedTo')} ${e.target.selectedOptions[0].textContent}`, false); e.target.value = '';
  }) }, h('option', { value: '' }, t('copyTo')), tables.map((x) => h('option', { value: x.slug }, x.name)));
  fill(app, h('main', { class: 'home wide' },
    h('div', { class: 'line' }, h('h1', { class: 'grow' }, 'Foxyverse VTT · ', t('gmHome')), langBtn()),
    devMode && h('p', { class: 'warn' }, t('devMode')),
    h('section', { class: 'sec' }, h('h3', {}, t('tables')),
      !tables.length && h('p', { class: 'hint' }, t('empty')),
      h('ul', { class: 'list' }, tables.map((x) => h('li', { class: 'line card' },
        h('a', { class: 'grow', href: '/admin/' + x.slug }, h('b', {}, x.name),
          h('span', { class: 'dim' }, ` /${x.slug} · ${x.players} ${t('playersShort')}, ${x.online} ${t('online')}${x.campaignId ? ' · ' + (campaigns.find((c) => c.id === x.campaignId)?.name ?? '') : ''}`)),
        h('label', { class: 'check', title: t('listed') }, h('input', { type: 'checkbox', checked: x.listed, onchange: guard(async (e) => { await request('PATCH', `/admin/api/tables/${x.slug}`, { listed: e.target.checked }); reload(); }) }), t('listedShort')),
        h('button', { title: t('playerLink'), onclick: () => copyText(`${location.origin}/${x.slug}`) }, t('copyLink')),
        h('a', { class: 'button', href: `/admin/api/tables/${x.slug}/archive`, download: '', title: t('exportTableHint') }, '⇩ ' + t('exportTable')),
        h('a', { class: 'button primary', href: '/admin/' + x.slug }, t('openTable')),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => {
          if ((await ask(`${t('confirmTable')} ${x.slug}`, { input: '' })) !== x.slug) return;
          await request('DELETE', `/admin/api/tables/${x.slug}`); reload();
        }) }, '×')))),
      h('div', { class: 'line' }, name, slug, newCamp, h('label', { class: 'check' }, listed, t('listed')), h('button', { class: 'primary', onclick: create }, '+ ' + t('newTable'))),
      h('div', { class: 'line', title: t('importTableHint') }, h('label', { class: 'filebtn' }, '⇧ ' + t('importTable'), h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: guard(async (e) => {
        const f = e.target.files[0]; if (!f) return;
        toast(t('importing'), false);
        const r = await sendArchive('/admin/api/tables/archive', f);
        toast(`${t('imported')} : ${r.name} (/${r.slug})`, false); reload();
      }) })))),
    h('section', { class: 'sec' }, h('h3', {}, t('campaigns')), h('p', { class: 'hint' }, t('campaignHint')),
      h('ul', { class: 'list' }, campaigns.map((c) => h('li', { class: 'line card' },
        h('input', { type: 'text', class: 'grow', value: c.name, maxlength: 60, onchange: guard(async (e) => { await request('PATCH', `/admin/api/campaigns/${c.id}`, { name: e.target.value }); }) }),
        sysSel(c.systemId, guard(async (e) => { await request('PATCH', `/admin/api/campaigns/${c.id}`, { systemId: e.target.value ? Number(e.target.value) : null }); })),
        h('span', { class: 'dim' }, `${tables.filter((x) => x.campaignId === c.id).length} ${t('tables').toLowerCase()}`),
        h('button', { title: t('makePackHint'), onclick: () => packDialog(c) }, '⇩ ' + t('makePack')),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await request('DELETE', `/admin/api/campaigns/${c.id}`); reload(); }) }, '×')))),
      h('div', { class: 'line' }, campName, h('button', { class: 'primary', onclick: addCamp }, '+ ' + t('newCampaign')))),
    h('section', { class: 'sec' }, h('h3', {}, t('systemsLib')), h('p', { class: 'hint' }, t('systemsHint')),
      !systems.length && h('p', { class: 'hint' }, t('empty')),
      h('ul', { class: 'list' }, systems.map((x) => h('li', { class: 'line card' },
        h('input', { type: 'text', class: 'grow', value: x.name, maxlength: 60, onchange: guard(async (e) => { await request('PATCH', `/admin/api/systems/${x.id}`, { name: e.target.value }); }) }),
        h('span', { class: 'dim' }, new Date(x.updated).toLocaleDateString()),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await request('DELETE', `/admin/api/systems/${x.id}`); reload(); }) }, '×'))))),
    h('section', { class: 'sec' }, h('h3', {}, t('mapLibrary')), h('p', { class: 'hint' }, t('mapHint')),
      // pass 5 §3.3: maps belong to campaigns; the library filters on one (remembered in this browser)
      campaigns.length > 0 && h('div', { class: 'line' }, h('span', { class: 'dim' }, t('mapFilter')), (() => {
        const sel = h('select', { onchange: (e) => { writeJSON(storage(), 'mapCampaign', e.target.value); reload(); } },
          h('option', { value: '' }, t('allCampaigns')), h('option', { value: 'none' }, t('noCampaign')), campaigns.map((c) => h('option', { value: c.id }, c.name)));
        sel.value = mapFilter; return sel; })()),
      h('ul', { class: 'list' }, scenes.filter((m) => mapInCampaign(m, mapFilter)).map((m) => h('li', { class: 'line card' },
        h('a', { class: 'grow', href: '/admin?map=' + m.id }, h('b', {}, m.name), m.width > 0 && h('span', { class: 'dim' }, ` ${m.width}×${m.height}`),
          m.campaignIds?.length > 0 && h('span', { class: 'dim' }, ' · ' + m.campaignIds.map((id) => campaigns.find((c) => c.id === id)?.name).filter(Boolean).join(', '))),
        campaigns.length > 0 && mapCampaignPick(m, campaigns, reload),
        copySel(m),
        h('a', { class: 'button', href: '/admin?map=' + m.id }, t('editMap')),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await request('DELETE', `/admin/api/library/scenes/${m.id}`); reload(); }) }, '×')))),
      h('div', { class: 'line' }, mapName, mapFile, h('button', { class: 'primary', onclick: newMap }, '+ ' + t('newMap'))),
      h('div', { class: 'line' }, uvttButton('/admin/api/library/scenes/uvtt', () => mapName.value.trim(), (r) => location.assign('/admin?map=' + r.id))))));
}

/** A library map in the campaign filter ('' all, 'none' maps of no campaign, else a campaign id). */
const mapInCampaign = (m, f) => !f || (f === 'none' ? !m.campaignIds?.length : (m.campaignIds ?? []).includes(Number(f)));
/** The campaigns of a library map (pass 5 §3.3): ticks, saved at once. */
function mapCampaignPick(m, campaigns, done) {
  const cur = m.campaignIds ?? [];
  return h('details', { class: 'multi' }, h('summary', {}, `${t('campaigns')} (${cur.length})`),
    campaigns.map((c) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: cur.includes(c.id), onchange: guard(async (e) => {
      const next = e.target.checked ? [...new Set([...(m.campaignIds ?? []), c.id])] : (m.campaignIds ?? []).filter((x) => x !== c.id);
      const r = await request('PATCH', `/admin/api/library/scenes/${m.id}`, { campaignIds: next }); m.campaignIds = r.campaignIds; done?.(r);
    }) }), c.name)));
}
/** Send an archive file as it is (streamed by the browser); errors come back as a message. */
async function sendArchive(url, file) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
/** A campaign pack: tick what goes in among what the campaign holds, then download it. */
const packDialog = guard(async (c) => {
  const x = await request('GET', `/admin/api/campaigns/${c.id}/contents`);
  const chosen = {}, KINDS = ['items', 'spells', 'actors', 'scenes', 'journals', 'sounds'];
  const where = (e) => (e.table ? ` · /${e.table}` : ` · ${t('outside')}`);
  const groups = KINDS.filter((k) => x[k].length).map((k) => { chosen[k] = new Set(x[k].map((e) => e.id));
    return h('details', { class: 'multi', open: true }, h('summary', {}, `${t('pack_' + k)} (${x[k].length})`),
      x[k].map((e) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (ev) => { if (ev.target.checked) chosen[k].add(e.id); else chosen[k].delete(e.id); } }), e.name, h('span', { class: 'dim' }, where(e))))); });
  let withSystem = !!x.system;
  dialog(`${t('makePack')} : ${c.name}`, h('div', { class: 'pack-dialog' }, h('p', { class: 'hint' }, t('makePackHint')),
    !groups.length && !x.system && h('p', { class: 'hint' }, t('empty')), groups,
    x.system && h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { withSystem = e.target.checked; } }), `${t('packSystem')} : ${x.system.name}`)),
  [[t('download'), async () => {
    const body = { campaignId: c.id, system: withSystem, ...Object.fromEntries(Object.entries(chosen).map(([k, v]) => [k, [...v]])) };
    const res = await fetch('/admin/api/packs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    const a = h('a', { href: URL.createObjectURL(await res.blob()), download: `${c.name}.pack.zip` }); document.body.append(a); a.click(); a.remove();
  }, true], [t('cancel'), () => {}]]);
});
/** "/admin?map=<id>": the map editor of the library (walls, lights...), without the game tools. */
async function mapEditor(id) {
  setApiBase('/admin/api/library', '/admin/api/upload');
  const [{ scenes }, { tables }, { campaigns }] = await Promise.all([request('GET', '/admin/api/library'), request('GET', '/admin/api/tables'), request('GET', '/admin/api/campaigns')]);
  Object.assign(S, { mapMode: true, tab: 'map', me: { id: 0, name: 'MJ', role: 'gm' }, scenes, scene: null, tokens: [], actors: [], chat: [], users: [],
    sounds: [], playing: [], journals: [], compendium: [], allTables: tables, campaigns });
  S.viewId = scenes.some((x) => x.id === id) ? id : scenes[0]?.id ?? null;
  document.title = `${t('mapLibrary')} · Foxyverse VTT`;
  buildShell();
}

async function loadState() {
  const st = await api('GET', '/state');
  Object.assign(S, { me: st.me, table: st.table, users: st.users, system: st.system, scene: st.scene, scenes: st.scenes, tokens: st.tokens, actors: st.actors, chat: st.chat,
    chatMore: !!st.chatMore, sounds: st.sounds, playing: st.playing, paused: new Set(st.paused ?? []), journals: st.journals, compendium: st.compendium, npcs: st.npcs ?? [], timeOffset: st.serverTime - Date.now() });
  if (st.me.role === 'gm' && !S.scenes.some((x) => x.id === S.viewId)) S.viewId = st.scene?.id ?? S.scenes[0]?.id ?? null;
  if (audio) { audio.stopAll(); audio.sync(S.playing, S.sounds); }
  setKnownRollTypes(S.system);
  // the System editor's draft: untouched, it follows the rules as they are now (another page, a saved system applied, a floating window)
  if (S.draft && JSON.stringify(S.draft) === S.draftBase) S.draft = null;
  const mine = S.actors.filter((a) => a.perm === 'edit' && !a.copy); // the characters this page can speak and roll as (a creature's copy is chosen by hand)
  if (S.actorId && !mine.some((a) => a.id === S.actorId)) S.actorId = null;
  if (!S.actorId && mine.length === 1 && st.me.role !== 'gm') S.actorId = mine[0].id; // a player with one sheet speaks as it; the GM picks
  if (S.sheetId && !actorById(S.sheetId)) S.sheetId = null;
}

// ------------------------------------------------------------------ realtime
let opened = false, es = null;
function connect() {
  es = new EventSource(eventsUrl());
  es.onopen = () => { if (opened) loadState().then(renderAll).catch(() => {}); opened = true; };
  es.onmessage = (e) => onEvent(JSON.parse(e.data));
  // The browser does not retry a refused stream (slot taken over, table deleted): find out why, or start again.
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) loadState().then(() => { renderAll(); setTimeout(connect, 2000); }).catch(() => location.reload()); };
}
const pending = new Set(); // actor ids with unsaved local edits
function onEvent(ev) {
  const { type, op, data, by } = ev;
  if (type === 'kicked' || type === 'gone') { // the GM freed our slot, or deleted the table
    es?.close(); toast(t(type === 'gone' ? 'tableGone' : 'kicked'));
    return setTimeout(() => (type === 'gone' ? location.assign(isGM() ? '/admin' : '/') : location.reload()), 1800);
  }
  if (type === 'left') { es?.close(); return location.reload(); } // "switch player" in another tab of this browser
  if (type === 'table') { // renamed, or moved to a new address
    if (data.slug !== S.table.slug) return location.assign((isGM() ? '/admin/' : '/') + data.slug);
    S.table = data; document.title = `${S.table.name} · Foxyverse VTT`; if (shown('table')) renderPanel('table'); renderHud(); return;
  }
  if (type === 'refresh') { // "Show to players": the GM pages go to that scene too (0.6.4), not only the players
    if (ev.scene && isGM()) { S.viewId = ev.scene; S.selected = new Set(); S.items = []; S.picked = null; }
    return loadState().then(renderAll);
  }
  if (type === 'user') { upsert(S.users, data); if (shown('table')) renderPanel('table'); return; }
  if (type === 'scene') {
    if (editsPending) return; // our own queued edits are newer than this echo
    replaceScene(data); if (shown('table')) renderPanel('table'); return;
  }
  if (type === 'token') {
    if (by === CLIENT_ID) return; // this page is the source; its local copy is authoritative
    if (op === 'delete') { remove(S.tokens, data.id); anims.delete(data.id); } else {
      const before = S.tokens.find((x) => x.id === data.id), running = !!before && anims.has(data.id);
      const shown = running ? { x: before.x, y: before.y } : null, end = running ? goingTo(before) : null;
      upsert(S.tokens, data);
      if (ev.path && before) { if (shown) Object.assign(data, shown); animateMove(data, ev.path); } // an accepted move: every page shows it along its way, after the ones queued
      else if (shown && data.x === end.x && data.y === end.y) Object.assign(data, shown); // something else changed: the moves go on
      else anims.delete(data.id); // moved without a way (the GM): straight there
    }
    map.redraw(); renderInspector(); return;
  }
  if (type === 'sound') {
    if (op === 'delete') remove(S.sounds, data.id); else { upsert(S.sounds, data); audio.update(data); }
    if (shown('sound')) renderPanel('sound'); return;
  }
  if (type === 'audio') {
    audio.apply(ev, S.sounds);
    if (op === 'play') { remove(S.playing, ev.id); S.playing.push({ id: ev.id, startedAt: ev.startedAt }); S.paused?.delete(ev.id); }
    else if (op === 'stop' || op === 'pause') { remove(S.playing, ev.id); if (op === 'pause') S.paused?.add(ev.id); else S.paused?.delete(ev.id); }
    else { S.playing = []; S.paused?.clear(); }
    if (shown('sound')) renderPanel('sound'); return;
  }
  if (type === 'journal') {
    if (op === 'delete') { remove(S.journals, data.id); if (S.journalId === data.id) S.journalId = null; } else upsert(S.journals, data);
    map?.redraw(); // its pins on the map (pass 5 §3.6)
    if (shown('journal') && !S.journalEdit) renderPanel('journal');
    if (shown('comp') && !compEditing()) renderPanel('comp'); return;
  }
  if (type === 'show') { if (ev.kind) openPopup(ev.kind, ev.data); return; } // the GM's eye: a pop-up window, kept nowhere
  if (type === 'explored') { if (explored?.sceneId === ev.sceneId) { explored = null; exploredKey = null; syncExplored(); } return; } // the GM reset it
  if (type === 'comp') {
    if (op === 'delete') remove(S.compendium, data.id); else upsert(S.compendium, data);
    if (shown('comp') && !compEditing()) renderPanel('comp'); return;
  }
  if (type === 'npcs') { S.npcs = data; if (shown('comp') && !compEditing()) renderPanel('comp'); return; }
  if (type === 'actor') {
    if (op === 'delete') { remove(S.actors, data.id); if (S.sheetId === data.id) S.sheetId = null; closeFloat(sheetFloatId(data.id)); renderAll(); return; }
    if (by === CLIENT_ID && pending.has(data.id)) return;
    const had = actorById(data.id);
    const typing = !!document.activeElement?.closest?.(`[data-sheet="${data.id}"]`) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (had && typing) {
      // Someone else changed this character (damage, healing, a cast) while the sheet is being edited: keep our local copy, but take the live
      // resources so that our next save cannot write the old HP / mana / favors back.
      Object.assign(had.data.hp, data.data.hp); Object.assign(had.data.mp, data.data.mp); Object.assign(had.data.fav, data.data.fav);
      had.computed = data.computed; patchComputed(had); map.redraw(); renderChatWho(); return;
    }
    upsert(S.actors, data);
    if (!had) { if (!S.actorId && !isGM() && !data.copy) S.actorId = data.id; renderAll(); return; } // a player's first sheet speaks; the GM's speaker never changes by itself
    map.redraw(); renderChatWho();
    if (shown('sheets') && S.sheetId === data.id) renderPanel('sheets');
    else if (shown('sheets') && !S.sheetId) refreshSheetList(); // the list: its HP column (the search keeps its focus)
    renderSheetFloats(actorById(data.id));
    return;
  }
  if (type === 'chat') {
    const fresh = op !== 'delete' && !S.chat.some((m) => m.id === data.id);
    if (op === 'delete') remove(S.chat, data.id); else upsert(S.chat, data);
    renderChat();
    if (fresh) bubble(data);
    if (fresh && data.userId !== S.me?.id) ding(); // someone else's new message
    return;
  }
  if (type === 'typing') return onTyping(ev);
  if (type === 'note') return onNote(ev);
  if (type === 'ytjob') return onYtJob(data);
  if (type === 'ruler') return onRuler(ev);
  if (type === 'ping') { if (ev.sceneId === viewScene()?.id) map.ping(ev.x, ev.y, ev.color); return; }
}

// ---- the ruler (pass 5 §3.5): this page's measure is sent ~10 times a second at most; the others' are drawn in their colour, and
// dropped a few seconds after their last news (one per page: a new one replaces the old)
const rulers = new Map(); // page key -> { pts, color, sceneId, at }
let rulerTick = 0;
function onRuler(ev) {
  if (ev.key === CLIENT_ID) return;
  if (!ev.pts) rulers.delete(ev.key); else rulers.set(ev.key, { pts: ev.pts, color: ev.color, sceneId: ev.sceneId, name: ev.name, at: Date.now() });
  map?.redraw();
  if (rulers.size && !rulerTick) rulerTick = setInterval(() => { const before = rulers.size; liveRulers(rulers, Date.now()); if (rulers.size !== before) map?.redraw(); if (!rulers.size) { clearInterval(rulerTick); rulerTick = 0; } }, RULER_TTL / 3);
}
const rulerSend = throttle((pts) => { const sc = viewScene(); if (sc) api('POST', '/ruler', { sceneId: sc.id, pts }).catch(() => {}); });
const myColor = () => (isGM() ? GM_COLOR : S.me?.color ?? '#ffdbff');

// ------------------------------------------------------------------ shell
// The GM can look at (and prepare) any scene; players only ever see the active one.
const viewScene = () => (isGM() ? S.scenes.find((s) => s.id === S.viewId) ?? S.scene : S.scene);
/** The tokens of the scene on screen, in their order (ROADMAP 4 §6.4: the GM's front / back), the top one last. */
const viewTokens = () => { const sc = viewScene(); return sc ? S.tokens.filter((t) => t.sceneId === sc.id).sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || a.id - b.id) : []; };
/** Forced by the GM, else the sheet's HP when this page has it, else what the server says. */
const tokenDead = (tok) => { const a = tok.actorId && actorById(tok.actorId); return isTokenDead(tok, a ? a.data.hp.cur : null); };
/** Darkvision: the sheet's toggle when this page has the sheet, else what the server says. */
const tokenDarkvision = (tok) => { const a = tok.actorId && actorById(tok.actorId); return a ? !!a.data.darkvision : !!tok.darkvision; };
/** This page's right on a token's sheet: 'edit' | 'view' | 'none'. The GM's player view takes every player's, or one player's. */
function permFor(tok) {
  const a = tok.actorId && actorById(tok.actorId);
  if (!a) return 'none';
  if (!isGM()) return a.perm ?? 'none';
  const levels = typeof S.viewAs === 'number' ? [a.perms?.[S.viewAs]] : Object.values(a.perms ?? {});
  return levels.includes('edit') ? 'edit' : levels.includes('view') ? 'view' : 'none';
}
/**
 * Whose eyes the fog uses (public/vision.js pickViewers): tokens in edit; view-only ones with the scene's "shared vision" or when the
 * player has no living token in edit; tokens that "share their sight". Dead tokens see nothing. The GM can also look through the selection.
 */
function viewersOf(tokens) {
  if (isGM() && S.viewAs === 'selected' && S.selected.size) { const sel = tokens.filter((x) => S.selected.has(x.id)); return { eyes: sel.filter((x) => !tokenDead(x)), own: sel }; }
  return pickViewers(tokens, permFor, tokenDead, viewScene()?.sharedVision);
}

// ---- moves (ROADMAP 4 §1.1, pass 5 §2): sent once, on release; once the server accepts one, the token runs along its path on every page,
// the page that moved it included (it goes back to where it started, then follows the way). The vision is always computed from where the
// token is drawn: if something lags, it is the token (its moves queue up), never the vision. Until a move is accepted a player's vision
// stays where the token was.
const anims = new Map(); // token id -> { segs: [{ pts, total, dur }] (queued ways, the first one running), p: ms into segs[0], last }
let animFrame = 0;
/** The table's animation speed, in cells a second (a table setting since 0.6.4; 2.5 by default). */
const moveSpeed = () => Number(S.table?.moveSpeed) || MOVE_SPEED;
/** Where a token is going: the end of its queued moves (where the server has it), else where it is drawn. */
function goingTo(tok) { const a = anims.get(tok.id), s = a?.segs[a.segs.length - 1]; return s ? s.pts[s.pts.length - 1] : { x: tok.x, y: tok.y }; }
/** Queue an accepted way: the token runs along it after the ways already queued (or from its start, now). */
function animateMove(tok, path) {
  const sc = S.scenes.find((s) => s.id === tok.sceneId) ?? viewScene(), pts = (path || []).map(([x, y]) => ({ x, y }));
  const total = pathLength(pts);
  if (!sc || pts.length < 2 || !total) return;
  let a = anims.get(tok.id);
  if (!a) { a = { segs: [], p: 0, last: performance.now(), grid: sc.grid }; anims.set(tok.id, a); Object.assign(tok, pts[0]); }
  a.segs.push({ pts, total, dur: animDuration(pts, sc.grid, moveSpeed()) });
  if (!animFrame) animFrame = requestAnimationFrame(stepAnims);
}
/** A token picked up (drag, steps) or moved without a way: its queued moves end at once, it stands where the server has it. */
function settleToken(tok) { if (!anims.has(tok.id)) return; Object.assign(tok, goingTo(tok)); anims.delete(tok.id); }
function stepAnims() {
  animFrame = 0;
  const now = performance.now(), held = map?.dragging?.() ?? new Map();
  for (const [id, a] of anims) {
    const tok = S.tokens.find((x) => x.id === id);
    if (!tok || held.has(id)) { anims.delete(id); continue; } // picked up again on this page: the drag wins
    // 0.6.4: a constant speed; only while other moves wait behind this one (keys held down, a burst of moves) does it run faster, still
    // at a constant pace, until the last one (the speed used to depend on the distance left: a long way started fast, then slowed down)
    a.p += (now - a.last) * animRate(a.segs.length); a.last = now;
    while (a.segs.length && a.p >= a.segs[0].dur) { const done = a.segs.shift(); a.p -= done.dur; if (!a.segs.length) Object.assign(tok, done.pts[done.pts.length - 1]); }
    if (!a.segs.length) { anims.delete(id); continue; }
    const s = a.segs[0]; Object.assign(tok, pointAlong(s.pts, (a.p / s.dur) * s.total));
  }
  map?.redraw();
  if (anims.size) animFrame = requestAnimationFrame(stepAnims);
}
/** Where a token's eyes are for this page, when not where it is drawn: where it stood before a drag (players). */
function eyesAt(tok) { return isGM() ? null : map?.dragging?.().get(tok.id) ?? null; }
/**
 * Send a move. from: where the token was before it was dragged (the map leaves it at the drop point): it goes back there until the
 * server accepts, then runs along the way. Returns a promise (settled either way).
 */
const sendMove = (tok, x, y, { via = null, path = [], from = null } = {}) => {
  if (from && !anims.has(tok.id)) Object.assign(tok, from);
  map?.redraw();
  return api('PATCH', '/tokens/' + tok.id, { x, y, ...(via ? { via } : {}), ...(path.length ? { path: path.map((p) => [p.x, p.y]) } : {}) })
    .then((r) => {
      const cur = S.tokens.find((t) => t.id === tok.id); if (!cur) return;
      if (r.path) animateMove(cur, r.path); else if (!anims.has(cur.id)) Object.assign(cur, { x: r.x, y: r.y }); // no way (a ghost clicked: it jumps)
      map.redraw();
    })
    .catch((e) => {
      const cur = S.tokens.find((t) => t.id === tok.id) ?? tok;
      if (e.data?.token && !anims.has(cur.id)) Object.assign(cur, { x: e.data.token.x, y: e.data.token.y }); // refused: where the server has it
      map.redraw();
      if (e.status === 423) toast('❄ ' + t('frozenBanner'), false); else if (e.status !== 409) toast(errText(e)); else toast(t('wallInWay'), false);
    });
};

// ---- exploration memory ("dynamic fog"): what this player has seen of the scene, kept by the server per player and scene
let explored = null, exploredKey = null, sendTimer = null;
const exploreOn = (sc) => !!sc?.fog && !!sc?.explore;
/** Load the memory to show: the player's own, or for the GM's "view as <player>", that player's. Only when something changed. */
const syncExplored = guard(async () => {
  const sc = viewScene();
  const slot = S.mapMode ? null : isGM() ? (S.playerView && typeof S.viewAs === 'number' ? S.viewAs : null) : S.me?.id;
  const key = sc && exploreOn(sc) && slot != null ? `${sc.id}|${slot}` : null;
  if (key === exploredKey) return;
  exploredKey = key;
  if (!key) { explored = null; return map?.redraw(); }
  const r = await api('GET', `/scenes/${sc.id}/explored${isGM() ? '?slot=' + slot : ''}`);
  if (exploredKey !== key) return; // something else was asked meanwhile
  const dims = { cell: r.cell, cols: r.cols, rows: r.rows };
  explored = { sceneId: sc.id, dims, bits: bitsFromBase64(r.bits, dims), color: bitsFromBase64(r.color, dims), rev: 1 };
  map?.redraw();
});
/**
 * The vision changed: mark what is seen now, and send it a bit later. The vision only moves in steps (a move accepted by the server,
 * sampled at every cell of its way, never the drag itself), so every step goes into the memory.
 */
let lastSeenMark = 0;
function rememberSeen(scene, vis) {
  if (isGM() || !explored || explored.sceneId !== scene.id || !exploreOn(scene)) return;
  // while tokens run, the vision changes at every frame: it is marked a dozen times a second (about every third of a cell), and at the end
  if (anims.size && performance.now() - lastSeenMark < 70) return;
  lastSeenMark = performance.now();
  // seen at all, and seen in colour (what only darkvision showed stays black and white in the memory)
  const seen = markSeen(explored.bits, explored.dims, vis.canSee), inColor = markSeen(explored.color, explored.dims, (x, y) => vis.canSee(x, y) && !vis.grey(x, y));
  if (!seen && !inColor) return;
  explored.rev++; map.redraw();
  clearTimeout(sendTimer); sendTimer = setTimeout(sendExplored, 2000);
}
const exploredBody = () => ({ cols: explored.dims.cols, rows: explored.dims.rows, bits: bitsToBase64(explored.bits), color: bitsToBase64(explored.color) });
const sendExplored = guard(async () => {
  if (!explored || isGM()) return;
  const mine = explored, r = await api('POST', `/scenes/${mine.sceneId}/explored`, exploredBody());
  if (explored === mine && r.bits) { orBits(mine.bits, bitsFromBase64(r.bits, mine.dims)); orBits(mine.color, bitsFromBase64(r.color, mine.dims)); mine.rev++; map.redraw(); } // what this player saw on another device
});
// closing the page: send what is still waiting
addEventListener('pagehide', () => { if (sendTimer && explored && !isGM()) { clearTimeout(sendTimer); fetch(`/api/t/${ROUTE.slug}/scenes/${explored.sceneId}/explored`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(exploredBody()) }).catch(() => {}); } });
let editsPending = 0;
function replaceScene(r) {
  if (isGM()) upsert(S.scenes, r);
  if (r.active || S.scene?.id === r.id) S.scene = r;
  if (S.items.length && viewScene()?.id === r.id) { const keep = liveItems(r, S.items); if (keep.length !== S.items.length) setSelection(S.selected, keep); }
  map.redraw(); renderHud(); if (S.picked) renderInspector(); syncExplored();
}
/** Optimistic scene edit: consecutive wall clicks must see each other, so apply locally first and queue the saves in order. */
function sceneEdit(patch, { undoable = true, undoExtra = null } = {}) {
  const sc = viewScene(); if (!sc) return Promise.resolve();
  if (undoable) {
    const prev = {};
    for (const k of ['walls', 'lights', 'reveal', 'tps']) if (k in patch) prev[k] = structuredClone(sc[k] ?? []);
    if (Object.keys(prev).length) { S.undo.push({ sceneId: sc.id, prev, ...(undoExtra ?? {}) }); if (S.undo.length > 60) S.undo.shift(); }
  }
  Object.assign(sc, patch); sc._rev = (sc._rev || 0) + 1; map.redraw(); editsPending++;
  editQueue = editQueue
    .then(() => api('PATCH', '/scenes/' + sc.id, patch))
    .then((r) => { if (--editsPending === 0) replaceScene(r); })
    .catch((e) => { editsPending = Math.max(0, editsPending - 1); toast(e.message); });
  return editQueue;
}

/** A door icon was clicked: the GM toggles it on the map (locked or not); a player asks the server, which refuses locked doors. */
const toggleDoor = guard(async (w) => {
  const sc = viewScene(); if (!sc) return;
  if (isGM()) {
    const i = sc.walls.indexOf(w); if (i < 0) return;
    const walls = sc.walls.map((s) => s.slice()); walls[i][5] = walls[i][5] ? 0 : 1;
    return sceneEdit({ walls }, { undoable: false });
  }
  if (w[6]) return toast(t('doorLocked'), false);
  replaceScene(await api('POST', `/scenes/${sc.id}/door`, { at: w.slice(0, 4) }));
});

/**
 * Arrows / WASD (ZQSD on AZERTY, by key position) move the selected tokens one cell. Players stop at tangible walls and closed
 * doors (the server checks it too, and puts the token back if it refuses); the GM goes anywhere.
 */
function moveByKey(e) {
  const step = keyStep(e), sc = viewScene();
  if (!step || !sc || !S.selected.size || typingTarget(document.activeElement) || document.querySelector('.modal, .add-menu')) return;
  const toks = S.tokens.filter((x) => S.selected.has(x.id) && x.sceneId === sc.id && (isGM() || (!S.table?.frozen && !!x.actorId && actorById(x.actorId)?.perm === 'edit')));
  if (!toks.length) return;
  e.preventDefault(); // arrows would scroll the page
  for (const tok of toks) {
    const q = keyMoves.get(tok.id) ?? { busy: false, steps: [] }; keyMoves.set(tok.id, q);
    if (q.steps.length < 2) q.steps.push(step); // a key held down: a couple of steps wait, the rest are dropped
    pumpKeyMoves(tok.id);
  }
}
/**
 * Keyboard moves go one after the other (pass 5 §2.2): each starts where the previous one ends (where the server has the token, not
 * where it is drawn), and is sent once the previous one is answered, so the server always sees them in order.
 */
const keyMoves = new Map(); // token id -> { busy, steps: [{ dx, dy }] }
function pumpKeyMoves(id) {
  const q = keyMoves.get(id), tok = S.tokens.find((x) => x.id === id), sc = viewScene();
  if (!q || q.busy || !q.steps.length) return;
  if (!tok || !sc || tok.sceneId !== sc.id) { q.steps = []; return; }
  const step = q.steps.shift(), from = goingTo(tok), x = from.x + step.dx * sc.grid, y = from.y + step.dy * sc.grid;
  if (x < 0 || y < 0 || (sc.width && x > sc.width) || (sc.height && y > sc.height)) { q.steps = []; return; } // stays on the map
  let via = null;
  if (!isGM() && moveBlocked(sc.walls, from.x, from.y, x, y)) {
    via = keyGhost(tok, sc, from, step); // standing on a TP cell: a ghost that can go there goes (pass 5 §2.6)
    if (!via) { q.steps = []; return; }
  }
  q.busy = true;
  const target = via ? { x: via.x + step.dx * sc.grid, y: via.y + step.dy * sc.grid } : { x, y };
  sendMove(tok, target.x, target.y, via ? { via: via.id } : {}).finally(() => { q.busy = false; pumpKeyMoves(id); });
}
/** A keyboard move a wall blocks: one of the token's ghosts (TP) that can make it, or null (public/tp.js ghostForStep). */
function keyGhost(tok, sc, from, step) {
  if (anims.has(tok.id)) return null; // ghosts stand where the token stands: only once it is there
  return ghostForStep(sc, { ...tok, ...from }, step.dx * sc.grid, step.dy * sc.grid);
}

/**
 * The GM copies the selected tokens (Ctrl/⌘+C) and pastes them where the pointer is on the map (Ctrl/⌘+V), with all their settings and
 * the link to their sheet (ROADMAP 4 §6.5). Never while typing in a field, nor when some text is selected (a normal copy then).
 */
let tokenClip = null;
function copyPasteTokens(e) {
  if (!isGM() || !(e.ctrlKey || e.metaKey) || e.shiftKey || typingTarget(document.activeElement) || document.querySelector('.modal, .add-menu')) return;
  const k = (e.code === 'KeyC' ? 'c' : e.code === 'KeyV' ? 'v' : e.key.toLowerCase()); // by place too: Alt changes the key on a Mac
  if (e.altKey && k !== 'v') return; // Ctrl+Alt+V: paste off the grid
  if (k === 'c') {
    if (String(globalThis.getSelection?.() ?? '').trim()) return;
    const toks = viewTokens().filter((x) => S.selected.has(x.id)); if (!toks.length) return;
    tokenClip = toks.map((x) => structuredClone(x));
    toast(t('tokensCopied').replace('{n}', toks.length), false);
  } else if (k === 'v' && tokenClip?.length && viewScene()) {
    e.preventDefault();
    pasteTokens(viewScene(), map.pointer() ?? map.viewCenter(), e.altKey);
  }
}
const pasteTokens = guard(async (sc, at, free = false) => {
  const made = new Set(), spots = pastePositions(sc, tokenClip, at, { mode: S.tool.snap, free }); // the exact layout, its anchor on the cell under the pointer
  for (const [i, tk] of tokenClip.entries()) {
    const { id, sceneId, dead, pc, darkvision, z, path, actorId, copyOf, ...rest } = tk; // eslint-disable-line no-unused-vars
    const pos = spots[i];
    const { actor, ...r } = await api('POST', '/tokens', { ...rest, ...pos, sceneId: sc.id, actorId: S.actors.some((a) => a.id === actorId) ? actorId : null });
    if (actor) upsert(S.actors, actor); // a creature's copy pasted: a new copy, the next number (0.6.6)
    upsert(S.tokens, r); made.add(r.id);
  }
  setSelection(made, []); map.redraw();
});
/**
 * Undo the last map edit. An entry holds the scene lists as they were (prev), and possibly token positions to put back
 * (tokens: [{ id, x, y }]) and deleted tokens to create again (recreate: [token]).
 */
const undoSceneEdit = guard(async () => {
  const last = S.undo[S.undo.length - 1];
  if (!last || last.sceneId !== viewScene()?.id) return;
  S.undo.pop();
  if (last.prev && Object.keys(last.prev).length) sceneEdit(last.prev, { undoable: false });
  for (const p of last.tokens ?? []) {
    const tok = S.tokens.find((x) => x.id === p.id); if (!tok) continue;
    Object.assign(tok, { x: p.x, y: p.y }); api('PATCH', '/tokens/' + tok.id, { x: p.x, y: p.y }).catch((e) => toast(e.message));
  }
  for (const tk of last.recreate ?? []) {
    const { id, sceneId, actorId, dead, pc, darkvision, copyOf, ...rest } = tk;
    // a creature's copy went with its token (0.6.6): it comes back from its model, with its name, number, state and rights
    const via = copyOf && S.actors.some((a) => a.id === copyOf.templateId) ? copyOf.templateId : copyOf ? null : actorId;
    const { actor, ...made } = await api('POST', '/tokens', { ...rest, sceneId, actorId: via, ...(copyOf && via ? { restore: copyOf } : {}) });
    if (actor) upsert(S.actors, actor);
    upsert(S.tokens, made);
  }
  setSelection(new Set(), []); renderHud();
});
/** The selection changed (map clicks, rectangle, lasso, inspector). One map item and no token: that item's inspector. */
function setSelection(tokens, items) {
  S.selected = tokens; S.items = items;
  S.picked = !tokens.size && items.length === 1 ? items[0] : null;
  renderInspector(); renderChat(); map?.redraw();
}
/** The GM dragged several things at once: tokens move one by one, map items in one scene edit; one undo step for all. */
function onGroupMove(moves, patch) {
  for (const m of moves) api('PATCH', '/tokens/' + m.t.id, m.to).catch((e) => { toast(e.message); if (e.data?.token) { Object.assign(m.t, e.data.token); map.redraw(); } });
  const tokens = moves.map((m) => ({ id: m.t.id, ...m.from }));
  if (Object.keys(patch).length) sceneEdit(patch, { undoExtra: { tokens } });
  else { S.undo.push({ sceneId: viewScene().id, prev: {}, tokens }); renderHud(); }
  map.redraw();
}
/** A token about to be deleted keeps what its creature's copy was (0.6.6), so that an undo can make it again. */
function withCopy(tk) {
  const a = tk.actorId && actorById(tk.actorId);
  if (a?.copy) tk.copyOf = { templateId: a.templateId, name: a.name, copyNo: a.copyNo, data: structuredClone(a.data), perms: { ...(a.perms ?? {}) }, owner: a.owner ?? null };
  return tk;
}
/** Delete everything selected (GM): tokens and map items, one undo step (deleted tokens come back as new tokens). */
const deleteSelection = guard(async () => {
  const sc = viewScene(); if (!sc || !isGM()) return;
  const toks = S.tokens.filter((x) => S.selected.has(x.id) && x.sceneId === sc.id), items = liveItems(sc, S.items);
  if (!toks.length && !items.length) return;
  const recreate = toks.map((x) => withCopy(structuredClone(x)));
  setSelection(new Set(), []);
  for (const tk of toks) { remove(S.tokens, tk.id); api('DELETE', '/tokens/' + tk.id).catch((e) => toast(e.message)); }
  if (items.length) sceneEdit(deleteItems(sc, items), { undoExtra: { recreate } });
  else { S.undo.push({ sceneId: sc.id, prev: {}, recreate }); renderHud(); }
  map.redraw();
});

function buildShell() {
  const canvas = h('canvas', { id: 'map' });
  inspectorEl = h('div', { class: 'inspector hidden' });
  hudEl = h('div', { class: 'hud' }); topEl = h('div', { class: 'hud-top' });
  fogNote = h('div', { class: 'fog-note hidden' }, isGM() ? t('noViewers') : t('noViewersPlayer'));
  bubblesEl = h('div', { class: 'bubbles' });
  const stage = h('div', { id: 'stage' }, canvas, fogNote, inspectorEl, topEl, hudEl, bubblesEl);
  // Like other VTTs: tabs and panels on the left, the map in the middle, the chat on the right. Both sides can fold away.
  dockEl = h('div', { id: 'dock', class: 'side-wrap' });
  panelEl = h('section', { id: 'panel' });
  footEl = h('div', { class: 'dock-foot' });
  dockPane = h('aside', { id: 'dockpane', class: 'side left' });
  chatPane = !S.mapMode && h('aside', { id: 'chatpane', class: 'side right' });
  app.replaceChildren(h('div', { id: 'layout', class: S.mapMode ? 'no-chat' : '' }, dockPane, stage, chatPane));
  mountSide('dock');
  audio = createAudio({ getOffset: () => S.timeOffset, onBlocked: () => { if (!S.audioBlocked) { S.audioBlocked = true; renderFoot(); } },
    onEnded: () => { if (shown('sound')) renderPanel('sound'); },
    radioUrl: (id) => `${ROUTE.gm ? '/admin/api/t/' : '/api/t/'}${ROUTE.slug}/radio/${id}` }); // a live radio, relayed by the server
  // GM map shortcuts, at a table and in the map library editor: Delete removes the selection, Ctrl+Z undoes (not while typing or in a dialog)
  document.addEventListener('keydown', (e) => {
    const k = mapShortcut(e);
    if (!k || !isGM() || map?.stepping() || typingTarget(document.activeElement) || document.querySelector('.modal, .add-menu')) return;
    e.preventDefault();
    if (k === 'undo') undoSceneEdit(); else deleteSelection();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && popups.size && !typingTarget(document.activeElement) && !document.querySelector('.modal')) closeTopPopup(); });
  document.addEventListener('keydown', moveByKey);
  document.addEventListener('keydown', copyPasteTokens);
  document.addEventListener('click', () => { if (S.audioBlocked) { S.audioBlocked = false; audio.unlock(); renderFoot(); } });
  map = createMap(canvas, {
    state: () => {
      const sc = viewScene(), tokens = viewTokens();
      // vision, lights and TP ghosts come from where the tokens' eyes are (a drag reveals nothing before the server accepts it)
      const seeing = tokens.map((x) => { const at = eyesAt(x); return at ? { ...x, x: at.x, y: at.y } : x; });
      const { eyes, own } = viewersOf(seeing);
      const ghosts = sc ? ghostsOf(seeing.filter((x) => (!x.hidden || isGM()) && x.journalId == null), sc.tps, sc.grid) : []; // tokens on TP cells, copied on the linked cells
      const eye = (x, at = x) => ({ x: at.x, y: at.y, vision: x.vision, darkvision: tokenDarkvision(x) });
      return {
        rulers: liveRulers(rulers, Date.now()), myColor: myColor(),
        scene: sc, tokens, selected: S.selected, tool: S.tool, gm: isGM(), playerView: S.playerView, picked: S.picked, items: S.items, filter: S.tool.filter,
        // viewerIds: tokens always drawn for this page (its own, dead ones included); viewers: the eyes (alive only)
        // a ghost sees what its token would see from there
        viewers: [...eyes.map((x) => eye(x)), ...ghosts.filter((g) => eyes.includes(g.token)).map((g) => eye(g.token, g))], viewerIds: new Set(own.map((x) => x.id)), explored, ghosts,
        // GM lights and anti-lights, plus the lights tokens carry (a player's token light can beat an anti-light that allows it),
        // and the same lights shining from the tokens' TP ghosts
        lights: [...(sc?.lights ?? []).map((l) => ({ x: l.x, y: l.y, radius: l.radius, anti: l.kind === 'anti', playersWin: !!l.playersWin })),
          ...seeing.filter((x) => x.light > 0 && !x.hidden).map((x) => ({ x: x.x, y: x.y, radius: x.light, player: !!x.pc })),
          ...ghostLights(ghosts)],
      };
    },
    canControl: (tok) => isGM() || (!!tok.actorId && actorById(tok.actorId)?.perm === 'edit'), // a click on stacked tokens takes the first of these (0.6.4)
    canMove: (tok) => isGM() || (!S.table?.frozen && !!tok.actorId && actorById(tok.actorId)?.perm === 'edit'), // frozen by the GM: nothing moves
    onPing: (w) => api('POST', '/ping', { x: Math.round(w.x), y: Math.round(w.y), sceneId: viewScene()?.id }).catch(() => {}),
    onFog: (total) => fogNote.classList.toggle('hidden', !total),
    isDead: tokenDead,
    // the HP bar (pass 5 §3.8): from the sheet when this page has it (the GM, players who can see it), else what the server sends for a bar shown to all
    hpRatio: (tok) => { const a = tok.actorId && actorById(tok.actorId); if (a) { const max = a.computed.derived.maxhp; return max ? a.data.hp.cur / max : null; } return tok.hp?.max ? tok.hp.cur / tok.hp.max : null; },
    onSelect: (set, items) => setSelection(set, items ?? []),
    onGroupMove,
    newTpGroup: () => newGroup(viewScene()?.tps),
    onMove: sendMove,
    settle: settleToken,
    onBlocked: () => toast(t('wallInWay'), false),
    onDoor: toggleDoor,
    onVision: rememberSeen,
    onPick: (item) => setSelection(new Set(), item ? [item] : []),
    onOpen: openTokenDoc, // a double click (0.6.5): what the token stands for, in its own window
    onSceneEdit: sceneEdit,
    onRuler: (pts, end) => (end ? rulerSend.flush(null) : rulerSend.push(pts)),
  });
  buildChat();
  if (chatPane) mountSide('chat');
  restoreFloats();
  renderAll();
  audio.sync(S.playing, S.sounds);
}
/**
 * What a token stands for, opened by a double click on it (0.6.5): each kind says how to find its document (null: none, or this page may
 * not see it; the server sends only what it may see) and how to open it in a window. A journal entry's token opens the entry; a sheet's
 * token, the sheet in its own window (read-only when it can only be viewed). Another kind of token (creatures, later) adds a line here.
 */
const TOKEN_DOCS = [
  { find: (tok) => (tok.journalId != null ? S.journals.find((j) => j.id === tok.journalId) : null), open: (j) => openPopup('journal', j) },
  { find: (tok) => (tok.actorId ? actorById(tok.actorId) : null), open: (a) => popOut(sheetFloatId(a.id)) },
];
function openTokenDoc(tok) {
  for (const kind of TOKEN_DOCS) { const doc = tok && kind.find(tok); if (doc) return kind.open(doc); }
}
function renderAll() { renderDock(); renderChat(); renderChatWho(); renderInspector(); renderHud(); map?.redraw(); syncExplored(); }

const TOOL_HINT = {
  fr: { wall: 'Ligne : clic pour chaque point, clic droit ou Échap pour finir (porte : deux clics, clic sur une porte : ouvrir / fermer) · Courbe : départ, arrivée, puis courber · Rectangle / cercle : glisser · Maj ou Alt : placement libre',
    twall: 'Mur tangible (bloque le mouvement des joueurs, pas la vue). Clic : poser un point · clic droit ou Échap : finir',
    rect: 'Glisser : rectangle de murs · Maj : sans aimant', circle: 'Glisser du centre vers le bord : cercle de murs',
    curve: 'Clic : départ · clic : arrivée · bouger pour courber · clic : valider · Échap : annuler', door: 'Clic : poser une porte (deux clics) · clic sur une porte : ouvrir / fermer',
    edit: 'Glisser un nœud pour déplacer les murs qui y sont reliés · clic sur un segment : ajouter un nœud · deux nœuds fusionnent au relâchement',
    light: 'Clic : poser une lumière · ensuite, en Sélection : la déplacer, régler le rayon avec la poignée', antilight: "Clic : poser une anti-lumière (retire la lumière sous sa zone)",
    tp: 'Clic : poser une case de TP (elle rejoint le groupe de la case sélectionnée, sinon un nouveau groupe) · en Sélection : la glisser, changer son groupe',
    reveal: 'Rectangle : glisser · Lasso : dessiner à main levée · Polygone : clic sur chaque coin, double-clic ou clic sur le premier point pour fermer · Échap : annuler', erase: 'Clic : supprimer mur, lumière, case de TP ou zone',
    select: 'Glisser sur le vide : rectangle de sélection · Maj+clic : ajouter / retirer · Maj+glisser : lasso · glisser la sélection : tout déplacer · clic droit glissé : déplacer la vue' },
  en: { wall: 'Line: click each point, right-click or Esc to finish (door: two clicks, click a door to open / close it) · Curve: start, end, then bend · Rectangle / circle: drag · Shift or Alt: free placement',
    twall: "Tangible wall (blocks players' movement, not sight). Click to add points · right-click or Esc to finish",
    rect: 'Drag: rectangle of walls · Shift: no snapping', circle: 'Drag from the centre to the edge: circle of walls',
    curve: 'Click: start · click: end · move to bend · click: confirm · Esc: cancel', door: 'Click to place a door (two clicks) · click a door to open / close it',
    edit: 'Drag a node to move the walls attached to it · click a segment: add a node · two nodes merge when you let go',
    light: 'Click to place a light · then, with Select: drag it, set its radius with the handle', antilight: 'Click to place an anti-light (removes light under its area)',
    tp: "Click: place a TP cell (it joins the picked cell's group, else a new group) · with Select: drag it, change its group",
    reveal: 'Rectangle: drag · Lasso: draw free hand · Polygon: click each corner, double-click or click the first corner to close · Esc: cancel', erase: 'Click to delete a wall, light, TP cell or area',
    select: 'Drag on the empty map: selection rectangle · Shift+click: add / remove · Shift+drag: lasso · drag the selection: move it all · right-drag: pan' },
};
/** A map tool as an icon button; its name is the tooltip (and the accessible name). */
const toolButton = (tl, { on = false, disabled = false, onclick, hint } = {}) => h('button', { class: 'tool' + (on ? ' on' : ''), title: t(tl.label) + (hint ? ` (${hint})` : ''), 'aria-label': t(tl.label), disabled, onclick },
  h('img', { class: 'tool-ico', src: iconUrl(tl.icon), alt: '' }));
function renderHud() {
  hudEl.replaceChildren(toolButton(TOOL_BUTTONS.find((b) => b.id === 'fit'), { onclick: () => map.fit() }),
    // the ruler, for everyone (pass 5 §3.5): on, it replaces the current tool; off, back to Select
    !S.mapMode && toolButton(TOOL_BUTTONS.find((b) => b.id === 'ruler'), { on: S.tool.name === 'ruler', hint: t('rulerHint'), onclick: () => { S.tool.name = S.tool.name === 'ruler' ? 'select' : 'ruler'; map.cancel(); renderHud(); } }));
  topEl.replaceChildren();
  if (!isGM()) { if (S.table?.frozen) add(topEl, h('div', { class: 'frozen-banner', role: 'status' }, '❄ ' + t('frozenBanner'))); return; }
  const sc = viewScene();
  const sel = h('select', { title: t('scenes'), onchange: (e) => { S.viewId = Number(e.target.value); S.selected = new Set(); S.items = []; S.picked = null; renderAll(); } },
    S.scenes.map((s) => h('option', { value: s.id }, s.name + (s.active ? ' ●' : ''))));
  sel.value = S.viewId ?? '';
  const flag = (label, checked, on) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => on(e.target.checked) }), label);
  const viewAs = h('select', { title: t('viewAs'), onchange: (e) => { const v = e.target.value; S.viewAs = /^\d+$/.test(v) ? Number(v) : v; map.redraw(); syncExplored(); } },
    h('option', { value: 'players' }, t('viewPlayers')), h('option', { value: 'selected' }, t('viewSelected')),
    S.users.filter((u) => u.role === 'player').map((u) => h('option', { value: u.id }, u.name)));
  viewAs.value = String(S.viewAs);
  add(topEl, S.scenes.length ? sel : null,
    sc && !sc.active && !S.mapMode && h('button', { class: 'primary', onclick: guard(() => api('POST', `/scenes/${sc.id}/activate`)) }, t('activate')),
    sc && flag(t('fog'), sc.fog, (v) => { sceneEdit({ fog: v }, { undoable: false }); renderHud(); }),
    sc && flag(t('dark'), sc.dark, (v) => sceneEdit({ dark: v }, { undoable: false })),
    sc && h('span', { title: t('sharedVisionHint') }, flag(t('sharedVision'), sc.sharedVision, (v) => sceneEdit({ sharedVision: v }, { undoable: false }))),
    sc?.fog && !S.mapMode && flag(t('playerView'), S.playerView, (v) => { S.playerView = v; renderHud(); map.redraw(); syncExplored(); }),
    sc?.fog && S.playerView && viewAs,
    // several background images (ROADMAP 4 §6.7): the GM switches, for everybody
    sc?.images?.length > 1 && (() => { const s = h('select', { title: t('sceneImage'), onchange: (e) => sceneEdit({ image: e.target.value }, { undoable: false }) },
      sc.images.map((x, i) => h('option', { value: x.url }, x.name || `${t('image')} ${i + 1}`))); s.value = sc.image ?? ''; return s; })(),
    // the freeze (ROADMAP 4 §6.2): players cannot move their tokens while it is on
    !S.mapMode && h('button', { class: 'freeze-btn' + (S.table?.frozen ? ' primary' : ''), title: t('freezeHint'), 'aria-pressed': String(!!S.table?.frozen),
      onclick: guard(async () => { S.table = await api('POST', '/freeze', { on: !S.table?.frozen }); renderHud(); }) }, '❄ ' + t(S.table?.frozen ? 'unfreeze' : 'freeze')));
  if (!sc) return;
  const snapSel = h('select', { title: t('snap'), onchange: (e) => { S.tool.snap = e.target.value; } },
    h('option', { value: 'grid' }, t('snapGrid')), h('option', { value: 'half' }, t('snapHalf')), h('option', { value: 'off' }, t('snapOff')));
  snapSel.value = S.tool.snap;
  // the wall tool's sub-menu: the shape, then what the new walls do (each wall can be changed afterwards in the inspector)
  const wallMenu = () => h('span', { class: 'subtools' },
    WALL_SHAPES.map((m) => toolButton(m, { on: S.tool.shape === m.id, onclick: () => { S.tool.shape = m.id; map.cancel(); renderHud(); } })),
    WALL_FLAGS.map((f) => {
      const off = f.id === 'door' && S.tool.shape !== 'line'; // only a line can be a door
      return h('label', { class: 'check wall-flag' + (off ? ' off' : ''), title: off ? t('doorLineOnly') : t(f.label + 'Hint') },
        h('input', { type: 'checkbox', checked: !!S.tool.wall[f.id], disabled: off, onchange: (e) => { S.tool.wall[f.id] = e.target.checked; map.cancel(); renderHud(); } }),
        h('img', { class: 'tool-ico small', src: iconUrl(f.icon), alt: '' }), t(f.label));
    }));
  const canUndo = S.undo.some((u) => u.sceneId === sc.id);
  add(hudEl, h('div', { class: 'tools' },
    TOOLS.map((tl) => toolButton(tl, { on: S.tool.name === tl.id, onclick: () => { S.tool.name = tl.id; map.cancel(); renderHud(); } })),
    S.tool.name !== 'select' && snapSel,
    // what the selection picks (rectangle, lasso, clicks): all ticked by default
    S.tool.name === 'select' && h('details', { class: 'multi sel-filter' }, h('summary', {}, t('selectWhat')),
      SELECT_KINDS.map((k) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.tool.filter[k], onchange: (e) => { S.tool.filter[k] = e.target.checked; } }), t('sel_' + k)))),
    S.tool.name === 'wall' && wallMenu(),
    S.tool.name === 'reveal' && h('span', { class: 'subtools' }, REVEAL_MODES.map((m) => toolButton(m, { on: (S.tool.reveal || 'rect') === m.id, onclick: () => { S.tool.reveal = m.id; map.cancel(); renderHud(); } }))),
    ['light', 'antilight'].includes(S.tool.name) && h('label', {}, t('radius'), h('input', { type: 'number', class: 'n', min: 0.5, max: 100, step: 0.5, value: S.tool.radius, oninput: (e) => { S.tool.radius = Number(e.target.value) || 6; } })),
    toolButton(TOOL_BUTTONS.find((b) => b.id === 'undo'), { disabled: !canUndo, onclick: undoSceneEdit, hint: 'Ctrl+Z' })),
    TOOL_HINT[getLang()]?.[S.tool.name] && h('div', { class: 'hint tool-hint' }, TOOL_HINT[getLang()][S.tool.name]));
}
function renderFoot() {
  fill(footEl,
    h('button', { class: 'quiet' + (audio.isMuted() ? ' on' : ''), title: t('mute'), onclick: () => { audio.setMuted(!audio.isMuted()); renderFoot(); } }, audio.isMuted() ? t('mute') : '♪'),
    h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: audio.getMaster(), title: t('volume'), oninput: (e) => audio.setMaster(Number(e.target.value)) }),
    S.audioBlocked && h('button', { class: 'primary', onclick: () => { S.audioBlocked = false; audio.unlock(); renderFoot(); } }, t('unlock')),
    h('span', { class: 'spacer' }), sideToggle('dock'),
    h('button', { class: 'quiet', title: 'FR / EN', onclick: () => { setLang(getLang() === 'fr' ? 'en' : 'fr'); location.reload(); } }, getLang().toUpperCase()),
    isGM() ? gmNav() : h('button', { class: 'quiet', title: t('logout'), onclick: guard(async () => { await request('POST', `/api/t/${ROUTE.slug}/leave`); location.reload(); }) }, `${S.me.name} · ${t('logout')}`));
}
/** GM footer: jump to another table, or back to the GM home. */
function gmNav() {
  const sel = !S.mapMode && S.allTables.length > 1 && h('select', { title: t('tables'), onchange: (e) => location.assign('/admin/' + e.target.value) }, S.allTables.map((x) => h('option', { value: x.slug }, x.name)));
  if (sel) sel.value = S.table?.slug ?? '';
  return [sel, h('a', { class: 'quiet', href: '/admin' }, t('gmHome'))];
}

// The user's own icons (design-reference/icons) on the tabs, as in the plugin.
const TAB_ICON = { sheets: 'bio', notes: 'edit', journal: 'notes', rules: 'stats', comp: 'inventory', table: 'tab', system: 'settings', map: 'tab', stats: 'd20' };
// ROADMAP 3 §3.1: the journal tab is the GM's; players read the entries they may see in the compendium.
const tabList = () => (S.mapMode ? [['map', t('mapLibrary')]] : [['sheets', t('sheets')], ['notes', t('notesTab')], ...(isGM() ? [['journal', t('journal')]] : []), ['rules', t('rules')], ['comp', t('compendium')],
  ...(isGM() ? [['table', t('table')], ['sound', t('sound')], ['system', t('system')]] : []), ['stats', t('rollStats')]]); // 0.6.5: players have the roll statistics too (stat checks)
const tabLabel = (id) => tabList().find(([x]) => x === id)?.[1] ?? id;
/** What a tab needs when it comes into view. */
function enterTab(id) { if (id === 'system') S.draft = null; if (id === 'comp') refreshComp(); if (id === 'stats') loadRollStats(); }
/** Show a tab: bring its floating window to the front, or make it the docked one. */
function openTab(id) {
  if (floats.has(id)) { enterTab(id); renderPanel(id); raiseFloat(id); return; }
  if (dockFolded()) return popOut(id); // the left side is folded: the tab opens in a window (pass 5 §6.13)
  S.tab = id; enterTab(id); renderDock();
}
function renderDock() {
  const tabs = tabList();
  if (floats.has(S.tab)) S.tab = tabs.find(([id]) => !floats.has(id))?.[0] ?? S.tab; // the docked tab is never one that floats
  // Tabs never scroll: one line for players, two for the GM. The active one can be popped out into a floating window.
  fill(dockEl,
    h('nav', { class: 'tabs', style: `--cols:${tabColumns(tabs.length)}` }, tabs.map(([id, label]) => {
      const on = S.tab === id && !floats.has(id), floating = floats.has(id);
      return h('div', { class: 'tab' + (on ? ' on' : '') + (floating ? ' floating' : '') },
        h('button', { class: 'tab-main', title: floating ? `${label} (${t('floating')})` : label, 'data-float': S.mapMode ? null : id, onclick: () => openTab(id) }, TAB_ICON[id] && icon(TAB_ICON[id], 'ico tab-ico'), h('span', { class: 'tab-label' }, label)),
        on && !S.mapMode && h('button', { class: 'tab-pop', title: t('popOut'), onclick: () => popOut(id) }, '⧉'));
    })),
    panelEl, footEl,
    // the left side's inner edge (0.6.6): drawing the tabs again used to drop it, so the left side could not be resized like the chat
    resizeEdge('dock'));
  renderPanel(); renderFoot();
  if (sideModes.dock === 'dynamic') paneOf('dock')?.querySelector(':scope > .strip')?.replaceWith(dockStrip()); // which tabs float
}
const PANELS = () => ({ stats: statsPanel, map: mapPanel, sheets: sheetsPanel, notes: notesPanel, journal: journalPanel, rules: rulesPanel, table: tablePanel, sound: soundPanel, comp: compPanel, system: systemPanel });
/** Is this tab on screen (docked or floating)? */
const shownTab = (id) => (S.tab === id && !floats.has(id)) || floats.has(id);
const shown = (id) => shownTab(id) || [...floats.keys()].some((k) => k.startsWith(`sec:${id}:`)); // or one of its sections in a window (0.6.6)
/** Is this element inside the docked panel or a floating window? */
const inPanels = (el) => !!el && (panelEl.contains(el) || [...floats.values()].some((f) => f.body.contains(el)));
const typingIn = (root) => root.contains(document.activeElement) && /INPUT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.type !== 'checkbox';
/**
 * Draw the panels on screen: all of them, or only those showing tab "only". A floating window someone is typing in is left alone
 * (its own changes go through saves), unless force is set.
 */
function renderPanel(only = null, { force = false } = {}) {
  const panels = PANELS();
  if (!only || (only === S.tab && !floats.has(S.tab))) {
    panelEl.className = 'panel-' + S.tab;
    panelEl.replaceChildren(floats.has(S.tab) ? h('p', { class: 'hint pad' }, t('allFloating')) : panels[S.tab]());
  }
  for (const [id, f] of floats) {
    const target = floatTarget(id);
    if (only && only !== id && !(target.kind === 'section' && target.tab === only)) continue; // a tab's sections follow it
    if (!force && !only && typingIn(f.body)) continue;
    if (target.kind === 'section' && only && only !== id && typingIn(f.body)) continue;
    const top = f.body.scrollTop;
    f.body.className = 'float-body panel-' + (target.kind === 'sheet' ? 'sheets' : target.kind === 'section' ? target.tab : id);
    f.body.replaceChildren(target.kind === 'sheet' ? sheetFloat(target.actorId) : target.kind === 'section' ? sectionFloat(target) : panels[id]());
    f.body.scrollTop = top;
  }
}

// ------------------------------------------------------------------ floating tabs: any tab becomes a window (drag, resize, dock back)
// Position and size are remembered per tab in this browser (localStorage); open windows come back after a reload.
const floats = new Map(); // tab id -> { win, body }
let floatZ = 15;
const storage = () => { try { return window.localStorage; } catch { return null; } };
const floatStore = () => readJSON(storage(), 'floatTabs', {});
function saveFloat(id, patch) { const all = floatStore(); all[id] = { ...(all[id] ?? {}), ...patch }; writeJSON(storage(), 'floatTabs', all); layoutChanged(); }
function raiseFloat(id) { const f = floats.get(id); if (f) f.win.style.zIndex = String(nextFloatZ()); }
/** The z-index for the window brought to the front. Windows stay under menus, dialogs and messages (1000+): past 900 they are renumbered in order. */
function nextFloatZ() {
  if (floatZ >= 900) {
    const wins = [...document.querySelectorAll('.float-win')].sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
    floatZ = 15; for (const w of wins) w.style.zIndex = String(++floatZ);
  }
  return ++floatZ;
}
function placeFloat(win, r) { Object.assign(win.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }); }
function popOut(id, { remember = true } = {}) {
  const target = floatTarget(id), sheet = target.kind === 'sheet' ? actorById(target.actorId) : null;
  if (floats.has(id)) return raiseFloat(id);
  const section = target.kind === 'section' ? target : null; // a section of a tab in its own window (0.6.6)
  if (section ? !sectionAllowed(section) : target.kind === 'sheet' ? !sheet : !tabList().some(([x]) => x === id)) return; // a sheet this page can at least see, or a tab it has
  const title = sheet ? sheet.name : section ? sectionTitle(section) : tabLabel(id), ico = TAB_ICON[sheet ? 'sheets' : section ? section.tab : id];
  const body = h('div', { class: 'float-body' });
  const head = h('div', { class: 'float-head', title: t('foldHint') }, ico && icon(ico, 'ico tab-ico'), h('b', { class: 'grow float-title' }, title),
    sheet || section ? h('button', { class: 'quiet', title: section ? t('dockBack') : t('close'), onclick: () => { closeFloat(id); if (section) renderPanel(section.tab, { force: true }); } }, section ? '⇲' : '×')
      : h('button', { class: 'quiet', title: t('dockBack'), onclick: () => dockBack(id) }, '⇲'));
  const win = h('div', { class: 'float-win' + (sheet ? ' sheet-win' : '') + (section ? ' section-win' : ''), role: 'dialog', 'aria-label': title }, head, body);
  const saved = floatStore()[id];
  win.classList.toggle('folded', !!saved?.folded);
  // double click on the title bar: fold to the title bar only, and back
  head.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    const next = toggleFold(floatStore()[id]); saveFloat(id, { folded: next.folded }); win.classList.toggle('folded', next.folded);
  });
  const r = clampRect(saved ?? { x: 80 + floats.size * 30, y: 70 + floats.size * 30, w: 400, h: 560 }, innerWidth, innerHeight);
  placeFloat(win, r);
  floats.set(id, { win, body });
  document.body.append(win);
  raiseFloat(id);
  win.addEventListener('pointerdown', () => raiseFloat(id));
  // drag by the title bar
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault(); head.setPointerCapture(e.pointerId);
    const sx = e.clientX, sy = e.clientY, ox = win.offsetLeft, oy = win.offsetTop;
    // only the position: a folded window measures as its title bar, and writing that size made it unfold tiny
    const move = (ev) => { const r = clampRect({ x: ox + ev.clientX - sx, y: oy + ev.clientY - sy, w: win.offsetWidth, h: win.offsetHeight }, innerWidth, innerHeight); win.style.left = r.x + 'px'; win.style.top = r.y + 'px'; };
    const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); saveFloat(id, { x: win.offsetLeft, y: win.offsetTop }); };
    head.addEventListener('pointermove', move); head.addEventListener('pointerup', up);
  });
  // resize: the bottom-right corner (CSS resize); the new size is remembered
  new ResizeObserver(debounce(() => { const size = sizeToSave(win.classList.contains('folded'), win.offsetWidth, win.offsetHeight); if (size && floats.get(id)?.win === win) saveFloat(id, size); }, 300)).observe(win);
  if (remember) saveFloat(id, { ...r, open: true });
  if (sheet) return renderPanel(id, { force: true });
  if (section) { renderPanel(id, { force: true }); return renderPanel(section.tab, { force: true }); } // the docked tab leaves it out
  enterTab(id);
  renderDock();
}
/** Close a sheet's window (a tab's window docks back instead). */
function closeFloat(id) {
  const f = floats.get(id); if (!f) return;
  f.win.remove(); floats.delete(id); saveFloat(id, { open: false });
}
/**
 * Sections in their own windows (0.6.6): each section of the GM's sheet list (PCs, NPCs, Creatures) and each group of the compendium
 * ("items", "spells", "journal", "npcs", "pcs") opens alone in a window (⧉ on its title, or a middle click); the tab then leaves it out.
 */
const sectionAllowed = (sec) => tabList().some(([x]) => x === sec.tab) && (sec.tab === 'comp' ? COMP_SECTIONS.includes(sec.key) : sec.tab === 'sheets' && isGM() && SHEET_SECTIONS.includes(sec.key));
const sectionTitle = (sec) => `${tabLabel(sec.tab)} · ${sec.tab === 'sheets' ? sheetSectionTitle(sec.key) : compSectionTitle(sec.key)}`;
function sectionFloat(sec) {
  if (sec.tab === 'sheets') return h('div', { class: 'pad sheet-lists' }, sheetLists(sec.key));
  return h('div', { class: 'pad' }, compSectionOnly(sec.key));
}
/** The ⧉ of a section's title: its own window (not while it is already in one). */
const sectionPop = (tab, key) => { const id = sectionFloatId(tab, key); return !floats.has(id) && h('button', { type: 'button', class: 'quiet sec-pop', title: t('popOut'), 'aria-label': t('popOut'), onclick: (e) => { e.stopPropagation(); popOut(id); } }, '⧉'); };
/**
 * A middle click (0.6.6) on anything that opens in a window (a tab, a sheet, a section, a journal entry: elements marked data-float) opens
 * it in its window, like its ⧉. The browser's middle-click scrolling is kept off those elements.
 */
function openInWindow(key) {
  const j = /^journal:(\d+)$/.exec(key);
  if (j) { const e = S.journals.find((x) => x.id === Number(j[1])); if (e) openPopup('journal', e); return; }
  popOut(key);
}
document.addEventListener('mousedown', (e) => { if (e.button === 1 && e.target.closest?.('[data-float]')) e.preventDefault(); });
document.addEventListener('auxclick', (e) => {
  if (e.button !== 1) return;
  const el = e.target.closest?.('[data-float]'); if (!el?.dataset.float) return;
  e.preventDefault(); openInWindow(el.dataset.float);
});
// ---- the layout kept by the server (0.6.6): per table and per person (a player: their slot; the GM: their Remote-User, else the GMs'
// shared one). The browser keeps a copy (localStorage): the first time a table has none on the server, this browser's layout is sent.
let layoutReady = false, layoutTimer = 0;
function layoutPush() { clearTimeout(layoutTimer); layoutTimer = setTimeout(layoutFlush, 700); }
function layoutFlush() { // also when the page goes away: keepalive lets the request finish
  if (!layoutTimer || !layoutReady) return; layoutTimer = 0;
  fetch(`${ROUTE.gm ? '/admin/api/t/' : '/api/t/'}${ROUTE.slug}/layout`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ layout: pickLayout(storage()) }) }).catch(() => {});
}
addEventListener('pagehide', layoutFlush);
function layoutChanged() { if (!S.mapMode) layoutPush(); }
const layoutGet = (key, d) => readJSON(storage(), key, d);
const layoutSet = (key, v) => { writeJSON(storage(), key, v); layoutChanged(); };
async function loadLayout() {
  let r = null;
  try { r = await api('GET', '/layout'); } catch { /* the browser's layout, as before */ }
  if (r?.layout) applyLayout(storage(), r.layout);
  layoutReady = true;
  if (r && !r.layout) layoutPush(); // the first time: this browser's layout becomes this person's
  for (const k of Object.keys(sideModes)) sideModes[k] = (() => { try { return localStorage.getItem(k + 'Mode') === 'dynamic' ? 'dynamic' : 'pinned'; } catch { return 'pinned'; } })();
  applySideWidths();
}
/** A sheet in its own window: the same sheet as in the tab, read-only when this page can only view it. */
function sheetFloat(actorId) {
  const a = actorById(actorId);
  return a ? sheetView(a, { floating: true }) : h('p', { class: 'hint pad' }, t('empty'));
}
/** Redraw the windows showing this sheet (unless someone is typing in them), and rename them. */
function renderSheetFloats(a) {
  const id = sheetFloatId(a.id), f = floats.get(id); if (!f) return;
  const name = f.win.querySelector('.float-title'); if (name && name.textContent !== a.name) name.textContent = a.name;
  if (!typingIn(f.body)) renderPanel(id, { force: true });
}
function dockBack(id) {
  const f = floats.get(id); if (!f) return;
  f.win.remove(); floats.delete(id);
  saveFloat(id, { open: false });
  S.tab = id; enterTab(id); renderDock();
}
function restoreFloats() {
  if (S.mapMode) return;
  for (const [id, v] of Object.entries(floatStore())) if (v?.open) popOut(id, { remember: false });
}
// a folded window keeps the size it unfolds to (its style), not the size of its title bar
const floatSize = (win) => (win.classList.contains('folded') ? { w: parseFloat(win.style.width), h: parseFloat(win.style.height) } : { w: win.offsetWidth, h: win.offsetHeight });
addEventListener('resize', debounce(() => { for (const { win } of floats.values()) placeFloat(win, clampRect({ x: win.offsetLeft, y: win.offsetTop, ...floatSize(win) }, innerWidth, innerHeight)); }, 200));

// ------------------------------------------------------------------ the two sides (tabs on the left, chat on the right)
// "pinned": always open. "dynamic": a thin strip that opens on hover or focus (and, for the chat, shows new messages as bubbles).
const sideModes = { chat: 'pinned', dock: 'pinned' };
for (const k of Object.keys(sideModes)) { try { if (localStorage.getItem(k + 'Mode') === 'dynamic') sideModes[k] = 'dynamic'; } catch { /* no storage: pinned */ } }
const paneOf = (key) => (key === 'chat' ? chatPane : dockPane);
function setSideMode(key, mode) {
  sideModes[key] = mode;
  try { localStorage.setItem(key + 'Mode', mode); } catch { /* private window */ }
  layoutChanged();
  mountSide(key);
}
function sideToggle(key) {
  const pinned = sideModes[key] === 'pinned';
  return h('button', { class: 'quiet side-toggle', title: t(pinned ? (key === 'dock' ? 'dockFold' : 'paneToDynamic') : 'paneToPinned'), onclick: () => setSideMode(key, pinned ? 'dynamic' : 'pinned') },
    pinned ? (key === 'chat' ? '»' : '«') : '📌');
}
/**
 * The left side folded (pass 5 §6.13): a strip of tab icons. A click on an icon opens that tab in a window; the side opens again only
 * with its own button (», at the top of the strip), never on hover. (The map library has one tab: its icon unfolds the side.)
 */
const dockFolded = () => sideModes.dock === 'dynamic' && !S.mapMode;
function dockStrip() {
  return h('div', { class: 'strip dock-strip' },
    h('button', { type: 'button', class: 'quiet strip-unfold', title: t('dockUnfold'), 'aria-label': t('dockUnfold'), onclick: () => setSideMode('dock', 'pinned') }, '»'),
    tabList().map(([id, label]) => h('button', { type: 'button', class: 'strip-tab' + (floats.has(id) ? ' floating' : ''), title: S.mapMode ? label : `${label} — ${t('openWindow')}`, 'aria-label': label, 'data-float': S.mapMode ? null : id,
      onclick: () => (S.mapMode ? setSideMode('dock', 'pinned') : popOut(id)) }, TAB_ICON[id] ? icon(TAB_ICON[id], 'ico tab-ico') : h('span', { class: 'strip-letter' }, STRIP_GLYPH[id] ?? label[0]))));
}
const STRIP_GLYPH = { sound: '♪' }; // tabs without an icon of their own
/** Something that belongs to a side lives outside it for a moment (a "+" window, a slot menu, a dialog): keep the side open. */
const sideBusy = () => !!document.querySelector('.add-menu, .slot-menu, .modal');
function openSide(key, on) {
  const pane = paneOf(key); if (!pane) return;
  pane.classList.toggle('open', on);
  if (on && key === 'chat') { pane.querySelector('.unread')?.classList.add('hidden'); chatList.scrollTop = chatList.scrollHeight; bubbles.clear(); }
}
function mountSide(key) {
  const pane = paneOf(key); if (!pane) return;
  const dynamic = sideModes[key] === 'dynamic';
  // the chat is moved into the new frame: keep where it was scrolled (a moved element starts again at the top), at the bottom if it was there
  const keep = key === 'chat' && chatList?.isConnected ? (chatList.clientHeight ? chatScroll(chatList) : chatList._scroll ?? { bottom: true }) : null; // hidden (folded): where it was last read
  const strip = key === 'chat'
    ? h('div', { class: 'strip', title: t('chat') }, h('span', { class: 'strip-icon' }, '💬'), h('span', { class: 'unread hidden' }))
    : dockStrip();
  const wrap = key === 'chat' ? h('div', { class: 'chat-wrap side-wrap' }, h('div', { class: 'chat-head' }, h('b', {}, t('chat')), chatTools(), sideToggle('chat')), chatEl) : dockEl;
  pane.className = `side ${key === 'chat' ? 'right' : 'left'} ${dynamic ? 'dynamic' : 'pinned'}`;
  fill(pane, strip, wrap);
  wrap.querySelector(':scope > .resize-edge')?.remove(); wrap.append(resizeEdge(key));
  if (key === 'dock' && audio) renderFoot(); // its toggle lives in the footer (the first mount happens before audio exists)
  // the chat opens on hover or focus; the folded left side does not (its icons open windows, its » button unfolds it)
  const hover = key === 'chat' || S.mapMode;
  pane.onmouseenter = () => { if (hover && sideModes[key] === 'dynamic') openSide(key, true); };
  pane.onmouseleave = () => { if (sideModes[key] === 'dynamic' && !pane.contains(document.activeElement) && !sideBusy()) openSide(key, false); };
  pane.onfocusin = (e) => { if (sideModes[key] === 'dynamic' && (hover || !e.target.closest('.strip'))) openSide(key, true); };
  pane.onfocusout = () => setTimeout(() => { if (sideModes[key] === 'dynamic' && !pane.contains(document.activeElement) && !pane.matches(':hover') && !sideBusy()) openSide(key, false); }, 50);
  if (!dynamic) bubbles.clear();
  if (keep) { restoreChatScroll(chatList, keep); requestAnimationFrame(() => restoreChatScroll(chatList, keep)); } // again once the new width is laid out
}
const chatScroll = (el) => ({ top: el.scrollTop, bottom: chatAtBottom(el) });
const chatAtBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 80;
const restoreChatScroll = (el, k) => { el.scrollTop = k.bottom ? el.scrollHeight : k.top; };
// Side widths (ROADMAP 4 §3.1): drag the inner edge, remembered in this browser; a double click on the edge puts the default back.
const sideVar = (key) => (key === 'chat' ? '--chat-w' : '--dock-w');
function applySideWidths() {
  for (const key of ['dock', 'chat']) {
    const w = readJSON(globalThis.localStorage, key + 'Width', null);
    if (w) document.documentElement.style.setProperty(sideVar(key), w + 'px'); else document.documentElement.style.removeProperty(sideVar(key));
  }
}
applySideWidths();
function resizeEdge(key) {
  const edge = h('div', { class: 'resize-edge', title: t('resizeSide'), ondblclick: () => {
    try { localStorage.removeItem(key + 'Width'); } catch { /* not kept */ }
    layoutChanged(); applySideWidths(); map?.redraw();
  } });
  edge.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); edge.setPointerCapture(e.pointerId);
    const start = edge.parentElement.getBoundingClientRect().width, x0 = e.clientX;
    let w = start;
    edge.classList.add('on'); document.body.classList.add('resizing');
    const move = (ev) => { w = sideWidth(key, start, ev.clientX - x0, innerWidth); document.documentElement.style.setProperty(sideVar(key), w + 'px'); };
    const up = () => {
      edge.removeEventListener('pointermove', move); edge.removeEventListener('pointerup', up); edge.removeEventListener('pointercancel', up);
      edge.classList.remove('on'); document.body.classList.remove('resizing');
      if (Math.abs(w - start) >= 1) { writeJSON(globalThis.localStorage, key + 'Width', w); layoutChanged(); }
      clampFx();
    };
    edge.addEventListener('pointermove', move); edge.addEventListener('pointerup', up); edge.addEventListener('pointercancel', up);
  });
  return edge;
}
// Folded chat: each new message shows alone as a bubble for 5 s (each bubble its own timer). Hovering a bubble opens the whole chat.
const bubbles = createBubbles({ life: 5000, onExpire: (id) => bubblesEl?.querySelector(`[data-msg="${id}"]`)?.remove() });
function bubble(m) {
  if (sideModes.chat !== 'dynamic' || !chatPane || chatPane.classList.contains('open')) return;
  chatPane.querySelector('.unread')?.classList.remove('hidden');
  bubblesEl.querySelector(`[data-msg="${m.id}"]`)?.remove();
  add(bubblesEl, h('div', { class: 'bubble', 'data-msg': m.id, title: t('bubblePin'), onmouseenter: peekChat, onclick: (e) => { if (!e.target.closest('button, a')) pinChat(); } }, msgNode(m)));
  bubbles.add(m.id);
}
/** A click on a bubble of the folded chat pins the chat again (pass 5 §4.3). */
function pinChat() {
  sideModes.chat = 'pinned';
  try { localStorage.setItem('chatMode', 'pinned'); } catch { /* private window */ }
  layoutChanged();
  bubbles.clear(); bubblesEl.replaceChildren();
  mountSide('chat');
  if (chatList) chatList.scrollTop = chatList.scrollHeight;
}
/** Open the folded chat for as long as the pointer (or the focus) stays on it. Bubbles sit where the opened chat covers the map. */
function peekChat() {
  openSide('chat', true);
  const check = setInterval(() => {
    if (!chatPane.classList.contains('open')) return clearInterval(check);
    if (sideModes.chat === 'dynamic' && !chatPane.matches(':hover') && !chatPane.contains(document.activeElement) && !sideBusy()) { openSide('chat', false); clearInterval(check); }
  }, 700);
}

// ------------------------------------------------------------------ chat
function buildChat() {
  chatList = h('div', { class: 'chat-list' });
  chatList.addEventListener('scroll', () => { if (chatList.clientHeight) { chatList._scroll = chatScroll(chatList); if (chatList.scrollTop < 80) loadOlderChat(); } }, { passive: true }); // the last place it was read at; near the top: older messages
  chatWho = h('select', { class: 'who', title: t('speakingAs'), onchange: (e) => { S.actorId = Number(e.target.value) || null; localStorage.setItem('speakAs', S.actorId ?? ''); } });
  chatInput = h('textarea', { class: 'chat-input', rows: 1, placeholder: isGM() ? t('chatHintGm') : t('chatHint'), maxlength: 6000 });
  const sugg = h('div', { class: 'suggest hidden' });
  const hist = []; let hi = 0, opts = [], active = 0;
  const grow = () => { chatInput.style.height = 'auto'; chatInput.style.height = Math.min(chatInput.scrollHeight, 180) + 'px'; };
  // "@" for the GM: suggest sheet names (they may contain spaces) and "mj" for narration
  const mention = () => { const pos = chatInput.selectionStart, m = /(^|\s)@([^@\n]{0,40})$/.exec(chatInput.value.slice(0, pos)); return m ? { start: pos - m[2].length - 1, end: pos, q: m[2].toLowerCase() } : null; };
  const showSugg = () => {
    const mq = isGM() && mention();
    // a sheet is mentioned by its alias (no spaces); typing part of its name finds it too
    opts = mq ? [{ name: 'mj', label: t('narrator') }, ...S.actors.filter((a) => a.alias).map((a) => ({ name: a.alias, label: a.name !== a.alias ? a.name : '', avatar: a.data.token || a.data.portrait }))]
      .filter((o) => o.name.toLowerCase().startsWith(mq.q) || (o.label && matchesSearch(o.label, mq.q))).slice(0, 8) : [];
    active = Math.min(active, Math.max(0, opts.length - 1));
    sugg.classList.toggle('hidden', !opts.length);
    fill(sugg, opts.map((o, i) => h('button', { type: 'button', class: i === active ? 'on' : '', onmousedown: (e) => { e.preventDefault(); pick(o); } },
      o.avatar ? h('img', { class: 'chat-avatar', src: o.avatar, alt: '' }) : h('span', { class: 'chat-avatar none' }, '@'), h('b', {}, o.name), o.label && h('span', { class: 'dim' }, o.label))));
  };
  const pick = (o) => {
    const mq = mention(); if (!mq) return;
    chatInput.value = chatInput.value.slice(0, mq.start) + '@' + o.name + ' ' + chatInput.value.slice(mq.end);
    const caret = mq.start + o.name.length + 2; chatInput.setSelectionRange(caret, caret); opts = []; showSugg(); grow();
  };
  chatInput.addEventListener('input', () => { grow(); active = 0; showSugg(); typingNow(!!chatInput.value.trim()); });
  chatInput.addEventListener('blur', () => setTimeout(() => sugg.classList.add('hidden'), 100));
  chatInput.addEventListener('keydown', async (e) => {
    if (opts.length && !sugg.classList.contains('hidden')) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { active = (active + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length; showSugg(); e.preventDefault(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { pick(opts[active]); e.preventDefault(); return; }
      if (e.key === 'Escape') { opts = []; sugg.classList.add('hidden'); return; }
    }
    if (e.key === 'ArrowUp' && hist.length && !chatInput.value) { hi = Math.max(0, hi - 1); chatInput.value = hist[hi]; grow(); e.preventDefault(); return; }
    if (e.key !== 'Enter' || e.shiftKey) return; // Shift+Enter: new line (a whole scene in one message)
    e.preventDefault();
    const text = chatInput.value.trim(); if (!text) return;
    if (isGM() && onlyMentions(text, S.actors.map((a) => a.alias))) return toast(t('onlyMention'), false); // who speaks, but nothing said: kept, not sent
    hist.push(text); hi = hist.length; chatInput.value = ''; grow();
    typingNow(false, true); // the server ends it when the message arrives
    await doRoll(text);
  });
  typingEl = h('div', { class: 'typing', 'aria-live': 'polite' });
  // the multiplier's suggestions next to "Apply" (pass 5 §5.2)
  const mults = h('datalist', { id: 'apply-mults' }, [['0', 'multImmune'], ['0.5', 'multResist'], ['1', 'multNormal'], ['2', 'multWeak']].map(([v, k]) => h('option', { value: v, label: t(k) })));
  chatEl = h('div', { class: 'chat' }, mults, chatList, typingEl, h('div', { class: 'chat-bar' }, sugg, chatWho, chatInput));
  new ResizeObserver(() => clampFx()).observe(chatList); // the width and the text size decide what overflows
  applyChatScale();
}

// ---- chat settings, remembered in this browser (ROADMAP 4 §2.2, §2.3): text size and the new-message sound
const CHAT_SCALES = [0.85, 1, 1.15, 1.3, 1.5, 1.75];
const chatPrefs = { scale: readJSON(globalThis.localStorage, 'chatScale', 1), sound: readJSON(globalThis.localStorage, 'chatSound', true), time: readJSON(globalThis.localStorage, 'chatTime', false),
  dingVol: Math.min(1, Math.max(0, Number(readJSON(globalThis.localStorage, 'dingVolume', 0.7)))) }; // notifications, apart from the music (pass 5 §4.8)
const applyChatScale = () => document.documentElement.style.setProperty('--chat-scale', String(chatPrefs.scale));
const applyChatTime = () => document.documentElement.classList.toggle('chat-times', !!chatPrefs.time);
applyChatTime();
/** The time a message was sent (shown when the chat's 🕑 is on). */
const stamp = (m) => h('time', { class: 'ts', datetime: new Date(m.ts).toISOString(), title: new Date(m.ts).toLocaleString(getLang()) }, stampText(m.ts, Date.now(), getLang()));
function chatTools() {
  const step = (dir) => () => {
    const i = CHAT_SCALES.findIndex((s) => s >= chatPrefs.scale - 0.001), next = CHAT_SCALES[Math.min(CHAT_SCALES.length - 1, Math.max(0, (i < 0 ? 1 : i) + dir))];
    chatPrefs.scale = next; writeJSON(globalThis.localStorage, 'chatScale', next); applyChatScale(); clampFx();
  };
  const bell = h('button', { class: 'quiet', title: t('chatSoundHint'), 'aria-pressed': String(chatPrefs.sound), onclick: () => {
    chatPrefs.sound = !chatPrefs.sound; writeJSON(globalThis.localStorage, 'chatSound', chatPrefs.sound);
    bell.textContent = chatPrefs.sound ? '🔔' : '🔕'; bell.setAttribute('aria-pressed', String(chatPrefs.sound));
  } }, chatPrefs.sound ? '🔔' : '🔕');
  return h('span', { class: 'chat-tools' },
    h('button', { class: 'quiet', title: t('chatSmaller'), 'aria-label': t('chatSmaller'), onclick: step(-1) }, 'A−'),
    h('button', { class: 'quiet', title: t('chatBigger'), 'aria-label': t('chatBigger'), onclick: step(1) }, 'A+'),
    // the time of each message (pass 5 §4.2), shown or not, remembered in this browser
    h('button', { class: 'quiet' + (chatPrefs.time ? ' on' : ''), title: t('chatTimeHint'), 'aria-label': t('chatTimeHint'), 'aria-pressed': String(chatPrefs.time), onclick: (e) => {
      chatPrefs.time = !chatPrefs.time; writeJSON(globalThis.localStorage, 'chatTime', chatPrefs.time); applyChatTime();
      e.currentTarget.classList.toggle('on', chatPrefs.time); e.currentTarget.setAttribute('aria-pressed', String(chatPrefs.time));
    } }, '🕑'), bell,
    h('input', { type: 'range', class: 'ding-vol', min: 0, max: 1, step: 0.05, value: chatPrefs.dingVol, title: t('dingVolume'), 'aria-label': t('dingVolume'),
      oninput: (e) => { chatPrefs.dingVol = Number(e.target.value); writeJSON(globalThis.localStorage, 'dingVolume', chatPrefs.dingVol); },
      onchange: () => { const was = chatPrefs.sound; chatPrefs.sound = true; dingLast = -Infinity; ding(); chatPrefs.sound = was; } }), // let go: hear it
    isGM() && !S.mapMode && h('a', { class: 'button quiet', href: `/admin/api/t/${ROUTE.slug}/chat/export`, download: '', title: t('chatExportHint'), 'aria-label': t('chatExportHint') }, '⇩'));
}
/**
 * A short soft "ding", made on the spot (no sound file), for every message from someone else. Dings that come close together (several
 * messages in a row) are played one after the other (dingStart), not on top of each other, where they sounded like a single one.
 * The audio context is opened at the first click or key (browsers keep a context made without one silent, then played the waiting
 * dings all at once when it woke up).
 */
let dingCtx = null, dingLast = -Infinity;
const dingUnlock = () => { try { dingCtx ??= new AudioContext(); if (dingCtx.state === 'suspended') dingCtx.resume().catch(() => {}); } catch { /* no audio */ } };
for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, dingUnlock, { capture: true, passive: true });
async function ding() {
  if (!chatPrefs.sound || !chatPrefs.dingVol) return;
  try {
    dingCtx ??= new AudioContext();
    if (dingCtx.state !== 'running') { await dingCtx.resume(); if (dingCtx.state !== 'running') return; } // not allowed yet: no sound, no backlog
    const t0 = dingStart(dingCtx.currentTime, dingLast);
    if (t0 - dingCtx.currentTime > 1.5) return; // a burst: enough dings queued
    dingLast = t0;
    const o = dingCtx.createOscillator(), g = dingCtx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(880, t0); o.frequency.exponentialRampToValueAtTime(1320, t0 + 0.08);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.2 * chatPrefs.dingVol), t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.35);
    o.connect(g).connect(dingCtx.destination); o.start(t0); o.stop(t0 + 0.4);
  } catch { /* no sound here */ }
}

// ---- "X is typing…" (ROADMAP 4 §2.4): one event when this page starts typing, one when it stops (4 s without a key, or the text is sent)
let typingEl, typingOn = false, typingIdle = 0;
const typers = new Map(); // other pages: key -> { name, color, timer }
function typingNow(on, silent = false) {
  clearTimeout(typingIdle);
  if (on) typingIdle = setTimeout(() => typingNow(false), 4000);
  if (on === typingOn) return;
  typingOn = on;
  if (!silent) api('POST', '/typing', { on }).catch(() => {});
}
function onTyping(ev) {
  if (ev.key === CLIENT_ID) return;
  clearTimeout(typers.get(ev.key)?.timer);
  if (ev.on) typers.set(ev.key, { name: ev.name, color: ev.color, timer: setTimeout(() => { typers.delete(ev.key); renderTyping(); }, 60_000) }); // in case the stop is lost
  else typers.delete(ev.key);
  renderTyping();
}
function renderTyping() {
  if (!typingEl) return;
  const names = [...new Set([...typers.values()].map((x) => x.name))];
  fill(typingEl, names.length ? t(names.length > 1 ? 'typingMany' : 'typingOne').replace('{names}', names.join(', ')) : '');
}
function renderChatWho() {
  chatWho.replaceChildren(h('option', { value: '' }, t('noChar')), ...S.actors.filter((a) => a.perm === 'edit').map((a) => h('option', { value: a.id }, a.name)));
  chatWho.value = S.actorId ?? '';
}
/** Scrolled up to the top: the older messages, by pages, down to the very first (pass 5 §4.1). What was on screen stays where it was. */
let loadingOlder = false;
const loadOlderChat = guard(async () => {
  if (loadingOlder || !S.chatMore || !S.chat.length) return;
  loadingOlder = true;
  try {
    const r = await api('GET', `/chat?before=${S.chat[0].id}`);
    const have = new Set(S.chat.map((m) => m.id)), older = r.messages.filter((m) => !have.has(m.id));
    S.chatMore = r.more;
    if (!older.length) return;
    const fromBottom = chatList.scrollHeight - chatList.scrollTop;
    S.chat.unshift(...older); renderChat();
    chatList.scrollTop = chatList.scrollHeight - fromBottom;
  } finally { loadingOlder = false; }
});
const doRoll = guard(async (text, actorId = S.actorId, extra = {}) => {
  const m = await api('POST', '/chat', { text, actorId, ...extra });
  upsert(S.chat, m); renderChat();
  return m;
});
/** The selected token a roll button rolls for (0.6.5): the first selected token that has a sheet (journal entries have none). */
const selectedSheetToken = () => [...S.selected].map((id) => S.tokens.find((x) => x.id === id)).find((tk) => tk?.actorId != null && tk.journalId == null);
/**
 * A roll button (a description, the journal, the chat, the rules...; 0.6.5): with the stats of the selected token's sheet when a token is
 * selected and this page may edit its sheet (the server checks it again), else as before (the sheet given, else who speaks).
 */
const buttonRoll = (text, actorId = S.actorId) => {
  const tok = selectedSheetToken();
  if (!tok) return doRoll(text, actorId);
  if (!isGM() && actorById(tok.actorId)?.perm !== 'edit') return toast(t('rollNotYourToken'));
  return doRoll(text, null, { tokenId: tok.id });
};
/** Two messages in a row from the same person speaking as the same character (within 5 minutes): the second one does not repeat the token. */
const sameSpeaker = (a, b) => !!a && !!b && a.userId === b.userId && (a.actorId ?? null) === (b.actorId ?? null) && a.whisper === b.whisper
  && ['text', 'roll'].includes(a.body.t) && ['text', 'roll'].includes(b.body.t) && Math.abs((b.ts ?? 0) - (a.ts ?? 0)) < 300_000;
function renderChat() {
  const stick = chatAtBottom(chatList);
  fill(chatList, S.chatMore ? h('button', { class: 'quiet older', onclick: loadOlderChat }, t('olderMessages')) : S.chat.length > 0 && h('div', { class: 'chat-start dim' }, t('chatStart')),
    ...S.chat.map((m, i) => msgNode(m, sameSpeaker(S.chat[i - 1], m))));
  if (stick) chatList.scrollTop = chatList.scrollHeight;
  clampFx();
}
const GM_COLOR = '#ff9a4d';
/** The colour of whoever sent a message: the player's colour, the GM's orange. */
const senderColor = (m) => (m.byGm ? GM_COLOR : userById(m.userId)?.color ?? '#eba5ff');
// the speaker's token (about 48 px, follows the chat text size), ringed with the player's colour; "gap" keeps the column of a grouped message
const avatarEl = (src, color, gap = false, actorId = null) => {
  if (!src) return h('span', { class: 'chat-avatar none' });
  const img = h('img', { class: 'chat-avatar' + (gap ? ' gap' : ''), src, alt: '', style: color ? `--ring:${color}` : null });
  return !gap && hiddenFor(actorId, 'image') ? h('span', { class: 'chat-pic', title: t('imageHidden') }, img, h('span', { class: 'mask-o', 'aria-label': t('imageHidden') }, 'Ø')) : img;
};
/**
 * The GM's sign that a sheet's name or picture is hidden from players (pass 5 §4.7): a small crossed eye next to what is hidden, in the
 * chat and the pop-ups. Never for players (their page gets "???" and the default picture instead).
 */
/**
 * GM only: an NPC whose name or picture is hidden from players (0.6.4: no more crossed eye, which broke the line): the name is struck
 * through, the picture wears a discreet "Ø". Players never see either.
 */
const hiddenFor = (actorId, what) => { const a = isGM() && actorId && actorById(actorId); return !!a && !!a.data?.[what === 'name' ? 'hideName' : 'hideImage']; };
const nameEl = (actorId, text, attrs = {}) => (hiddenFor(actorId, 'name')
  ? h('b', { ...attrs, class: 'masked-name', title: t('nameHidden') }, text) : h('b', attrs, text));
const pictureOf = (actorId) => { const a = actorId && actorById(actorId); return a ? a.data.token || a.data.portrait || null : null; };
/** "Gwen (Sam)": the player's name next to the character; nothing for the GM. */
const playerTag = (m) => (!m.byGm && m.actorId && m.userName ? h('span', { class: 'dim' }, ` (${m.userName})`) : null);
function msgNode(m, cont = false) {
  const b = m.body, color = senderColor(m), del = isGM() && h('button', { class: 'x', title: t('del'), onclick: guard(() => api('DELETE', '/chat/' + m.id)) }, '×');
  const whisper = m.whisper && h('em', { class: 'whisper' }, ' → ' + t('gm'));
  if (b.t === 'info' && b.rest) return restNode(m, b, del);
  if (b.t === 'info') return h('div', { class: 'msg info' + (b.cast?.cancelled ? ' cancelled' : '') }, stamp(m), b.cast?.name != null ? (b.cast.cancelled ? h('s', {}, castText(b.cast)) : castText(b.cast)) : b.text,
    b.cast?.cancelled && h('span', { class: 'dim' }, ' ' + t('castCancelled')), del);
  if (b.t === 'narration') return h('div', { class: 'msg narration' }, stamp(m), whisper,
    b.parts.map((p) => (p.narration ? h('p', { class: 'narr' }, inline(p.text, (c) => buttonRoll(c)))
      : h('div', { class: 'said' }, avatarEl(p.avatar ?? pictureOf(p.actorId), p.ring ?? color, false, p.actorId), nameEl(p.actorId, p.name), h('div', { class: 'body' }, inline(p.text, (c) => buttonRoll(c)))))), del);
  if (b.t === 'text') {
    const who = b.name ?? (m.actorId && actorById(m.actorId)?.name);
    return h('div', { class: 'msg said' + (cont ? ' cont' : '') }, avatarEl(b.avatar ?? pictureOf(m.actorId), b.ring ?? color, cont, m.actorId),
      !cont && h('div', { class: 'msg-head' }, nameEl(m.actorId, who || m.userName, { style: `color:${color}` }), who && playerTag(m), whisper, stamp(m)),
      h('div', { class: 'body' }, cont && stamp(m), inline(b.text, (c) => buttonRoll(c))), del);
  }
  return rollCard(m, b, del, cont);
}
/** "Gwen uses Fire (1 mana) [Focus]" (0.6.4: "uses", in the page's language; it said "casts" in English). */
const castText = (c) => t('spellUsed').replace('{name}', c.name).replace('{spell}', c.spell).replace('{cost}', !c.cost || c.cost === 'free' ? t('costFree') : c.cost)
  + (c.stat ? ` [${c.stat}]` : c.armed ? ` [${t('armed')}]` : '');
/** A rest (pass 5 §6.14): "Gwen regained 12 HP and 5 mana and is now at full", with ↶ undo for whoever may edit the sheet (the server checks). */
function restNode(m, b, del) {
  const a = m.actorId && actorById(m.actorId), canUndo = !b.rest.undone && (isGM() || a?.perm === 'edit');
  const text = t('restDone').replace('{name}', b.name ?? a?.name ?? m.userName).replace('{hp}', b.rest.hp).replace('{mp}', b.rest.mp);
  return h('div', { class: 'msg info rest' + (b.rest.undone ? ' undone' : '') }, stamp(m), h('img', { class: 'tool-ico small', src: iconUrl('bed'), alt: '' }), ' ', text,
    b.rest.undone && h('span', { class: 'dim' }, ' ' + t('restUndone')),
    canUndo && h('button', { type: 'button', class: 'quiet undo', title: t('restUndoHint'), onclick: guard(async () => { upsert(S.chat, await api('POST', `/chat/${m.id}/rest-undo`)); renderChat(); }) }, '↶ ' + t('undo')),
    del);
}
// ---- a spell's effect on its roll card (ROADMAP 4 §2.1): at most 5 lines shown, "See more" opens it for good
const openFx = new Set(); // message ids whose effect is open
function spellFx(m, b) {
  const a = m.actorId && actorById(m.actorId), as = isGM() || a?.perm === 'edit' ? m.actorId : undefined; // its buttons roll as that sheet when allowed
  const open = openFx.has(m.id);
  const text = h('div', { class: 'spell-fx' + (open ? ' open' : ''), 'data-msg': m.id }, markdown(b.spell.effect || '', (c) => buttonRoll(c, as))); // Markdown, as on the sheet (pass 5 §6.11)
  const more = !open && h('button', { type: 'button', class: 'quiet see-more hidden', onclick: () => {
    const stick = chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < 80; // at the bottom: stay there
    openFx.add(m.id); text.classList.add('open'); text.classList.remove('clamped'); more.remove();
    if (stick) chatList.scrollTop = chatList.scrollHeight;
  } }, t('seeMore'));
  return h('div', { class: 'spell-box' }, h('div', { class: 'spell-name' }, '✦ ', b.spell.name), text, more);
}
/** Show "See more" only where the effect really runs past its 5 lines (they depend on the chat's width and text size). */
let clampFrame = 0;
function clampFx() {
  if (clampFrame) return;
  clampFrame = requestAnimationFrame(() => {
    clampFrame = 0;
    for (const el of document.querySelectorAll('.spell-fx:not(.open)')) {
      const over = el.scrollHeight > el.clientHeight + 1;
      el.classList.toggle('clamped', over);
      el.parentElement?.querySelector('.see-more')?.classList.toggle('hidden', !over);
    }
  });
}
function rollCard(m, b, del, cont = false) {
  const mine = m.userId === S.me.id, ownsActor = m.actorId && actorById(m.actorId)?.perm === 'edit';
  const check = b.kind === 'stat', cancelled = !!b.cast?.cancelled;
  return h('div', { class: 'msg roll' + (cont ? ' cont' : '') + (cancelled ? ' cancelled' : '') },
    h('div', { class: 'roll-head' },
      h('span', { class: 'msg-head' }, !cont && avatarEl(b.avatar ?? pictureOf(m.actorId), b.ring ?? senderColor(m), false, m.actorId), nameEl(m.actorId, b.actorName), playerTag(m), ' · ', rollHeading(b), m.whisper && h('em', { class: 'whisper' }, ' → ' + t('gm')), stamp(m)),
      del),
    h('div', { class: 'formula' }, `${b.count > 1 ? b.count + '× ' : ''}${b.annotated ?? b.formula}${b.rerolls ? ` · ↻${b.rerolls}` : ''}`),
    // every earlier attempt, oldest first, one line each, struck through and small, between the formula and the result
    rerollHistory(b).map((att) => h('div', { class: 'was-line', title: t('originalRoll') }, att.map((o, i) => [i > 0 && ' · ', h('s', { class: 'was' }, String(o.total), o.outcome ? ` ${t(o.outcome)}` : '')]))),
    b.results.map((r, i) => h('div', { class: 'res ' + (r.outcome ?? '') },
      h('span', { class: 'dice' }, r.dice.filter((d) => d.results.length).map((d) => h('span', { class: 'dgroup', title: `${d.count}d${d.faces}` }, d.results.map((v) => h('span', { class: 'die' + (d.faces === 20 && (v === 1 || v === 20) ? (v === 1 ? ' nat1' : ' nat20') : '') }, v))))),
      h('span', { class: 'total' }, r.total),
      r.target != null && h('span', { class: 'target' }, (check ? '≤ ' : '/ ') + r.target),
      r.outcome && h('span', { class: 'badge ' + r.outcome }, t(r.outcome)))),
    b.talents && h('div', { class: 'formula' }, `${t('talents')} : ${b.talents.names.join(', ')} (${signed(b.talents.total)})`),
    b.count > 1 && h('div', { class: 'sum' }, 'Σ ', b.sum),
    b.spell && spellFx(m, b), // success or failure, the spell's effect and its roll buttons
    cancelled && h('div', { class: 'cast-cancelled' }, t('castCancelled')), // 0.6.5: the cast was cancelled, its cost given back
    !cancelled && h('div', { class: 'roll-actions' },
      h('button', { title: mine && (ownsActor || (isGM() && !m.actorId)) ? '' : t('favorFromTokenHint'), onclick: rerollWithFavor(m, mine && ownsActor) }, '↻ ' + t('reroll')),
      isGM() && h('button', { title: t('freeRerollHint'), onclick: guard(() => api('POST', `/chat/${m.id}/reroll`, { free: true })) }, '↻ ' + t('freeReroll')),
      // 0.6.5: the GM undoes the last reroll (its favor goes back to the sheet that paid it); one click per reroll, down to the first roll
      isGM() && b.rerollUndo > 0 && h('button', { title: t('undoRerollHint'), onclick: guard(() => api('POST', `/chat/${m.id}/reroll-undo`)) }, '↶ ' + t('undoReroll')),
      // 0.6.5: cancel a spell's cast: its cost goes back to the sheet that paid it, once (the caster and the GM; the server checks)
      b.cast && (isGM() || mine) && h('button', { title: t('cancelCastHint'), onclick: guard(async () => { if (!(await ask(t('cancelCastConfirm')))) return; await api('POST', `/chat/${m.id}/cast-cancel`); }) }, '⊘ ' + t('cancelCast')),
      ['damage', 'heal', 'theal', 'mana'].includes(b.kind) && (isGM() || canTargetSelection() || (ownsActor && b.kind !== 'damage')) && [
        h('button', { class: 'primary', onclick: applyRoll(m) }, t('apply') + (selectedIds().length ? ` (${selectedIds().length})` : '')), applyOptions(m)]),
    (b.applied ?? []).map((a) => h('div', { class: 'applied' + (a.undone ? ' undone' : '') }, `${a.name}: `, appliedText(a),
      a.id && !a.undone && actorById(a.actorId)?.perm === 'edit' && // the server checks it too: players undo on their own sheets only
        h('button', { class: 'undo', title: t('undoApply'), onclick: guard(() => api('POST', `/chat/${m.id}/undo`, { entryId: a.id })) }, '↶'))));
}
/**
 * Reroll for a favor (pass 5 §5.3). Your own roll: its character pays. Someone else's roll (or one with no character): the sheet of the
 * token you selected pays, if you may edit it; otherwise a clear message and nothing is spent (the server checks it too).
 */
const rerollWithFavor = (m, ownPays) => guard(async () => {
  // the GM like the players (0.6.4): their own roll costs its character's favor (free with none), anyone else's the selected token's
  if (ownPays || (isGM() && m.byGm && !m.actorId)) return api('POST', `/chat/${m.id}/reroll`);
  const sel = selectedIds().map((id) => S.tokens.find((x) => x.id === id)).filter(Boolean);
  if (sel.length !== 1) return toast(t(sel.length ? 'favorOneToken' : 'favorNeedsToken'));
  const a = sel[0].actorId && actorById(sel[0].actorId);
  if (!a || a.perm !== 'edit') return toast(t('favorNotYours'));
  if ((a.data.fav?.cur ?? 0) < 1) return toast(t('favorNone').replace('{name}', a.name));
  await api('POST', `/chat/${m.id}/reroll`, { payerTokenId: sel[0].id });
});
/** The selected tokens that are not journal entries (a pin is never a target, nor pays a favor). */
const selectedIds = () => [...S.selected].filter((id) => S.tokens.find((x) => x.id === id)?.journalId == null);
/** Players apply to the selected tokens only when every one of them is theirs (edit right on the linked sheet). */
const canTargetSelection = () => selectedIds().length > 0 && selectedIds().every((id) => { const tk = S.tokens.find((x) => x.id === id); return tk?.actorId && actorById(tk.actorId)?.perm === 'edit'; });
const applyRoll = (m) => guard(async () => {
  const tokenIds = selectedIds(), o = applyOpts.get(m.id) ?? {};
  if (!tokenIds.length && !(m.body.kind !== 'damage' && m.actorId)) return toast(t('noTarget'), false);
  const mult = o.mult === undefined || o.mult === '' ? 1 : Number(String(o.mult).replace(',', '.'));
  if (!Number.isFinite(mult) || mult < 0) return toast(t('badMult'));
  await api('POST', `/chat/${m.id}/apply`, { tokenIds, mult, ignoreDefense: !!o.raw });
});
/**
 * Next to "Apply" (pass 5 §5.2), one compact line: a multiplier (× 1 by default; suggestions 0 immune, 0.5 resistant, 1, 2 weak spot) and,
 * for damage that a defense reduces, "ignores defenses". Kept per card while the page is open.
 */
const applyOpts = new Map(); // message id -> { mult, raw }
function applyOptions(m) {
  const o = applyOpts.get(m.id) ?? {}, b = m.body, save = (patch) => applyOpts.set(m.id, { ...(applyOpts.get(m.id) ?? {}), ...patch });
  return h('span', { class: 'apply-opts' },
    h('label', { title: t('multHint') }, '×', h('input', { type: 'text', inputmode: 'decimal', class: 'mult', list: 'apply-mults', value: o.mult ?? '1', size: 3, 'aria-label': t('multHint'), oninput: (e) => save({ mult: e.target.value.trim() }) })),
    b.kind === 'damage' && b.dtype !== 'true' && h('label', { class: 'check', title: t('ignoreDefHint') }, h('input', { type: 'checkbox', checked: !!o.raw, onchange: (e) => save({ raw: e.target.checked }) }), t('ignoreDef')));
}
function appliedText(a) {
  if (a.note) return a.note;
  const extra = `${a.mult !== undefined && a.kind !== 'damage' ? ` (×${a.mult})` : ''}${a.noDefense ? ` · ${t('ignoreDef')}` : ''}`;
  return appliedCore(a) + extra;
}
function appliedCore(a) {
  if (a.kind === 'damage') {
    // "took 25 damage (20−5 + 15−5)": the total, then each roll and the armor taken off it
    return `${damageText(a, (n) => t('tookDamage').replace('{n}', n))}${a.tempLost ? ` (${a.tempLost} ${t('temp').toLowerCase()})` : ''}${a.mpLost ? `, −${a.mpLost} ${t('mp')}` : ''}${a.ko ? ' · KO' : ''}`;
  }
  if (a.kind === 'heal') return `+${a.healed} ${t('hp')}`;
  if (a.kind === 'theal') return `+ ${t('temp')} → ${a.temp}`;
  return `+${a.restored} ${t('mp')}`;
}

// ------------------------------------------------------------------ sheets
let saveTimer;
const openTalents = new WeakSet(); // talents whose description is unfolded
const saveActor = (a) => { pending.add(a.id); clearTimeout(saveTimer); saveTimer = setTimeout(() => saveNow(a), 350); };
// Saves run one after another: each one must send the HP / mana / favors the previous one got back from the server.
let saveChain = Promise.resolve();
const saveNow = (a) => { clearTimeout(saveTimer); const p = saveChain.then(() => sendSave(a)); saveChain = p; return p; };
const sendSave = guard(async (a) => {
  const sent = { hp: a.data.hp.cur, mp: a.data.mp.cur, fav: a.data.fav.cur };
  const res = await api('PATCH', '/actors/' + a.id, { name: a.name, data: a.data });
  // The server moves current values when a maximum changes (level, stats, gear); take them unless the user typed a new one meanwhile.
  for (const k of ['hp', 'mp', 'fav']) {
    if (a.data[k].cur !== sent[k] || res.data[k].cur === sent[k]) continue;
    a.data[k].cur = res.data[k].cur;
    for (const input of $$(`[data-sheet="${a.id}"] [data-r="${k}"]`)) if (document.activeElement !== input) input.value = res.data[k].cur;
  }
  for (const k of ['talents', 'spells', 'items']) a.data[k].forEach((x, i) => { if (!x.id) x.id = res.data[k][i]?.id ?? ''; });
  a.data.items.forEach((x) => { if (x._k && x.id && S.openItems.has(x._k)) S.openItems.add(x.id); }); // a new card stays open once it has its real id
  if (res.alias !== undefined) a.alias = res.alias; // a rename moves an automatic alias
  a.computed = res.computed; pending.delete(a.id); patchComputed(a); map.redraw(); renderChatWho();
  // the same sheet may be open twice (tab and window): the view not being typed in catches up
  renderSheetFloats(a);
  if (shown('sheets') && S.sheetId === a.id && !floats.has('sheets') && !typingIn(panelEl)) renderPanel('sheets');
});
const cget = (a, path) => path.split('.').reduce((o, k) => o?.[k], a.computed);
function patchComputed(a) {
  $$(`[data-sheet="${a.id}"] [data-c]`).forEach((el) => {
    el.textContent = cget(a, el.dataset.c) ?? 0;
    if (el.dataset.c === 'points.spent') el.classList.toggle('over', a.computed.points.spent > a.computed.points.budget);
  });
}
const C = (a, path) => h('span', { class: 'c', 'data-c': path }, cget(a, path) ?? 0);

function field(a, obj, key, kind = 'text', attrs = {}) {
  if (kind === 'bool') return h('input', { type: 'checkbox', checked: !!obj[key], onchange: (e) => { obj[key] = e.target.checked; saveActor(a); } });
  const tag = kind === 'area' ? 'textarea' : 'input';
  const props = { ...attrs, value: obj[key] ?? '', oninput: (e) => { obj[key] = kind === 'int' ? Number(e.target.value) || 0 : e.target.value; saveActor(a); } };
  if (tag === 'input') Object.assign(props, kind === 'int' ? { type: 'number', step: attrs.step ?? 1 } : { type: 'text' });
  return h(tag, props);
}
const statIndex = () => { const m = new Map(); for (const s of S.system.stats) [s.id, ...s.aliases].forEach((n) => m.set(n, s.id)); return m; };

function sheetsPanel() {
  const a = S.sheetId && actorById(S.sheetId);
  if (a) return sheetView(a);
  return h('div', { class: 'pad' },
    isGM() && h('button', { class: 'primary wide', onclick: guard(async () => { const r = await api('POST', '/actors', { name: t('newChar') }); upsert(S.actors, r); S.sheetId = r.id; renderAll(); /* who speaks in the chat stays as it was (pass 5 §6.1) */ }) }, '+ ' + t('newChar')),
    isGM() && S.actors.length > 0 && h('button', { class: 'wide', title: t('resetFavorsHint'), onclick: guard(async () => {
      if (!(await ask(t('confirmResetFavors')))) return;
      const r = await api('POST', '/actors/favors/reset'); toast(t('favorsReset').replace('{n}', r.changed), false);
    }) }, '↺ ' + t('resetFavors')),
    !S.actors.length && h('p', { class: 'hint' }, t('empty')),
    isGM() && S.actors.length > 0 && h('input', { type: 'search', class: 'sheet-search wide', placeholder: t('searchSheets'), value: S.sheetQuery ?? '',
      oninput: (e) => { S.sheetQuery = e.target.value; refreshSheetList(); } }),
    sheetListBox = h('div', { class: 'sheet-lists' }, sheetLists()));
}
let sheetListBox = null;
/** The GM: two automatic sections, player characters (a player can edit the sheet) and NPCs (the others), filtered by the search. */
function sheetLists(only = null) {
  if (!isGM()) return sheetRows(S.actors.filter((a) => !a.copy)); // creatures' copies open from their token (0.6.6)
  const q = S.sheetQuery ?? '', { pcs, npcs, creatures } = splitSheets(S.actors.filter((a) => sheetMatches(a, q)));
  if (q.trim() && !pcs.length && !npcs.length && !creatures.length) return h('p', { class: 'hint' }, t('noMatch'));
  return SHEET_SECTIONS.filter((k) => (only ? k === only : !floats.has(sectionFloatId('sheets', k)))).map((k) => {
    const list = { pcs, npcs, creatures }[k];
    return (list.length > 0 || only) && sheetSection(k, list);
  });
}
/** A section of the GM's sheet list (0.6.6: PCs, NPCs, Creatures): folds with a click on its title, and opens in its own window (⧉, middle click). */
const SHEET_SECTIONS = ['pcs', 'npcs', 'creatures'];
const sheetSectionTitle = (k) => t(k === 'creatures' ? 'creatures' : k);
function sheetSection(k, list) {
  const id = sectionFloatId('sheets', k), open = !layoutGet('sheetFolds', {})[k];
  return h('section', { class: 'sec fold-sec' + (open ? '' : ' folded') },
    h('h3', { class: 'fold-head', title: t('foldGroup'), onclick: (e) => { if (e.target.closest('button')) return; layoutSet('sheetFolds', { ...layoutGet('sheetFolds', {}), [k]: open || undefined }); refreshSheetList(); },
      'data-float': id },
      h('span', { class: 'fold-mark' }, open ? '▾' : '▸'), ` ${sheetSectionTitle(k)} (${list.length})`,
      !floats.has(id) && h('button', { class: 'quiet sec-pop', title: t('popOut'), onclick: () => popOut(id) }, '⧉')),
    open && (list.length ? sheetRows(list) : h('p', { class: 'hint' }, t(k === 'creatures' ? 'noCreatures' : 'empty'))));
}
/** Redraw only the lines (live HP, search): the search box keeps its focus. */
function refreshSheetList() {
  if (sheetListBox?.isConnected) fill(sheetListBox, sheetLists()); else if (shownTab('sheets')) renderPanel('sheets');
  for (const id of floats.keys()) if (id.startsWith('sec:sheets:')) renderPanel(id, { force: true }); // its sections in their own windows (0.6.6)
}
/** One line per sheet: its token, open it; the GM can also put down a token of it (it follows the pointer until a click). */
function sheetRows(list) {
  return h('ul', { class: 'list' }, list.map((x) => h('li', { class: 'line sheet-row' },
    h('button', { class: 'row grow', 'data-float': sheetFloatId(x.id), onclick: (e) => { if (e.currentTarget.closest('.section-win')) return popOut(sheetFloatId(x.id)); S.sheetId = x.id; renderPanel('sheets'); } },
      (x.data.token || x.data.portrait) ? h('img', { class: 'sheet-thumb', src: x.data.token || x.data.portrait, alt: '' }) : h('span', { class: 'sheet-thumb none' }, (x.name[0] || '?').toUpperCase()),
      h('b', {}, x.name), h('span', { class: 'dim' }, ` ${bioLabel('level')} ${x.data.bio.level}${isGM() ? ' · ' + permSummary(x) : x.perm === 'view' ? ' · ' + t('permView') : ''}`),
      h('span', { class: 'dim right' }, `${x.data.hp.cur}/${x.computed.derived.maxhp} ${t('hp')}`)),
    h('button', { class: 'quiet', title: t('popOutSheet'), 'aria-label': t('popOutSheet'), onclick: () => popOut(sheetFloatId(x.id)) }, '⧉'),
    isGM() && viewScene() && h('button', { class: 'quiet', title: t(x.creature ? 'placeCreatureHint' : 'placeTokenHint'), 'aria-label': t('placeToken'), onclick: () => placeToken(x) }, '⊕ ' + t('tokenShort')))));
}

const compBtn = () => null; // every named item / spell enters the compendium by itself
/**
 * The "+" of a sheet list: a small window with "New" and a searchable list of compendium entries.
 * anchor: the button; kind: 'item' | 'spell'; category: an item type to list (the section's), or null; onNew(); onPick(entryData).
 */
function addMenu(anchor, kind, category, onNew, onPick) {
  $('.add-menu')?.remove();
  const list = S.compendium.filter((c) => c.kind === kind && (!category || c.category === category));
  let q = '';
  const results = h('div', { class: 'add-results' });
  const close = () => { menu.remove(); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc); };
  const draw = () => {
    const hits = list.filter((c) => matchesSearch(c.name, q)).slice(0, 40);
    fill(results, hits.length ? hits.map((c) => h('button', { type: 'button', onclick: () => { close(); onPick(structuredClone(c.data)); } }, h('b', {}, c.name), h('span', { class: 'dim' }, ' ' + entrySummary(c))))
      : h('p', { class: 'hint' }, list.length ? t('noMatch') : t('compEmpty')));
  };
  const menu = h('div', { class: 'add-menu', role: 'dialog' },
    h('button', { type: 'button', class: 'primary', onclick: () => { close(); onNew(); } }, '+ ' + t('newOne')),
    h('div', { class: 'add-menu-title' }, t('fromCompendium')),
    list.length > 3 && h('input', { type: 'search', class: 'search', placeholder: '🔍 ' + t('search'), oninput: (e) => { q = e.target.value; draw(); } }),
    results);
  draw();
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth)) + 'px';
  menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, r.bottom + 4)) + 'px';
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', esc); }, 0);
  $('input', menu)?.focus();
}
/** A bio label as the system names it in this language (system editor), else the app's own word. */
const BIO_KEYS = { race: 'race', class: 'cls', element: 'element', level: 'level' };
const bioLabel = (f) => S.system?.labels?.bio?.[f]?.[getLang()] || (BIO_KEYS[f] ? t(BIO_KEYS[f]) : f);
/** The system's bio fields, in their order (pass 5 §5.5; older systems: race, class, element, level). */
const bioFields = () => (S.system?.bio?.length ? S.system.bio.map((f) => f.id) : ['class', 'element', 'level', 'race']);
function sheetView(a, { floating = false } = {}) {
  const sys = S.system, d = a.data, idx = statIndex();
  // a list whose rows move by their handle; the new order is saved with the sheet (its data keeps the order)
  const sortList = (key, rows) => (a.perm === 'edit' ? sortable(h('div', { class: 'sort-list' }, rows), (from, to, after) => {
    const list = d[key]; d[key] = moveNear(list, list[from], list[to], after); saveActor(a); renderPanel();
  }) : h('div', {}, rows));
  const modInput = h('input', { type: 'text', class: 'mod', placeholder: '+0', value: S.rollMod, title: t('modFreeHint'), oninput: (e) => { S.rollMod = e.target.value.trim(); for (const el of $$('input.mod')) if (el !== e.target) el.value = S.rollMod; } });
  const rollBtn = (cmdType, label, cls = 'roll') => h('button', { class: cls, onclick: () => { const mod = takeModifier(); doRoll(`/${cmdType} ${mod}`, a.id); } }, label);
  const section = (title, body, actions) => h('section', { class: 'sec' }, h('h3', {}, title, actions), body);
  const num = (obj, key, lo = 0) => field(a, obj, key, 'int', { min: lo, class: 'n' });

  const head = h('div', { class: 'sheet-head' },
    !floating && h('div', { class: 'line' }, h('button', { class: 'quiet grow', onclick: () => { saveNow(a); S.sheetId = null; renderPanel(); } }, '← ' + t('back')),
      h('button', { class: 'quiet', title: t('popOutSheet'), onclick: () => popOut(sheetFloatId(a.id)) }, '⧉')),
    h('div', { class: 'namerow' },
      // the whole picture, not the round token (pass 5 §6.3); the map and the chat keep the token
      h('button', { class: 'avatar full' + (d.portrait || d.token ? '' : ' empty'), title: t('picture'), onclick: () => pictureDialog(a) }, (d.portrait || d.token) ? h('img', { src: d.portrait || d.token, alt: '' }) : '+'),
      field(a, a, 'name', 'text', { class: 'title grow' })),
    h('div', { class: 'grid2' },
      // the bio fields the system defines (pass 5 §5.5); values of fields deleted since stay in the data, not shown
      bioFields().map((f) => h('label', {}, bioLabel(f), f === 'level' ? field(a, d.bio, 'level', 'int', { min: 1, class: 'n' }) : field(a, d.bio, f))),
      h('label', { class: 'check', title: t('darkvisionHint') }, field(a, d, 'darkvision', 'bool'), t('darkvision')), // where "elemental" was
      // the size of its tokens when placed (pass 5 §3.7)
      h('label', { title: t('tokenSizeHint') }, t('tokenSize'), (() => { const sel = h('select', { onchange: (e) => { d.tokenSize = Number(e.target.value); saveActor(a); } }, TOKEN_SIZES.map((v) => h('option', { value: v }, v))); sel.value = d.tokenSize ?? 1; return sel; })()),
      isGM() && h('label', { title: t('aliasHint') }, t('alias'), h('input', { type: 'text', class: 'code', value: a.alias ?? '', maxlength: 40, placeholder: t('aliasAuto'),
        onchange: guard(async (e) => { if (pending.has(a.id)) await saveNow(a); const r = await api('PATCH', '/actors/' + a.id, { alias: e.target.value }); a.alias = r.alias; e.target.value = r.alias; }) })),
      // the GM hides an NPC's name / picture from players (ROADMAP 4 §4.5-4.6): the server masks them in everything it sends to players
      isGM() && h('label', { class: 'check', title: t('hideNameHint') }, field(a, d, 'hideName', 'bool'), t('hideName')),
      isGM() && h('label', { class: 'check', title: t('hideImageHint') }, field(a, d, 'hideImage', 'bool'), t('hideImage')),
      // creatures (0.6.6): a model (its tokens are numbered copies), or a copy, which can become a new model
      isGM() && !a.copy && h('label', { class: 'check', title: t('creatureHint') }, h('input', { type: 'checkbox', checked: !!a.creature, onchange: guard(async (e) => {
        if (pending.has(a.id)) await saveNow(a);
        Object.assign(a, await api('PATCH', '/actors/' + a.id, { creature: e.target.checked })); renderAll();
      }) }), t('creatureOne'))),
    a.copy && h('p', { class: 'hint copy-line' }, t('copyOf').replace('{name}', actorById(a.templateId)?.name ?? '—'),
      isGM() && h('button', { type: 'button', class: 'quiet', title: t('saveCreatureHint'), onclick: () => saveAsCreature(a) }, '⇪ ' + t('saveCreature'))));

  // the GM's manual mode (ROADMAP 3 §2.3): typed maxima, actions and defenses win over the formulas, for this sheet only (empty = formula)
  const man = d.manual ??= { on: false };
  const manualOn = isGM() && man.on;
  // a value replaces the formula; "+2", "-3" or "+lvl" is added to what the formula gives (pass 5 §5.7)
  const val = (key, path) => (manualOn ? h('input', { type: 'text', inputmode: 'text', class: 'n manual', value: man[key] ?? '', placeholder: String(cget(a, path) ?? 0), title: t('manualHint'),
    oninput: (e) => { const v = e.target.value.trim(); man[key] = v === '' ? null : /^[+\-−–]/.test(v) ? v : Number(v.replace(',', '.')) || 0; saveActor(a); } }) : C(a, path));
  const valShown = (key, path) => (manualOn && typeof man[key] === 'string' ? [val(key, path), h('span', { class: 'dim' }, ' = ', C(a, path))] : val(key, path)); // relative: its result
  // the bed (pass 5 §6.14): HP and mana back to their maximum, said in the chat with an undo
  const bedBtn = a.perm === 'edit' && h('button', { type: 'button', class: 'quiet bed-btn', title: t('restHint'), 'aria-label': t('rest'), onclick: guard(async () => {
    if (pending.has(a.id)) await saveNow(a); // what was typed is saved first
    const r = await api('POST', `/actors/${a.id}/rest`); upsert(S.actors, r); renderPanel(); refreshSheetList();
  }) }, h('img', { class: 'tool-ico small', src: iconUrl('bed'), alt: '' }));
  const manualBox = isGM() && h('label', { class: 'check manual-box', title: t('manualHint') },
    h('input', { type: 'checkbox', checked: man.on, onchange: (e) => { man.on = e.target.checked; saveActor(a); renderPanel(); } }), t('manualMode'));
  const res = section(t('hp') + ' / ' + t('mp') + ' / ' + t('fav'), h('div', { class: 'res-grid' + (man.on ? ' manual-on' : '') },
    h('label', {}, t('hp'), field(a, d.hp, 'cur', 'int', { min: -9999, class: 'n', 'data-r': 'hp' }), ' / ', valShown('maxhp', 'derived.maxhp')),
    h('label', {}, t('temp'), num(d.hp, 'temp')),
    h('label', {}, t('mp'), field(a, d.mp, 'cur', 'int', { min: 0, class: 'n', 'data-r': 'mp' }), ' / ', valShown('maxmp', 'derived.maxmp')),
    h('label', {}, t('fav'), field(a, d.fav, 'cur', 'int', { min: 0, class: 'n', 'data-r': 'fav' }), ' / ', valShown('maxfav', 'derived.maxfav')),
    h('label', {}, t('actions'), valShown('act', 'derived.act')),
    h('label', {}, t('defP'), valShown('pdef', 'pdef'), ' ', t('defM'), ' ', valShown('mdef', 'mdef'))), [bedBtn, manualBox]);

  // the padlock (pass 5 §6.8): while locked, base, passive and the action / speed bonuses cannot be changed; rolling still works
  const statsLocked = d.statsLocked !== false;
  const lockable = (el) => { if (statsLocked) { el.disabled = true; el.classList.add('locked'); } return el; };
  const rows = sys.stats.map((s) => h('tr', {},
    h('td', {}, rollBtn(s.id, s.label)),
    h('td', {}, lockable(num(d.stats[s.id], 'base'))), h('td', { class: 'dim' }, C(a, `stats.${s.id}.item`)),
    h('td', {}, lockable(field(a, d.stats[s.id], 'passive', 'int', { min: -999, step: 0.5, class: 'n', title: t('passiveHint') }))), h('td', { class: 'tot' }, C(a, `stats.${s.id}.total`))));
  const statsLock = a.perm === 'edit' && h('button', { type: 'button', class: 'quiet stats-lock' + (statsLocked ? '' : ' open'), title: t(statsLocked ? 'statsLockedHint' : 'statsUnlockedHint'),
    'aria-label': t(statsLocked ? 'statsLockedHint' : 'statsUnlockedHint'), 'aria-pressed': String(!statsLocked), onclick: () => { d.statsLocked = !statsLocked; saveActor(a); renderPanel(); } }, statsLocked ? '🔒' : '🔓');
  const stats = section(t('statsTitle'), h('div', {},
    h('div', { class: 'mod-row' }, h('label', { class: 'mod-label' }, t('modifier'), modInput),
      // pass 5 §5.1: a bonus row and a malus row, one button at a time (a second click turns it off), reset after a roll
      h('span', { class: 'mod-steps' }, [['bonus', MOD_BONUS], ['malus', MOD_MALUS]].map(([kind, steps]) => h('span', { class: 'mod-line ' + kind, title: t(kind === 'bonus' ? 'modBonusHint' : 'modMalusHint') },
        steps.map((n) => h('button', { type: 'button', class: 'step' + (S.rollStep === n ? ' on' : ''), 'data-step': n, 'aria-pressed': String(S.rollStep === n),
          onclick: () => { S.rollStep = pickStep(S.rollStep, n); showModifier(); } }, n > 0 ? `+${n}` : `−${-n}`))))),
      h('span', { class: 'dim' }, `${t('points')}: `, C(a, 'points.spent'), ' / ', C(a, 'points.budget'))),
    h('table', { class: 'stats' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, t('base')), h('th', {}, t('item')), h('th', {}, t('passive')), h('th', {}, t('total')))), h('tbody', {}, rows)),
    h('div', { class: 'quick' }, sys.quickRolls.map((q) => rollBtn(q.id, q.label, 'roll wide')),
      h('label', {}, t('moveBonus') + ' +', lockable(num(d, 'bonspe', -999))))), statsLock); // 0.6.4: no more actions bonus (the manual mode's +X)

  // Tiers in roll terms, shown signed as they act on the die: T2 "-3" (a roll-under check gets easier). Display only.
  const tierMod = (n) => Number(sys.knowledgeTiers[n] ?? 0);
  const tierKeys = [...new Set(['0', ...Object.keys(sys.knowledgeTiers)])].sort((x, y) => x - y);
  const activeBonus = d.talents.filter((tl) => tl.enabled).reduce((n, tl) => n + tierMod(tl.tier), 0);
  const canEdit = a.perm === 'edit', grip = () => canEdit && dragHandle(icon('handle', 'ico drag-ico')); // reorder by drag and drop (pass 5 §6.7)
  const talents = section(t('talents'), h('div', {},
    sortList('talents', d.talents.map((tl, i) => {
      const open = openTalents.has(tl);
      return h('div', { class: 'talent' + (tl.enabled ? ' on' : ''), 'data-sort': i },
        h('div', { class: 'line' }, grip(),
          h('input', { type: 'checkbox', title: t('talentActive'), checked: tl.enabled, onchange: (e) => { tl.enabled = e.target.checked; saveActor(a); renderPanel(); } }),
          field(a, tl, 'name', 'text', { class: 'grow', placeholder: t('name') }),
          (() => { const sel = h('select', { onchange: (e) => { tl.tier = Number(e.target.value); saveActor(a); renderPanel(); } }, tierKeys.map((k) => h('option', { value: k }, tierLabel(sys.knowledgeTiers, k)))); sel.value = tl.tier; return sel; })(),
          h('button', { class: 'x', title: t('description'), onclick: () => { if (open) openTalents.delete(tl); else openTalents.add(tl); renderPanel(); } }, open ? '▴' : '▾'),
          h('button', { class: 'x', title: t('del'), onclick: () => deleteFromSheet(a, 'talents', tl) }, '×')),
        open && field(a, tl, 'description', 'area', { rows: 3, placeholder: t('description') }));
    })),
    h('p', { class: 'hint' }, activeBonus ? `${t('talentsOn')} : ${signed(activeBonus)}` : t('talentHint'))),
  h('div', { class: 'addrow' }, h('button', { class: 'add', onclick: () => { const tl = { id: '', name: '', tier: 0, enabled: false, description: '' }; d.talents.push(tl); openTalents.add(tl); saveActor(a); renderPanel(); } }, '+ ' + t('add'))));

  const spellLock = (sp, el) => { if (sp.locked) { el.disabled = true; el.classList.add('locked'); el.title = (el.title ? el.title + ' — ' : '') + t('spellLockedHint'); } return el; };
  const spells = section(t('spells'), sortList('spells', d.spells.map((sp, i) => h('div', { class: 'spell', 'data-sort': i },
    // cost, its resource, armed and continuous: shown, but changed only in edit mode (✎ Edit), like the description (pass 5 §6.9)
    h('div', { class: 'line' }, grip(), field(a, sp, 'name', 'text', { class: 'grow' }), spellLock(sp, field(a, sp, 'cost', 'int', { min: 0, class: 'n', title: t('cost') })),
      spellLock(sp, (() => { const sel = h('select', { title: t('costType'), onchange: (e) => { sp.costType = e.target.value; saveActor(a); } }, h('option', { value: 'mp' }, t('mp')), h('option', { value: 'hp' }, t('hp'))); sel.value = sp.costType; return sel; })())),
    // 0.6.5: the spell's roll buttons, always on the line under its name (before its description); written with the roll button maker in edit mode
    !sp.locked && a.perm === 'edit' ? h('label', { class: 'spell-buttons-edit' }, t('spellButtons'), withRollTool(field(a, sp, 'buttons', 'text', { class: 'code grow', placeholder: '[mdmg 2d10 | feu]' }), rollTypes))
      : (sp.buttons ?? '').trim() && h('div', { class: 'spell-buttons inv-damage' }, inline(sp.buttons, (c) => buttonRoll(c, a.perm === 'edit' ? a.id : undefined))),
    // the stat the spell is cast with (0.6.3: it replaces the "armed" box)
    h('div', { class: 'line' }, spellLock(sp, statPick(sp.stat || defaultSpellStat(), (v) => { sp.stat = v; saveActor(a); }, t('spellStat'))), h('label', { class: 'check' }, spellLock(sp, field(a, sp, 'continuous', 'bool')), t('continuous')),
      h('button', { class: 'primary', onclick: guard(async () => {
        const stat = sp.stat || defaultSpellStat();
        if (pending.has(a.id)) await saveNow(a); // the card shows the effect as saved, so save first
        const card = await doRoll(`/${stat} ${takeModifier()}|${sp.name}`, a.id, { spellId: sp.id });
        if (!card) return; // the roll failed: nothing is spent
        const r = await api('POST', `/actors/${a.id}/cast`, { spellId: sp.id, chatId: card.id }); upsert(S.actors, r); renderPanel(); // the card remembers the cost (cancel)
      }) }, t('cast')), compBtn('spell', sp), h('button', { class: 'x', title: t('del'), onclick: () => deleteFromSheet(a, 'spells', sp) }, '×')),
    h('div', { class: 'spell-effect' + (sp.locked || a.perm === 'view' ? ' locked' : '') },
      // locked or read-only: the text rendered (Markdown, pass 5 §6.11) with its roll buttons, rolled as this sheet; editing: the 🎲 roll button tool
      sp.locked || a.perm === 'view'
        ? (sp.effect ?? '').trim() ? h('div', { class: 'effect-text md-text' }, markdown(sp.effect, (c) => buttonRoll(c, a.id)))
          : a.perm === 'edit' ? h('button', { type: 'button', class: 'tx-empty grow', onclick: () => { sp.locked = false; saveActor(a); renderPanel(); } }, '✎ ' + t('emptyTextEdit')) : h('div', { class: 'effect-text dim' }, '—')
        : withRollTool(field(a, sp, 'effect', 'area', { rows: 2, placeholder: t('effectHint') }), rollTypes),
      h('button', { class: 'quiet', title: sp.locked ? t('unlockText') : t('lockText'), onclick: () => { sp.locked = !sp.locked; saveActor(a); renderPanel(); } }, sp.locked ? '✎ ' + t('edit') : '🔒 ' + t('save')))))),
  h('div', { class: 'addrow' }, h('button', { class: 'add', onclick: (e) => addMenu(e.currentTarget, 'spell', null,
    () => { d.spells.push({ id: '', name: '', effect: '', cost: 1, costType: 'mp', stat: defaultSpellStat(), continuous: false, locked: false }); saveActor(a); renderPanel(); },
    (entry) => { d.spells.push({ ...entry, id: '' }); saveActor(a); renderPanel(); }) }, '+ ' + t('add'))));

  const items = inventoryView({ a, S, field, saveActor, rerender: renderPanel, compBtn, addMenu, grip, sortable, moveNear, withRollTool: (ta) => withRollTool(ta, rollTypes), renderText: (text) => markdown(text, (c) => buttonRoll(c, a.id)), deleteItem: (it) => deleteFromSheet(a, 'items', it), ammoAction: (it, op) => ammoAction(a, it, op), rollButtons: (text) => inline(text, (c) => buttonRoll(c, a.id)) });
  const money = section(t('currency'), h('div', { class: 'line' }, ['po', 'pa', 'pc'].map((k) => /* gold, silver, copper (pass 5 §6.4) */ h('label', {}, k.toUpperCase(), field(a, d.currency, k, 'int', { min: 0, class: 'n wide' })))));
  // the Background (data key "notes"): the shared text editor, read-only on a view-only sheet
  const notes = section(t('notes'), createEditor({ gallery: isGM() && !S.mapMode ? pickImage : null, key: `bg:${a.id}`, value: d.notes, readOnly: a.perm === 'view', rows: 8,
    onSave: (text) => { d.notes = text; saveActor(a); }, onRoll: (c) => buttonRoll(c, a.perm === 'edit' ? a.id : undefined), rollTypes }));
  const gm = isGM() && section('GM', h('div', { class: 'line' },
    viewScene() && h('button', { title: t('placeTokenHint'), onclick: () => placeToken(a) }, t('placeToken')),
    eyeBtn('npc', a),
    h('label', { class: 'check', title: t('npcHint') }, h('input', { type: 'checkbox', checked: a.shown, onchange: guard(async (e) => { Object.assign(a, await api('PATCH', '/actors/' + a.id, { shown: e.target.checked })); }) }), t('shownToPlayers')),
    h('button', { class: 'danger', onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await api('DELETE', '/actors/' + a.id); }) }, t('del'))));
  const perms = isGM() && section(t('perms'), permsEditor(a));
  if (a.perm === 'view') return h('div', { class: 'sheet pad', 'data-sheet': a.id }, // everything visible, nothing editable
    !floating && h('button', { class: 'quiet', onclick: () => { S.sheetId = null; renderPanel(); } }, '← ' + t('back')), h('p', { class: 'hint' }, t('viewOnly')),
    h('fieldset', { class: 'readonly', disabled: true }, head, res, stats, talents, spells, items, money, notes));
  return h('div', { class: 'sheet pad', 'data-sheet': a.id }, head, res, stats, talents, spells, items, money, notes, perms, gm);
}
/** A stat's name (its label in the system). */
const statLabel = (id) => S.system?.stats.find((x) => x.id === id)?.label ?? id;
/** The stat a new spell is cast with: the system's default (spells.defaultStat may be an alias). */
const defaultSpellStat = () => { const sys = S.system, n = String(sys?.spells?.defaultStat ?? sys?.spells?.unarmedStat ?? '').toLowerCase();
  return sys?.stats.find((x) => x.id === n || x.aliases.includes(n))?.id ?? sys?.stats[0]?.id ?? ''; };
/** A list of the system's stats (a spell's stat, 0.6.3). */
function statPick(value, onPick, title, stats = S.system?.stats ?? []) {
  const sel = h('select', { class: 'stat-pick', title, 'aria-label': title, onchange: (e) => onPick(e.target.value) }, stats.map((x) => h('option', { value: x.id }, x.label)));
  sel.value = value; return sel;
}
/** Every element of a sheet (talent, spell, item) is deleted only after a confirmation (pass 5 §6.6). */
/** A weapon's shot or reload (0.6.5): the server does it (and refuses a shot when the magazine is empty), the sheet takes its answer. */
const ammoAction = guard(async (a, it, op) => {
  if (pending.has(a.id) || !it.id) await saveNow(a); // a new weapon gets its id when saved (in place)
  const id = it.id; if (!id) return;
  try { upsert(S.actors, await api('POST', `/actors/${a.id}/items/${id}/${op}`)); }
  catch (e) { const code = e.data?.code; return toast(code ? t(code) : errText(e)); }
  renderPanel(); renderSheetFloats(actorById(a.id));
});
const confirmDelThing = (name) => ask(t('confirmDelThing').replace('{name}', String(name ?? '').trim() || t('unnamed')));
async function deleteFromSheet(a, key, el) {
  if (!(await confirmDelThing(el.name))) return;
  // the sheet may have been sent again while the question was open: remove it from the sheet as it is now
  const live = actorById(a.id) ?? a, list = live.data[key];
  let i = list.indexOf(el); if (i < 0 && el.id) i = list.findIndex((x) => x.id === el.id);
  if (i < 0) return;
  list.splice(i, 1); saveActor(live); renderPanel();
}
/** The sheet's modifier as it is now (picked button + free field), shown on every open sheet. */
function showModifier() {
  for (const el of $$('input.mod')) el.value = S.rollMod;
  for (const b of $$('.mod-steps .step')) { const on = Number(b.dataset.step) === S.rollStep; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
}
/** The modifier for a roll; then both go back to zero (pass 5 §5.1). */
function takeModifier() {
  const mod = rollModifier(S.rollStep, S.rollMod);
  S.rollStep = 0; S.rollMod = ''; showModifier();
  return mod;
}
/**
 * GM: put a token of this sheet on the scene being viewed (ROADMAP 3 §2.5). Nothing is created until the click on the map, so players
 * never see a token appear in the middle of the map first. Escape cancels.
 */
function placeToken(a) {
  const sc = viewScene(); if (!isGM() || !sc) return;
  toast(t('placeTokenHint'), false);
  const size = Number(a.data.tokenSize) || 1; // the sheet's token size (pass 5 §3.7)
  map.place({ name: a.name, image: a.data.token || a.data.portrait || null, color: '#eba5ff', size, hidden: false },
    guard(async ({ x, y }) => {
      const { actor, ...tok } = await api('POST', '/tokens', { sceneId: sc.id, actorId: a.id, name: a.name, x, y, size });
      if (actor) upsert(S.actors, actor); // a creature: its new copy (0.6.6)
      upsert(S.tokens, tok); setSelection(new Set([tok.id]), []);
    }));
}
/** "Save as a creature sheet" (0.6.6): a new model from this copy as it is now; the GM can change the proposed name. */
const saveAsCreature = guard(async (a) => {
  if (pending.has(a.id)) await saveNow(a);
  const models = S.actors.filter((x) => x.creature).map((x) => x.name);
  const name = await ask(t('saveCreatureName'), { input: modelNameFor(a.name, actorById(a.templateId)?.name ?? null, models) });
  if (name == null) return;
  const r = await api('POST', `/actors/${a.id}/save-creature`, { name });
  upsert(S.actors, r); toast(t('creatureSaved').replace('{name}', r.name), false); renderAll();
});
/** Portrait (the whole character) and token (round, framed: map, chat, NPC list). A new portrait asks for the token's framing. */
function pictureDialog(a) {
  const d = a.data;
  const close = () => $('.modal')?.remove();
  const done = () => { saveActor(a); close(); renderPanel(); };
  const crop = guard(async () => { const f = await openTokenCropper(d.portrait); if (f) { d.token = await upload(f); done(); } });
  const pick = (onFile) => h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onchange: guard(async (e) => { const f = e.target.files[0]; if (f) await onFile(f); }) });
  close();
  document.body.append(h('div', { class: 'modal', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'modal-card picture' }, h('button', { class: 'x close', onclick: close }, '×'), h('h3', {}, t('picture')),
      h('div', { class: 'picture-row' },
        h('figure', {}, d.portrait ? h('img', { class: 'portrait', src: d.portrait, alt: '' }) : h('div', { class: 'portrait empty' }, '—'), h('figcaption', {}, t('portrait'))),
        h('figure', {}, d.token ? h('img', { class: 'token', src: d.token, alt: '' }) : h('div', { class: 'token empty' }, d.portrait ? h('img', { src: d.portrait, alt: '' }) : '—'), h('figcaption', {}, t('tokenImage')))),
      h('div', { class: 'line' },
        h('label', { class: 'filebtn primary' }, t('newPortrait'), pick(async (f) => {
          d.portrait = await upload(f); d.token = '';
          const tok = await openTokenCropper(d.portrait); // frame it right away
          if (tok) d.token = await upload(tok);
          done();
        })),
        d.portrait && h('button', { onclick: crop }, t('cropToken')),
        h('label', { class: 'filebtn' }, t('readyToken'), pick(async (f) => { d.token = await upload(f); done(); })),
        linkBtn(async (url) => { d.portrait = url; const tok = await openTokenCropper(url); if (tok) d.token = await upload(tok); done(); }, '🔗 ' + t('fromLink')), // a portrait from a link, framed like an upload
        galleryBtn(async (url) => { d.portrait = url; const tok = await openTokenCropper(url); if (tok) d.token = await upload(tok); done(); }), // one already sent (0.6.6)
        (d.portrait || d.token) && h('button', { class: 'danger', onclick: () => { d.portrait = ''; d.token = ''; done(); } }, t('del'))))));
}
/** Names of the players who can edit a sheet ("—" for none). */
const permSummary = (a) => S.users.filter((u) => a.perms?.[u.id] === 'edit').map((u) => u.name).join(', ') || '—';
/** GM: per player of the table, edit / view only / none (invisible). */
function permsEditor(a) {
  if (!S.users.length) return h('p', { class: 'hint' }, t('noSlots'));
  return h('div', { class: 'perms' }, S.users.map((u) => {
    // 0.6.4: "Owner" is Edit, and the sheet's colour (its tokens' ring, its picture in the chat); one owner per sheet: choosing another
    // one leaves the previous one in Edit. No owner: the GM's sheet (the GM's colour).
    const sel = h('select', { onchange: guard(async (e) => {
      const next = { ...(a.perms ?? {}) }, v = e.target.value;
      let owner = a.owner ?? null;
      if (v === 'owner') { next[u.id] = 'edit'; owner = u.id; } else { if (v) next[u.id] = v; else delete next[u.id]; if (owner === u.id) owner = null; }
      Object.assign(a, await api('PUT', `/actors/${a.id}/perms`, { perms: next, owner })); // keep the same object: the open sheet holds it
      renderPanel();
    }) }, h('option', { value: '' }, t('permNone')), h('option', { value: 'view' }, t('permView')), h('option', { value: 'edit' }, t('permEdit')), h('option', { value: 'owner' }, t('permOwner')));
    sel.value = a.owner === u.id ? 'owner' : a.perms?.[u.id] ?? '';
    return h('label', { class: 'line' }, h('b', { class: 'grow', style: `color:${u.color}` }, u.name), sel);
  }));
}

// ------------------------------------------------------------------ rules
function rulesPanel() {
  return h('div', { class: 'pad' }, S.system.rules.map((r, i) => h('details', { open: i === 0 }, h('summary', {}, r.title), markdown(r.body, (c) => buttonRoll(c)))));
}

// ------------------------------------------------------------------ table (GM)
/** "🔗": an image from a link (ROADMAP 4 §6.8). The server downloads it and keeps it like an uploaded file; done(url, { w, h }) then.
 * map: a map background (the server refuses an image browsers cannot open, and keeps nothing). */
const linkBtn = (done, label = '🔗', { map: isMap = false } = {}) => h('button', { type: 'button', class: 'quiet', title: t('fromLink'), onclick: guard(async () => {
  const url = await ask(t('pasteLink'), { input: '' }); if (!url?.trim()) return;
  toast(t('downloading'), false);
  let r;
  try { r = await api('POST', '/upload-url', { url: url.trim(), map: isMap || undefined }); } catch (e) { throw mapError(e); }
  await done(r.url, r.width && r.height ? { w: r.width, h: r.height } : null);
}) }, label);
/**
 * The GM's gallery (0.6.6): the images already sent in this table or its campaign (the server lists them), searched by name; a click picks
 * one. Resolves { url, name } or null. Not in the map library (no table there).
 */
function pickImage() {
  return new Promise((resolve) => {
    let list = null, q = '';
    const close = (v) => { wrap.remove(); document.removeEventListener('keydown', esc, true); resolve(v); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    const grid = h('div', { class: 'gallery-grid' }, h('p', { class: 'hint' }, '…'));
    const draw = () => {
      const hits = (list ?? []).filter((x) => !q.trim() || x.names.some((n) => matchesSearch(n, q)));
      fill(grid, !list ? h('p', { class: 'hint' }, '…') : hits.length ? hits.map((x) => h('button', { type: 'button', class: 'gallery-item', title: x.names.join(' · ') || x.url,
        onclick: () => close({ url: x.url, name: x.names[0] ?? '' }) }, h('img', { src: x.url, alt: '', loading: 'lazy' }), h('span', { class: 'dim' }, x.names[0] ?? '—')))
        : h('p', { class: 'hint' }, list.length ? t('noMatch') : t('galleryEmpty')));
    };
    const wrap = h('div', { class: 'modal', onclick: (e) => { if (e.target === e.currentTarget) close(null); } },
      h('div', { class: 'modal-card gallery' }, h('button', { class: 'x close', onclick: () => close(null) }, '×'), h('h3', {}, t('gallery')),
        h('p', { class: 'hint' }, t('galleryHint')),
        h('input', { type: 'search', class: 'search wide', placeholder: '🔍 ' + t('search'), oninput: (e) => { q = e.target.value; draw(); } }), grid));
    document.body.append(wrap);
    document.addEventListener('keydown', esc, true);
    $('input', wrap)?.focus();
    api('GET', '/images').then((r) => { list = r.images; draw(); }).catch((e) => { toast(errText(e)); close(null); });
  });
}
/** "🖼 Gallery" next to an upload and a link (GM, at a table): done(url, { w, h } | null) with an image already sent. */
const galleryBtn = (done, label = '🖼 ' + t('gallery')) => isGM() && !S.mapMode && h('button', { type: 'button', class: 'quiet', title: t('galleryHint'), onclick: guard(async () => {
  const r = await pickImage(); if (r) await done(r.url, null, r.name);
}) }, label);
/** The words for a map that is too big (pixels found, pixels advised). */
const tooBigText = (w, h) => t('mapTooBig').replace('{size}', `${w} × ${h}`).replace('{advised}', MAP_ADVISED_SIDE);
/** A server refusal of a too big map, in this page's language. */
const mapError = (e) => (e?.data?.code === 'mapTooBig' ? new Error(tooBigText(e.data.w, e.data.h)) : e);
/** The size of an image already on the server. */
const urlImageSize = (url) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => rej(new Error(t('imageUnreadable').replace('{size}', '?'))); i.src = url; });
/**
 * The size of a picked image, read before anything is sent: from the file's first bytes (works even when the browser cannot decode it),
 * then by opening it. map: refuse a map too big for browsers. Throws a readable message.
 */
async function imageSize(file, { map: isMap = false } = {}) {
  const head = headerImageSize(new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer()));
  if (isMap && head && mapTooBig(head.w, head.h)) throw new Error(tooBigText(head.w, head.h));
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(file), i = new Image();
    i.onload = () => { URL.revokeObjectURL(u); res({ w: i.naturalWidth, h: i.naturalHeight }); };
    i.onerror = () => { URL.revokeObjectURL(u); rej(new Error(t('imageUnreadable').replace('{size}', head ? `${head.w} × ${head.h}` : '?'))); };
    i.src = u;
  });
}
/** A map background picked from a file: checked first, then sent. */
async function uploadMap(file) { const dim = await imageSize(file, { map: true }); return { url: await upload(file), dim }; }
const sceneField = (sc, key, label) => h('label', {}, label, h('input', { type: 'number', class: 'n', value: sc[key], onchange: (e) => sceneEdit({ [key]: Number(e.target.value) }) }));
/** Exploration memory of a table scene: on / off, and the GM's reset (one player or everyone). */
function exploreSettings(sc) {
  const reset = h('select', { title: t('resetExplore'), onchange: guard(async (e) => {
    const v = e.target.value; e.target.value = '';
    if (!v || !(await ask(t('confirmResetExplore')))) return;
    await api('DELETE', `/scenes/${sc.id}/explored${v === 'all' ? '' : '?slot=' + v}`);
    exploredKey = null; syncExplored(); toast(t('saved'), false);
  }) }, h('option', { value: '' }, t('resetExplore')), h('option', { value: 'all' }, t('everyone')), S.users.map((u) => h('option', { value: u.id }, u.name)));
  return h('div', { class: 'line' },
    h('label', { class: 'check', title: t('exploreHint') }, h('input', { type: 'checkbox', checked: sc.explore, onchange: (e) => { sceneEdit({ explore: e.target.checked }, { undoable: false }); } }), t('exploreMemory')),
    reset);
}
/** Grid, offset, image and clean-up of the scene being viewed (a table scene or a library map). */
function sceneSettings(sc) {
  return [
    h('div', { class: 'line' }, sceneField(sc, 'grid', t('grid')), sceneField(sc, 'ox', 'X'), sceneField(sc, 'oy', 'Y'),
      h('label', { class: 'check', title: t('noGridHint') }, h('input', { type: 'checkbox', checked: !!sc.nogrid, onchange: (e) => sceneEdit({ nogrid: e.target.checked }, { undoable: false }) }), t('noGrid'))),
    !S.mapMode && exploreSettings(sc),
    h('div', { class: 'line' },
      h('button', { onclick: guard(async () => (await ask(t('confirmDel'))) && sceneEdit({ walls: [] })) }, t('clearWalls')),
      h('button', { onclick: guard(async () => (await ask(t('confirmDel'))) && sceneEdit({ lights: [] })) }, t('clearLights')),
      h('button', { onclick: () => sceneEdit({ reveal: [] }) }, t('clearReveal'))),
    h('label', {}, t('mapImage'), h('input', { type: 'file', accept: 'image/*', onchange: guard(async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; const { url, dim } = await uploadMap(f); sceneEdit({ image: url, width: dim.w, height: dim.h }); }) })),
    h('div', { class: 'line' }, linkBtn(async (url, size) => { const dim = size ?? await urlImageSize(url); sceneEdit({ image: url, width: dim.w, height: dim.h }); }, '🔗 ' + t('fromLink'), { map: true }),
      galleryBtn(async (url) => { const dim = await urlImageSize(url); if (mapTooBig(dim.w, dim.h)) throw new Error(tooBigText(dim.w, dim.h)); sceneEdit({ image: url, width: dim.w, height: dim.h }); })),
    !S.mapMode && sceneImagesEditor(sc),
  ];
}
/**
 * Several background images for one scene (ROADMAP 4 §6.7): day / night, before / after... Walls, lights and tokens stay. The GM adds
 * images here and switches with the selector at the top of the map (for everybody). The one shown is in the list too.
 */
function sceneImagesEditor(sc) {
  const list = sc.images?.length ? sc.images : sc.image ? [{ url: sc.image, name: '' }] : [];
  const save = (images) => sceneEdit({ images }, { undoable: false });
  const addImage = (url) => save([...list, { url, name: '' }]);
  return h('section', { class: 'scene-images' }, h('div', { class: 'k' }, t('sceneImages')), h('p', { class: 'hint' }, t('sceneImagesHint')),
    list.map((x, i) => h('div', { class: 'line' + (x.url === sc.image ? ' on' : '') },
      h('img', { class: 'scene-thumb', src: x.url, alt: '' }),
      h('input', { type: 'text', class: 'grow', value: x.name, placeholder: `${t('image')} ${i + 1}`, onchange: (e) => save(list.map((y, k) => (k === i ? { ...y, name: e.target.value } : y))) }),
      x.url === sc.image ? h('span', { class: 'dim' }, t('shown')) : h('button', { onclick: () => sceneEdit({ image: x.url }, { undoable: false }) }, t('show')),
      x.url !== sc.image && h('button', { class: 'x', title: t('del'), onclick: () => save(list.filter((_, k) => k !== i)) }, '×'))),
    h('div', { class: 'line' },
      h('label', { class: 'filebtn' }, '+ ' + t('addImage'), h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: guard(async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addImage((await uploadMap(f)).url); }) })),
      linkBtn(addImage, '🔗', { map: true }), galleryBtn(addImage, '🖼')));
}
/**
 * Import a Universal VTT map (.uvtt, .dd2vtt, .df2vtt) into a new scene: the server reads the image, the grid, the walls (tangible and
 * opaque) and the doors. path: the table's or the library's import address. Returns the new scene.
 */
async function importUvtt(path, file, name) {
  await checkUvttImage(file);
  const res = await fetch(`${path}?name=${encodeURIComponent(name || file.name.replace(/\.[^.]+$/, ''))}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client': CLIENT_ID }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw mapError(Object.assign(new Error(data.error || res.statusText), { data }));
  toast(t('uvttDone').replace('{walls}', data.walls.filter((w) => !w[4]).length).replace('{doors}', data.walls.filter((w) => w[4]).length), false);
  return data;
}
/** A Universal VTT file's map image too big for browsers: refused before the file is sent (its size is read from the start of the image). */
async function checkUvttImage(file) {
  const text = await file.text(), m = /"image"\s*:\s*"(?:data:[^,"]*,)?/.exec(text);
  if (!m) return;
  const start = text.slice(m.index + m[0].length, m.index + m[0].length + 700_000).replace(/[^A-Za-z0-9+/=]/g, '');
  let bytes; try { bytes = Uint8Array.from(atob(start.slice(0, start.length - (start.length % 4))), (c) => c.charCodeAt(0)); } catch { return; }
  const head = headerImageSize(bytes);
  if (head && mapTooBig(head.w, head.h)) throw new Error(tooBigText(head.w, head.h));
}
const UVTT_ACCEPT = '.uvtt,.dd2vtt,.df2vtt,application/json';
/** The "Universal VTT" button: pick a file, the scene is made at once. done(scene). */
const uvttButton = (path, nameOf, done) => h('label', { class: 'filebtn', title: t('uvttHint') }, '⇧ ' + t('uvttImport'),
  h('input', { type: 'file', accept: UVTT_ACCEPT, hidden: true, onchange: guard(async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) await done(await importUvtt(path, f, nameOf())); }) }));
async function newSceneBody(name, file) {
  if (!file) return { name };
  const { url, dim } = await uploadMap(file);
  return { name, image: url, width: dim.w, height: dim.h };
}
/** "+ from the library": copies a library map into this table. Removed when the library is empty. */
function libraryPicker() {
  const sel = h('select', { class: 'comp-pick', onchange: guard(async (e) => {
    if (!e.target.value) return;
    const r = await request('POST', `/admin/api/scenes/${e.target.value}/copy`, { table: S.table.slug });
    S.viewId = r.id; await loadState(); renderAll();
  }) }, h('option', { value: '' }, t('fromLibrary')));
  // pass 5 §3.3: the maps of this table's campaign come first
  request('GET', '/admin/api/library').then(({ scenes }) => {
    if (!scenes.length) return sel.remove();
    const camp = S.table?.campaignId, ours = camp ? scenes.filter((m) => (m.campaignIds ?? []).includes(camp)) : [];
    const opt = (m) => h('option', { value: m.id }, m.name);
    if (ours.length) add(sel, h('optgroup', { label: S.campaigns.find((c) => c.id === camp)?.name ?? t('campaign') }, ours.map(opt)), h('optgroup', { label: t('otherMaps') }, scenes.filter((m) => !ours.includes(m)).map(opt)));
    else add(sel, scenes.map(opt));
  }).catch(() => sel.remove());
  return sel;
}
const playerUrl = () => `${location.origin}/${S.table.slug}`;
function tablePanel() {
  const sc = viewScene();
  const nameIn = h('input', { type: 'text', placeholder: t('newScene') });
  const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
  const create = guard(async () => {
    const r = await api('POST', '/scenes', await newSceneBody(nameIn.value || t('newScene'), fileIn.files[0]));
    S.viewId = r.id; await loadState(); renderAll();
  });
  const tokName = h('input', { type: 'text', placeholder: t('tokenName') });
  const slotName = h('input', { type: 'text', placeholder: t('name'), maxlength: 40 });
  const addSlot = guard(async () => { upsert(S.users, await api('POST', '/slots', { name: slotName.value || t('player') })); renderPanel(); });
  slotName.addEventListener('keydown', (e) => { if (e.key === 'Enter') addSlot(); });
  const patchTable = async (body) => { S.table = { ...S.table, ...(await request('PATCH', `/admin/api/tables/${S.table.slug}`, body)) }; };
  return h('div', { class: 'pad' },
    h('section', { class: 'sec' }, h('h3', {}, t('players')),
      h('div', { class: 'line' }, h('span', { class: 'dim' }, t('playerLink')), h('code', { class: 'grow' }, playerUrl()), h('button', { onclick: () => copyText(playerUrl()) }, t('copyLink'))),
      S.users.map((u) => h('div', { class: 'line' },
        h('span', { class: 'dot' + (u.online ? ' online' : ''), title: u.online ? t('online') : '' }),
        h('input', { type: 'text', class: 'grow', value: u.name, maxlength: 40, onchange: guard(async (e) => upsert(S.users, await api('PATCH', `/slots/${u.id}`, { name: e.target.value }))) }),
        h('input', { type: 'color', value: u.color, onchange: guard(async (e) => upsert(S.users, await api('PATCH', `/slots/${u.id}`, { color: e.target.value }))) }),
        u.online && h('button', { onclick: guard(() => api('POST', `/slots/${u.id}/kick`)) }, t('kick')),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if ((await ask(t('confirmDel')))) await api('DELETE', `/slots/${u.id}`); }) }, '×'))),
      h('div', { class: 'line' }, slotName, h('button', { class: 'primary', onclick: addSlot }, '+ ' + t('addPlayer')))),
    h('section', { class: 'sec' }, h('h3', {}, t('scenes')),
      h('ul', { class: 'list' }, S.scenes.map((x) => h('li', { class: 'line' },
        h('button', { class: 'row grow' + (x.id === S.viewId ? ' on' : ''), title: t('view'), onclick: () => { S.viewId = x.id; S.selected = new Set(); S.items = []; S.picked = null; renderAll(); } }, h('b', {}, x.name)),
        x.active ? h('span', { class: 'badge success' }, t('active')) : h('button', { onclick: guard(() => api('POST', `/scenes/${x.id}/activate`)) }, t('activate')),
        h('button', { class: 'x', title: t('toLibrary'), onclick: guard(async () => { await request('POST', `/admin/api/scenes/${x.id}/copy`, { table: null }); toast(t('saved'), false); }) }, '⇪'),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if ((await ask(t('confirmDel')))) await api('DELETE', '/scenes/' + x.id); }) }, '×')))),
      h('div', { class: 'line' }, nameIn, fileIn,
        galleryBtn(async (url) => { // a new scene on a map image already sent (0.6.6)
          const dim = await urlImageSize(url); if (mapTooBig(dim.w, dim.h)) throw new Error(tooBigText(dim.w, dim.h));
          const r = await api('POST', '/scenes', { name: nameIn.value || t('newScene'), image: url, width: dim.w, height: dim.h });
          S.viewId = r.id; await loadState(); renderAll();
        }, '🖼')),
      h('div', { class: 'line' }, h('button', { class: 'primary', onclick: create }, '+ ' + t('newScene')), libraryPicker()),
      h('div', { class: 'line' }, uvttButton(`/admin/api/t/${ROUTE.slug}/scenes/uvtt`, () => nameIn.value.trim(), async (r) => { S.viewId = r.id; await loadState(); renderAll(); }))),
    sc && h('section', { class: 'sec' }, h('h3', {}, h('input', { type: 'text', class: 'title', value: sc.name, maxlength: 80, title: t('renameScene'), 'aria-label': t('renameScene'),
      onchange: (e) => { if (!e.target.value.trim()) { e.target.value = sc.name; return; } sceneEdit({ name: e.target.value.trim() }, { undoable: false }); renderHud(); renderPanel('table'); } })), sceneSettings(sc),
      h('div', { class: 'line' }, tokName, h('button', { onclick: guard(async () => { const c = map.viewCenter(); await api('POST', '/tokens', { sceneId: sc.id, name: tokName.value || 'Token', x: Math.round(c.x), y: Math.round(c.y) }); await loadState(); map.redraw(); }) }, t('addToken')))),
    h('section', { class: 'sec' }, h('h3', {}, t('packs')), h('p', { class: 'hint' }, t('importPackHint')),
      (() => {
        const apply = h('input', { type: 'checkbox' });
        return h('div', { class: 'line' }, h('label', { class: 'filebtn' }, '⇧ ' + t('importPack'), h('input', { type: 'file', accept: '.zip,application/zip', hidden: true, onchange: guard(async (e) => {
          const f = e.target.files[0]; if (!f) return;
          toast(t('importing'), false);
          const r = await sendArchive(`/admin/api/t/${S.table.slug}/packs/archive${apply.checked ? '?applySystem=1' : ''}`, f);
          toast(`${t('imported')} : ${['items', 'spells', 'actors', 'scenes', 'journals', 'sounds'].filter((k) => r[k]).map((k) => `${r[k]} ${t('pack_' + k)}`).join(', ') || '—'}`, false);
          await loadState(); renderAll();
        }) })), h('label', { class: 'check', title: t('applyPackSystemHint') }, apply, t('applyPackSystem')));
      })()),
    h('section', { class: 'sec' }, h('h3', {}, t('tableSettings')),
      h('label', {}, t('tableName'), h('input', { type: 'text', value: S.table.name, maxlength: 60, onchange: (e) => patchTable({ name: e.target.value }) })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.table.listed, onchange: (e) => patchTable({ listed: e.target.checked }) }), t('listed')),
      // 0.6.4: the token speed is a setting of the table (it was in the rules)
      h('label', { title: t('moveSpeedHint') }, t('moveSpeed'), h('input', { type: 'number', class: 'n', min: 0.5, max: 60, step: 0.5, value: S.table.moveSpeed ?? MOVE_SPEED,
        onchange: guard((e) => patchTable({ moveSpeed: Number(e.target.value) || MOVE_SPEED })) })),
      h('label', {}, t('campaign'), (() => {
        const sel = h('select', { onchange: guard(async (e) => {
          const id = e.target.value ? Number(e.target.value) : null;
          await patchTable({ campaignId: id });
          const linked = S.campaigns.find((c) => c.id === id)?.systemId;
          if (linked) previewSystem(linked, t('applyLinked')); // the campaign's rules, after a look at what changes
        }) }, h('option', { value: '' }, t('noCampaign')), S.campaigns.map((c) => h('option', { value: c.id }, c.name)));
        sel.value = S.table.campaignId ?? ''; return sel;
      })())));
}

/** Map library editor panel: name, grid, image, and "copy to" a table. */
function mapPanel() {
  const sc = viewScene();
  const back = h('a', { class: 'quiet', href: '/admin' }, '← ' + t('gmHome'));
  if (!sc) return h('div', { class: 'pad' }, back, h('p', { class: 'hint' }, t('empty')));
  const copySel = h('select', { onchange: guard(async (e) => {
    if (!e.target.value) return;
    await request('POST', `/admin/api/scenes/${sc.id}/copy`, { table: e.target.value });
    toast(`${t('copiedTo')} ${e.target.selectedOptions[0].textContent}`, false); e.target.value = '';
  }) }, h('option', { value: '' }, t('copyTo')), S.allTables.map((x) => h('option', { value: x.slug }, x.name)));
  return h('div', { class: 'pad' }, back,
    h('section', { class: 'sec' }, h('h3', {}, t('mapName')),
      h('input', { type: 'text', class: 'title', value: sc.name, maxlength: 80, onchange: (e) => { sceneEdit({ name: e.target.value }, { undoable: false }); renderHud(); } }),
      S.campaigns.length > 0 && h('div', { class: 'line' }, h('span', { class: 'dim' }, t('campaigns')), mapCampaignPick(sc, S.campaigns, () => renderPanel('map'))),
      sceneSettings(sc), S.allTables.length > 0 && h('div', { class: 'line' }, copySel)));
}

// ------------------------------------------------------------------ token inspector (GM)
/** GM: the picked wall / door or light, with its properties (presets only set the starting values). */
function itemInspector(sc) {
  const p = S.picked, row = (label, control, title) => [h('span', { class: 'k', title }, label), control];
  const close = () => { S.picked = null; renderInspector(); map.redraw(); };
  const head = (title) => h('div', { class: 'insp-head' }, h('b', { class: 'grow' }, title), h('button', { class: 'x', title: t('close'), onclick: close }, '×'));
  if (p.kind === 'wall') {
    const w = sc.walls[p.index]; if (!w) return null;
    const set = (k, v) => { const walls = sc.walls.map((s) => s.slice()); walls[p.index][k] = v ? 1 : 0; sceneEdit({ walls }); renderInspector(); };
    const box = (k) => h('input', { type: 'checkbox', checked: !!w[k], onchange: (e) => set(k, e.target.checked) });
    return [head(w[4] ? t('toolDoor') : t('wallTitle')),
      h('div', { class: 'insp-grid' },
        row(t('isDoor'), box(4)),
        w[4] ? [row(t('doorOpen'), box(5)), row(t('doorLocked'), box(6), t('doorLockedHint'))]
          : [row(t('blocksMove'), box(7), t('blocksMoveHint')), row(t('blocksSight'), box(8))]),
      h('button', { class: 'danger', onclick: () => { sceneEdit({ walls: sc.walls.filter((_, i) => i !== p.index) }); close(); } }, t('del'))];
  }
  if (p.kind === 'tp') {
    const c = (sc.tps ?? []).find((x) => x.id === p.id); if (!c) return null;
    const set = (group) => { sceneEdit({ tps: sc.tps.map((x) => (x.id === c.id ? { ...x, group } : x)) }); renderInspector(); map.redraw(); };
    const sel = h('select', { onchange: (e) => set(e.target.value === '+' ? newGroup(sc.tps) : e.target.value) },
      tpGroups(sc.tps).map(([g, cells]) => h('option', { value: g }, `${t('tpGroup')} ${g} (${cells.length})`)), h('option', { value: '+' }, t('tpNewGroup')));
    sel.value = c.group;
    return [head(t('toolTp')), h('p', { class: 'hint' }, t('tpHint')), h('div', { class: 'insp-grid' }, row(t('tpLinked'), sel)),
      h('button', { class: 'danger', onclick: () => { sceneEdit({ tps: sc.tps.filter((x) => x.id !== c.id) }); close(); } }, t('del'))];
  }
  const l = (sc.lights ?? []).find((x) => x.id === p.id); if (!l) return null;
  const set = (patch) => { sceneEdit({ lights: sc.lights.map((x) => (x.id === l.id ? { ...x, ...patch } : x)) }); renderInspector(); };
  return [head(l.kind === 'anti' ? t('toolAntiLight') : t('toolLight')),
    h('div', { class: 'insp-grid' },
      row(t('radius'), h('input', { type: 'number', class: 'n', min: 0, max: 100, step: 0.5, value: l.radius, onchange: (e) => set({ radius: radiusStep(e.target.value) }) })),
      l.kind === 'anti' && row(t('playersWin'), h('input', { type: 'checkbox', checked: !!l.playersWin, onchange: (e) => set({ playersWin: e.target.checked }) }), t('playersWinHint'))),
    h('button', { class: 'danger', onclick: () => { sceneEdit({ lights: sc.lights.filter((x) => x.id !== l.id) }); close(); } }, t('del'))];
}
/**
 * Several walls selected (pass 5 §3.4): their boxes, each one ticked, unticked or "mixed" (the walls differ); a change applies to every
 * selected wall it concerns (open and locked: the doors; tangible and opaque: the plain walls).
 */
function wallsBoxes(sc) {
  const idx = S.items.filter((it) => it.kind === 'wall' && sc.walls[it.index]).map((it) => it.index);
  if (idx.length < 2) return null;
  const FLAGS = [[WALL.door, 'isDoor'], [WALL.move, 'blocksMove'], [WALL.sight, 'blocksSight'], [WALL.open, 'doorOpen'], [WALL.locked, 'doorLocked']];
  return h('div', { class: 'insp-grid' }, h('span', { class: 'k' }, t('wallsCount').replace('{n}', idx.length)), h('span'),
    FLAGS.map(([k, label]) => {
      const v = wallsFlag(sc.walls, idx, k); if (v === null) return null;
      const box = h('input', { type: 'checkbox', checked: v === true, title: v === 'mixed' ? t('mixed') : '', onchange: (e) => { sceneEdit({ walls: setWallsFlag(sc.walls, idx, k, e.target.checked) }); renderInspector(); } });
      box.indeterminate = v === 'mixed';
      return [h('span', { class: 'k' }, t(label), v === 'mixed' && h('span', { class: 'dim' }, ` (${t('mixed')})`)), box];
    }));
}
/** The token sizes offered (cells). */
const TOKEN_SIZES = [0.5, 1, 2, 3, 4, 6];
function renderInspector() {
  const sc = viewScene(), item = isGM() && S.picked && sc ? itemInspector(sc) : null;
  if (item) { inspectorEl.classList.remove('hidden'); return fill(inspectorEl, item); }
  const many = S.selected.size + S.items.length;
  if (isGM() && sc && many > 1) { // several things: how many, and delete them all
    inspectorEl.classList.remove('hidden');
    return fill(inspectorEl, h('div', { class: 'insp-head' }, h('b', { class: 'grow' }, t('selectedCount').replace('{n}', many)),
      h('button', { class: 'x', title: t('close'), onclick: () => setSelection(new Set(), []) }, '×')),
    h('p', { class: 'hint' }, t('groupHint')),
    wallsBoxes(sc),
    h('button', { class: 'danger', title: t('delKey'), onclick: deleteSelection }, t('del')));
  }
  const tok = isGM() && S.selected.size === 1 ? S.tokens.find((x) => x.id === [...S.selected][0]) : null;
  inspectorEl.classList.toggle('hidden', !tok);
  if (!tok) return inspectorEl.replaceChildren();
  const patch = guard(async (body) => { const r = await api('PATCH', '/tokens/' + tok.id, body); Object.assign(tok, r); map.redraw(); renderInspector(); });
  const select = (value, options, onchange) => { const sel = h('select', { onchange }, options.map(([v, l]) => h('option', { value: v }, l))); sel.value = value; return sel; };
  const row = (label, control, title) => [h('span', { class: 'k', title }, label), control];
  const cells = (key) => h('input', { type: 'number', class: 'n', min: 0, step: 0.5, value: tok[key], onchange: (e) => patch({ [key]: Number(e.target.value) || 0 }) });
  const flag = (key) => h('input', { type: 'checkbox', checked: tok[key], onchange: (e) => patch({ [key]: e.target.checked }) });
  const orderRow = row(t('order'), h('span', { class: 'line' }, h('button', { title: t('toFrontHint'), onclick: () => patch({ order: 'front' }) }, '⤒ ' + t('toFront')), h('button', { title: t('toBackHint'), onclick: () => patch({ order: 'back' }) }, '⤓ ' + t('toBack'))));
  const delBtn = h('button', { class: 'danger', onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await api('DELETE', '/tokens/' + tok.id); remove(S.tokens, tok.id); S.selected = new Set(); renderInspector(); map.redraw(); }) }, t('del'));
  if (tok.journalId != null) { // a journal entry on the map (0.6.5: a token like the others): its look, size, hidden, order
    const j = S.journals.find((x) => x.id === tok.journalId);
    return fill(inspectorEl,
      h('div', { class: 'insp-head' }, h('b', { class: 'grow' }, j?.title ?? tok.name ?? t('pinTitle')), h('button', { class: 'x', title: t('close'), onclick: () => setSelection(new Set(), []) }, '×')),
      h('p', { class: 'hint' }, j ? visLabel(j) : '?'),
      h('div', { class: 'insp-grid' },
        row(t('pinStyle'), select(tok.style ?? 'pin', [['pin', t('pinPin')], ['token', t('pinToken')]], (e) => patch({ style: e.target.value }))),
        row(t('size'), select(tok.size, TOKEN_SIZES.map((v) => [v, v]), (e) => patch({ size: Number(e.target.value) }))),
        row(t('hidden'), flag('hidden')), orderRow),
      h('div', { class: 'line' }, j && h('button', { onclick: () => openPopup('journal', j) }, t('openEntry')), delBtn));
  }
  fill(inspectorEl,
    h('div', { class: 'insp-head' },
      h('input', { type: 'text', class: 'grow', value: tok.name, onchange: (e) => patch({ name: e.target.value }) }),
      h('button', { class: 'x', title: t('close'), onclick: () => { S.selected = new Set(); map.redraw(); renderInspector(); } }, '×')),
    h('div', { class: 'insp-grid' },
      // a creature model links to a new copy of it (the server makes it); copies are not offered, but the token's own
      row(t('linked'), select(tok.actorId ?? '', [['', t('none')], ...S.actors.filter((a) => !a.copy || a.id === tok.actorId).map((a) => [a.id, a.creature ? `${a.name} (${t('creatureOne')})` : a.name])],
        guard(async (e) => { const r = await api('PATCH', '/tokens/' + tok.id, { actorId: e.target.value ? Number(e.target.value) : null }); Object.assign(tok, r); map.redraw(); renderInspector(); }))),
      row(t('size'), select(tok.size, TOKEN_SIZES.map((v) => [v, v]), (e) => patch({ size: Number(e.target.value) }))),
      row(t('vision'), cells('vision')), row(t('light'), cells('light')),
      tok.actorId && row(t('hpBar'), select(tok.hpbar ?? 'gm', [['gm', t('hpBarGm')], ['all', t('hpBarAll')]], (e) => patch({ hpbar: e.target.value })), t('hpBarHint')),
      row(t('life'), select(tok.life ?? 'auto', [['auto', t('lifeAuto')], ['dead', t('lifeDead')], ['alive', t('lifeAlive')]], (e) => patch({ life: e.target.value })), t('lifeHint')),
      row(t('hidden'), flag('hidden')), row(t('sight'), flag('sight'), t('sightHint')),
      row(t('color'), h('input', { type: 'color', value: tok.color, onchange: (e) => patch({ color: e.target.value }) })),
      row(t('tokenImage'), h('span', { class: 'line' }, h('label', { class: 'filebtn' }, t('choose'), h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: guard(async (e) => { const f = e.target.files[0]; if (f) patch({ image: await upload(f) }); }) })),
        linkBtn((url) => patch({ image: url })), galleryBtn((url) => patch({ image: url }), '🖼'))),
      orderRow),
    delBtn);
}

// ------------------------------------------------------------------ journal & handouts
/**
 * Hidden from players (0.6.6), journal and compendium entries: the GM's three boxes (name, picture, text). The server masks them; the GM
 * sees the real ones, struck through, like a hidden NPC.
 */
function hideBoxes(hide) {
  const box = (k, label) => h('label', { class: 'check', title: t('hideEntryHint') }, h('input', { type: 'checkbox', checked: !!hide[k], onchange: (e) => { hide[k] = e.target.checked; } }), label);
  return h('div', { class: 'line hide-boxes' }, h('span', { class: 'dim' }, t('hideFromPlayers')), box('name', t('hideWhatName')), box('image', t('hideWhatImage')), box('body', t('hideWhatBody')));
}
/** An entry's title for this page: struck through for the GM when it is hidden from players (they get "???"). */
const entryTitle = (e, text) => (isGM() && e?.hide?.name ? h('b', {}, h('s', { title: t('hiddenFromPlayers') }, text)) : h('b', {}, text));
/** GM: a short line saying what players do not see of this entry. */
const hiddenNote = (e) => { const k = Object.entries(e?.hide ?? {}).filter(([, v]) => v).map(([x]) => t({ name: 'hideWhatName', image: 'hideWhatImage', body: 'hideWhatBody' }[x])); return k.length > 0 && h('p', { class: 'hint hidden-note' }, `${t('hiddenFromPlayers')} : ${k.join(', ')}`); };
const visLabel = (j) => (j.visibility === 'all' ? t('visAll') : j.visibility === 'gm' ? t('visGM') : t('visCustom'));
function journalPanel() {
  const j = S.journals.find((x) => x.id === S.journalId);
  if (j && S.journalEdit && isGM()) return journalForm(j);
  if (j) return journalView(j);
  return h('div', { class: 'pad' },
    isGM() && h('button', { class: 'primary wide', onclick: guard(async () => { const r = await api('POST', '/journals', { title: t('newEntry') }); upsert(S.journals, r); S.journalId = r.id; S.journalEdit = true; renderPanel(); }) }, '+ ' + t('newEntry')),
    !S.journals.length && h('p', { class: 'hint' }, t('empty')),
    h('ul', { class: 'list' }, S.journals.map((x) => h('li', {}, h('button', { class: 'row', 'data-float': `journal:${x.id}`, onclick: () => { S.journalId = x.id; S.journalEdit = false; renderPanel(); } }, h('b', {}, x.title), isGM() && h('span', { class: 'dim right' }, visLabel(x) + (x.campaignId ? ' · ' + (S.campaigns.find((c) => c.id === x.campaignId)?.name ?? '') : '')))))));
}
/** Roll types for the editor's roll button form: stats, roll types, quick rolls of this table's system. */
const rollTypes = () => !S.system ? [] : [
  ...S.system.stats.map((x) => [x.id, x.label?.[getLang()] ?? x.label ?? x.id]),
  ...S.system.rollTypes.map((x) => [x.id, x.label?.[getLang()] ?? x.label ?? x.id]),
  ...S.system.quickRolls.map((x) => [x.id, x.label?.[getLang()] ?? x.label ?? x.id])].map(([id, l]) => [id, typeof l === 'string' ? l : id]);

// ------------------------------------------------------------------ notes (ROADMAP 4 §5.2)
// "Mine": this player's private notes (kept by the server for the player slot, so they follow the player), or the GM's own.
// "Shared": one text for the whole table. Saving it checks nobody saved meanwhile; if somebody did, merge or reload, never overwrite.
const loadNotes = guard(async () => { S.notes = await api('GET', '/notes'); if (shown('notes')) renderPanel('notes'); });
function notesPanel() {
  if (!S.notes) { loadNotes(); return h('div', { class: 'pad' }, h('p', { class: 'hint' }, '…')); }
  const shared = S.notes.shared, editing = editorState('note:shared')?.editing;
  const changedMeanwhile = editing && (editorState('note:shared').meta.rev ?? shared.rev) !== shared.rev;
  return h('div', { class: 'pad notes-panel' },
    h('section', { class: 'sec' }, h('h3', {}, t(isGM() ? 'notesGm' : 'notesMine')), h('p', { class: 'hint' }, t(isGM() ? 'notesGmHint' : 'notesMineHint')),
      createEditor({ gallery: isGM() && !S.mapMode ? pickImage : null, key: 'note:mine', value: S.notes.mine.body, rows: 10, rollTypes, onRoll: (c) => buttonRoll(c),
        onSave: async (text) => { try { S.notes.mine = await api('PUT', '/notes/mine', { body: text }); return true; } catch (e) { toast(e.message); return false; } } })),
    h('section', { class: 'sec' }, h('h3', {}, t('notesShared')),
      h('p', { class: 'hint' }, t('notesSharedHint'), shared.by && shared.updated ? ` · ${t('lastEditBy').replace('{name}', shared.by)} ${new Date(shared.updated).toLocaleString(getLang())}` : ''),
      createEditor({ gallery: isGM() && !S.mapMode ? pickImage : null, key: 'note:shared', value: shared.body, rows: 12, rollTypes, onRoll: (c) => buttonRoll(c),
        notice: changedMeanwhile ? t('notesChangedMeanwhile').replace('{name}', shared.by ?? '?') : null,
        onEdit: (meta) => { meta.rev = S.notes.shared.rev; },
        onSave: saveShared })));
}
/** Save the shared notes over the version this page started from; on a conflict, offer to merge (then read it again) or to reload. */
async function saveShared(text, base, meta) {
  try {
    S.notes.shared = await api('PUT', '/notes/shared', { body: text, rev: meta.rev ?? S.notes.shared.rev });
    return true;
  } catch (e) {
    if (e.status !== 409 || !e.data?.note) { toast(e.message); return false; }
    const theirs = e.data.note; S.notes.shared = theirs;
    const pick = await choose(t('notesConflict').replace('{name}', theirs.by ?? '?'), [['merge', t('merge')], ['reload', t('reloadTheirs')], [null, t('cancel')]]);
    if (pick === 'merge') {
      const m = mergeText(base, text, theirs.body);
      meta.rev = theirs.rev; // the merge is based on their version now
      if (m.conflicts) toast(t('mergeConflicts').replace('{n}', m.conflicts), false);
      renderPanel('notes');
      document.querySelector('.tx[data-key="note:shared"]')?.setDraft?.(m.text, theirs.body);
      return false; // stays in edit mode: read the merge, then save
    }
    if (pick === 'reload') { dropEditor('note:shared'); renderPanel('notes'); return false; }
    renderPanel('notes'); return false; // keep editing, nothing lost
  }
}
function onNote(ev) {
  if (!S.notes || ev.by === CLIENT_ID) return;
  S.notes[ev.scope] = ev.data;
  if (!shown('notes')) return;
  // somebody saved while this page is editing that text: keep typing undisturbed; saving will offer to merge (nothing is overwritten)
  if (editorState(`note:${ev.scope}`)?.editing) { if (ev.scope === 'shared') toast(t('notesChangedMeanwhile').replace('{name}', ev.data.by ?? '?'), false); return; }
  renderPanel('notes');
}
function journalBody(j) {
  return h('div', { class: 'journal-body' }, j.image && h('img', { class: 'handout', src: j.image, alt: j.title }),
    j.bodyHidden ? h('p', { class: 'hint' }, t('descHidden')) : markdown(j.body, (c) => buttonRoll(c))); // hidden by the GM (0.6.6)
}
function journalView(j) {
  return h('div', { class: 'pad' },
    h('div', { class: 'line' }, h('button', { class: 'quiet', onclick: () => { S.journalId = null; renderPanel(); } }, '← ' + t('back')), h('h3', { class: 'grow' }, entryTitle(j, j.title))),
    isGM() && hiddenNote(j),
    isGM() && h('div', { class: 'line' },
      h('button', { onclick: () => { S.journalEdit = true; renderPanel(); } }, t('entrySettings')),
      eyeBtn('journal', j),
      h('button', { class: 'danger', onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await api('DELETE', '/journals/' + j.id); S.journalId = null; }) }, t('del'))),
    isGM() && h('div', { class: 'line' }, h('span', { class: 'dim' }, t('pinOnMap')),
      h('button', { title: t('pinHint'), onclick: () => pinJournal(j, 'pin') }, '📌 ' + t('pinPin')),
      h('button', { title: t('pinHint'), onclick: () => pinJournal(j, 'token') }, '⊕ ' + t('pinToken'))),
    isGM() ? h('div', { class: 'journal-body' }, j.image && h('img', { class: 'handout', src: j.image, alt: j.title }),
      // the GM writes the entry in place with the shared editor (ROADMAP 4 §5.1)
      createEditor({ gallery: isGM() && !S.mapMode ? pickImage : null, key: `journal:${j.id}`, value: j.body, rows: 14, rollTypes, onRoll: (c) => buttonRoll(c),
        onSave: async (text) => { try { upsert(S.journals, await api('PATCH', '/journals/' + j.id, { body: text })); return true; } catch (e) { toast(e.message); return false; } } }))
      : journalBody(j));
}
/** GM: put a journal entry on the scene being viewed, as a pin or a token (pass 5 §3.6; a token of its own since 0.6.5); it follows the pointer until a click. */
function pinJournal(j, style) {
  const sc = viewScene(); if (!sc) return toast(t('noScene'));
  toast(t('pinHint'), false);
  const size = style === 'token' ? Number(j.tokenSize) || 1 : 1;
  map.place({ name: j.title, image: j.image, color: '#3a0023', size, hidden: false, journalId: j.id, style }, guard(async ({ x, y }) => {
    const r = await api('POST', '/tokens', { sceneId: sc.id, x, y, journalId: j.id, style, size });
    upsert(S.tokens, r); setSelection(new Set([r.id]), []);
  }));
}
function journalForm(j) {
  const d = { title: j.title, body: j.body, image: j.image, tokenSize: j.tokenSize ?? 1, campaignId: j.campaignId ?? null, mode: j.visibility === 'all' ? 'all' : Array.isArray(j.visibility) ? 'custom' : 'gm', users: Array.isArray(j.visibility) ? [...j.visibility] : [] };
  const players = S.users.filter((u) => u.role === 'player');
  const vis = () => (d.mode === 'custom' ? d.users : d.mode);
  const modeSel = h('select', { onchange: (e) => { d.mode = e.target.value; renderPanel2(); } }, h('option', { value: 'gm' }, t('visGM')), h('option', { value: 'all' }, t('visAll')), h('option', { value: 'custom' }, t('visCustom')));
  modeSel.value = d.mode;
  const picks = h('div', { class: 'line' }, players.map((u) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: d.users.includes(u.id), onchange: (e) => { d.users = e.target.checked ? [...d.users, u.id] : d.users.filter((x) => x !== u.id); } }), u.name)));
  picks.classList.toggle('hidden', d.mode !== 'custom');
  const renderPanel2 = () => picks.classList.toggle('hidden', d.mode !== 'custom');
  const img = h('div', { class: 'line' }, h('label', { class: 'filebtn' }, t('image'), h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: guard(async (e) => { const f = e.target.files[0]; if (f) { d.image = await upload(f); toast(t('saved'), false); } }) })),
    linkBtn((url) => { d.image = url; toast(t('saved'), false); }),
    galleryBtn((url) => { d.image = url; toast(t('saved'), false); }),
    h('button', { class: 'quiet', onclick: () => { d.image = null; toast(t('saved'), false); } }, t('del') + ' ' + t('image').toLowerCase()));
  return h('div', { class: 'pad' },
    h('input', { type: 'text', class: 'title', value: d.title, oninput: (e) => { d.title = e.target.value; } }),
    img, createEditor({ gallery: isGM() && !S.mapMode ? pickImage : null, key: `journalform:${j.id}`, form: true, value: d.body, rows: 14, rollTypes, onInput: (v) => { d.body = v; } }),
    h('div', { class: 'line' }, t('visibility'), modeSel), picks,
    hideBoxes(d.hide ??= { ...(j.hide ?? {}) }), // hidden from players (0.6.6)
    h('div', { class: 'line', title: t('tokenSizeHint') }, t('tokenSize'), (() => { const sel = h('select', { onchange: (e) => { d.tokenSize = Number(e.target.value); } }, TOKEN_SIZES.map((v) => h('option', { value: v }, v))); sel.value = d.tokenSize; return sel; })()),
    h('div', { class: 'line' }, t('campaign'), (() => { const sel = h('select', { onchange: (e) => { d.campaignId = e.target.value ? Number(e.target.value) : null; } }, h('option', { value: '' }, t('noCampaign')), S.campaigns.map((c) => h('option', { value: c.id }, c.name))); sel.value = d.campaignId ?? ''; return sel; })()),
    h('div', { class: 'line' },
      h('button', { class: 'primary', onclick: guard(async () => { const r = await api('PATCH', '/journals/' + j.id, { title: d.title, body: d.body, image: d.image, tokenSize: d.tokenSize, visibility: vis(), campaignId: d.campaignId, hide: d.hide }); upsert(S.journals, r); S.journalEdit = false; renderPanel(); }) }, t('save')),
      h('button', { onclick: () => { S.journalEdit = false; renderPanel(); } }, t('back'))));
}
/** What the GM shows with the eye: a whole journal entry, or an NPC's portrait and name (click the picture to see it big). */
/**
 * A pop-up window (ROADMAP 4 §7.5): an NPC's portrait and name, or a journal entry. Like the other windows: it does not block the page,
 * moves by its title, folds with a double click on the title (to the title's width), and closes with ×. One per entry; nothing is kept.
 */
const popups = new Map(); // "kind:id" -> window
function openPopup(kind, data) {
  if (!data) return;
  const key = `${kind}:${data.id}`;
  popups.get(key)?.remove();
  const title = kind === 'npc' ? data.name : data.title;
  const body = kind === 'npc'
    ? h('div', { class: 'npc-show' }, data.portrait ? h('img', { class: 'npc-portrait', src: data.portrait, alt: data.name, title: t('zoomImage'), onclick: (e) => e.currentTarget.classList.toggle('big') }) : h('div', { class: 'portrait empty' }, '?'))
    : journalBody(data);
  const close = () => { win.remove(); popups.delete(key); };
  const head = h('div', { class: 'float-head', title: t('foldHint') }, h('b', { class: 'grow float-title' }, kind === 'npc' && hiddenFor(data.id, 'name') ? h('s', { title: t('nameHidden') }, title) : title, kind === 'npc' && hiddenFor(data.id, 'image') && h('span', { class: 'mask-o inline', title: t('imageHidden') }, ' Ø')),
    kind === 'journal' && isGM() && h('button', { class: 'quiet', title: t('openJournal'), onclick: () => { S.journalId = data.id; S.journalEdit = false; openTab('journal'); } }, '✎'),
    h('button', { class: 'quiet', title: t('close'), 'aria-label': t('close'), onclick: close }, '×'));
  const win = h('div', { class: 'float-win popup-win', role: 'dialog', 'aria-label': title }, head, h('div', { class: 'float-body pad' }, body));
  head.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) win.classList.toggle('folded'); });
  const n = popups.size, w = Math.min(440, innerWidth - 40);
  placeFloat(win, clampRect({ x: Math.round(innerWidth / 2 - w / 2) + n * 26, y: 70 + n * 26, w, h: Math.min(560, innerHeight - 100) }, innerWidth, innerHeight));
  win.style.height = 'auto'; win.style.maxHeight = Math.min(620, innerHeight - 60) + 'px';
  document.body.append(win);
  // 0.6.4: it opens at the size of its content (620 px at most), then resizes like the other windows, up to the height of the screen
  // (its max-height used to stay at 620 px, so it could not be made taller)
  win.style.height = win.offsetHeight + 'px'; win.style.maxHeight = 'calc(100dvh - 8px)';
  win.style.zIndex = String(nextFloatZ());
  win.addEventListener('pointerdown', () => { win.style.zIndex = String(nextFloatZ()); });
  dragByHead(head, win);
  popups.set(key, win);
}
function closeTopPopup() {
  const [key, win] = [...popups].sort((a, b) => Number(b[1].style.zIndex) - Number(a[1].style.zIndex))[0] ?? [];
  if (win) { win.remove(); popups.delete(key); }
}
/** Move a window by its title bar (kept inside the page). onEnd() when let go. */
function dragByHead(head, win, onEnd) {
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault(); head.setPointerCapture(e.pointerId);
    const sx = e.clientX, sy = e.clientY, ox = win.offsetLeft, oy = win.offsetTop;
    const move = (ev) => { const r = clampRect({ x: ox + ev.clientX - sx, y: oy + ev.clientY - sy, w: win.offsetWidth, h: win.offsetHeight }, innerWidth, innerHeight); win.style.left = r.x + 'px'; win.style.top = r.y + 'px'; };
    const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); onEnd?.(); };
    head.addEventListener('pointermove', move); head.addEventListener('pointerup', up);
  });
}
/** The GM's eye button (journal entries, NPCs). */
const eyeBtn = (kind, x) => h('button', { class: 'quiet eye-btn', title: t('showTo'), 'aria-label': t('showTo'), onclick: (e) => { e.stopPropagation(); eyeDialog(kind, x); } }, h('img', { class: 'tool-ico small', src: iconUrl('eye'), alt: '' }));
/** To which players? Ticks per player, "everyone", and (when it is not yet visible to players) "also show it in the compendium". */
function eyeDialog(kind, x) {
  const players = S.users.filter((u) => u.role === 'player');
  const chosen = new Set(players.map((u) => u.id)), visible = kind === 'npc' ? !!x.shown : x.visibility === 'all';
  let reveal = false, gmToo = false;
  const gmBox = h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { gmToo = e.target.checked; } }), h('span', {}, t('gmLong'))); // ROADMAP 4 §7.4
  const boxes = players.map((u) => h('input', { type: 'checkbox', checked: true, onchange: (e) => { if (e.target.checked) chosen.add(u.id); else chosen.delete(u.id); all.checked = chosen.size === players.length; } }));
  const all = h('input', { type: 'checkbox', checked: true, onchange: (e) => { boxes.forEach((b, i) => { b.checked = e.target.checked; if (b.checked) chosen.add(players[i].id); else chosen.delete(players[i].id); }); } });
  dialog(`${t('showTo')} : ${kind === 'npc' ? x.name : x.title}`, h('div', { class: 'eye-dialog' },
    !players.length ? h('p', { class: 'hint' }, t('noSlots')) : [h('label', { class: 'check' }, all, h('b', {}, t('everyone'))),
      players.map((u, i) => h('label', { class: 'check' }, boxes[i], h('span', { style: `color:${u.color}` }, u.name)))],
    gmBox,
    !visible && h('label', { class: 'check reveal-box' }, h('input', { type: 'checkbox', onchange: (e) => { reveal = e.target.checked; } }), t('alsoInCompendium')),
    h('p', { class: 'hint' }, kind === 'npc' ? t('eyeNpcHint') : t('eyeJournalHint'))),
  [[t('showPlayers'), async () => {
    const r = await api('POST', `/${kind === 'npc' ? 'actors' : 'journals'}/${x.id}/show`, { slots: chosen.size === players.length ? 'all' : [...chosen], reveal, gm: gmToo });
    if (kind === 'npc') x.shown = r.shown; else upsert(S.journals, r);
    toast(t('shownTo').replace('{n}', r.shownTo.length), false); renderPanel();
  }, true], [t('cancel'), () => {}]]);
}

// ------------------------------------------------------------------ sound (GM)
function soundPanel() {
  const file = h('input', { type: 'file', accept: 'audio/*', multiple: true, hidden: true, onchange: guard(async (e) => {
    for (const f of e.target.files) { const url = await upload(f); upsert(S.sounds, await api('POST', '/sounds', { name: f.name.replace(/\.[^.]+$/, ''), url, loop: false, volume: 1 })); }
    renderPanel();
  }) });
  // a YouTube link (ROADMAP 4 §8): the server downloads a video's audio (an ordinary sound then), or relays a live stream as a radio
  const ytUrl = h('input', { type: 'url', class: 'grow', placeholder: t('youtubeUrl') });
  const addYt = guard(async () => {
    if (!ytUrl.value.trim()) return;
    const j = await api('POST', '/sounds/youtube', { url: ytUrl.value.trim() });
    ytJobs.set(j.id, j); ytUrl.value = ''; renderPanel('sound');
  });
  ytUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') addYt(); });
  return h('div', { class: 'pad' }, h('p', { class: 'hint' }, t('soundHint')),
    h('div', { class: 'line' }, h('label', { class: 'filebtn' }, '+ ' + t('uploadAudio'), file), h('button', { onclick: guard(() => api('POST', '/audio/stop')) }, t('stopAll'))),
    h('div', { class: 'line', title: t('youtubeHint') }, ytUrl, h('button', { onclick: addYt }, '+ YouTube')),
    [...ytJobs.values()].map(jobLine),
    ytdlpLine(),
    !S.sounds.length && h('p', { class: 'hint' }, t('empty')),
    S.sounds.length > 0 && h('div', { class: 'line' }, soundSearchBox(), (() => {
      const sel = h('select', { title: t('sortBy'), onchange: (e) => { soundSort = e.target.value; writeJSON(storage(), 'soundSort', soundSort); renderPanel('sound'); } },
        h('option', { value: 'name' }, t('sortName')), h('option', { value: 'date' }, t('sortDate')));
      sel.value = soundSort; return sel; })()),
    // ROADMAP 3 §4.2: groups and sub-groups (two levels), "No group" first; a search looks in names, groups and tags
    h('datalist', { id: 'sound-groups' }, [...new Set(S.sounds.map((s) => s.group).filter(Boolean))].map((g) => h('option', { value: g }))),
    groupSounds(sortSounds(searchSounds(S.sounds, soundSearch), soundSort)).map(({ group, subgroups }) => h('section', { class: 'sec sound-group' },
      h('h3', {}, group || t('noGroup')),
      subgroups.map(({ subgroup, sounds }) => [subgroup && h('h4', { class: 'sound-sub' }, subgroup), sounds.map(soundRow)]))),
    soundSearch.trim() && !searchSounds(S.sounds, soundSearch).length && h('p', { class: 'hint' }, t('noMatch')));
}
let soundSearch = '', soundSort = readJSON((() => { try { return window.localStorage; } catch { return null; } })(), 'soundSort', 'name');
const soundEdit = new Set(); // sounds whose group / tags editor is open
function soundSearchBox() {
  return h('input', { type: 'search', class: 'search grow', placeholder: '🔍 ' + t('searchSounds'), value: soundSearch, 'data-soundsearch': '1', oninput: (e) => {
    soundSearch = e.target.value; const pos = e.target.selectionStart;
    renderPanel('sound', { force: true });
    const box = $('[data-soundsearch]'); if (box) { box.focus(); box.setSelectionRange(pos, pos); }
  } });
}
// ---- YouTube downloads in progress, and yt-dlp's version (ROADMAP 4 §8)
const ytJobs = new Map(); // job id -> { state, progress, error, title }
let ytdlpInfo = null;
const loadYtdlp = guard(async () => { ytdlpInfo = await api('GET', '/ytdlp'); if (shown('sound')) renderPanel('sound'); });
function jobLine(j) {
  const label = j.title || j.url;
  return h('div', { class: 'yt-job ' + j.state },
    h('span', { class: 'grow' }, j.state === 'error' ? `✕ ${label} : ${j.error}` : j.state === 'done' ? `✓ ${label}` : `⤓ ${label} — ${t('yt_' + j.state)}${j.state === 'downloading' ? ` ${j.progress} %` : ''}`),
    j.state === 'downloading' && h('progress', { max: 100, value: j.progress }),
    ['done', 'error'].includes(j.state) && h('button', { class: 'x', title: t('close'), onclick: () => { ytJobs.delete(j.id); renderPanel('sound'); } }, '×'));
}
function onYtJob(j) {
  ytJobs.set(j.id, j);
  if (j.state === 'error') toast(`YouTube : ${j.error}`);
  if (shown('sound')) renderPanel('sound');
}
function ytdlpLine() {
  if (!ytdlpInfo) { loadYtdlp(); return null; }
  const i = ytdlpInfo;
  return h('div', { class: 'line ytdlp', title: t('ytdlpHint') },
    h('span', { class: 'dim grow' }, i.busy ? t('ytdlpBusy') : i.version ? `yt-dlp ${i.version}` : `yt-dlp : ${i.error && !/not installed/.test(i.error) ? i.error : t('ytdlpMissing')}`),
    h('button', { class: 'quiet', disabled: !!i.busy, onclick: guard(async () => { ytdlpInfo = { ...i, busy: 'updating' }; renderPanel('sound'); ytdlpInfo = await api('POST', '/ytdlp/update'); renderPanel('sound'); toast(ytdlpInfo.version ? `yt-dlp ${ytdlpInfo.version}` : ytdlpInfo.error, !ytdlpInfo.version); }) }, '↻ ' + t('ytdlpUpdate')));
}
function soundRow(s) {
  // ▶ while stopped, ⏸ (a sound: pause) or ⏹ (a radio: stop) while it plays, ▶ again once it ended (pass 5 §4.9)
  const isOn = S.playing.some((p) => p.id === s.id) && (s.kind === 'radio' || audio.isPlaying(s.id)), paused = !isOn && !!S.paused?.has(s.id), editing = soundEdit.has(s.id);
  const patch = (body) => guard(() => api('PATCH', '/sounds/' + s.id, body));
  return h('div', { class: 'sound' + (isOn ? ' on' : '') },
      h('div', { class: 'line' }, s.kind === 'radio' && h('span', { class: 'badge live', title: s.url }, '● ' + t('live')), s.origin && h('span', { class: 'badge yt', title: s.origin }, 'YT'),
        s.kind === 'youtube' && h('button', { class: 'primary', title: t('ytOldHint'), onclick: guard(async () => { const j = await api('POST', '/sounds/youtube', { url: s.url, replace: s.id }); ytJobs.set(j.id, j); renderPanel('sound'); }) }, '⤓ YouTube'),
        h('input', { type: 'text', class: 'grow', value: s.name, onchange: guard((e) => api('PATCH', '/sounds/' + s.id, { name: e.target.value })) }),
        h('button', { class: 'x', title: t('soundOrganize'), onclick: () => { if (editing) soundEdit.delete(s.id); else soundEdit.add(s.id); renderPanel('sound'); } }, editing ? '▴' : '▾'),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if ((await ask(t('confirmDel')))) await api('DELETE', '/sounds/' + s.id); }) }, '×')),
      s.tags?.length > 0 && h('div', { class: 'tags' }, s.tags.map((tg) => h('span', { class: 'chip', onclick: () => { soundSearch = tg; renderPanel('sound'); } }, '#' + tg))),
      editing && h('div', { class: 'sound-edit' },
        h('label', {}, t('soundGroup'), h('input', { type: 'text', list: 'sound-groups', maxlength: 40, value: s.group, placeholder: t('noGroup'), onchange: (e) => patch({ group: e.target.value })() })),
        h('label', {}, t('soundSubgroup'), h('input', { type: 'text', maxlength: 40, value: s.subgroup, disabled: !s.group, onchange: (e) => patch({ subgroup: e.target.value })() })),
        h('label', {}, t('soundTags'), h('input', { type: 'text', value: (s.tags ?? []).join(', '), placeholder: t('soundTagsHint'), onchange: (e) => patch({ tags: e.target.value })() }))),
      h('div', { class: 'line' },
        isOn ? h('button', { class: 'primary', title: t(s.kind === 'radio' ? 'stop' : 'pause'), onclick: guard(() => api('POST', `/sounds/${s.id}/${s.kind === 'radio' ? 'stop' : 'pause'}`)) }, s.kind === 'radio' ? '⏹ ' + t('stop') : '⏸ ' + t('pause'))
          : h('button', { class: 'primary', disabled: s.kind === 'youtube', title: paused ? t('resume') : t('play'), onclick: guard(() => api('POST', `/sounds/${s.id}/play`)) }, '▶ ' + (paused ? t('resume') : t('play'))),
        h('button', { onclick: guard(() => api('POST', `/sounds/${s.id}/stop`)) }, t('stop')),
        s.kind !== 'radio' && h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: s.loop, onchange: guard((e) => api('PATCH', '/sounds/' + s.id, { loop: e.target.checked })) }), t('loop')),
        h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: s.volume, title: t('volume'), onchange: guard((e) => api('PATCH', '/sounds/' + s.id, { volume: Number(e.target.value) })) })));
}

// ------------------------------------------------------------------ compendium (GM)
const CATS = () => [['weapon', t('invWeapons')], ['armor', t('invArmor')], ['consumable', t('invConsumable')], ['bag', t('invBag')], ['other', t('invOther')]];
let compOpen = new Set(); // ids of entries whose editor is open
const compEditing = () => inPanels(document.activeElement) && (!!document.activeElement.dataset.search || (compOpen.size > 0 && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)));
/** Players: what their sheets carry changes all the time, so the tab asks the server each time it opens. */
const refreshComp = guard(async () => {
  if (isGM() && S.compView === 'global') { S.compGlobal = await request('GET', '/admin/api/compendium'); }
  else { const r = await api('GET', '/compendium'); S.compendium = r.entries; S.npcs = r.npcs; }
  if (shown('comp')) renderPanel('comp');
});
const bonusText = (d) => Object.entries(d.bonuses ?? {}).map(([k, v]) => `${S.system?.stats.find((x) => x.id === k)?.label ?? k} ${v > 0 ? '+' : ''}${v}`).join(', ');
/** One line of facts about an entry (players read it, the GM sees it above the editor). */
function entrySummary(e) {
  const d = e.data;
  if (e.kind === 'spell') return [`${t('cost')} ${d.cost} ${d.costType === 'hp' ? t('hp') : t('mp')}`, d.stat && statLabel(d.stat), d.continuous && t('continuous')].filter(Boolean).join(' · ');
  return [d.pdef && `${t('defP')} ${d.pdef}`, d.mdef && `${t('defM')} ${d.mdef}`, bonusText(d), d.equipExpr].filter(Boolean).join(' · ');
}
/** The GM's in-place editor of an entry. save(body) sends { name, data }. */
function entryEditor(e, save) {
  const d = structuredClone(e.data); let name = e.name; const hide = { ...(e.hide ?? {}) };
  const num = (key) => h('input', { type: 'number', class: 'n', value: d[key] ?? 0, oninput: (ev) => { d[key] = Number(ev.target.value) || 0; } });
  const txt = (key, attrs = {}) => h('input', { type: 'text', value: d[key] ?? '', ...attrs, oninput: (ev) => { d[key] = ev.target.value; } });
  const chk = (key, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!d[key], onchange: (ev) => { d[key] = ev.target.checked; } }), label);
  const fields = e.kind === 'spell'
    ? [h('div', { class: 'line' }, h('label', {}, t('cost'), num('cost')),
        (() => { const sel = h('select', { onchange: (ev) => { d.costType = ev.target.value; } }, h('option', { value: 'mp' }, t('mp')), h('option', { value: 'hp' }, t('hp'))); sel.value = d.costType ?? 'mp'; return sel; })(),
        statPick(d.stat || defaultSpellStat(), (v) => { d.stat = v; }, t('spellStat')), chk('continuous', t('continuous'))),
      withRollTool(h('textarea', { rows: 3, placeholder: t('effect'), oninput: (ev) => { d.effect = ev.target.value; } }, d.effect ?? ''), rollTypes)]
    : [h('div', { class: 'line' },
        // a new item has no type yet (0.6.6): it is saved only once one is chosen
        (() => { const sel = h('select', { class: d.type ? '' : 'need', onchange: (ev) => { d.type = ev.target.value || undefined; sel.classList.toggle('need', !d.type); if (saveBtn) saveBtn.disabled = !d.type; } },
          !d.type && h('option', { value: '' }, t('chooseType')), CATS().map(([k, l]) => h('option', { value: k }, l))); sel.value = d.type ?? ''; return sel; })(),
        h('label', {}, t('defP'), num('pdef')), h('label', {}, t('defM'), num('mdef'))),
      h('label', {}, t('slotsExpr'), txt('equipExpr', { class: 'code' })),
      h('label', {}, t('damage'), txt('damage', { class: 'code grow', placeholder: '[pdmg 2d30 | physique]' })),
      S.system && h('div', { class: 'line' }, S.system.stats.map((st) => h('label', {}, st.label, h('input', { type: 'number', class: 'n', value: d.bonuses?.[st.id] ?? 0,
        oninput: (ev) => { const v = Number(ev.target.value) || 0; d.bonuses ??= {}; if (v) d.bonuses[st.id] = v; else delete d.bonuses[st.id]; } })))),
      withRollTool(h('textarea', { rows: 3, placeholder: t('effect'), oninput: (ev) => { d.notes = ev.target.value; } }, d.notes ?? ''), rollTypes)];
  const saveBtn = h('button', { class: 'primary', disabled: e.kind === 'item' && !d.type, title: e.kind === 'item' && !d.type ? t('chooseTypeFirst') : null, onclick: guard(async () => {
    if (e.kind === 'item' && !d.type) return toast(t('chooseTypeFirst'));
    await save({ name, data: { ...d, name }, hide }); compOpen.delete(e.id); toast(t('saved'), false); renderPanel();
  }) }, t('save'));
  return h('div', { class: 'entry-edit' },
    h('input', { type: 'text', class: 'title', value: name, maxlength: 80, oninput: (ev) => { name = ev.target.value; } }),
    hideBoxes(hide), fields, h('div', { class: 'line' }, saveBtn));
}
/**
 * A new item (0.6.6): a window with the item itself, with no type at first; it is created (create(body)) only once a type is chosen, and
 * nothing is created if the window is closed.
 */
function newItemDialog(create) {
  $('.modal')?.remove();
  const close = () => $('.modal')?.remove();
  const draft = { id: 'new', kind: 'item', name: t('newItem'), data: {} };
  document.body.append(h('div', { class: 'modal', onclick: (ev) => { if (ev.target === ev.currentTarget) close(); } },
    h('div', { class: 'modal-card new-item' }, h('button', { class: 'x close', onclick: close }, '×'), h('h3', {}, t('newItem')),
      entryEditor(draft, async (body) => { await create(body); close(); }))));
  $('.modal .entry-edit input.title')?.select();
}
/** Live name filter shared by every compendium view; keeps the caret where it was across re-renders. */
let compSearch = '';
let compSort = readJSON((() => { try { return window.localStorage; } catch { return null; } })(), 'compSort', 'az');
/** The entries that match the search, in the chosen order (ROADMAP 4 §7.1). Journal entries match by title. */
const found = (list) => sortEntries(list.filter((x) => matchesSearch(x.name ?? x.title, compSearch)), compSort);
function compSortBox() {
  const sel = h('select', { class: 'comp-sort', title: t('sortBy'), onchange: (e) => { compSort = e.target.value; writeJSON(storage(), 'compSort', compSort); renderPanel('comp', { force: true }); } },
    COMP_SORTS.map((k) => h('option', { value: k }, t('sort_' + k))));
  sel.value = compSort; return sel;
}
function searchBox() {
  return h('input', { type: 'search', class: 'search', placeholder: '🔍 ' + t('search'), value: compSearch, 'data-search': '1', oninput: (e) => {
    compSearch = e.target.value; const pos = e.target.selectionStart;
    renderPanel('comp', { force: true });
    const box = $('[data-search]'); if (box) { box.focus(); box.setSelectionRange(pos, pos); }
  } });
}
const byCategory = (entries) => CATS().map(([k, label]) => [label, entries.filter((e) => e.kind === 'item' && e.category === k), k]).filter(([, list]) => list.length);
/** A group of the compendium that folds when its title is clicked (buttons and boxes in the title still work). */
const compGroups = () => readJSON(storage(), 'compGroups', {});
/**
 * Groups that start open (0.6.6: the Items block, which holds the categories, folds at once with a click on its title; the others start
 * folded as before). The state keeps the open ones (true), and for these, the folded ones (false).
 */
const OPEN_BY_DEFAULT = new Set(['items']);
const groupOpen = (key) => (OPEN_BY_DEFAULT.has(key) ? compGroups()[key] !== false || !!compSearch.trim() : isGroupOpen(compGroups(), key, !!compSearch.trim()));
function toggleCompGroup(key) {
  const st = compGroups();
  if (OPEN_BY_DEFAULT.has(key)) { const next = { ...st }; if (st[key] === false) delete next[key]; else next[key] = false; layoutSet('compGroups', next); }
  else layoutSet('compGroups', toggleGroup(st, key));
}
/** Open or fold every sub-group of a block at once (its ⊞ / ⊟ button). */
function setGroups(keys, open) { const next = { ...compGroups() }; for (const k of keys) if (open) next[k] = true; else delete next[k]; layoutSet('compGroups', next); renderPanel('comp', { force: true }); }
function fold(key, head, ...kids) {
  const open = groupOpen(key);
  head.classList.add('fold-head');
  head.prepend(h('span', { class: 'chev' + (open ? ' open' : '') }, '›'));
  if (COMP_SECTIONS.includes(key)) { head.dataset.float = sectionFloatId('comp', key); head.append(sectionPop('comp', key) || ''); } // its own window (0.6.6)
  const btns = [...head.children].filter((c) => c.tagName === 'BUTTON');
  if (btns.length > 1) head.append(h('span', { class: 'sec-actions' }, btns)); // side by side, at the right of the title
  head.addEventListener('click', (e) => {
    if (e.target.closest('button, input, label, select, a')) return;
    toggleCompGroup(key); renderPanel('comp', { force: true });
  });
  return h('section', { class: 'sec fold' + (open ? ' open' : '') }, head, open && kids);
}
/** The Items block: its categories fold one by one, the block at once, and ⊟ / ⊞ fold or open every category. */
function itemsBlock(button, cats, extra = null) {
  const keys = CATS().map(([k]) => 'cat:' + k), anyOpen = keys.some((k) => isGroupOpen(compGroups(), k));
  return fold('items', h('h3', {}, t('items'), button,
    h('button', { type: 'button', class: 'quiet', title: t(anyOpen ? 'foldAll' : 'unfoldAll'), onclick: () => setGroups(keys, !anyOpen) }, anyOpen ? '⊟' : '⊞')), extra, cats);
}
// ---- compendium sections, each of which can open alone in a window (0.6.6)
const COMP_SECTIONS = ['items', 'spells', 'journal', 'pcs', 'npcs'];
const compSectionTitle = (k) => t({ items: 'items', spells: 'spells', journal: 'journal', pcs: 'pcs', npcs: 'npcs' }[k] ?? k);
let compOnly = null; // while drawing one section for its window
/** A section of the compendium: drawn in the tab unless it has its own window; drawn alone for its window. */
const csec = (key, build) => (compOnly ? (key === compOnly ? build() : null) : floats.has(sectionFloatId('comp', key)) ? null : build());
function compSectionOnly(key) {
  compOnly = key;
  try { return !isGM() ? playerCompendium() : S.compView === 'global' ? globalCompendium() : tableCompendium(); } finally { compOnly = null; }
}
function compPanel() {
  if (!isGM()) return playerCompendium();
  const sw = h('div', { class: 'line seg' },
    ['table', 'global'].map((v) => h('button', { class: S.compView === v ? 'on' : '', onclick: () => { S.compView = v; compOpen = new Set(); refreshComp(); renderPanel(); } }, v === 'table' ? t('compThis') : t('compGlobal'))));
  return h('div', { class: 'pad' }, sw, h('div', { class: 'line comp-tools' }, searchBox(), compSortBox()), S.compView === 'global' ? globalCompendium() : tableCompendium());
}
/** Players: items by category, spells, NPCs (name and picture only). Read-only. */
function playerCompendium() {
  const entry = (e) => h('details', { class: 'entry' }, h('summary', {}, h('b', {}, e.name), h('span', { class: 'dim' }, ' ' + entrySummary(e))), e.bodyHidden && h('p', { class: 'hint' }, t('descHidden')),
    e.data.notes && h('div', { class: 'md-text' }, markdown(e.data.notes, (c) => buttonRoll(c))), e.data.effect && h('div', { class: 'effect-text md-text' }, markdown(e.data.effect, (c) => buttonRoll(c))));
  const all = found(S.compendium), npcs = found(S.npcs), journals = found(S.journals);
  const items = byCategory(all), spells = all.filter((e) => e.kind === 'spell');
  const only = !!compOnly;
  return h('div', { class: only ? '' : 'pad' },
    !only && (S.compendium.length > 0 || S.npcs.length > 0 || S.journals.length > 0) && h('div', { class: 'line comp-tools' }, searchBox(), compSortBox()),
    !only && !S.compendium.length && !S.npcs.length && !S.journals.length && h('p', { class: 'hint' }, t('compPlayerHint')),
    csec('items', () => (items.length > 0 || only) && itemsBlock(null, items.map(([label, list, k]) => fold('cat:' + k, h('h4', {}, label), list.map(entry))))),
    csec('spells', () => (spells.length > 0 || only) && fold('spells', h('h3', {}, t('spells')), spells.map(entry))),
    // a journal entry opens in its own window (ROADMAP 4 §7.2); an NPC shows the same pop-up as the GM's eye (§7.3)
    csec('journal', () => (journals.length > 0 || only) && fold('journal', h('h3', {}, t('journal')), journals.map((j) => h('div', { class: 'entry' }, h('button', { class: 'row grow', title: t('openWindow'), 'data-float': `journal:${j.id}`, onclick: () => openPopup('journal', j) }, entryTitle(j, j.title), h('span', { class: 'dim' }, ' ⧉')))))),
    // 0.6.4: the player characters this player may see (their sheet opens in a window), then the NPCs (the GM's pop-up)
    ...[['pcs', t('pcs'), npcs.filter((n) => n.pc)], ['npcs', t('npcs'), npcs.filter((n) => !n.pc)]].map(([k, title, list]) => csec(k, () => (list.length > 0 || only) && fold(k, h('h3', {}, title),
      h('div', { class: 'npcs' }, list.map((n) => h('button', { type: 'button', class: 'npc', title: t('openWindow'), onclick: () => (n.pc && actorById(n.id) ? popOut(sheetFloatId(n.id)) : openPopup('npc', n)) },
        n.portrait ? h('img', { src: n.portrait, alt: '' }) : h('span', { class: 'avatar' }, '?'), h('b', {}, n.name))))))));
}
/** GM, this table: edit in place, show to players, update copies whose original changed, NPC list. */
function tableCompendium() {
  const row = (e) => {
    const open = compOpen.has(e.id);
    return h('div', { class: 'entry' + (open ? ' open' : '') },
      h('div', { class: 'line' },
        h('button', { class: 'row grow', onclick: () => { if (open) compOpen.delete(e.id); else compOpen.add(e.id); renderPanel(); } }, entryTitle(e, e.name), h('span', { class: 'dim' }, ' ' + entrySummary(e))),
        e.auto && h('span', { class: 'badge', title: t('autoHint') }, 'auto'),
        e.source?.stale && h('button', { class: 'primary', title: t('staleCopy'), onclick: guard(async () => { upsert(S.compendium, await api('POST', `/compendium/${e.id}/refresh`)); renderPanel(); }) }, '↻ ' + t('updateCopy')),
        h('label', { class: 'check', title: t('visibleToPlayers') }, h('input', { type: 'checkbox', checked: e.visible, onchange: guard(async (ev) => { upsert(S.compendium, await api('PATCH', '/compendium/' + e.id, { visible: ev.target.checked })); }) }), '👁'),
        h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if ((await ask(t('confirmDel')))) { await api('DELETE', '/compendium/' + e.id); remove(S.compendium, e.id); renderPanel(); } }) }, '×')),
      open && entryEditor(e, async (body) => upsert(S.compendium, await api('PATCH', '/compendium/' + e.id, body))));
  };
  const create = (kind, type) => guard(async () => {
    const r = await api('POST', '/compendium', { kind, name: kind === 'spell' ? t('newSpell') : t('newItem'), data: type ? { type } : {} });
    upsert(S.compendium, r); compOpen.add(r.id); renderPanel();
  });
  const newItem = () => newItemDialog(async (body) => { const r = await api('POST', '/compendium', { kind: 'item', ...body }); upsert(S.compendium, r); });
  const items = found(S.compendium).filter((e) => e.kind === 'item'), spells = found(S.compendium).filter((e) => e.kind === 'spell');
  return [
    !compOnly && h('p', { class: 'hint' }, t('compGmHint')),
    csec('items', () => itemsBlock(h('button', { class: 'quiet', onclick: newItem }, '+ ' + t('newItem')),
      CATS().map(([k, label]) => { const list = items.filter((e) => e.category === k); return list.length > 0 && fold('cat:' + k, h('h4', {}, label), list.map(row)); }),
      !items.length && h('p', { class: 'hint' }, t('empty')))),
    csec('spells', () => fold('spells', h('h3', {}, t('spells'), h('button', { class: 'quiet', onclick: create('spell') }, '+ ' + t('newSpell'))),
      !spells.length && h('p', { class: 'hint' }, t('empty')), spells.map(row))),
    csec('journal', () => fold('journal', h('h3', {}, t('journal')),
      !S.journals.length && h('p', { class: 'hint' }, t('empty')),
      found(S.journals).map((j) => h('div', { class: 'entry' }, h('div', { class: 'line' },
        h('button', { class: 'row grow', title: t('openWindow'), 'data-float': `journal:${j.id}`, onclick: () => openPopup('journal', j) }, entryTitle(j, j.title), h('span', { class: 'dim' }, ' ' + visLabel(j) + ' ⧉')),
        eyeBtn('journal', j),
        h('label', { class: 'check', title: t('journalVisibleHint') }, h('input', { type: 'checkbox', checked: j.visibility === 'all', onchange: guard(async (ev) => { upsert(S.journals, await api('PATCH', '/journals/' + j.id, { visibility: ev.target.checked ? 'all' : 'gm' })); renderPanel(); }) }), '👁')))))),
    csec('npcs', () => fold('npcs', h('h3', {}, t('npcs')), h('p', { class: 'hint' }, t('npcHint')),
      found(S.actors).filter((a) => !isPC(a) && !a.copy).map((a) => h('label', { class: 'line check' }, h('input', { type: 'checkbox', checked: a.shown, onchange: guard(async (ev) => { Object.assign(a, await api('PATCH', '/actors/' + a.id, { shown: ev.target.checked })); }) }),
        h('b', { class: 'grow' }, a.name), h('span', { class: 'dim' }, `${t('level')} ${a.data.bio.level}`), eyeBtn('npc', a))))),
  ];
}
/** A dropdown of checkboxes: null = everything ticked. */
function multiPick(label, options, chosen, onChange) {
  const all = options.map(([v]) => v), cur = chosen ?? all;
  return h('details', { class: 'multi' }, h('summary', {}, `${label} (${cur.length}/${all.length})`),
    options.map(([v, text]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: cur.includes(v), onchange: (e) => {
      const next = e.target.checked ? [...cur, v] : cur.filter((x) => x !== v);
      onChange(next.length === all.length ? null : next);
    } }), text)));
}
/** GM, everything: all tables and outside tables, filters on tables and campaigns, "add to this table". */
function globalCompendium() {
  const g = S.compGlobal;
  if (!g) return h('p', { class: 'hint' }, '…');
  const OUT = '', NONE = 0;
  const tableOpts = [[OUT, t('outside')], ...g.tables.map((x) => [x.slug, x.name])];
  const campOpts = [[NONE, t('noCampaign')], ...g.campaigns.map((c) => [c.id, c.name])];
  const f = S.compFilter;
  const keep = (x) => (!f.tables || f.tables.includes(x.table ?? OUT)) && (!f.campaigns || f.campaigns.includes(x.campaignId ?? NONE));
  const tag = (x) => h('span', { class: 'dim' }, ' · ', x.table ? g.tables.find((tb) => tb.slug === x.table)?.name ?? x.table : t('outside'),
    x.campaignId && ' · ' + (g.campaigns.find((c) => c.id === x.campaignId)?.name ?? ''));
  const addHere = (path, x) => (x.table === S.table.slug ? h('span', { class: 'dim' }, t('inThisTable'))
    : h('button', { onclick: guard(async () => { const r = await api('POST', path, { id: x.id }); if (path.includes('actors')) upsert(S.actors, r); else if (path.includes('journals')) upsert(S.journals, r); else upsert(S.compendium, r); toast(t('saved'), false); await refreshComp(); }) }, '+ ' + t('addToTable')));
  const row = (e) => {
    const open = compOpen.has(e.id), outside = !e.table;
    return h('div', { class: 'entry' + (open ? ' open' : '') },
      h('div', { class: 'line' },
        h('button', { class: 'row grow', onclick: () => { if (!outside) return; if (open) compOpen.delete(e.id); else compOpen.add(e.id); renderPanel(); } }, h('b', {}, e.name), tag(e)),
        addHere('/compendium/import', e),
        outside && h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if ((await ask(t('confirmDel')))) { await request('DELETE', '/admin/api/compendium/' + e.id); await refreshComp(); } }) }, '×')),
      open && entryEditor(e, async (body) => { await request('PATCH', '/admin/api/compendium/' + e.id, { ...body, table: S.table.slug }); await refreshComp(); }));
  };
  const entries = found(g.entries.filter(keep)), npcs = found(g.npcs.filter(keep)), journals = (g.journals ?? []).filter(keep).filter((j) => matchesSearch(j.title, compSearch));
  const newCamp = h('select', {}, h('option', { value: '' }, t('noCampaign')), g.campaigns.map((c) => h('option', { value: c.id }, c.name)));
  const create = (kind) => guard(async () => {
    const campaign = newCamp.value ? Number(newCamp.value) : null;
    if (kind === 'item') return newItemDialog(async (body) => { await request('POST', '/admin/api/compendium', { kind, ...body, table: S.table.slug, campaignId: campaign }); await refreshComp(); }); // 0.6.6
    const r = await request('POST', '/admin/api/compendium', { kind, name: t('newSpell'), table: S.table.slug, campaignId: campaign });
    compOpen.add(r.id); await refreshComp();
  });
  return [
    !compOnly && h('div', { class: 'line' }, multiPick(t('tables'), tableOpts, f.tables, (v) => { f.tables = v; renderPanel(); }), multiPick(t('campaigns'), campOpts, f.campaigns, (v) => { f.campaigns = v; renderPanel(); })),
    !compOnly && h('div', { class: 'line' }, h('span', { class: 'dim' }, t('outside') + ' :'), newCamp, h('button', { onclick: create('item') }, '+ ' + t('newItem')), h('button', { onclick: create('spell') }, '+ ' + t('newSpell'))),
    csec('items', () => itemsBlock(null, byCategory(entries).map(([label, list, k]) => fold('cat:' + k, h('h4', {}, label), list.map(row))), !entries.some((e) => e.kind === 'item') && h('p', { class: 'hint' }, t('empty')))),
    csec('spells', () => fold('spells', h('h3', {}, t('spells')), entries.filter((e) => e.kind === 'spell').map(row), !entries.some((e) => e.kind === 'spell') && h('p', { class: 'hint' }, t('empty')))),
    csec('journal', () => fold('journal', h('h3', {}, t('journal'), h('button', { class: 'quiet', onclick: guard(async () => { const r = await request('POST', '/admin/api/journals', { title: t('newEntry'), campaignId: newCamp.value ? Number(newCamp.value) : null }); compOpen.add('j' + r.id); await refreshComp(); }) }, '+ ' + t('newEntry'))),
      journals.map((j) => { const open = compOpen.has('j' + j.id), outside = !j.table, d = { title: j.title, body: j.body };
        return h('div', { class: 'entry' + (open ? ' open' : '') },
          h('div', { class: 'line' }, h('button', { class: 'row grow', onclick: () => { if (!outside) return; if (open) compOpen.delete('j' + j.id); else compOpen.add('j' + j.id); renderPanel(); } }, h('b', {}, j.title), tag(j)),
            addHere('/journals/import', j),
            outside && h('button', { class: 'x', title: t('del'), onclick: guard(async () => { if ((await ask(t('confirmDel')))) { await request('DELETE', '/admin/api/journals/' + j.id); await refreshComp(); } }) }, '×')),
          open && h('div', { class: 'entry-edit' }, h('input', { type: 'text', class: 'title', value: d.title, maxlength: 120, oninput: (ev) => { d.title = ev.target.value; } }),
            h('textarea', { rows: 6, oninput: (ev) => { d.body = ev.target.value; } }, d.body),
            h('button', { class: 'primary', onclick: guard(async () => { await request('PATCH', '/admin/api/journals/' + j.id, d); compOpen.delete('j' + j.id); toast(t('saved'), false); await refreshComp(); }) }, t('save'))));
      }), !journals.length && h('p', { class: 'hint' }, t('empty')))),
    // sheets in two groups, as in the Sheets tab: NPCs, and player characters (a player can edit them) apart
    ...[['npcs', t('npcs'), npcs.filter((n) => !n.pc)], ['pcs', t('pcs'), npcs.filter((n) => n.pc)]].map(([k, title, list]) => csec(k, () => fold(k, h('h3', {}, title),
      list.map((n) => h('div', { class: 'line entry' }, h('span', { class: 'row grow' }, h('b', {}, n.name), h('span', { class: 'dim' }, ` ${t('level')} ${n.level}`), tag(n)), addHere('/actors/import', n))),
      !list.length && h('p', { class: 'hint' }, t('empty'))))),
  ];
}

// ------------------------------------------------------------------ roll statistics (pass 5 §5.8; players too since 0.6.5)
// Recorded by the server at every roll (a roll deleted from the chat still counts); filters by dates, player, sheet and type of roll, first
// rolls only or rerolls too, and the same statistics per character. A player gets only the stat checks of the PCs and of the sheets they may
// see: the server filters them.
const rollFilter = { from: '', to: '', user: '', actor: '', type: '', rerolls: '' };
let rollData = null;
const loadRollStats = guard(async () => {
  const q = new URLSearchParams(Object.entries(rollFilter).filter(([, v]) => v !== ''));
  rollData = await api('GET', '/rolls/stats' + (q.size ? '?' + q : ''));
  if (shown('stats')) renderPanel('stats', { force: true });
});
function statsPanel() {
  if (!rollData) { loadRollStats(); return h('div', { class: 'pad' }, h('p', { class: 'hint' }, '…')); }
  const d = rollData, st = d.stats;
  const set = (k) => (e) => { rollFilter[k] = e.target.value; loadRollStats(); };
  const pick = (k, label, opts) => { const sel = h('select', { title: label, onchange: set(k) }, h('option', { value: '' }, label), opts.map(([v, l]) => h('option', { value: v }, l))); sel.value = rollFilter[k]; return sel; };
  const typeName = (x) => S.system?.stats.find((y) => y.id === x.id)?.label ?? S.system?.rollTypes.find((y) => y.id === x.id)?.label ?? S.system?.quickRolls.find((y) => y.id === x.id)?.label ?? x.label ?? x.id;
  const fact = (label, value) => h('div', { class: 'stat-fact' }, h('b', {}, value), h('span', { class: 'dim' }, label));
  const rate = (label, v, cls) => h('div', { class: 'rate ' + cls }, h('span', {}, label), h('span', { class: 'bar' }, h('i', { style: `width:${v}%` })), h('b', {}, `${v} %`));
  return h('div', { class: 'pad roll-stats' },
    h('section', { class: 'sec' }, h('h3', {}, t('rollStats')), h('p', { class: 'hint' }, t('rollStatsHint')),
      h('div', { class: 'line' }, h('label', {}, t('statsFrom'), h('input', { type: 'date', value: rollFilter.from, onchange: set('from') })), h('label', {}, t('statsTo'), h('input', { type: 'date', value: rollFilter.to, onchange: set('to') }))),
      h('div', { class: 'line' }, pick('user', t('statsAllPlayers'), d.users.map((u) => [u.id, u.name])), pick('actor', t('statsAllSheets'), d.actors.map((a) => [a.id, a.name])),
        pick('type', d.checksOnly ? t('statsAllChecks') : t('statsAllTypes'), d.types.map((x) => [x.id, typeName(x)])),
        pick('rerolls', t('statsWithRerolls'), [['0', t('statsFirstOnly')]])),
      d.checksOnly && h('p', { class: 'hint' }, t('statsPlayerHint')),
      Object.values(rollFilter).some(Boolean) && h('button', { class: 'quiet', onclick: () => { for (const k of Object.keys(rollFilter)) rollFilter[k] = ''; loadRollStats(); } }, t('statsClear'))),
    h('section', { class: 'sec' }, h('div', { class: 'stat-facts' }, fact(t('statsCount'), st.count), fact(t('statsAverage'), st.average), fact(t('statsRerolls'), st.rerolls))),
    st.checks.count > 0 && h('section', { class: 'sec' }, h('h3', {}, `${t('statsChecks')} (${st.checks.count})`),
      rate(t('success'), st.checks.success, 'ok'), rate(t('failure'), st.checks.failure, 'bad'), rate(t('critSuccess'), st.checks.critSuccess, 'ok crit'), rate(t('critFailure'), st.checks.critFailure, 'bad crit')),
    st.firstDice.map((dd) => {
      const max = Math.max(1, ...Object.values(dd.counts));
      return h('section', { class: 'sec' }, h('h3', {}, `${t('statsFirstDie')} d${dd.faces}`, h('span', { class: 'dim' }, `\u00a0· ${dd.count} · ${t('statsAverage').toLowerCase()} ${dd.average} (${t('statsExpected')} ${dd.expected})`)),
        dd.faces <= 100 ? h('div', { class: 'die-hist', style: `--n:${dd.faces}` }, Array.from({ length: dd.faces }, (_, i) => i + 1).map((v) => {
          const n = dd.counts[v] ?? 0;
          return h('div', { class: 'col', title: `${v} : ${n}` }, h('i', { style: `height:${Math.round((n / max) * 100)}%` }), dd.faces <= 20 && h('span', {}, v));
        })) : h('p', { class: 'hint' }, t('statsTooMany')));
    }),
    d.byActor?.length > 0 && h('section', { class: 'sec' }, h('h3', {}, t('statsByActor')), // 0.6.5: each character, with the filters above
      h('table', { class: 'stats-by' }, h('tr', {}, h('th', {}, t('statsSheet')), h('th', {}, t('statsCount')), h('th', {}, t('statsAverage')), h('th', {}, t('success')), h('th', {}, t('critSuccess')), h('th', {}, t('critFailure'))),
        d.byActor.map((x) => h('tr', { class: String(x.id) === rollFilter.actor ? 'on' : '', title: t('statsPickSheet'), onclick: () => { rollFilter.actor = String(x.id) === rollFilter.actor ? '' : String(x.id); loadRollStats(); } },
          h('td', {}, x.name), h('td', {}, x.stats.count), h('td', {}, x.stats.average),
          h('td', {}, x.stats.checks.count ? `${x.stats.checks.success} %` : '—'), h('td', {}, x.stats.checks.count ? `${x.stats.checks.critSuccess} %` : '—'), h('td', {}, x.stats.checks.count ? `${x.stats.checks.critFailure} %` : '—'))))),
    !st.count && h('p', { class: 'hint' }, t('empty')));
}

// ------------------------------------------------------------------ saved systems: preview the differences, then apply
const short = (v) => { const x = typeof v === 'string' ? v : JSON.stringify(v); return x.length > 80 ? x.slice(0, 77) + '…' : x; };
function dialog(title, body, actions) {
  $('.modal')?.remove();
  const close = () => $('.modal')?.remove();
  document.body.append(h('div', { class: 'modal', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'modal-card' }, h('button', { class: 'x close', onclick: close }, '×'), h('h3', {}, title), body,
      h('div', { class: 'line' }, actions.map(([label, fn, primary]) => h('button', { class: primary ? 'primary' : '', onclick: guard(async () => { await fn(); close(); }) }, label))))));
}
/** Show what a saved system would change in this table, and apply it on confirmation. */
const previewSystem = guard(async (systemId, intro) => {
  const { name, diff } = await api('GET', `/system/diff/${systemId}`);
  const OP = { added: t('opAdded'), removed: t('opRemoved'), changed: t('opChanged') };
  dialog(`${t('diffTitle')} : ${name}`, h('div', {}, intro && h('p', {}, intro),
    !diff.length ? h('p', { class: 'hint' }, t('noDiff')) : h('ul', { class: 'diff' }, diff.map((d) => h('li', { class: d.op },
      h('code', {}, d.path), ' ', h('b', {}, OP[d.op]), d.op === 'changed' ? [' : ', h('span', { class: 'dim' }, short(d.before)), ' → ', short(d.after)] : d.op === 'added' ? [' : ', short(d.after)] : null)))),
  [[t('applyNow'), async () => { await api('POST', `/system/apply/${systemId}`); S.draft = null; await loadState(); renderAll(); toast(t('saved'), false); }, true], [t('cancel'), () => {}]]);
});
/** System tab, top: save this table's rules to the library, update a saved one, apply one. */
function systemLibrary() {
  const pick = (label, fn) => h('select', { onchange: (e) => { const id = Number(e.target.value); e.target.value = ''; if (id) fn(id); } },
    h('option', { value: '' }, label), S.savedSystems.map((x) => h('option', { value: x.id }, x.name)));
  const reloadLib = async () => { S.savedSystems = (await request('GET', '/admin/api/systems')).systems; renderPanel(); };
  return h('section', { class: 'sec' }, h('h3', {}, t('systemsLib')), h('div', { class: 'line' },
    h('button', { onclick: guard(async () => { const name = await ask(t('systemName'), { input: S.system.name }); if (!name) return; await request('POST', '/admin/api/systems', { name, table: S.table.slug }); await reloadLib(); toast(t('saved'), false); }) }, t('saveSystemAs')),
    S.savedSystems.length > 0 && pick(t('updateSystem'), guard(async (id) => { if (!(await ask(t('confirmOverwrite')))) return; await request('PATCH', `/admin/api/systems/${id}`, { table: S.table.slug }); await reloadLib(); toast(t('saved'), false); })),
    S.savedSystems.length > 0 && pick(t('applySystem'), (id) => previewSystem(id))));
}

// ------------------------------------------------------------------ system editor (GM)
/**
 * The bio fields (pass 5 §5.5): add, rename (FR / EN), delete. "level" feeds the formulas (lvl): renamed, never deleted. A field the
 * system's formulas use is refused by the server on save, with where. Sheets keep the values of deleted fields in their data.
 */
function bioEditor(draft) {
  const txt = (obj, key, attrs = {}) => h('input', { type: 'text', ...attrs, value: obj[key] ?? '', oninput: (e) => { obj[key] = e.target.value; } });
  draft.labels ??= {}; draft.labels.bio ??= {};
  draft.bio ??= ['race', 'class', 'element', 'level'].map((id) => ({ id }));
  const idIn = h('input', { type: 'text', class: 'code idf', placeholder: 'id (age, origine...)', maxlength: 30 });
  const addField = () => {
    const id = idIn.value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!id) return; if (draft.bio.some((f) => f.id === id)) return toast(t('bioExists'));
    draft.bio.push({ id }); draft.labels.bio[id] = { fr: idIn.value.trim(), en: idIn.value.trim() }; renderPanel();
  };
  return h('div', {},
    h('div', { class: 'bio-labels' }, h('span'), h('b', {}, 'FR'), h('b', {}, 'EN'), h('span'),
      draft.bio.map((f, i) => {
        const lb = draft.labels.bio[f.id] ??= { ...(f.label ?? {}) };
        const def = BIO_KEYS[f.id] ? t(BIO_KEYS[f.id]) : f.id;
        return [h('code', { class: 'dim' }, f.id), txt(lb, 'fr', { maxlength: 40, placeholder: def }), txt(lb, 'en', { maxlength: 40, placeholder: def }),
          h('button', { class: 'x', title: f.id === 'level' ? t('bioLevelLocked') : t('del'), disabled: f.id === 'level', onclick: () => { draft.bio.splice(i, 1); delete draft.labels.bio[f.id]; renderPanel(); } }, '×')];
      })),
    h('div', { class: 'line' }, idIn, h('button', { class: 'add', onclick: addField }, '+ ' + t('add'))));
}
const signedPts = (n) => (n > 0 ? '+' : '') + n;
function systemPanel() {
  if (!S.draft) { S.draft = structuredClone(S.system); S.draft.spells ??= { armedStat: 'foc', unarmedStat: 'int' }; S.draftBase = JSON.stringify(S.draft); }
  const draft = S.draft;
  draft.spells ??= { armedStat: 'foc', unarmedStat: 'int' };
  // the points to spend (0.6.3): startPoints at level 1, plus the levelPoints formula at each level reached; the table below follows the typing
  const pointsOut = h('div', { class: 'points-preview' });
  const showPoints = debounce(() => api('POST', '/system/points', { startPoints: draft.character.startPoints, levelPoints: draft.character.levelPoints })
    .then((r) => fill(pointsOut, r.ok ? h('table', { class: 'points-table' }, h('tr', {}, h('th', {}, t('level')), r.levels.map((x) => h('td', {}, x.lvl))),
      h('tr', {}, h('th', {}, t('pointsGained')), r.levels.map((x) => h('td', {}, x.lvl > 1 ? signedPts(x.gain) : '—'))), h('tr', {}, h('th', {}, t('pointsTotal')), r.levels.map((x) => h('td', {}, x.total))))
      : h('span', { class: 'result err' }, r.error))).catch(() => {}), 250);
  showPoints();
  const REQUIRED = ['maxhp', 'maxmp', 'maxfav', 'act'];
  const status = (el, r) => { el.textContent = r.ok ? `= ${r.total}${r.dice?.length ? ' ' + JSON.stringify(r.dice.map((d) => d.results)) : ''}${r.actor ? ` (${r.actor})` : ''}` : r.error; el.className = 'result ' + (r.ok ? 'ok' : 'err'); };
  const test = (formula, el, dice) => api('POST', '/system/test', { formula, dice, actorId: S.actorId }).then((r) => status(el, r)).catch(() => {});
  const txt = (obj, key, attrs = {}) => h('input', { type: 'text', ...attrs, value: obj[key] ?? '', oninput: (e) => { obj[key] = e.target.value; } });
  const numf = (obj, key) => h('input', { type: 'number', class: 'n', value: obj[key] ?? 0, oninput: (e) => { obj[key] = Number(e.target.value) || 0; } });
  const aliasField = (obj) => h('input', { type: 'text', class: 'code', placeholder: t('aliases'), value: (obj.aliases || []).join(', '), oninput: (e) => { obj.aliases = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); } });
  const delBtn = (list, i, locked) => h('button', { class: 'x', title: t('del'), disabled: locked, onclick: () => { list.splice(i, 1); renderPanel(); } }, '×');
  const addBtn = (list, item) => h('button', { class: 'add', onclick: () => { list.push(item); renderPanel(); } }, '+ ' + t('add'));
  const sec = (title, ...kids) => h('section', { class: 'sec' }, h('h3', {}, title), ...kids);
  const formulaRow = (list, item, i, dice, locked) => {
    const out = h('span', { class: 'result' });
    const run = debounce(() => test(item.formula, out, dice), 250);
    run();
    return h('div', { class: 'formula-row' },
      h('div', { class: 'line' }, txt(item, 'label', { class: 'grow', placeholder: t('name') }), txt(item, 'id', { class: 'code idf', disabled: locked }), delBtn(list, i, locked)),
      !dice && aliasField(item),
      h('input', { type: 'text', class: 'code', value: item.formula, oninput: (e) => { item.formula = e.target.value; run(); } }), out);
  };
  const tester = (() => { const f = h('input', { type: 'text', class: 'code grow', placeholder: 'con*(lvl+1)' }), o = h('span', { class: 'result' }), dice = h('input', { type: 'checkbox' });
    return h('div', { class: 'line' }, f, h('label', { class: 'check' }, dice, 'dice'), h('button', { onclick: () => test(f.value, o, dice.checked) }, t('validate')), o); })();
  // the raw JSON is a second copy of the draft: typed in, it is what Save sends (it used to be ignored unless "Test" was pressed first)
  const rawText = JSON.stringify(draft, null, 2);
  const raw = h('textarea', { class: 'code', rows: 12, spellcheck: 'false' }, rawText);
  const save = guard(async () => {
    let body = draft;
    if (raw.value !== rawText) { try { body = JSON.parse(raw.value); } catch (e) { throw new Error(t('rawJsonBad') + ' ' + e.message); } }
    const r = await api('PUT', '/system', body); S.system = r; S.draft = null; toast(t('saved'), false); await loadState(); renderAll();
  });
  // sheets in manual mode: their typed value wins over a derived formula, whatever the formula says
  const manualSheets = S.actors.filter((a) => a.data?.manual?.on && Object.entries(a.data.manual).some(([k, v]) => k !== 'on' && v != null && draft.derived.some((d) => d.id === k)))
    .map((a) => `${a.name} (${Object.entries(a.data.manual).filter(([k, v]) => k !== 'on' && v != null && draft.derived.some((d) => d.id === k)).map(([k]) => k).join(', ')})`);
  const tierRows = Object.entries(draft.knowledgeTiers).map(([k, v]) => h('div', { class: 'line' }, t('tier'),
    h('input', { type: 'number', class: 'n', value: k, onchange: (e) => { delete draft.knowledgeTiers[k]; draft.knowledgeTiers[Number(e.target.value) || 1] = v; renderPanel(); } }), '→',
    h('input', { type: 'number', class: 'n', value: v, onchange: (e) => { draft.knowledgeTiers[k] = Number(e.target.value) || 0; } }),
    h('button', { class: 'x', onclick: () => { delete draft.knowledgeTiers[k]; renderPanel(); } }, '×')));
  return h('div', { class: 'pad' }, systemLibrary(),
    h('div', { class: 'line' }, h('button', { class: 'primary', onclick: save }, t('save')),
      h('button', { onclick: guard(async () => { if (!(await ask(t('confirmDel')))) return; await api('POST', '/system/reset'); S.draft = null; await loadState(); renderAll(); }) }, t('reset')),
      h('button', { onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' })), download: `${draft.id || 'system'}.json` }); a.click(); } }, t('export')),
      h('label', { class: 'filebtn' }, t('import'), h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: guard(async (e) => { S.draft = JSON.parse(await e.target.files[0].text()); renderPanel(); }) }))),
    sec(t('formulaTest'), tester),
    sec(t('statsEditor'), h('p', { class: 'hint' }, t('idHint')),
      draft.stats.map((s, i) => h('div', { class: 'formula-row' }, h('div', { class: 'line' }, txt(s, 'label', { class: 'grow' }), txt(s, 'id', { class: 'code idf' }), delBtn(draft.stats, i, draft.stats.length < 2)), aliasField(s))),
      addBtn(draft.stats, { id: 'new_stat', label: 'Stat', aliases: [] })),
    sec(t('bioLabels'), h('p', { class: 'hint' }, t('bioLabelsHint')), bioEditor(draft)),
    sec(t('charRules'), h('div', { class: 'line' }, h('label', {}, t('baseStat'), numf(draft.character, 'baseStat')),
        h('label', { title: t('startPointsHint') }, t('startPoints'), h('input', { type: 'number', class: 'n', value: draft.character.startPoints ?? 0, oninput: (e) => { draft.character.startPoints = Number(e.target.value) || 0; showPoints(); } })),
        h('label', {}, t('startMax'), numf(draft.character, 'startMaxStat'))),
      h('label', { class: 'level-points' }, t('levelPoints'), h('input', { type: 'text', class: 'code', value: draft.character.levelPoints ?? 'lvl - 1', placeholder: 'lvl - 1',
        oninput: (e) => { draft.character.levelPoints = e.target.value; showPoints(); } })),
      h('p', { class: 'hint' }, t('levelPointsHint')), pointsOut,
      h('div', { class: 'line' }, h('label', { title: t('defaultSpellStatHint') }, t('defaultSpellStat'),
        statPick((() => { const n = String(draft.spells.defaultStat ?? draft.spells.unarmedStat ?? '').toLowerCase(); return draft.stats.find((x) => x.id === n || (x.aliases ?? []).includes(n))?.id ?? draft.stats[0]?.id; })(),
          (v) => { draft.spells.defaultStat = v; }, t('defaultSpellStat'), draft.stats)))),
    sec(t('derived'), manualSheets.length > 0 && h('p', { class: 'hint' }, t('manualSheets') + ' ' + manualSheets.join(', ')), draft.derived.map((d, i) => formulaRow(draft.derived, d, i, false, REQUIRED.includes(d.id))), addBtn(draft.derived, { id: 'new_value', label: 'Value', aliases: [], formula: '0' })),
    sec(t('quick'), draft.quickRolls.map((q, i) => formulaRow(draft.quickRolls, q, i, true, false)), addBtn(draft.quickRolls, { id: 'new_roll', label: 'Roll', formula: '1d20' })),
    sec(t('rollTypes'), draft.rollTypes.map((r, i) => h('div', { class: 'formula-row' },
      h('div', { class: 'line' }, txt(r, 'label', { class: 'grow' }), txt(r, 'id', { class: 'code idf' }), delBtn(draft.rollTypes, i, false)),
      h('div', { class: 'line' },
        (() => { const s = h('select', { onchange: (e) => { r.kind = e.target.value; if (r.kind === 'damage' && !r.dtype) r.dtype = 'physical'; renderPanel(); } }, ['damage', 'heal', 'theal', 'mana', 'generic'].map((k) => h('option', { value: k }, k))); s.value = r.kind; return s; })(),
        r.kind === 'damage' && (() => { const s = h('select', { onchange: (e) => { r.dtype = e.target.value; } }, ['physical', 'magical', 'true'].map((k) => h('option', { value: k }, k))); s.value = r.dtype ?? 'physical'; return s; })(),
        aliasField(r)))),
      addBtn(draft.rollTypes, { id: 'new_type', kind: 'generic', label: 'Roll', aliases: [] })),
    sec(t('tiers'), tierRows, h('button', { class: 'add', onclick: () => { draft.knowledgeTiers[Math.max(0, ...Object.keys(draft.knowledgeTiers).map(Number)) + 1] = -1; renderPanel(); } }, '+ ' + t('add'))),
    sec(t('rulesText'),
      draft.rules.map((r, i) => h('details', {}, h('summary', {}, r.title || '…'),
        h('input', { type: 'text', value: r.title, oninput: (e) => { r.title = e.target.value; } }),
        h('textarea', { rows: 8, oninput: (e) => { r.body = e.target.value; } }, r.body),
        h('button', { class: 'danger', onclick: () => { draft.rules.splice(i, 1); renderPanel(); } }, t('del')))),
      addBtn(draft.rules, { title: '…', body: '' })),
    sec(t('rawJson'), raw, h('button', { onclick: guard(() => { S.draft = JSON.parse(raw.value); renderPanel(); }) }, t('validate'))));
}

boot().catch((e) => { app.textContent = e.message; });
