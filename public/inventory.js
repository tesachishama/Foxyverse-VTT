// Inventory & equipment: item sections, the equipment silhouette (slots from the Foxyverse plugin), slot picker and expression editor.
import { h, t, getLang } from './lib.js';
import { evalEquipSlotsExpr, CANONICAL_SLOTS, slotLabel } from './slots.js';

const SECTIONS = [['weapon', 'invWeapons'], ['armor', 'invArmor'], ['consumable', 'invConsumable'], ['bag', 'invBag'], ['other', 'invOther']];
const WEAPON_SLOTS = ['weapon1', 'weapon2', 'weapon3'];

// ---------------------------------------------------------------- icons (plugin SVGs, recoloured to the theme)
const iconCache = new Map();
function iconText(name) {
  if (!iconCache.has(name)) iconCache.set(name, fetch(`/icons/Icons_${name}.svg`).then((r) => r.text()).then((x) => x.replace(/#4b002c|#ffdbff/gi, 'currentColor')).catch(() => ''));
  return iconCache.get(name);
}
function svgFrom(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  return doc.documentElement.nodeName === 'svg' ? document.importNode(doc.documentElement, true) : null;
}
/** An inline icon that fills itself in once the file is loaded. */
export function icon(name, cls = 'ico') {
  const span = h('span', { class: cls, 'aria-hidden': 'true' });
  iconText(name).then((txt) => { const svg = txt && svgFrom(txt); if (svg) { svg.removeAttribute('id'); span.replaceChildren(svg); } });
  return span;
}

// ---------------------------------------------------------------- tooltip + popover
let tip = null;
const hideTip = () => { if (tip) tip.style.display = 'none'; };
function showTip(e, text) {
  if (!tip) { tip = h('div', { class: 'slot-tip' }); document.body.append(tip); }
  tip.textContent = text; tip.style.display = 'block';
  tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 14) + 'px'; tip.style.top = e.clientY + 16 + 'px';
}
let menuEl = null;
function closeMenu() { menuEl?.remove(); menuEl = null; }
function openMenu(e, title, entries) {
  closeMenu(); hideTip();
  menuEl = h('div', { class: 'slot-menu' }, h('div', { class: 'slot-menu-title' }, title),
    entries.length ? entries.map((en) => h('button', { onclick: () => { closeMenu(); en.run(); } }, en.label)) : h('div', { class: 'dim pad-s' }, t('noFit')));
  document.body.append(menuEl);
  menuEl.style.left = Math.min(window.innerWidth - menuEl.offsetWidth - 8, e.clientX) + 'px'; menuEl.style.top = Math.min(window.innerHeight - menuEl.offsetHeight - 8, e.clientY) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', function off(ev) { if (!menuEl?.contains(ev.target)) { closeMenu(); document.removeEventListener('pointerdown', off); } }), 0);
}

/**
 * env: { a, S, field(a,obj,key,kind,attrs), saveActor(a), rerender(), compBtn(kind,entry), compPick(kind,cb), isGM }
 * Returns the whole inventory block (equipment panel + item sections).
 */
export function inventoryView(env) {
  const { a, S, field, saveActor, rerender, compBtn, addMenu, rollButtons, deleteItem, ammoAction = () => {}, grip = () => null, sortable = (el) => el, moveNear, withRollTool = (ta) => ta, renderText } = env;
  const d = a.data, sys = S.system, lang = getLang(), items = d.items;
  const label = (sl) => slotLabel(sl, lang);
  const ik = (it) => it._k || it.id;
  const owner = new Map(); // slot -> item currently using it
  for (const it of items) for (const sl of it.usedSlots || []) if (sl !== 'other') owner.set(sl, it);
  const optionsOf = (it) => evalEquipSlotsExpr(it.equipExpr || '').options;
  const free = (it, opt) => opt.every((sl) => !owner.has(sl) || owner.get(sl) === it);
  const equipTo = (it, slots) => { it.usedSlots = slots; saveActor(a); rerender(); };

  // ------------------------------------------------ equipment panel
  const weaponBtn = (sl) => {
    const it = owner.get(sl);
    return h('button', { type: 'button', class: 'weapon-slot' + (it ? ' equipped' : ''), 'data-slot': sl, 'aria-label': label(sl) }, icon('weapon', 'ico weapon-ico'));
  };
  const silhouette = h('div', { class: 'silhouette' });
  iconText('equipmentSlots').then((txt) => {
    const svg = txt && svgFrom(txt); if (!svg) return;
    svg.removeAttribute('id'); svg.setAttribute('class', 'sil-svg');
    for (const el of svg.querySelectorAll('[id]')) {
      const id = el.getAttribute('id'); if (!CANONICAL_SLOTS.includes(id)) continue;
      el.removeAttribute('id'); el.setAttribute('class', 'slot-part' + (owner.has(id) ? ' equipped' : '')); el.setAttribute('data-slot', id);
    }
    silhouette.replaceChildren(svg);
  });
  const others = items.filter((it) => (it.usedSlots || []).includes('other'));
  const equipPanel = h('section', { class: 'sec equip-panel' }, h('h3', {}, t('equipSlots')),
    h('div', { class: 'equip-wrap' }, h('div', { class: 'weapon-col' }, WEAPON_SLOTS.map(weaponBtn)), silhouette),
    others.length ? h('div', { class: 'other-chips' }, h('span', { class: 'dim' }, label('other') + ': '), others.map((it) => h('span', { class: 'chip', onclick: () => open(it) }, it.name || '…'))) : null);
  const tipText = (sl) => { const it = owner.get(sl); return it ? `${label(sl)} — ${it.name || '…'}` : `${label(sl)} (${t('emptySlot')})`; };
  equipPanel.addEventListener('pointermove', (e) => { const el = e.target.closest('[data-slot]'); if (el) showTip(e, tipText(el.dataset.slot)); else hideTip(); });
  equipPanel.addEventListener('pointerleave', hideTip);
  equipPanel.addEventListener('click', (e) => {
    const el = e.target.closest('[data-slot]'); if (!el) return;
    const sl = el.dataset.slot, it = owner.get(sl);
    if (it) return open(it);
    // empty slot: offer the unequipped items that can go there (smallest option containing the slot)
    const entries = [];
    for (const cand of items) {
      if ((cand.usedSlots || []).length) continue;
      const opt = optionsOf(cand).filter((o) => o.includes(sl) && free(cand, o)).sort((x, y) => x.length - y.length)[0];
      if (opt) entries.push({ label: `${cand.name || '…'} (${opt.map(label).join(' + ')})`, run: () => equipTo(cand, opt) });
    }
    openMenu(e, label(sl), entries);
  });
  function open(it) { S.openItems.add(ik(it)); rerender(); setTimeout(() => document.getElementById('inv-' + ik(it))?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30); }

  // ------------------------------------------------ item card
  const picker = (it) => {
    const opts = optionsOf(it), cur = (it.usedSlots || []).join('+');
    const optionEls = opts.map((o) => h('option', { value: o.join('+'), disabled: !free(it, o) }, o.map(label).join(' + ')));
    const extra = cur && cur !== 'other' && !opts.some((o) => o.join('+') === cur) ? [h('option', { value: cur }, it.usedSlots.map(label).join(' + '))] : []; // expression changed after equipping
    const sel = h('select', { class: 'slotpick', title: t('slots'), onchange: (e) => { const v = e.target.value; equipTo(it, v === '' ? [] : v.split('+')); } },
      h('option', { value: '' }, t('unequipped')), optionEls, extra, h('option', { value: 'other' }, label('other')));
    sel.value = cur;
    return sel;
  };
  const qty = (it) => h('span', { class: 'qty' },
    h('button', { class: 'x', type: 'button', onclick: () => { it.qty = Math.max(0, (it.qty || 0) - 1); saveActor(a); rerender(); } }, '−'),
    h('b', {}, it.qty ?? 1),
    h('button', { class: 'x', type: 'button', onclick: () => { it.qty = (it.qty || 0) + 1; saveActor(a); rerender(); } }, '+'));
  const statStrip = (it) => h('div', { class: 'bonus-strip' }, sys.stats.map((s) => h('label', {}, h('span', { class: 'dim' }, (s.aliases[0] || s.label.slice(0, 3)).toUpperCase()),
    h('input', { type: 'number', class: 'n', value: it.bonuses?.[s.id] ?? 0, oninput: (e) => { const v = Number(e.target.value) || 0; it.bonuses ??= {}; if (v) it.bonuses[s.id] = v; else delete it.bonuses[s.id]; saveActor(a); } }))));
  const exprRow = (it) => {
    const msg = h('div', { class: 'expr-msg' });
    const check = () => {
      const { options, errors } = evalEquipSlotsExpr(it.equipExpr || '');
      msg.className = 'expr-msg ' + (errors.length ? 'err' : 'ok');
      msg.textContent = errors.length ? errors.join(' · ') : (it.equipExpr || '').trim() ? `${options.length} ${t('slotChoices')}` : t('noExpr');
    };
    check();
    return h('div', { class: 'expr' }, h('label', {}, t('slotsExpr'), h('input', { type: 'text', class: 'code grow', placeholder: '[weapons] | [head] | torso + belt', value: it.equipExpr ?? '',
      oninput: (e) => { it.equipExpr = e.target.value; check(); saveActor(a); }, onchange: () => rerender() })), msg);
  };
  // a weapon's magazine (0.6.5): the box turns it on; magazine / size and the reserve; Fire and Reload ask the server (it checks both)
  const ammoOf = (it) => (it.ammo ??= { on: false, mag: 0, magMax: 0, total: 0 });
  const ammoNum = (it, key, title) => h('input', { type: 'number', class: 'n', min: 0, title, value: ammoOf(it)[key] ?? 0,
    oninput: (e) => { it.ammo[key] = Math.max(0, Math.trunc(Number(e.target.value)) || 0); saveActor(a); } });
  const ammoEdit = (it) => h('div', { class: 'line ammo-edit' },
    h('label', { class: 'check', title: t('ammoHint') }, h('input', { type: 'checkbox', checked: !!ammoOf(it).on, onchange: (e) => { it.ammo.on = e.target.checked; saveActor(a); rerender(); } }), t('ammoOn')),
    it.ammo.on && [h('label', {}, t('ammoMag'), ammoNum(it, 'mag', t('ammoMag')), '/', ammoNum(it, 'magMax', t('ammoMagMax'))), h('label', {}, t('ammoTotal'), ammoNum(it, 'total', t('ammoTotal')))]);
  const ammoLine = (it) => it.type === 'weapon' && it.ammo?.on && h('div', { class: 'line ammo-line' + (it.ammo.mag <= 0 ? ' empty' : '') },
    h('span', { class: 'ammo-count', title: t('ammoMag') }, `▮ ${it.ammo.mag} / ${it.ammo.magMax}`), h('span', { class: 'dim', title: t('ammoTotal') }, `${t('ammoTotal')} ${it.ammo.total}`),
    a.perm === 'edit' && [h('button', { type: 'button', class: 'quiet', title: t('ammoFireHint'), onclick: () => ammoAction(it, 'fire') }, '➹ ' + t('ammoFire')),
      h('button', { type: 'button', class: 'quiet', title: t('ammoReloadHint'), onclick: () => ammoAction(it, 'reload') }, '⟳ ' + t('ammoReload'))]);
  const card = (it, pos) => {
    const key = ik(it), isOpen = S.openItems.has(key);
    // ROADMAP 3 §2.4: locked by default (like spells); "edit" unlocks the fields, "save" locks them again. Quantity and slot stay usable.
    const locked = it.locked !== false;
    const lockBtn = h('button', { class: 'quiet lock-btn', type: 'button', title: locked ? t('unlockItem') : t('lockItem'), onclick: () => { it.locked = !locked; saveActor(a); rerender(); } }, locked ? '✎ ' + t('edit') : '🔒 ' + t('save'));
    const typeSel = h('select', { onchange: (e) => { it.type = e.target.value; if (it.type === 'weapon' && !it.equipExpr) it.equipExpr = '[weapons]'; saveActor(a); rerender(); } },
      SECTIONS.map(([k, lbl]) => h('option', { value: k }, t(lbl))));
    typeSel.value = it.type;
    return h('div', { class: 'inv-item' + (isOpen ? ' open' : '') + ((it.usedSlots || []).length ? ' on' : ''), id: 'inv-' + key, 'data-sort': pos },
      h('div', { class: 'inv-head' }, grip(),
        h('button', { class: 'chev' + (isOpen ? ' open' : ''), type: 'button', title: t('toggle'), onclick: () => { if (isOpen) S.openItems.delete(key); else S.openItems.add(key); rerender(); } }, '›'),
        locked ? h('b', { class: 'grow inv-name', onclick: () => { if (isOpen) S.openItems.delete(key); else S.openItems.add(key); rerender(); } }, it.name || '…') : field(a, it, 'name', 'text', { class: 'grow', placeholder: t('name') }),
        qty(it), picker(it),
        // 0.6.5: delete is always there, not only while editing (it asks first, pass 5 §6.6)
        a.perm === 'edit' && h('button', { class: 'x', type: 'button', title: t('del'), onclick: () => deleteItem(it) }, '×')),
      // a closed weapon shows its damage buttons on a second line; they roll in the chat like any other roll button
      !isOpen && it.type === 'weapon' && it.damage?.trim() && h('div', { class: 'inv-damage' }, rollButtons(it.damage)),
      ammoLine(it),
      isOpen && locked && it.type === 'weapon' && it.damage?.trim() && h('div', { class: 'inv-damage' }, rollButtons(it.damage)),
      // locked: the description rendered (Markdown, roll buttons: pass 5 §6.11), outside the disabled fields so that its buttons work
      isOpen && locked && (it.notes?.trim() ? h('div', { class: 'inv-notes md-text' }, renderText(it.notes))
        : a.perm === 'edit' && h('button', { type: 'button', class: 'tx-empty', onclick: () => { it.locked = false; saveActor(a); rerender(); } }, '✎ ' + t('emptyTextEdit'))),
      isOpen && h('fieldset', { class: 'inv-body' + (locked ? ' locked' : ''), disabled: locked },
        // the Damage line has the roll button maker (0.6.5), like the descriptions
        it.type === 'weapon' && !locked && h('label', { class: 'inv-damage-edit' }, t('damage'), withRollTool(field(a, it, 'damage', 'text', { class: 'code grow', placeholder: '[pdmg 2d30 | physique][mdmg 2d30 | magique]' }))),
        it.type === 'weapon' && !locked && ammoEdit(it),
        !locked && withRollTool(field(a, it, 'notes', 'area', { rows: 2, placeholder: t('effect') })),
        (it.type === 'weapon' || it.type === 'armor') ? statStrip(it) : null,
        it.type === 'armor' ? h('div', { class: 'line' }, h('label', {}, t('defP'), field(a, it, 'pdef', 'int', { min: 0, class: 'n' })), h('label', {}, t('defM'), field(a, it, 'mdef', 'int', { min: 0, class: 'n' }))) : null,
        exprRow(it),
        h('div', { class: 'line' }, typeSel, compBtn('item', it), h('span', { class: 'grow' }))),
      isOpen && h('div', { class: 'line lock-line' }, lockBtn));
  };

  // ------------------------------------------------ sections
  const section = ([type, titleKey]) => {
    const list = items.filter((it) => it.type === type);
    const add = () => { const it = { id: '', _k: 'n' + Math.random().toString(36).slice(2, 8), name: '', type, qty: 1, bonuses: {}, pdef: 0, mdef: 0, notes: '', equipExpr: type === 'weapon' ? '[weapons]' : '', usedSlots: [], locked: false }; items.push(it); S.openItems.add(ik(it)); saveActor(a); rerender(); };
    const fromComp = (e) => { const it = { ...e, id: '', _k: 'n' + Math.random().toString(36).slice(2, 8), type, usedSlots: [] }; items.push(it); saveActor(a); rerender(); };
    // "+": a small window, "New" or an entry of this category from the compendium
    return h('section', { class: 'sec inv-sec' }, h('h3', {}, t(titleKey), h('span', { class: 'sec-actions' },
      h('button', { class: 'icon-btn', type: 'button', title: t('add'), onclick: (e) => addMenu(e.currentTarget, 'item', type, add, fromComp) }, icon('add')))),
      // the cards move by their handle, within their section (pass 5 §6.7)
      list.length ? sortable(h('div', { class: 'sort-list' }, list.map(card)), (from, to, after) => { d.items = moveNear(d.items, list[from], list[to], after); saveActor(a); rerender(); })
        : h('p', { class: 'hint' }, t('empty')));
  };
  return h('div', { class: 'inventory' }, equipPanel, SECTIONS.map(section));
}
