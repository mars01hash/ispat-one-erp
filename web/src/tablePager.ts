// Global table pagination. Every data table (`table.tbl`) gets a pager automatically: 5 rows per page by default,
// with a rows-per-page choice. It watches the DOM, so tables re-rendered by Vue (filters, search, live refresh) stay paged.
//
// Not paginated: tables inside printable documents (.print-page or not .tbl), data-entry grids (inputs in the body),
// and any table marked `data-no-paginate`.
import { store } from './store';

const SIZES = [5, 10, 25, 50, 100];
const DEFAULT_SIZE = 5;
type State = { page: number; size: number; foot: HTMLTableSectionElement; sig: string };
const states = new WeakMap<HTMLTableElement, State>();

const bn = () => store.lang === 'bn';
const digits = (n: number) => (bn() ? String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[+d]) : String(n));

function eligible(t: HTMLTableElement) {
  if (t.hasAttribute('data-no-paginate') || t.closest('[data-no-paginate], .print-page')) return false;
  for (const b of Array.from(t.tBodies)) if (b.querySelector('input, select, textarea')) return false;
  return true;
}

/** Data rows only: skips the "No records" placeholder row (a single cell spanning the table). */
function dataRows(t: HTMLTableElement) {
  const rows: HTMLTableRowElement[] = [];
  for (const b of Array.from(t.tBodies)) for (const r of Array.from(b.rows)) if (!(r.cells.length === 1 && r.cells[0].colSpan > 1)) rows.push(r);
  return rows;
}

function columns(t: HTMLTableElement) {
  const head = t.tHead?.rows[0] ?? t.tBodies[0]?.rows[0];
  return Math.max(1, Array.from(head?.cells ?? []).reduce((n, c) => n + (c.colSpan || 1), 0));
}

function pageList(page: number, pages: number): (number | '…')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | '…')[] = [1];
  const from = Math.max(2, page - 1), to = Math.min(pages - 1, page + 1);
  if (from > 2) out.push('…');
  for (let p = from; p <= to; p++) out.push(p);
  if (to < pages - 1) out.push('…');
  out.push(pages);
  return out;
}

function render(t: HTMLTableElement, st: State, rows: HTMLTableRowElement[]) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / st.size));
  st.page = Math.min(Math.max(1, st.page), pages);
  const start = (st.page - 1) * st.size;
  rows.forEach((r, i) => (r.style.display = i >= start && i < start + st.size ? '' : 'none'));

  // Hide the pager when there is nothing to page (no data rows).
  st.foot.style.display = total ? '' : 'none';
  const sig = `${total}|${st.page}|${st.size}|${columns(t)}|${store.lang}`;
  if (sig === st.sig) return;
  st.sig = sig;
  const from = total ? start + 1 : 0, to = Math.min(total, start + st.size);
  const btn = (label: string, page: number, opts: { disabled?: boolean; active?: boolean; aria?: string } = {}) =>
    `<button type="button" class="tp-btn${opts.active ? ' is-active' : ''}" data-page="${page}" ${opts.disabled ? 'disabled' : ''} ${opts.active ? 'aria-current="page"' : ''} aria-label="${opts.aria ?? label}">${label}</button>`;
  st.foot.innerHTML = `<tr><td colspan="${columns(t)}" class="tp-cell"><div class="tp">
    <label class="tp-size">${bn() ? 'প্রতি পৃষ্ঠায়' : 'Rows per page'}
      <select data-size aria-label="Rows per page">${SIZES.map((s) => `<option value="${s}" ${s === st.size ? 'selected' : ''}>${digits(s)}</option>`).join('')}</select>
    </label>
    <span class="tp-range">${digits(from)}–${digits(to)} ${bn() ? 'মোট' : 'of'} ${digits(total)}</span>
    <span class="tp-nav">
      ${btn('‹', st.page - 1, { disabled: st.page <= 1, aria: 'Previous page' })}
      ${pageList(st.page, pages).map((p) => (p === '…' ? '<span class="tp-gap">…</span>' : btn(digits(p), p, { active: p === st.page, aria: `Page ${p}` }))).join('')}
      ${btn('›', st.page + 1, { disabled: st.page >= pages, aria: 'Next page' })}
    </span>
  </div></td></tr>`;
}

function attach(t: HTMLTableElement) {
  const foot = document.createElement('tfoot');
  foot.className = 'tp-foot';
  const st: State = { page: 1, size: DEFAULT_SIZE, foot, sig: '' };
  states.set(t, st);
  foot.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-page]');
    if (!b || b.disabled) return;
    st.page = Number(b.dataset.page);
    render(t, st, dataRows(t));
  });
  foot.addEventListener('change', (e) => {
    const s = e.target as HTMLSelectElement;
    if (!s.matches('[data-size]')) return;
    const firstShown = (st.page - 1) * st.size;
    st.size = Number(s.value);
    st.page = Math.floor(firstShown / st.size) + 1; // keep the first visible row on screen
    render(t, st, dataRows(t));
  });
  t.appendChild(foot);
  return st;
}

function scan() {
  for (const t of Array.from(document.querySelectorAll<HTMLTableElement>('table.tbl'))) {
    let st = states.get(t);
    if (!eligible(t)) {
      if (st) { st.foot.remove(); states.delete(t); dataRows(t).forEach((r) => (r.style.display = '')); }
      continue;
    }
    if (!st || !st.foot.isConnected) st = attach(t);
    else if (t.lastElementChild !== st.foot) t.appendChild(st.foot); // Vue appended rows/sections after us
    render(t, st, dataRows(t));
  }
}

let queued = false;
const schedule = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; scan(); });
};

export function installTablePager() {
  new MutationObserver((muts) => {
    // Ignore our own pager re-renders.
    if (muts.every((m) => (m.target as Element).closest?.('.tp-foot'))) return;
    schedule();
  }).observe(document.body, { childList: true, subtree: true });
  schedule();
}

/** Re-render pagers (e.g. after a language switch). */
export const refreshTablePagers = schedule;
