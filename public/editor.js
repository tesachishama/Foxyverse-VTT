// The one text editor for long texts (ROADMAP 4 §5.1): a sheet's Background, private and shared notes, journal entries.
// Read mode shows the text rendered (lib.js markdown(), roll buttons clickable); "✎ Edit" opens raw Markdown with a toolbar, "🔒 Save" saves
// and goes back to reading. Every text starts locked, an empty one too (a small "✎ write" invitation opens it). The editing rules themselves are pure, in textedit.js.
import { h, t, markdown, inline, upload, api, ask, toast } from './lib.js';
import { surround, prefixLines, enterInList, rollTag, insertAt, editorFollow, insertImage } from './textedit.js';

// Editors are drawn again with their panel (live updates): what is being typed lives here, by key, so a redraw never loses it.
const states = new Map(); // key -> { editing, draft, base }
export const editorState = (key) => states.get(key);
/** Forget a draft (after a save made elsewhere, or a "reload" in a conflict). */
export const dropEditor = (key) => states.delete(key);

/**
 * o: { key, value, onSave(text, base, meta) -> false to stay in edit mode, onEdit(meta): editing starts (meta: the caller's notes, e.g. a revision), onRoll(cmd), readOnly, rollTypes() -> [[id, label]], placeholder,
 *      rows, notice (a line shown above the text while editing), form (always editing, no Save button: onInput(text) on every change) }
 */
export function createEditor(o) {
  let value = String(o.value ?? '');
  let st = states.get(o.key);
  // locked by default, even when empty (pass 5 §6.10): an empty text shows a small invitation with ✎ that opens it
  if (!st) { st = { editing: false, draft: null, base: null, meta: {}, auto: false }; states.set(o.key, st); }
  else if (st.editing && !o.form && !o.readOnly) {
    // drawn again while editing, with a newer saved text: follow it unless something was typed (see editorFollow)
    const next = editorFollow(st, value);
    if (next === 'read') Object.assign(st, { editing: false, draft: null, base: null, auto: false });
    else if (next === 'rebase') { st.base = value; st.draft = null; o.onEdit?.(st.meta); }
  }
  if (o.readOnly) st.editing = false;
  const root = h('div', { class: 'tx' + (o.form ? ' tx-form' : ''), 'data-key': o.key });
  const draw = () => root.replaceChildren(st.editing || o.form ? editView() : readView());

  function readView() {
    const edit = () => { st.editing = true; st.auto = false; st.base = value; st.draft = value; o.onEdit?.(st.meta); draw(); focusSoon(); };
    if (!value.trim()) return h('div', { class: 'tx-read' }, o.readOnly ? h('p', { class: 'hint' }, '—')
      : h('button', { type: 'button', class: 'tx-empty', onclick: edit }, '✎ ' + (o.emptyHint ?? t('emptyTextEdit'))));
    return h('div', { class: 'tx-read' },
      markdown(value, o.onRoll ?? (() => {})),
      !o.readOnly && h('button', { type: 'button', class: 'quiet tx-toggle', onclick: edit }, '✎ ' + t('edit')));
  }

  let ta;
  const focusSoon = () => setTimeout(() => ta?.focus(), 0);
  const apply = (r) => {
    if (!r) return;
    ta.value = r.value; ta.setSelectionRange(r.start, r.end); ta.focus();
    st.draft = ta.value; o.onInput?.(ta.value);
  };
  const sel = () => [ta.selectionStart, ta.selectionEnd];
  const tool = (label, title, fn, cls = '') => h('button', { type: 'button', class: 'quiet ' + cls, title, 'aria-label': title,
    onmousedown: (e) => e.preventDefault(), onclick: () => apply(fn(ta.value, ...sel())) }, label); // mousedown: the text keeps the focus and the selection

  function editView() {
    ta = h('textarea', { class: 'tx-area', rows: o.rows ?? 8, placeholder: o.placeholder ?? t('editorHint'), oninput: () => { st.draft = ta.value; o.onInput?.(ta.value); } });
    ta.value = o.form ? value : st.draft ?? value;
    ta.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && ['b', 'i', 'u'].includes(e.key.toLowerCase())) {
        e.preventDefault(); apply(surround(ta.value, ...sel(), { b: '**', i: '*', u: '__' }[e.key.toLowerCase()])); return;
      }
      if (mod && e.key === 'Enter' && !o.form) { e.preventDefault(); save(); return; }
      if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey && ta.selectionStart === ta.selectionEnd) {
        const r = enterInList(ta.value, ta.selectionStart);
        if (r) { e.preventDefault(); apply(r); }
      }
    });
    const { btn: rollBtn, box: rollBox } = rollTool(() => ta, o.rollTypes, apply);
    const { btn: imgBtn, box: imgBox } = imageTool();
    const bar = h('div', { class: 'tx-bar', role: 'toolbar' },
      tool(h('b', {}, 'B'), t('bold') + ' (Ctrl+B)', (v, s, e) => surround(v, s, e, '**')),
      tool(h('i', {}, 'I'), t('italic') + ' (Ctrl+I)', (v, s, e) => surround(v, s, e, '*')),
      tool(h('u', {}, 'U'), t('underline') + ' (Ctrl+U)', (v, s, e) => surround(v, s, e, '__')),
      tool('H', t('heading'), (v, s, e) => prefixLines(v, s, e, 'heading')),
      tool('•', t('bulletList'), (v, s, e) => prefixLines(v, s, e, 'bullet')),
      tool('1.', t('numberedList'), (v, s, e) => prefixLines(v, s, e, 'numbered')),
      rollBtn, o.images !== false && imgBtn);
    return h('div', { class: 'tx-edit' },
      o.notice && h('p', { class: 'tx-notice' }, o.notice),
      bar, rollBox, imgBox, ta,
      !o.form && h('div', { class: 'tx-actions' },
        h('button', { type: 'button', class: 'primary', onclick: save }, '🔒 ' + t('save')),
        st.base != null && h('button', { type: 'button', class: 'quiet', onclick: () => { st.editing = false; st.draft = null; st.base = null; draw(); } }, t('cancel'))));
  }

  /**
   * 🖼 an image in the text (pass 5 §6.12): uploaded (/upload) or from a link (/upload-url: the server downloads and keeps it), with the
   * usual limits (5 MB for players, checked by the server). It goes in at the caret, on a line of its own, as "![name](/uploads/….png)".
   */
  function imageTool() {
    const box = h('div', { class: 'tx-rollform tx-imgform hidden' });
    const put = (alt, url) => {
      const live = ta.isConnected; // the panel may have been drawn again meanwhile: then the text goes to the editor drawn now
      const cur = live ? ta.value : st.draft ?? value, [s0, s1] = live ? [ta.selectionStart, ta.selectionEnd] : [cur.length, cur.length];
      const r = insertImage(cur, s0, s1, alt, url);
      if (live) apply(r); else { st.draft = r.value; document.querySelector(`.tx[data-key="${CSS.escape(o.key)}"]`)?.setDraft?.(r.value, st.base); }
      toast(t('imageAdded'), false);
    };
    const run = (fn) => async (...args) => { try { await fn(...args); } catch (e) { toast(e?.message || t('unknownError')); } };
    const close = () => { box.classList.add('hidden'); box.replaceChildren(); };
    const open = () => box.replaceChildren(
      h('p', { class: 'hint' }, t('imageHint')),
      h('div', { class: 'line' },
        h('label', { class: 'filebtn primary' }, t('imageUpload'), h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true,
          onchange: run(async (e) => { const f = e.target.files[0]; if (!f) return; close(); put(f.name.replace(/\.[^.]+$/, ''), await upload(f)); }) })),
        h('button', { type: 'button', onclick: run(async () => {
          const link = await ask(t('pasteLink'), { input: '' }); if (!link?.trim()) return;
          close(); toast(t('downloading'), false);
          const r = await api('POST', '/upload-url', { url: link.trim() });
          put('', r.url);
        }) }, '🔗 ' + t('fromLink')),
        // the GM's gallery (0.6.6): an image already sent in the table or its campaign
        o.gallery && h('button', { type: 'button', onclick: run(async () => { const r = await o.gallery(); if (!r) return; close(); put(r.name ?? '', r.url); }) }, '🖼 ' + t('gallery')),
        h('button', { type: 'button', class: 'quiet', onclick: () => { close(); ta.focus(); } }, t('cancel'))));
    const btn = h('button', { type: 'button', class: 'quiet', title: t('insertImage'), 'aria-label': t('insertImage'), onmousedown: (e) => e.preventDefault(),
      onclick: () => { if (box.classList.contains('hidden')) { open(); box.classList.remove('hidden'); } else close(); } }, '🖼');
    return { btn, box };
  }

  async function save() {
    const text = ta.value;
    const ok = await o.onSave?.(text, st.base ?? value, st.meta);
    if (ok === false) return; // the caller kept it open (a conflict to look at, an error)
    value = text; st.editing = false; st.draft = null; st.base = null; st.auto = false; draw();
  }
  /** Put a text in the editor and keep editing (a merge to read again before saving); base: the version it is now based on. */
  root.setDraft = (text, base) => { st.editing = true; st.auto = false; st.draft = text; st.base = base; draw(); focusSoon(); };
  draw();
  return root;
}

/** The roll button form: a type from the system, a formula, a label; the button is previewed and goes in at the caret. */
function openRollForm(box, ta, rollTypes, apply) {
  const at = [ta.selectionStart, ta.selectionEnd], types = rollTypes?.() ?? [];
  const type = h('select', {}, types.map(([id, label]) => h('option', { value: id }, label === id ? id : `${id} — ${label}`)));
  const formula = h('input', { type: 'text', class: 'code', placeholder: '2d6+str' }), label = h('input', { type: 'text', placeholder: t('rollLabel') });
  const preview = h('span', { class: 'tx-preview' });
  const show = () => preview.replaceChildren(...[inline(rollTag(type.value, formula.value, label.value), () => {})].flat());
  for (const el of [type, formula, label]) el.addEventListener('input', show);
  const close = () => { box.classList.add('hidden'); box.replaceChildren(); };
  box.replaceChildren(
    h('label', {}, t('rollType'), type), h('label', {}, t('formula'), formula), h('label', {}, t('rollLabel'), label),
    h('div', { class: 'line' }, t('preview'), preview),
    h('div', { class: 'line' },
      h('button', { type: 'button', class: 'primary', onclick: () => { close(); apply(insertAt(ta.value, at[0], at[1], rollTag(type.value, formula.value, label.value))); } }, t('insert')),
      h('button', { type: 'button', class: 'quiet', onclick: () => { close(); ta.focus(); } }, t('cancel'))));
  box.classList.remove('hidden'); show(); formula.focus();
}
/** The 🎲 button and its form. getTa(): the textarea; apply({ value, start, end }) puts the result in. */
function rollTool(getTa, rollTypes, apply) {
  const box = h('div', { class: 'tx-rollform hidden' });
  const btn = h('button', { type: 'button', class: 'quiet', title: t('rollButton'), 'aria-label': t('rollButton'), onmousedown: (e) => e.preventDefault(),
    onclick: () => (box.classList.contains('hidden') ? openRollForm(box, getTa(), rollTypes, apply) : box.classList.add('hidden')) }, '🎲');
  return { btn, box };
}
/**
 * A plain text area (a spell's or an item's description) with only the editor's 🎲 roll button above it (pass 5 §6.11). The text area
 * keeps its own saving: an insertion fires its "input" event.
 */
export function withRollTool(ta, rollTypes) {
  const apply = (r) => { ta.value = r.value; ta.setSelectionRange(r.start, r.end); ta.focus(); ta.dispatchEvent(new Event('input', { bubbles: true })); };
  const { btn, box } = rollTool(() => ta, rollTypes, apply);
  return h('div', { class: 'tx-mini' }, h('div', { class: 'tx-bar', role: 'toolbar' }, btn), box, ta);
}
