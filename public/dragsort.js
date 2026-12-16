// Reorder rows by dragging a small handle (pass 5 §6.7): spells, items and talents of a sheet. Mouse and touch alike (pointer events;
// the handle takes no browser scrolling). The order itself is computed by format.js moveNear(). 0.6.5: the dragged row follows the pointer
// and the other rows move aside (animated) to open the place where it will land, instead of an orange line (format.js dropSlot / slotShift).
import { h, t } from './lib.js';
import { dropSlot, slotShift, slotMove } from './format.js';

/** The handle of a row: grab it to move the row. ico: the icon element (public/icons/Icons_handle.svg, see inventory.js icon()). */
export const dragHandle = (ico) => h('span', { class: 'drag-handle', title: t('dragToMove'), 'aria-label': t('dragToMove'), role: 'button' }, ico);

/**
 * Rows are the children of container carrying data-sort (their position among those rows). On a drop: onMove(fromIndex, toIndex, after),
 * the row taken and the row it lands before (after: past the last one). Nothing is called when the row is put back where it was.
 */
export function sortable(container, onMove) {
  container.addEventListener('pointerdown', (e) => {
    const hd = e.target.closest('.drag-handle'), row = hd?.closest('[data-sort]');
    if (!row || row.parentElement !== container || e.button > 0) return;
    e.preventDefault();
    const rows = [...container.children].filter((c) => c.matches('[data-sort]'));
    const from = rows.indexOf(row);
    const scroller = container.closest('.float-body, .panel-sheets, #panel') ?? document.scrollingElement;
    // where every row stood when the drag began (page coordinates: the panel may scroll meanwhile)
    const scroll0 = scroller.scrollTop, boxes = rows.map((r) => r.getBoundingClientRect());
    const mids = boxes.map((b) => b.top + b.height / 2);
    const gap = rows.length > 1 ? Math.max(0, (from + 1 < rows.length ? boxes[from + 1].top - boxes[from].bottom : boxes[from].top - boxes[from - 1].bottom)) : 0;
    const size = boxes[from].height + gap, startY = e.clientY;
    let k = from, scrollTimer = 0, lastY = e.clientY;
    container.classList.add('sorting'); row.classList.add('dragging');
    try { hd.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ }
    const place = (y) => {
      const scrolled = scroller.scrollTop - scroll0, dy = y - startY + scrolled;
      row.style.transform = `translateY(${dy}px)`;
      k = dropSlot(mids, from, mids[from] + dy);
      rows.forEach((r, i) => { if (i !== from) r.style.transform = slotShift(i, from, k, size) ? `translateY(${slotShift(i, from, k, size)}px)` : ''; });
    };
    // near the top or the bottom of the scrolling panel, it scrolls (long sheets)
    const autoScroll = () => {
      const b = scroller.getBoundingClientRect?.() ?? { top: 0, bottom: innerHeight };
      const top = Math.max(0, b.top), bottom = Math.min(innerHeight, b.bottom), edge = 40;
      const dy = lastY < top + edge ? -12 : lastY > bottom - edge ? 12 : 0;
      if (dy) { scroller.scrollTop += dy; place(lastY); }
      scrollTimer = requestAnimationFrame(autoScroll);
    };
    scrollTimer = requestAnimationFrame(autoScroll);
    const move = (ev) => { lastY = ev.clientY; place(ev.clientY); };
    const end = (ev) => {
      cancelAnimationFrame(scrollTimer);
      hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', end); hd.removeEventListener('pointercancel', end);
      container.classList.remove('sorting'); row.classList.remove('dragging');
      rows.forEach((r) => { r.style.transform = ''; });
      const m = ev.type === 'pointerup' ? slotMove(from, k) : null;
      if (m) onMove(from, m.to, m.after);
    };
    hd.addEventListener('pointermove', move); hd.addEventListener('pointerup', end); hd.addEventListener('pointercancel', end);
  });
  return container;
}
