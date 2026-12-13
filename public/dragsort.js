// Reorder rows by dragging a small handle (pass 5 §6.7): spells, items and talents of a sheet. Mouse and touch alike (pointer events;
// the handle takes no browser scrolling). The order itself is computed by format.js moveNear(); this module only finds where the row
// was dropped and shows a line there.
import { h, t } from './lib.js';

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
    let target = null; // { i, after }
    const scroller = container.closest('.float-body, .panel-sheets, #panel') ?? document.scrollingElement;
    let scrollTimer = 0, lastY = e.clientY;
    row.classList.add('dragging');
    try { hd.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ }
    const mark = () => {
      rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
      if (target) rows[target.i].classList.add(target.after ? 'drop-after' : 'drop-before');
    };
    const find = (y) => {
      const i = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
      target = i < 0 ? { i: rows.length - 1, after: true } : { i, after: false };
      // the place the row already holds: no move
      if ((!target.after && (target.i === from || target.i === from + 1)) || (target.after && target.i === from)) target = null;
      mark();
    };
    // near the top or the bottom of the scrolling panel, it scrolls (long sheets)
    const autoScroll = () => {
      const b = scroller.getBoundingClientRect?.() ?? { top: 0, bottom: innerHeight };
      const top = Math.max(0, b.top), bottom = Math.min(innerHeight, b.bottom), edge = 40;
      const dy = lastY < top + edge ? -12 : lastY > bottom - edge ? 12 : 0;
      if (dy) { scroller.scrollTop += dy; find(lastY); }
      scrollTimer = requestAnimationFrame(autoScroll);
    };
    scrollTimer = requestAnimationFrame(autoScroll);
    const move = (ev) => { lastY = ev.clientY; find(ev.clientY); };
    const end = (ev) => {
      cancelAnimationFrame(scrollTimer);
      hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', end); hd.removeEventListener('pointercancel', end);
      row.classList.remove('dragging'); rows.forEach((r) => r.classList.remove('drop-before', 'drop-after'));
      if (ev.type === 'pointerup' && target) onMove(from, target.i, target.after);
    };
    hd.addEventListener('pointermove', move); hd.addEventListener('pointerup', end); hd.addEventListener('pointercancel', end);
  });
  return container;
}
