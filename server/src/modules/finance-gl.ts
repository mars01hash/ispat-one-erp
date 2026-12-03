// Module 17 — Finance & Accounts (full general ledger).
// • Idempotent auto-posting of core operational documents into journals (MRR, heat, rolling, dispatch, receipt, opening stock).
// • Manual journal vouchers with maker-checker approval, reversal, period close.
// • Trial balance, P&L, balance sheet, indirect cash flow, account ledger with drill-down to the source document.
// • Cost-centre dimension, bank reconciliation (CSV import + auto/manual matching), budgets vs actual, treasury (loans).
// Reports read every journal in gl_journals, whatever module posted it.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { ROLES, allow } from '../auth.ts';
import { all, one, run, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { postJournal, type JournalLine } from '../gl.ts';
import { requestApproval, approvalEffects, decideApproval } from '../services.ts';
import { r2, U, q, isPeriod, isDate, monthEnd, monthStart, addMonths, isoToLocal, assertOpen, openDate, isLocked, checkApprovalLimit, parseCsv, type FUser } from './finance-lib.ts';

/* ───────────────────────────── Configuration ───────────────────────────── */

export const AUTO_TYPES = ['OPENING', 'MRR', 'HEAT', 'ROLLING', 'DISPATCH', 'RECEIPT'] as const;
const AUTO_MAP: [string, string, string][] = [
  ['inv_scrap', '1300', 'Scrap & return-scrap stock'], ['inv_billet', '1310', 'Billet stock (WIP)'], ['inv_fg', '1320', 'Finished goods stock'],
  ['ap', '2100', 'Supplier payables (MRR bills)'], ['ar', '1200', 'Dealer / project receivables'], ['sales', '4100', 'Sales — TMT rebar'],
  ['vat_out', '2200', 'Output VAT on invoices'], ['cogs', '5100', 'Cost of goods sold'], ['bank', '1120', 'Bank (receipts by deposit / transfer / cheque)'],
  ['cash', '1110', 'Cash in hand (cash receipts)'], ['conv_melt', '2500', 'Melt-shop conversion cost absorbed (power, electrodes, O₂, lime, labour) — accrued'],
  ['conv_mill', '2500', 'Rolling conversion cost absorbed (gas, power, rolls, labour) — accrued'], ['opening_equity', '3200', 'Opening balances (cut-over)'],
];
const COST_CENTERS: [string, string][] = [['YARD', 'Scrap yard & procurement'], ['MELT', 'Melt shop & CCM'], ['MILL', 'Rolling mill'], ['SALES', 'Sales & distribution'], ['LOG', 'Logistics & dispatch'], ['ADMIN', 'Administration'], ['FIN', 'Finance & treasury']];
const acct = (key: string) => one('SELECT account FROM gl_auto_map WHERE key = ?', key)?.account ?? AUTO_MAP.find((m) => m[0] === key)![1];

/* ───────────────────────────── Auto-posting sync ───────────────────────────── */

export type SyncResult = { posted: Record<string, number>; moved: number; errors: string[]; ms: number };

/** Turns core documents into journals. Idempotent: each document posts once per (ref_type, ref_no). */
export function syncGl(): SyncResult {
  const t0 = Date.now();
  const res: SyncResult = { posted: {}, moved: 0, errors: [], ms: 0 };
  tx(() => {
    const done = new Set(all(`SELECT ref_type || '|' || ref_no k FROM gl_journals WHERE ref_type IN (${AUTO_TYPES.map(() => '?').join(',')})`, ...AUTO_TYPES).map((r) => r.k));
    const map = Object.fromEntries(AUTO_MAP.map(([k]) => [k, acct(k)]));
    const inv = (kind: string) => (kind === 'billet' ? map.inv_billet : kind === 'fg' ? map.inv_fg : map.inv_scrap);
    const stock = new Map<string, Row[]>();
    for (const r of all(`SELECT doc_type, doc_no, kind, MIN(date) d, SUM(qty_in_kg * COALESCE(rate_per_mt,0)) / 1000.0 vin, SUM(qty_out_kg * COALESCE(rate_per_mt,0)) / 1000.0 vout
        FROM stock_ledger WHERE doc_type IN ('OPENING','HEAT','RS','DSP') GROUP BY doc_type, doc_no, kind`)) {
      const k = `${r.doc_type}|${r.doc_no}`;
      if (!stock.has(k)) stock.set(k, []);
      stock.get(k)!.push(r);
    }
    const post = (j: { date: string; ref_type: string; ref_no: string; narration: string; lines: JournalLine[] }) => {
      if (done.has(`${j.ref_type}|${j.ref_no}`)) return;
      try {
        const date = openDate(j.date);
        if (date !== j.date) res.moved++;
        postJournal({ ...j, date, narration: date !== j.date ? `${j.narration} (dated ${j.date}; period closed)` : j.narration, source: 'auto' });
        done.add(`${j.ref_type}|${j.ref_no}`);
        res.posted[j.ref_type] = (res.posted[j.ref_type] ?? 0) + 1;
      } catch (e: any) {
        res.errors.push(`${j.ref_type} ${j.ref_no}: ${e.message}`);
      }
    };
    /** Stock movements of a production document → inventory lines; the difference is the conversion cost absorbed. */
    const stockLines = (rows: Row[], cc: string) => {
      const lines: JournalLine[] = [];
      for (const s of rows) {
        if (s.vin > 0.004) lines.push({ account: inv(s.kind), debit: r2(s.vin), cost_center: cc, memo: `${s.kind} in` });
        if (s.vout > 0.004) lines.push({ account: inv(s.kind), credit: r2(s.vout), cost_center: cc, memo: `${s.kind} out` });
      }
      return lines;
    };
    const plug = (lines: JournalLine[]) => r2(lines.reduce((s, l) => s + (l.debit ?? 0) - (l.credit ?? 0), 0));

    // Opening stock (cut-over survey) → Dr inventory / Cr opening balances
    for (const [k, rows] of stock) {
      if (!k.startsWith('OPENING|')) continue;
      const lines = stockLines(rows, 'YARD');
      const v = plug(lines);
      lines.push(v >= 0 ? { account: map.opening_equity, credit: v } : { account: map.opening_equity, debit: -v });
      post({ date: rows[0].d, ref_type: 'OPENING', ref_no: k.slice(8), narration: 'Opening stock at cut-over (yard survey)', lines });
    }
    // MRR → Dr scrap inventory / Cr supplier
    for (const m of all(`SELECT r.no, r.vendor_id, r.amount, r.accepted_kg, r.graded_at, a.date d, v.name vendor FROM scrap_receipts r
        LEFT JOIN (SELECT doc_no, MIN(date) date FROM ap_ledger WHERE doc_type = 'Bill' GROUP BY doc_no) a ON a.doc_no = r.no
        LEFT JOIN vendors v ON v.id = r.vendor_id WHERE r.status = 'posted' AND r.no IS NOT NULL AND r.amount > 0`)) {
      if (done.has(`MRR|${m.no}`)) continue;
      post({ date: m.d ?? isoToLocal(m.graded_at)!, ref_type: 'MRR', ref_no: m.no, narration: `Scrap receipt ${r2(m.accepted_kg / 1000)} MT · ${m.vendor ?? ''}`, lines: [
        { account: map.inv_scrap, debit: m.amount, cost_center: 'YARD' },
        { account: map.ap, credit: m.amount, party_type: 'vendor', party_id: m.vendor_id },
      ] });
    }
    // Heat → Dr billet (+ return-scrap credit) / Cr scrap consumed + conversion absorbed
    for (const h of all('SELECT heat_no, date, grade, billet_kg FROM heats')) {
      if (done.has(`HEAT|${h.heat_no}`)) continue;
      const rows = stock.get(`HEAT|${h.heat_no}`);
      if (!rows) continue;
      const lines = stockLines(rows, 'MELT');
      const conv = plug(lines);
      if (conv > 0) lines.push({ account: map.conv_melt, credit: conv, cost_center: 'MELT', memo: 'conversion absorbed' });
      else if (conv < 0) lines.push({ account: map.conv_melt, debit: -conv, cost_center: 'MELT', memo: 'conversion absorbed' });
      post({ date: h.date, ref_type: 'HEAT', ref_no: h.heat_no, narration: `Heat ${h.heat_no} · ${h.grade} · ${r2(h.billet_kg / 1000)} MT billets`, lines });
    }
    // Rolling → Dr FG (+ end-cut credit) / Cr billets + conversion absorbed
    for (const s of all('SELECT r.no, r.date, r.size_mm, r.fg_kg FROM rolling_shifts r')) {
      if (done.has(`ROLLING|${s.no}`)) continue;
      const rows = stock.get(`RS|${s.no}`);
      if (!rows) continue;
      const lines = stockLines(rows, 'MILL');
      const conv = plug(lines);
      if (conv > 0) lines.push({ account: map.conv_mill, credit: conv, cost_center: 'MILL', memo: 'conversion absorbed' });
      else if (conv < 0) lines.push({ account: map.conv_mill, debit: -conv, cost_center: 'MILL', memo: 'conversion absorbed' });
      post({ date: s.date, ref_type: 'ROLLING', ref_no: s.no, narration: `Rolling ${s.no} · ${s.size_mm} mm · ${r2(s.fg_kg / 1000)} MT FG`, lines });
    }
    // Dispatch → Dr AR / Cr sales + output VAT; Dr COGS / Cr FG at stock-ledger cost
    for (const d of all(`SELECT d.no, d.date, d.completed_at, d.amount, d.vat_amount, d.mushak_no, d.vehicle_no, o.customer_id, c.name customer FROM dispatches d
        JOIN delivery_orders o ON o.id = d.do_id LEFT JOIN customers c ON c.id = o.customer_id WHERE d.status = 'completed' AND d.amount > 0`)) {
      if (done.has(`DISPATCH|${d.no}`)) continue;
      const cogs = r2((stock.get(`DSP|${d.no}`) ?? []).reduce((s, r) => s + r.vout - r.vin, 0));
      post({ date: isoToLocal(d.completed_at) ?? d.date, ref_type: 'DISPATCH', ref_no: d.no, narration: `Invoice ${d.mushak_no} · ${d.customer ?? ''} · ${d.vehicle_no}`, lines: [
        { account: map.ar, debit: r2(d.amount + (d.vat_amount ?? 0)), party_type: 'customer', party_id: d.customer_id, memo: d.mushak_no },
        { account: map.sales, credit: d.amount, cost_center: 'SALES' },
        { account: map.vat_out, credit: d.vat_amount ?? 0, memo: `Mushak 6.3 ${d.mushak_no}` },
        { account: map.cogs, debit: cogs, cost_center: 'SALES' },
        { account: map.inv_fg, credit: cogs, cost_center: 'SALES' },
      ] });
    }
    // Verified dealer receipt → Dr bank (or cash) / Cr AR
    for (const r of all(`SELECT r.*, c.name customer FROM receipts r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.status = 'verified'`)) {
      if (done.has(`RECEIPT|${r.no}`)) continue;
      post({ date: isoToLocal(r.verified_at) ?? r.date, ref_type: 'RECEIPT', ref_no: r.no, narration: `${r.customer ?? ''} · ${r.mode}${r.bank ? ' · ' + r.bank : ''}${r.reference ? ' · ' + r.reference : ''}`, lines: [
        { account: /cash/i.test(r.mode ?? '') ? map.cash : map.bank, debit: r.amount, cost_center: 'FIN', memo: r.reference ?? null as any },
        { account: map.ar, credit: r.amount, party_type: 'customer', party_id: r.customer_id },
      ] });
    }
  });
  res.ms = Date.now() - t0;
  return res;
}

/** Sync lazily before reports (cheap when nothing is new). */
let lastSync = 0;
const autoSync = () => {
  if (Date.now() - lastSync < 3000) return;
  lastSync = Date.now();
  try { syncGl(); } catch { /* reports still work on what is posted */ }
};

/* ───────────────────────────── Balances & statements ───────────────────────────── */

type Bal = { code: string; name: string; type: string; opening: number; debit: number; credit: number; closing: number };
export function balances(from: string, to: string, cc = ''): Bal[] {
  return all(`SELECT a.code, a.name, a.type,
      COALESCE(SUM(CASE WHEN j.date < ? THEN l.debit - l.credit END),0) opening,
      COALESCE(SUM(CASE WHEN j.date BETWEEN ? AND ? THEN l.debit END),0) debit,
      COALESCE(SUM(CASE WHEN j.date BETWEEN ? AND ? THEN l.credit END),0) credit
    FROM gl_accounts a LEFT JOIN gl_lines l ON l.account_code = a.code AND (? = '' OR l.cost_center = ?)
    LEFT JOIN gl_journals j ON j.id = l.journal_id AND j.date <= ?
    GROUP BY a.code ORDER BY a.code`, from, from, to, from, to, cc, cc, to)
    .map((b) => ({ ...b, opening: r2(b.opening), debit: r2(b.debit), credit: r2(b.credit), closing: r2(b.opening + b.debit - b.credit) })) as Bal[];
}

export function trialBalanceReport(from: string, to: string, cc = '') {
  const rows = balances(from, to, cc).filter((b) => Math.abs(b.opening) > 0.004 || b.debit || b.credit);
  const tot = (k: keyof Bal) => r2(rows.reduce((s, r) => s + (r[k] as number), 0));
  const closingDr = r2(rows.reduce((s, r) => s + Math.max(0, r.closing), 0)), closingCr = r2(rows.reduce((s, r) => s + Math.max(0, -r.closing), 0));
  return { from, to, cc, rows, totals: { debit: tot('debit'), credit: tot('credit'), closing_dr: closingDr, closing_cr: closingCr }, balanced: Math.abs(closingDr - closingCr) < 1 && Math.abs(tot('debit') - tot('credit')) < 1 };
}

const plSection = (b: { code: string; type: string }) =>
  b.type === 'income' ? (b.code < '4400' ? 'revenue' : 'other_income')
  : ['5100', '5110'].includes(b.code) ? 'cogs' : ['5700', '5900'].includes(b.code) ? 'finance' : b.code === '5950' ? 'tax' : 'opex';

export function profitAndLoss(from: string, to: string, cc = '') {
  const rows = balances(from, to, cc).filter((b) => b.type === 'income' || b.type === 'expense')
    .map((b) => ({ code: b.code, name: b.name, type: b.type, section: plSection(b), amount: r2(b.type === 'income' ? b.credit - b.debit : b.debit - b.credit) }))
    .filter((b) => Math.abs(b.amount) > 0.004);
  const s = (sec: string) => r2(rows.filter((r) => r.section === sec).reduce((t, r) => t + r.amount, 0));
  const revenue = s('revenue'), cogs = s('cogs'), opex = s('opex'), other = s('other_income'), finance = s('finance'), tax = s('tax');
  const gross = r2(revenue - cogs), ebit = r2(gross - opex + other), pbt = r2(ebit - finance), net = r2(pbt - tax);
  const months = all(`SELECT substr(j.date,1,7) period,
      ROUND(SUM(CASE WHEN a.type='income' THEN l.credit - l.debit ELSE 0 END),2) income,
      ROUND(SUM(CASE WHEN a.type='expense' THEN l.debit - l.credit ELSE 0 END),2) expense
    FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.code = l.account_code
    WHERE j.date BETWEEN ? AND ? AND (? = '' OR l.cost_center = ?) GROUP BY 1 ORDER BY 1`, from, to, cc, cc).map((m) => ({ ...m, profit: r2(m.income - m.expense) }));
  return { from, to, cc, rows, totals: { revenue, cogs, gross_profit: gross, opex, other_income: other, ebit, finance_cost: finance, pbt, tax, net_profit: net, gross_margin_pct: revenue ? r2((gross / revenue) * 100) : 0 }, months };
}

export function balanceSheet(asof: string) {
  const b = balances('0000-01-01', asof);
  const pick = (type: string, sign: 1 | -1) => b.filter((x) => x.type === type).map((x) => ({ code: x.code, name: x.name, amount: r2(sign * x.closing) })).filter((x) => Math.abs(x.amount) > 0.004);
  const assets = pick('asset', 1), liabilities = pick('liability', -1), equity = pick('equity', -1);
  const profit = r2(-b.filter((x) => x.type === 'income' || x.type === 'expense').reduce((s, x) => s + x.closing, 0));
  const sum = (a: { amount: number }[]) => r2(a.reduce((s, x) => s + x.amount, 0));
  const groups = {
    current_assets: assets.filter((a) => a.code < '1600'), non_current_assets: assets.filter((a) => a.code >= '1600'),
    current_liabilities: liabilities.filter((l) => l.code !== '2310'), non_current_liabilities: liabilities.filter((l) => l.code === '2310'),
  };
  const totalAssets = sum(assets), totalLiab = sum(liabilities), totalEq = r2(sum(equity) + profit);
  return { asof, assets, liabilities, equity, groups, profit, totals: { assets: totalAssets, liabilities: totalLiab, equity: totalEq, liabilities_and_equity: r2(totalLiab + totalEq) }, difference: r2(totalAssets - totalLiab - totalEq), balanced: Math.abs(totalAssets - totalLiab - totalEq) < 1 };
}

const CF_CASH = ['1110', '1120'];
const CF_INVESTING = ['1500', '1600', '1700'];
const CF_FINANCING = ['2300', '2310', '3100', '3200'];
/** Indirect cash flow (simplified): net profit, add back depreciation, working-capital movements, investing and financing. */
export function cashFlow(from: string, to: string) {
  const b = balances(from, to);
  const mv = (x: Bal) => r2(x.debit - x.credit);
  const pl = profitAndLoss(from, to);
  const items = { operating: [] as Row[], investing: [] as Row[], financing: [] as Row[] };
  items.operating.push({ label: 'Net profit for the period', amount: pl.totals.net_profit });
  for (const x of b) {
    if (x.type === 'income' || x.type === 'expense' || CF_CASH.includes(x.code)) continue;
    const eff = r2(-mv(x));
    if (Math.abs(eff) < 0.005) continue;
    if (x.code === '1650') items.operating.splice(1, 0, { label: 'Add back: depreciation (accumulated depreciation movement)', code: x.code, amount: eff });
    else if (CF_INVESTING.includes(x.code)) items.investing.push({ label: x.name, code: x.code, amount: eff });
    else if (CF_FINANCING.includes(x.code)) items.financing.push({ label: x.name, code: x.code, amount: eff });
    else {
      const up = x.type === 'asset' ? eff < 0 : eff >= 0;
      items.operating.push({ label: `${up ? 'Increase' : 'Decrease'} in ${x.name.toLowerCase()}`, code: x.code, amount: eff });
    }
  }
  const s = (a: Row[]) => r2(a.reduce((t, x) => t + x.amount, 0));
  const cash = b.filter((x) => CF_CASH.includes(x.code));
  const opening = r2(cash.reduce((t, x) => t + x.opening, 0)), closing = r2(cash.reduce((t, x) => t + x.closing, 0));
  const net = r2(s(items.operating) + s(items.investing) + s(items.financing));
  return { from, to, items, totals: { operating: s(items.operating), investing: s(items.investing), financing: s(items.financing), net_change: net }, opening_cash: opening, closing_cash: closing, reconciles: Math.abs(opening + net - closing) < 1 };
}

/** Where a journal came from, with a link to the screen that shows the source document. */
export function sourceOf(j: Row): { label: string; link?: string; detail?: Row } {
  const t = j.ref_type, n = j.ref_no;
  try {
    if (t === 'MRR') { const r = one('SELECT r.id, r.no, r.accepted_kg, r.amount, v.name vendor FROM scrap_receipts r LEFT JOIN vendors v ON v.id = r.vendor_id WHERE r.no = ?', n); return { label: `MRR ${n}`, link: r ? `/print/mrr/${r.id}` : undefined, detail: r }; }
    if (t === 'DISPATCH') { const d = one('SELECT id, no, mushak_no, vehicle_no, amount, vat_amount FROM dispatches WHERE no = ?', n); return { label: `Dispatch ${n}`, link: d ? `/print/dispatch/${d.id}` : undefined, detail: d }; }
    if (t === 'RECEIPT') return { label: `Money receipt ${n}`, link: '/payments', detail: one('SELECT no, date, amount, mode, bank, reference, created_by, verified_by FROM receipts WHERE no = ?', n) };
    if (t === 'HEAT') return { label: `Heat ${n}`, link: '/melt', detail: one('SELECT heat_no, date, grade, metallic_charge_kg, liquid_kg, billet_kg, kwh FROM heats WHERE heat_no = ?', n) };
    if (t === 'ROLLING') return { label: `Rolling shift ${n}`, link: '/rolling', detail: one('SELECT no, date, size_mm, billet_kg, fg_kg, yield_pct FROM rolling_shifts WHERE no = ?', n) };
    if (t === 'OPENING') return { label: 'Opening balances', link: '/inventory' };
    if (t === 'MJV') return { label: `Journal voucher ${n}`, link: '/gl/vouchers', detail: one('SELECT no, created_by, approved_by, status FROM gl_jv WHERE no = ?', n) };
    if (t === 'REV') return { label: `Reversal of ${n}`, link: '/gl/journals' };
    if (t.startsWith('FA')) return { label: `Fixed assets ${n}`, link: '/fixed-assets' };
    if (t.startsWith('VAT')) return { label: `VAT ${n}`, link: '/vat' };
    if (t.startsWith('LOAN')) return { label: `Treasury ${n}`, link: '/gl/treasury' };
  } catch { /* source table may not exist */ }
  return { label: `${t} ${n}` };
}

/* ───────────────────────────── Manual journal vouchers ───────────────────────────── */

type JvLine = { account_code: string; debit?: number; credit?: number; cost_center?: string; memo?: string; party_type?: string; party_id?: number };
export function createJv(d: { date: string; narration: string; lines: JvLine[]; submit?: boolean }, user: FUser) {
  return tx(() => {
    if (!d.narration?.trim()) throw new AppError('Enter a narration');
    assertOpen(d.date);
    const lines = (d.lines ?? []).map((l) => ({ ...l, debit: r2(+l.debit! || 0), credit: r2(+l.credit! || 0) })).filter((l) => l.debit || l.credit);
    if (lines.length < 2) throw new AppError('A voucher needs at least two lines');
    for (const l of lines) {
      if (l.debit < 0 || l.credit < 0) throw new AppError('Amounts cannot be negative');
      if (l.debit && l.credit) throw new AppError('A line is either debit or credit, not both');
      if (!one('SELECT id FROM gl_accounts WHERE code = ? AND active = 1', l.account_code)) throw new AppError(`Unknown GL account ${l.account_code}`);
      if (l.cost_center && !one('SELECT code FROM gl_cost_centers WHERE code = ?', l.cost_center)) throw new AppError(`Unknown cost centre ${l.cost_center}`);
    }
    const dr = r2(lines.reduce((s, l) => s + l.debit, 0)), cr = r2(lines.reduce((s, l) => s + l.credit, 0));
    if (Math.abs(dr - cr) > 0.004) throw new AppError(`Voucher is not balanced: Dr ${dr} vs Cr ${cr}`);
    const no = nextNo('MJV');
    const id = insert('gl_jv', { no, date: d.date, narration: d.narration.trim(), total: dr, status: 'draft', created_by: user.username, created_at: nowIso() });
    for (const l of lines) insert('gl_jv_lines', { jv_id: id, account_code: l.account_code, debit: l.debit, credit: l.credit, cost_center: l.cost_center || null, memo: l.memo || null, party_type: l.party_type || null, party_id: l.party_id || null });
    audit(user.username, 'gl_jv', id, 'created', undefined, { no, date: d.date, total: dr });
    if (d.submit !== false) submitJv(id, user);
    return one('SELECT * FROM gl_jv WHERE id = ?', id)!;
  });
}
export function submitJv(id: number, user: FUser) {
  const jv = one('SELECT * FROM gl_jv WHERE id = ?', id);
  if (!jv) throw new AppError('Voucher not found', 404);
  if (!['draft', 'rejected'].includes(jv.status)) throw new AppError(`Voucher is ${jv.status}`);
  assertOpen(jv.date);
  const aid = requestApproval('gl_jv', 'gl_jv', id, `JV ${jv.no} · ৳${Math.round(jv.total).toLocaleString('en-IN')} · ${jv.narration.slice(0, 60)}`, jv.narration, { total: jv.total, date: jv.date }, user);
  update('gl_jv', id, { status: 'pending', approval_id: aid });
  audit(user.username, 'gl_jv', id, 'submitted', { status: jv.status }, { status: 'pending', approval: aid });
}
function postApprovedJv(a: Row, approved: boolean, user: FUser) {
  const jv = one('SELECT * FROM gl_jv WHERE id = ?', a.ref_id)!;
  if (jv.status !== 'pending') throw new AppError(`Voucher is ${jv.status}`);
  if (jv.created_by === user.username) throw new AppError('Segregation of duties: the maker cannot approve the voucher', 403);
  if (!approved) { update('gl_jv', jv.id, { status: 'rejected', approved_by: user.username, decided_at: nowIso(), reject_reason: a.remarks ?? '' }); return; }
  checkApprovalLimit('gl_jv', jv.total, user.role);
  const lines = all('SELECT * FROM gl_jv_lines WHERE jv_id = ?', jv.id);
  const j = postJournal({ date: jv.date, ref_type: 'MJV', ref_no: jv.no, narration: jv.narration, source: 'manual', user: user.username,
    lines: lines.map((l) => ({ account: l.account_code, debit: l.debit, credit: l.credit, cost_center: l.cost_center, memo: l.memo, party_type: l.party_type, party_id: l.party_id })) });
  update('gl_jv', jv.id, { status: 'posted', approved_by: user.username, decided_at: nowIso(), journal_id: j.id });
}
export function decideJv(id: number, decision: 'approved' | 'rejected', remarks: string, user: FUser) {
  const jv = one('SELECT * FROM gl_jv WHERE id = ?', id);
  if (!jv?.approval_id || jv.status !== 'pending') throw new AppError('Voucher is not pending approval');
  return decideApproval(jv.approval_id, decision, remarks, user);
}

const NON_REVERSIBLE = new Set<string>([...AUTO_TYPES, 'REV']);
export function reverseJournal(id: number, d: { date?: string; reason: string }, user: FUser) {
  return tx(() => {
    const j = one('SELECT * FROM gl_journals WHERE id = ?', id);
    if (!j) throw new AppError('Journal not found', 404);
    if (j.reversed_by) throw new AppError('Journal is already reversed');
    if (NON_REVERSIBLE.has(j.ref_type)) throw new AppError('Auto-posted operational journals are corrected at the source document, not reversed here');
    if (!d.reason?.trim()) throw new AppError('Give a reason for the reversal');
    const date = d.date || today();
    assertOpen(date);
    if (date < j.date) throw new AppError('Reversal date cannot be before the original journal');
    const lines = all('SELECT * FROM gl_lines WHERE journal_id = ?', id);
    const r = postJournal({ date, ref_type: 'REV', ref_no: j.no, narration: `Reversal of ${j.no} (${j.ref_type} ${j.ref_no}): ${d.reason.trim()}`, source: 'manual', user: user.username,
      lines: lines.map((l) => ({ account: l.account_code, debit: l.credit, credit: l.debit, cost_center: l.cost_center, party_type: l.party_type, party_id: l.party_id, memo: l.memo })) });
    run('UPDATE gl_journals SET reversed_by = ? WHERE id = ?', r.id, id);
    if (j.ref_type === 'MJV') run("UPDATE gl_jv SET status = 'reversed' WHERE no = ?", j.ref_no);
    audit(user.username, 'gl_journal', id, 'reversed', undefined, { reversal: r.no, reason: d.reason });
    return r;
  });
}

/* ───────────────────────────── Periods ───────────────────────────── */

export function lockPeriod(period: string, user: FUser) {
  if (!isPeriod(period)) throw new AppError('Period must be YYYY-MM');
  if (isLocked(period + '-01')) throw new AppError(`${period} is already closed`);
  syncGl();
  const pend = one("SELECT COUNT(*) n FROM gl_jv WHERE status = 'pending' AND substr(date,1,7) = ?", period)!.n;
  if (pend) throw new AppError(`${pend} journal voucher(s) dated ${period} are pending approval — approve or reject them first`);
  insert('gl_period_locks', { period, locked_by: user.username, locked_at: nowIso() });
  audit(user.username, 'gl_period', period, 'locked');
}
export function unlockPeriod(period: string, reason: string, user: FUser) {
  if (!['admin', 'fin_controller'].includes(user.role)) throw new AppError('Only the finance controller or admin can reopen a period', 403);
  if (!reason?.trim()) throw new AppError('Give a reason for reopening');
  if (!isLocked(period + '-01')) throw new AppError(`${period} is not closed`);
  run('DELETE FROM gl_period_locks WHERE period = ?', period);
  audit(user.username, 'gl_period', period, 'reopened', undefined, { reason });
}

/* ───────────────────────────── Bank reconciliation ───────────────────────────── */

export function importStatement(d: { bank: string; account_code?: string; csv: string; filename?: string; closing_balance?: number }, user: FUser) {
  return tx(() => {
    const rows = parseCsv(d.csv ?? '');
    if (!rows.length) throw new AppError('The file is empty');
    const head = rows[0].map((h) => h.toLowerCase());
    const hasHead = head.some((h) => /date|amount|debit|credit|desc|ref/.test(h));
    const col = (re: RegExp, def: number) => { const i = head.findIndex((h) => re.test(h)); return hasHead ? i : def; };
    const ci = { date: col(/date/, 0), desc: col(/desc|narr|particular/, 1), ref: col(/ref|cheque|slip/, 2), amount: col(/^amount|net/, 3), dr: col(/withdraw|debit|dr/, -1), cr: col(/deposit|credit|cr/, -1) };
    const lines: Row[] = [];
    for (const [i, r] of (hasHead ? rows.slice(1) : rows).entries()) {
      let dt = r[ci.date] ?? '';
      const m = dt.match(/^(\d{2})[-/.](\d{2})[-/.](\d{4})$/);
      if (m) dt = `${m[3]}-${m[2]}-${m[1]}`;
      if (!isDate(dt)) throw new AppError(`Row ${i + 1}: date "${r[ci.date]}" is not YYYY-MM-DD or DD-MM-YYYY`);
      const num = (s: string | undefined) => Number(String(s ?? '').replace(/[,৳\s]/g, '')) || 0;
      const amount = ci.amount >= 0 && r[ci.amount] !== undefined && r[ci.amount] !== '' ? num(r[ci.amount]) : num(r[ci.cr]) - num(r[ci.dr]);
      if (!amount) throw new AppError(`Row ${i + 1}: amount missing`);
      lines.push({ date: dt, description: r[ci.desc] ?? '', reference: ci.ref >= 0 ? r[ci.ref] ?? '' : '', amount: r2(amount) });
    }
    const account = d.account_code || '1120';
    const id = insert('gl_bank_statements', {
      no: nextNo('BST'), bank: d.bank || 'Bank', account_code: account, filename: d.filename ?? null, period_from: lines.reduce((m, l) => (l.date < m ? l.date : m), lines[0].date),
      period_to: lines.reduce((m, l) => (l.date > m ? l.date : m), lines[0].date), closing_balance: d.closing_balance ?? null, imported_by: user.username, imported_at: nowIso(),
    });
    for (const l of lines) insert('gl_bank_lines', { statement_id: id, ...l });
    audit(user.username, 'gl_bank_statement', id, 'imported', undefined, { lines: lines.length, bank: d.bank });
    const matched = autoMatch(id, user);
    return { id, lines: lines.length, matched };
  });
}
const usedGlLines = () => new Set(all('SELECT gl_line_id FROM gl_bank_lines WHERE gl_line_id IS NOT NULL').map((r) => r.gl_line_id));
function bookCandidates(st: Row, days = 7) {
  return all(`SELECT l.id, l.debit, l.credit, ROUND(l.debit - l.credit, 2) amount, l.memo, j.date, j.no, j.ref_type, j.ref_no, j.narration FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id
    WHERE l.account_code = ? AND j.date BETWEEN date(?, '-${days} days') AND date(?, '+${days} days') ORDER BY j.date`, st.account_code, st.period_from, st.period_to);
}
/** Match statement lines to book lines on the same account: same amount, date within ±3 days; a reference hit wins. */
export function autoMatch(statementId: number, user: FUser) {
  const st = one('SELECT * FROM gl_bank_statements WHERE id = ?', statementId);
  if (!st) throw new AppError('Statement not found', 404);
  const used = usedGlLines();
  const book = bookCandidates(st).filter((b) => !used.has(b.id));
  let n = 0;
  for (const bl of all('SELECT * FROM gl_bank_lines WHERE statement_id = ? AND gl_line_id IS NULL ORDER BY date', statementId)) {
    const dayDiff = (a: string) => Math.abs((Date.parse(a) - Date.parse(bl.date)) / 86400_000);
    const cands = book.filter((b) => !used.has(b.id) && Math.abs(b.amount - bl.amount) < 0.01 && dayDiff(b.date) <= 3);
    if (!cands.length) continue;
    const ref = String(bl.reference ?? '').trim();
    const refHit = ref ? cands.find((b) => `${b.narration} ${b.memo ?? ''} ${b.ref_no}`.includes(ref)) : undefined;
    const best = refHit ?? (cands.length === 1 ? cands[0] : cands.sort((a, b) => dayDiff(a.date) - dayDiff(b.date))[0]);
    update('gl_bank_lines', bl.id, { gl_line_id: best.id, match_type: refHit ? 'auto-ref' : 'auto-amount', matched_by: user.username, matched_at: nowIso() });
    used.add(best.id);
    n++;
  }
  if (n) audit(user.username, 'gl_bank_statement', statementId, 'auto_matched', undefined, { matched: n });
  return n;
}
export function reconciliation(statementId: number) {
  const st = one('SELECT * FROM gl_bank_statements WHERE id = ?', statementId);
  if (!st) throw new AppError('Statement not found', 404);
  const lines = all(`SELECT b.*, j.no journal_no, j.date book_date, j.narration book_narration FROM gl_bank_lines b
    LEFT JOIN gl_lines l ON l.id = b.gl_line_id LEFT JOIN gl_journals j ON j.id = l.journal_id WHERE b.statement_id = ? ORDER BY b.date, b.id`, statementId);
  const used = usedGlLines();
  const unmatchedBook = bookCandidates(st, 0).filter((b) => !used.has(b.id));
  const bookBalance = one('SELECT COALESCE(SUM(l.debit - l.credit),0) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_code = ? AND j.date <= ?', st.account_code, st.period_to)!.b;
  const um = lines.filter((l) => !l.gl_line_id);
  return {
    statement: st, lines, unmatched_book: unmatchedBook,
    summary: {
      lines: lines.length, matched: lines.length - um.length, unmatched_bank: um.length, unmatched_bank_amount: r2(um.reduce((s, l) => s + l.amount, 0)),
      unmatched_book: unmatchedBook.length, unmatched_book_amount: r2(unmatchedBook.reduce((s, l) => s + l.amount, 0)), book_balance: r2(bookBalance),
      statement_closing: st.closing_balance, adjusted_bank: st.closing_balance == null ? null : r2(st.closing_balance + unmatchedBook.reduce((s, l) => s + l.amount, 0) - um.reduce((s, l) => s + l.amount, 0)),
    },
  };
}
export function manualMatch(lineId: number, glLineId: number | null, user: FUser) {
  const bl = one('SELECT * FROM gl_bank_lines WHERE id = ?', lineId);
  if (!bl) throw new AppError('Statement line not found', 404);
  if (glLineId == null) {
    update('gl_bank_lines', lineId, { gl_line_id: null, match_type: null, matched_by: null, matched_at: null });
    audit(user.username, 'gl_bank_line', lineId, 'unmatched', { gl_line_id: bl.gl_line_id });
    return;
  }
  const st = one('SELECT * FROM gl_bank_statements WHERE id = ?', bl.statement_id)!;
  const gl = one('SELECT l.*, ROUND(l.debit - l.credit, 2) amount FROM gl_lines l WHERE l.id = ?', glLineId);
  if (!gl || gl.account_code !== st.account_code) throw new AppError('Pick a book entry on the same bank account');
  if (one('SELECT id FROM gl_bank_lines WHERE gl_line_id = ? AND id != ?', glLineId, lineId)) throw new AppError('That book entry is already matched');
  if (Math.abs(gl.amount - bl.amount) > 0.01) throw new AppError(`Amounts differ (bank ${bl.amount} vs book ${gl.amount})`);
  update('gl_bank_lines', lineId, { gl_line_id: glLineId, match_type: 'manual', matched_by: user.username, matched_at: nowIso() });
  audit(user.username, 'gl_bank_line', lineId, 'matched', undefined, { gl_line_id: glLineId });
}

/* ───────────────────────────── Budgets ───────────────────────────── */

export function budgetVsActual(from: string, to: string, cc = '') {
  const actual = all(`SELECT l.account_code code, substr(j.date,1,7) period, SUM(l.debit - l.credit) net FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id
    WHERE substr(j.date,1,7) BETWEEN ? AND ? AND (? = '' OR l.cost_center = ?) GROUP BY 1, 2`, from, to, cc, cc);
  const budget = all(`SELECT account_code code, period, SUM(amount) amount FROM gl_budgets WHERE period BETWEEN ? AND ? AND (? = '' OR COALESCE(cost_center,'') = ?) GROUP BY 1, 2`, from, to, cc, cc);
  const accts = all("SELECT code, name, type FROM gl_accounts WHERE type IN ('income','expense') ORDER BY code");
  const rows = accts.map((a) => {
    const sign = a.type === 'income' ? -1 : 1;
    const act = r2(actual.filter((x) => x.code === a.code).reduce((s, x) => s + sign * x.net, 0));
    const bud = r2(budget.filter((x) => x.code === a.code).reduce((s, x) => s + x.amount, 0));
    const variance = r2(a.type === 'income' ? act - bud : bud - act); // positive = favourable
    return { ...a, budget: bud, actual: act, variance, used_pct: bud ? r2((act / bud) * 100) : null, favourable: variance >= 0 };
  }).filter((r) => r.budget || r.actual);
  return { from, to, cc, rows };
}

/* ───────────────────────────── Treasury ───────────────────────────── */

export function loanSchedule(l: Row) {
  const out: Row[] = [];
  const mr = l.rate_pct / 100 / 12;
  let bal = l.principal;
  const n = l.tenor_months;
  const emi = l.repayment === 'EMI' ? (mr ? (l.principal * mr) / (1 - (1 + mr) ** -n) : l.principal / n) : 0;
  const start = l.start_date.slice(0, 7);
  for (let i = 1; i <= n; i++) {
    const interest = r2(bal * mr);
    const principal = l.repayment === 'EMI' ? r2(i === n ? bal : emi - interest) : i === n ? r2(bal) : 0;
    bal = r2(bal - principal);
    out.push({ no: i, period: addMonths(start, i), due_date: monthEnd(addMonths(start, i)), principal, interest, installment: r2(principal + interest), balance: bal });
  }
  return out;
}
export function loanPosition(l: Row) {
  const ev = all('SELECT * FROM gl_loan_events WHERE loan_id = ? ORDER BY date, id', l.id);
  const repaid = r2(ev.filter((e) => e.type === 'repayment').reduce((s, e) => s + e.principal, 0));
  const accrued = r2(ev.filter((e) => e.type === 'interest').reduce((s, e) => s + e.interest, 0));
  const paidInt = r2(ev.filter((e) => e.type === 'repayment').reduce((s, e) => s + e.interest, 0));
  return { outstanding: r2(l.principal - repaid), repaid, interest_accrued: accrued, interest_paid: paidInt, interest_payable: r2(accrued - paidInt), events: ev };
}
export function createLoan(d: Row, user: FUser) {
  return tx(() => {
    if (!d.lender || !(+d.principal > 0) || !(+d.tenor_months > 0) || !(+d.rate_pct >= 0)) throw new AppError('Lender, principal, rate and tenor are required');
    const date = d.start_date || today();
    assertOpen(date);
    const account = d.facility === 'Term loan' ? '2310' : '2300';
    const no = nextNo('LOAN');
    const id = insert('gl_loans', { no, lender: d.lender, facility: d.facility ?? 'Term loan', account_code: account, principal: +d.principal, rate_pct: +d.rate_pct, start_date: date, tenor_months: +d.tenor_months, repayment: d.repayment === 'Bullet' ? 'Bullet' : 'EMI', covenant: d.covenant ?? null, status: 'active', created_by: user.username, created_at: nowIso() });
    const j = postJournal({ date, ref_type: 'LOAN', ref_no: no, narration: `${d.facility ?? 'Term loan'} disbursed · ${d.lender}`, user: user.username, lines: [{ account: '1120', debit: +d.principal, cost_center: 'FIN' }, { account: account, credit: +d.principal }] });
    insert('gl_loan_events', { loan_id: id, type: 'disbursement', date, principal: +d.principal, interest: 0, journal_id: j.id });
    audit(user.username, 'gl_loan', id, 'created', undefined, { no, principal: d.principal });
    return one('SELECT * FROM gl_loans WHERE id = ?', id)!;
  });
}
/** Simple monthly interest accrual on the outstanding principal (Dr finance cost / Cr accrued expenses). */
export function accrueInterest(period: string, user: FUser) {
  if (!isPeriod(period)) throw new AppError('Period must be YYYY-MM');
  return tx(() => {
    const date = monthEnd(period);
    assertOpen(date);
    const out: Row[] = [];
    for (const l of all("SELECT * FROM gl_loans WHERE status = 'active' AND start_date <= ?", date)) {
      if (one("SELECT id FROM gl_loan_events WHERE loan_id = ? AND type = 'interest' AND period = ?", l.id, period)) continue;
      const pos = loanPosition(l);
      const startedThisMonth = l.start_date.slice(0, 7) === period;
      const days = startedThisMonth ? (Date.parse(date) - Date.parse(l.start_date)) / 86400_000 + 1 : null;
      const interest = r2(pos.outstanding * (l.rate_pct / 100) * (days != null ? days / 365 : 1 / 12));
      if (interest <= 0) continue;
      const j = postJournal({ date, ref_type: 'LOAN-INT', ref_no: `${l.no}/${period}`, narration: `Interest accrued ${period} · ${l.lender} ${l.facility} @ ${l.rate_pct}%`, user: user.username,
        lines: [{ account: '5700', debit: interest, cost_center: 'FIN' }, { account: '2500', credit: interest, memo: l.no }] });
      insert('gl_loan_events', { loan_id: l.id, type: 'interest', date, period, principal: 0, interest, journal_id: j.id });
      out.push({ loan: l.no, interest });
    }
    if (out.length) audit(user.username, 'gl_loan', null, 'interest_accrued', undefined, { period, loans: out.length });
    return out;
  });
}
export function repayLoan(id: number, d: { date?: string; principal: number; interest: number }, user: FUser) {
  return tx(() => {
    const l = one('SELECT * FROM gl_loans WHERE id = ?', id);
    if (!l) throw new AppError('Loan not found', 404);
    const date = d.date || today();
    assertOpen(date);
    const pos = loanPosition(l);
    const p = r2(+d.principal || 0), i = r2(+d.interest || 0);
    if (p <= 0 && i <= 0) throw new AppError('Enter principal and/or interest');
    if (p > pos.outstanding + 0.01) throw new AppError(`Principal exceeds outstanding ${pos.outstanding}`);
    const accruedOpen = Math.max(0, pos.interest_payable);
    const fromAccrual = Math.min(i, accruedOpen), extra = r2(i - fromAccrual);
    const no = `${l.no}/R${pos.events.filter((e) => e.type === 'repayment').length + 1}`;
    const j = postJournal({ date, ref_type: 'LOAN-REPAY', ref_no: no, narration: `Repayment · ${l.lender} ${l.facility}`, user: user.username, lines: [
      { account: l.account_code, debit: p }, { account: '2500', debit: r2(fromAccrual), memo: l.no }, { account: '5700', debit: extra, cost_center: 'FIN' },
      { account: '1120', credit: r2(p + i), cost_center: 'FIN' },
    ] });
    insert('gl_loan_events', { loan_id: id, type: 'repayment', date, principal: p, interest: i, journal_id: j.id });
    if (pos.outstanding - p < 0.01) update('gl_loans', id, { status: 'closed' });
    audit(user.username, 'gl_loan', id, 'repaid', undefined, { principal: p, interest: i });
    return j;
  });
}

/* ───────────────────────────── Module ───────────────────────────── */

const W = allow('gl', 'w'), R = allow('gl', 'r');
const range = (req: any) => {
  const to = q(req, 'to') || today();
  const from = q(req, 'from') || `${to.slice(0, 7)}-01`;
  if (!isDate(from) || !isDate(to)) throw new AppError('Dates must be YYYY-MM-DD');
  return { from, to };
};

const glModule = {
  id: 'gl',
  title: 'Finance & Accounts (General Ledger)',
  order: 60,
  roles: { fin_controller: 'Finance Controller (CFO)' },
  access: { accounts: 'w', fin_controller: 'w', sales_head: 'r' },
  approvers: { gl_jv: ['admin', 'md', 'fin_controller'] },
  schema: /* sql */ `
    CREATE TABLE IF NOT EXISTS gl_auto_map (key TEXT PRIMARY KEY, account TEXT, label TEXT);
    CREATE TABLE IF NOT EXISTS gl_cost_centers (code TEXT PRIMARY KEY, name TEXT, active INTEGER DEFAULT 1);
    CREATE TABLE IF NOT EXISTS gl_jv (id INTEGER PRIMARY KEY, no TEXT UNIQUE, date TEXT, narration TEXT, total REAL, status TEXT, created_by TEXT, created_at TEXT,
      approval_id INTEGER, approved_by TEXT, decided_at TEXT, reject_reason TEXT, journal_id INTEGER);
    CREATE TABLE IF NOT EXISTS gl_jv_lines (id INTEGER PRIMARY KEY, jv_id INTEGER REFERENCES gl_jv(id), account_code TEXT, debit REAL DEFAULT 0, credit REAL DEFAULT 0,
      cost_center TEXT, memo TEXT, party_type TEXT, party_id INTEGER);
    CREATE TABLE IF NOT EXISTS gl_bank_statements (id INTEGER PRIMARY KEY, no TEXT, bank TEXT, account_code TEXT, filename TEXT, period_from TEXT, period_to TEXT,
      closing_balance REAL, imported_by TEXT, imported_at TEXT);
    CREATE TABLE IF NOT EXISTS gl_bank_lines (id INTEGER PRIMARY KEY, statement_id INTEGER REFERENCES gl_bank_statements(id), date TEXT, description TEXT, reference TEXT,
      amount REAL, gl_line_id INTEGER, match_type TEXT, matched_by TEXT, matched_at TEXT);
    CREATE INDEX IF NOT EXISTS ix_gl_bank_lines_gl ON gl_bank_lines(gl_line_id);
    CREATE TABLE IF NOT EXISTS gl_budgets (id INTEGER PRIMARY KEY, account_code TEXT, cost_center TEXT DEFAULT '', period TEXT, amount REAL, updated_by TEXT, updated_at TEXT,
      UNIQUE(account_code, cost_center, period));
    CREATE TABLE IF NOT EXISTS gl_loans (id INTEGER PRIMARY KEY, no TEXT UNIQUE, lender TEXT, facility TEXT, account_code TEXT, principal REAL, rate_pct REAL, start_date TEXT,
      tenor_months INTEGER, repayment TEXT, covenant TEXT, status TEXT, created_by TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS gl_loan_events (id INTEGER PRIMARY KEY, loan_id INTEGER REFERENCES gl_loans(id), type TEXT, date TEXT, period TEXT, principal REAL, interest REAL, journal_id INTEGER);
    CREATE INDEX IF NOT EXISTS ix_gl_journals_date ON gl_journals(date);
    CREATE INDEX IF NOT EXISTS ix_gl_lines_journal ON gl_lines(journal_id);
  `,
  init() {
    for (const [key, account, label] of AUTO_MAP) run('INSERT OR IGNORE INTO gl_auto_map (key, account, label) VALUES (?,?,?)', key, account, label);
    for (const [code, name] of COST_CENTERS) run('INSERT OR IGNORE INTO gl_cost_centers (code, name) VALUES (?,?)', code, name);
    // The finance controller decides vouchers in the core approvals inbox and reads the core finance screens.
    Object.assign(ROLES.fin_controller.access, { approvals: 'w', finance: 'r', payments: 'r', sales: 'r', procurement: 'r', audit: 'r' });
    approvalEffects.gl_jv = (a, ok, user) => postApprovedJv(a, ok, user);
  },
  routes(api) {
    api.post('/gl/sync', W, (req, res) => { const r = syncGl(); audit(U(req).username, 'gl', null, 'auto_post_sync', undefined, { posted: r.posted, errors: r.errors.length }); res.json(r); });
    api.get('/gl/summary', R, (_req, res) => {
      autoSync();
      const t = today();
      const pl = profitAndLoss(`${t.slice(0, 7)}-01`, t);
      const bs = balanceSheet(t);
      const cash = one("SELECT COALESCE(SUM(l.debit - l.credit),0) b FROM gl_lines l WHERE l.account_code IN ('1110','1120')")!.b;
      res.json({
        mtd: pl.totals, bs: bs.totals, balanced: bs.balanced, cash: r2(cash),
        journals: one('SELECT COUNT(*) n FROM gl_journals')!.n, by_source: all('SELECT ref_type, COUNT(*) n FROM gl_journals GROUP BY ref_type ORDER BY n DESC'),
        pending_jv: one("SELECT COUNT(*) n FROM gl_jv WHERE status = 'pending'")!.n,
        unmatched_bank: one('SELECT COUNT(*) n FROM gl_bank_lines WHERE gl_line_id IS NULL')!.n,
        locked: all('SELECT period FROM gl_period_locks ORDER BY period DESC').map((r) => r.period),
        months: pl.months, trend: profitAndLoss(`${addMonths(t.slice(0, 7), -5)}-01`, t).months,
      });
    });
    api.get('/gl/accounts', R, (_req, res) => res.json(all('SELECT * FROM gl_accounts ORDER BY code')));
    api.post('/gl/accounts', W, (req, res) => {
      const { code, name, type } = req.body ?? {};
      if (!/^\d{4}$/.test(code ?? '') || !name || !['asset', 'liability', 'equity', 'income', 'expense'].includes(type)) throw new AppError('4-digit code, name and type are required');
      if (one('SELECT id FROM gl_accounts WHERE code = ?', code)) throw new AppError('Code already exists');
      const id = insert('gl_accounts', { code, name, type, parent: code.slice(0, 1) + '000' });
      audit(U(req).username, 'gl_account', id, 'created', undefined, { code, name, type });
      res.json(one('SELECT * FROM gl_accounts WHERE id = ?', id));
    });
    api.get('/gl/cost-centers', R, (_req, res) => res.json(all('SELECT * FROM gl_cost_centers ORDER BY code')));
    api.get('/gl/auto-map', R, (_req, res) => res.json(all('SELECT * FROM gl_auto_map ORDER BY rowid')));
    api.put('/gl/auto-map/:key', W, (req, res) => {
      const m = one('SELECT * FROM gl_auto_map WHERE key = ?', req.params.key);
      if (!m) throw new AppError('Unknown mapping', 404);
      if (!one('SELECT id FROM gl_accounts WHERE code = ?', req.body.account)) throw new AppError('Unknown GL account');
      run('UPDATE gl_auto_map SET account = ? WHERE key = ?', req.body.account, m.key);
      audit(U(req).username, 'gl_auto_map', m.key, 'updated', { account: m.account }, { account: req.body.account });
      res.json({ ok: true });
    });

    // Statements
    api.get('/gl/tb', R, (req, res) => { autoSync(); const { from, to } = range(req); res.json(trialBalanceReport(from, to, q(req, 'cc'))); });
    api.get('/gl/pl', R, (req, res) => { autoSync(); const { from, to } = range(req); res.json(profitAndLoss(from, to, q(req, 'cc'))); });
    api.get('/gl/bs', R, (req, res) => { autoSync(); res.json(balanceSheet(q(req, 'asof') || today())); });
    api.get('/gl/cf', R, (req, res) => { autoSync(); const { from, to } = range(req); res.json(cashFlow(from, to)); });
    api.get('/gl/ledger', R, (req, res) => {
      autoSync();
      const { from, to } = range(req);
      const code = q(req, 'account'), cc = q(req, 'cc'), pt = q(req, 'party_type'), pid = Number(q(req, 'party_id')) || 0;
      const a = one('SELECT * FROM gl_accounts WHERE code = ?', code);
      if (!a) throw new AppError('Choose an account');
      const cond = `l.account_code = ? AND (? = '' OR l.cost_center = ?) AND (? = '' OR (l.party_type = ? AND l.party_id = ?))`;
      const p = [code, cc, cc, pt, pt, pid];
      const opening = one(`SELECT COALESCE(SUM(l.debit - l.credit),0) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE ${cond} AND j.date < ?`, ...p, from)!.b;
      let bal = opening;
      const lines = all(`SELECT l.*, j.no, j.date, j.ref_type, j.ref_no, j.narration, j.id journal_id FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id
        WHERE ${cond} AND j.date BETWEEN ? AND ? ORDER BY j.date, j.id LIMIT 5000`, ...p, from, to).map((l) => ({ ...l, balance: r2((bal += l.debit - l.credit)) }));
      res.json({ account: a, from, to, opening: r2(opening), closing: r2(bal), lines, debit: r2(lines.reduce((s, l) => s + l.debit, 0)), credit: r2(lines.reduce((s, l) => s + l.credit, 0)) });
    });
    api.get('/gl/journals', R, (req, res) => {
      autoSync();
      const { from, to } = range(req);
      const t = q(req, 'ref_type'), s = q(req, 'q');
      res.json(all(`SELECT j.*, (SELECT ROUND(SUM(debit),2) FROM gl_lines WHERE journal_id = j.id) amount FROM gl_journals j
        WHERE j.date BETWEEN ? AND ? AND (? = '' OR j.ref_type = ?) AND (? = '' OR j.no LIKE ? OR j.ref_no LIKE ? OR j.narration LIKE ?)
        ORDER BY j.date DESC, j.id DESC LIMIT ?`, from, to, t, t, s, `%${s}%`, `%${s}%`, `%${s}%`, Number(q(req, 'limit')) || 300));
    });
    api.get('/gl/journals/:id', R, (req, res) => {
      const j = one('SELECT * FROM gl_journals WHERE id = ?', Number(req.params.id));
      if (!j) throw new AppError('Journal not found', 404);
      const lines = all(`SELECT l.*, a.name account_name,
          CASE l.party_type WHEN 'customer' THEN (SELECT name FROM customers WHERE id = l.party_id) WHEN 'vendor' THEN (SELECT name FROM vendors WHERE id = l.party_id) END party_name
        FROM gl_lines l LEFT JOIN gl_accounts a ON a.code = l.account_code WHERE l.journal_id = ? ORDER BY l.id`, j.id);
      const reversal = j.reversed_by ? one('SELECT id, no, date FROM gl_journals WHERE id = ?', j.reversed_by) : null;
      res.json({ ...j, lines, source: sourceOf(j), reversal, reversible: !NON_REVERSIBLE.has(j.ref_type) && !j.reversed_by });
    });
    api.post('/gl/journals/:id/reverse', W, (req, res) => res.json(reverseJournal(Number(req.params.id), req.body ?? {}, U(req))));

    // Vouchers (maker-checker)
    api.get('/gl/jv', R, (req, res) => {
      const st = q(req, 'status');
      const rows = all(`SELECT * FROM gl_jv WHERE (? = '' OR status = ?) ORDER BY id DESC LIMIT 300`, st, st);
      const u = U(req);
      res.json(rows.map((r) => ({ ...r, lines: all('SELECT l.*, a.name account_name FROM gl_jv_lines l LEFT JOIN gl_accounts a ON a.code = l.account_code WHERE jv_id = ?', r.id),
        can_decide: r.status === 'pending' && r.created_by !== u.username && ['admin', 'md', 'fin_controller'].includes(u.role) })));
    });
    api.post('/gl/jv', W, (req, res) => res.json(createJv(req.body ?? {}, U(req))));
    api.post('/gl/jv/:id/submit', W, (req, res) => { tx(() => submitJv(Number(req.params.id), U(req))); res.json(one('SELECT * FROM gl_jv WHERE id = ?', Number(req.params.id))); });
    api.post('/gl/jv/:id/decide', R, (req, res) => {
      decideJv(Number(req.params.id), req.body.decision === 'approved' ? 'approved' : 'rejected', req.body.remarks ?? '', U(req));
      res.json(one('SELECT * FROM gl_jv WHERE id = ?', Number(req.params.id)));
    });

    // Periods
    api.get('/gl/periods', R, (_req, res) => {
      const locks = Object.fromEntries(all('SELECT * FROM gl_period_locks').map((l) => [l.period, l]));
      const first = one('SELECT MIN(substr(date,1,7)) p FROM gl_journals')?.p ?? today().slice(0, 7);
      const out: Row[] = [];
      for (let p = first; p <= addMonths(today().slice(0, 7), 1); p = addMonths(p, 1)) {
        const c = one(`SELECT COUNT(DISTINCT j.id) n, COALESCE(SUM(l.debit),0) dr FROM gl_journals j JOIN gl_lines l ON l.journal_id = j.id WHERE substr(j.date,1,7) = ?`, p)!;
        out.push({ period: p, journals: c.n, volume: r2(c.dr), pending_jv: one("SELECT COUNT(*) n FROM gl_jv WHERE status = 'pending' AND substr(date,1,7) = ?", p)!.n, locked: !!locks[p], locked_by: locks[p]?.locked_by, locked_at: locks[p]?.locked_at });
      }
      res.json(out.reverse());
    });
    api.post('/gl/periods/:p/lock', W, (req, res) => { tx(() => lockPeriod(String(req.params.p), U(req))); res.json({ ok: true }); });
    api.post('/gl/periods/:p/unlock', W, (req, res) => { tx(() => unlockPeriod(String(req.params.p), req.body?.reason, U(req))); res.json({ ok: true }); });

    // Bank reconciliation
    api.get('/gl/bank', R, (_req, res) => res.json(all(`SELECT s.*, (SELECT COUNT(*) FROM gl_bank_lines WHERE statement_id = s.id) lines,
      (SELECT COUNT(*) FROM gl_bank_lines WHERE statement_id = s.id AND gl_line_id IS NULL) unmatched FROM gl_bank_statements s ORDER BY s.id DESC`)));
    api.post('/gl/bank/import', W, (req, res) => { autoSync(); res.json(importStatement(req.body ?? {}, U(req))); });
    api.get('/gl/bank/:id', R, (req, res) => res.json(reconciliation(Number(req.params.id))));
    api.post('/gl/bank/:id/automatch', W, (req, res) => res.json({ matched: tx(() => autoMatch(Number(req.params.id), U(req))) }));
    api.post('/gl/bank/lines/:id/match', W, (req, res) => { tx(() => manualMatch(Number(req.params.id), req.body?.gl_line_id ? Number(req.body.gl_line_id) : null, U(req))); res.json({ ok: true }); });

    // Budgets
    api.get('/gl/budgets', R, (req, res) => {
      const from = q(req, 'from') || today().slice(0, 7), to = q(req, 'to') || from;
      if (!isPeriod(from) || !isPeriod(to)) throw new AppError('Periods must be YYYY-MM');
      res.json(budgetVsActual(from, to, q(req, 'cc')));
    });
    api.put('/gl/budgets', W, (req, res) => {
      const items: Row[] = req.body?.items ?? [];
      tx(() => {
        for (const b of items) {
          if (!isPeriod(b.period) || !one('SELECT id FROM gl_accounts WHERE code = ?', b.account_code)) throw new AppError(`Invalid budget line ${b.account_code} ${b.period}`);
          const cc = b.cost_center ?? '';
          const old = one('SELECT amount FROM gl_budgets WHERE account_code = ? AND cost_center = ? AND period = ?', b.account_code, cc, b.period);
          run(`INSERT INTO gl_budgets (account_code, cost_center, period, amount, updated_by, updated_at) VALUES (?,?,?,?,?,?)
            ON CONFLICT(account_code, cost_center, period) DO UPDATE SET amount = excluded.amount, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
            b.account_code, cc, b.period, +b.amount || 0, U(req).username, nowIso());
          audit(U(req).username, 'gl_budget', `${b.account_code}/${cc}/${b.period}`, 'set', old ? { amount: old.amount } : undefined, { amount: +b.amount || 0 });
        }
      });
      res.json({ ok: true, saved: items.length });
    });

    // Treasury
    api.get('/gl/loans', R, (_req, res) => res.json(all('SELECT * FROM gl_loans ORDER BY id DESC').map((l) => {
      const pos = loanPosition(l);
      const sched = loanSchedule(l);
      return { ...l, ...pos, schedule: sched, next_due: sched.find((s) => s.due_date >= today()) ?? null };
    })));
    api.post('/gl/loans', W, (req, res) => res.json(createLoan(req.body ?? {}, U(req))));
    api.post('/gl/loans/accrue', W, (req, res) => res.json(accrueInterest(String(req.body?.period ?? ''), U(req))));
    api.post('/gl/loans/:id/repay', W, (req, res) => res.json(repayLoan(Number(req.params.id), req.body ?? {}, U(req))));
  },
  dashboard() {
    const alerts: { level: string; text: string; link: string }[] = [];
    const pend = one("SELECT COUNT(*) n FROM gl_jv WHERE status = 'pending'")!.n;
    if (pend) alerts.push({ level: 'info', text: `${pend} journal voucher(s) awaiting approval`, link: '/gl/vouchers' });
    const um = one('SELECT COUNT(*) n FROM gl_bank_lines WHERE gl_line_id IS NULL')!.n;
    if (um) alerts.push({ level: 'warning', text: `${um} unreconciled bank statement line(s)`, link: '/gl/bank' });
    const prev = addMonths(today().slice(0, 7), -1);
    if (today().slice(8, 10) > '10' && !isLocked(prev + '-01') && one('SELECT id FROM gl_journals WHERE substr(date,1,7) = ? LIMIT 1', prev))
      alerts.push({ level: 'info', text: `Books for ${prev} are still open`, link: '/gl/periods' });
    return { alerts };
  },
  seed() {
    addDemoUser('cfo', 'Finance Controller', 'fin_controller');
    const accounts = { username: 'accounts', role: 'accounts' }, cfo = { username: 'cfo', role: 'fin_controller' }, md = { username: 'md', role: 'md' };
    syncGl();
    const T = today();
    const cut = one("SELECT MIN(date) d FROM stock_ledger WHERE doc_type = 'OPENING'")?.d ?? T;
    const at = (d: string, h = 11) => setClock(new Date(`${d}T${String(h - 6).padStart(2, '0')}:30:00Z`));
    try {
      at(cut, 8);
      postJournal({ date: cut, ref_type: 'OPENING', ref_no: 'OB/GL', narration: 'Opening balances at cut-over (audited balance sheet, 31 Oct)', source: 'manual', user: 'cfo', lines: [
        // Bank sized to fund the LC import book (margins, duties, UPAS settlements) without going overdrawn.
        { account: '1120', debit: 140_00_00_000 }, { account: '1110', debit: 24_00_000 }, { account: '1330', debit: 3_60_00_000 }, { account: '1510', debit: 85_00_000 },
        { account: '1410', debit: 1_20_00_000 }, { account: '3100', credit: 100_00_00_000 }, { account: '3200', credit: 45_89_00_000 },
      ] });
      createLoan({ lender: 'Islami Bank Bangladesh PLC', facility: 'Term loan', principal: 40_00_00_000, rate_pct: 11.5, tenor_months: 60, repayment: 'EMI', start_date: cut, covenant: 'Debt-service coverage ≥ 1.25; current ratio ≥ 1.1' }, cfo);
      createLoan({ lender: 'Dutch-Bangla Bank PLC', facility: 'LTR / working capital', principal: 12_00_00_000, rate_pct: 10.75, tenor_months: 6, repayment: 'Bullet', start_date: cut, covenant: 'Stock & book-debt hypothecation, drawing power ≥ 125%' }, cfo);
      const cutP = cut.slice(0, 7), thisP = T.slice(0, 7);
      for (let p = cutP; p < thisP; p = addMonths(p, 1)) {
        at(monthEnd(p), 18);
        accrueInterest(p, cfo);
        const tl = one("SELECT * FROM gl_loans WHERE facility = 'Term loan'")!;
        const s = loanSchedule(tl).find((x) => x.period === p);
        if (s) repayLoan(tl.id, { date: monthEnd(p), principal: s.principal, interest: s.interest }, cfo);
      }
      // Manual vouchers: posted (approved by the CFO), one rejected and one waiting for approval.
      const sumAcc = (code: string, from: string, to: string) => one('SELECT COALESCE(SUM(l.credit - l.debit),0) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_code = ? AND j.date BETWEEN ? AND ?', code, from, to)!.b;
      const firstMonthEnd = monthEnd(cutP) < T ? monthEnd(cutP) : T;
      const accrued = sumAcc('2500', cut, firstMonthEnd);
      const vouchers: [string, string, JvLine[], 'approve' | 'reject' | 'pending'][] = [
        [addDays(cut, 9), 'BPDB / PGCL power & gas bills paid for the first half (absorbed into conversion cost)', [{ account_code: '2500', debit: r2(Math.round(accrued * 0.3)) }, { account_code: '1120', credit: r2(Math.round(accrued * 0.3)), cost_center: 'MELT' }], 'approve'],
        [addDays(cut, 14), 'Head-office & sales staff salaries — first fortnight', [{ account_code: '5300', debit: 1_10_00_000, cost_center: 'ADMIN' }, { account_code: '5300', debit: 70_00_000, cost_center: 'SALES' }, { account_code: '2400', credit: 1_80_00_000 }], 'approve'],
        [addDays(cut, 16), 'Salaries paid through payroll bank transfer', [{ account_code: '2400', debit: 1_80_00_000 }, { account_code: '1120', credit: 1_80_00_000, cost_center: 'FIN' }], 'approve'],
        [addDays(cut, 20), 'Outward freight — hired trucks, project deliveries', [{ account_code: '5500', debit: 42_75_000, cost_center: 'LOG' }, { account_code: '1120', credit: 42_75_000 }], 'approve'],
        [addDays(cut, 24), 'Dealer quantity-scheme commission accrued', [{ account_code: '5600', debit: 65_40_000, cost_center: 'SALES' }, { account_code: '2500', credit: 65_40_000 }], 'approve'],
        [addDays(cut, 25), 'Office rent, utilities and stationery — HQ Agrabad', [{ account_code: '5810', debit: 9_85_000, cost_center: 'ADMIN' }, { account_code: '1110', credit: 9_85_000 }], 'approve'],
        [addDays(cut, 26), 'Roll-shop and crane repairs (outside contractor)', [{ account_code: '5800', debit: 18_20_000, cost_center: 'MILL' }, { account_code: '2500', credit: 18_20_000 }], 'approve'],
        [addDays(cut, 27), 'Entertainment expenses — duplicate claim', [{ account_code: '5810', debit: 1_75_000, cost_center: 'ADMIN' }, { account_code: '1110', credit: 1_75_000 }], 'reject'],
        [T, 'Festival bonus provision (Eid) — first instalment', [{ account_code: '5310', debit: 95_00_000, cost_center: 'ADMIN' }, { account_code: '2400', credit: 95_00_000 }], 'pending'],
      ];
      for (const [date, narration, lines, outcome] of vouchers) {
        if (date > T) continue;
        at(date, 10);
        const jv = createJv({ date, narration, lines }, accounts);
        if (outcome === 'pending') continue;
        at(date, 15);
        decideJv(jv.id, outcome === 'approve' ? 'approved' : 'rejected', outcome === 'approve' ? 'Checked to supporting documents' : 'Duplicate of an earlier claim', jv.total > 50_00_000 ? (outcome === 'approve' ? cfo : md) : cfo);
      }
    } finally {
      setClock(null);
    }
  },
} satisfies ModuleDef;

/** Runs after every other module's seed: post anything new and close the months before cut-over. */
const glClose = {
  id: 'gl',
  title: 'GL close (seed)',
  order: 99,
  seed() {
    syncGl();
    const cut = one("SELECT MIN(date) d FROM stock_ledger WHERE doc_type = 'OPENING'")?.d ?? today();
    const first = one('SELECT MIN(substr(date,1,7)) p FROM gl_journals')?.p;
    if (!first) return;
    for (let p = first; p < cut.slice(0, 7); p = addMonths(p, 1))
      if (!isLocked(p + '-01')) insert('gl_period_locks', { period: p, locked_by: 'cfo', locked_at: nowIso() });
    seedBankAndBudgets();
  },
} satisfies ModuleDef;

export default [glModule, glClose];

/** Demo bank statement (last ten days, mostly matching the books) and budgets — seeded after every module has posted. */
function seedBankAndBudgets() {
  const T = today();
  const accounts = { username: 'accounts', role: 'accounts' };
  // Bank statement for the last ten days: mostly matching deposits, plus bank charges and an unidentified deposit.
  const since = addDays(T, -10);
  const book = all(`SELECT l.id, ROUND(l.debit - l.credit, 2) amount, j.date, j.narration, j.ref_no, l.memo FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id
    WHERE l.account_code = '1120' AND j.date BETWEEN ? AND ? ORDER BY j.date, j.id`, since, addDays(T, -1));
  const csv = ['Date,Description,Reference,Amount'];
  book.forEach((b, i) => {
    if (i % 9 === 4) return; // deposits in transit (in books, not yet on the statement)
    const ref = String(b.memo ?? '').startsWith('SLIP') ? b.memo : String(b.narration).match(/SLIP-\d+/)?.[0] ?? b.ref_no;
    csv.push([i % 3 === 0 && b.date < addDays(T, -2) ? addDays(b.date, 1) : b.date, b.amount > 0 ? 'CASH/CLG DEPOSIT' : 'TRANSFER / PAYMENT', ref, b.amount].join(','));
  });
  csv.push(`${addDays(T, -3)},SERVICE CHARGE & EXCISE,SC-1123,-4600`);
  csv.push(`${addDays(T, -2)},BEFTN CREDIT UNIDENTIFIED,BEFTN-88213,350000`);
  const opening = one("SELECT COALESCE(SUM(l.debit - l.credit),0) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_code = '1120' AND j.date < ?", since)!.b;
  const closing = r2(opening + csv.slice(1).reduce((t, line) => t + Number(line.split(',').pop()), 0));
  importStatement({ bank: 'Islami Bank Bangladesh PLC — CD A/C 2050-xxxx-0117', account_code: '1120', csv: csv.join('\n'), filename: 'IBBL_statement.csv', closing_balance: closing }, accounts);
  // Budgets for last and current month on the main P&L lines.
  const items: Row[] = [];
  const lastP = addMonths(T.slice(0, 7), -1);
  const ref = profitAndLoss(`${lastP}-01`, monthEnd(lastP));
  for (const p of [lastP, T.slice(0, 7)])
    for (const r of ref.rows) items.push({ account_code: r.code, period: p, amount: Math.round((r.amount * (r.type === 'income' ? 1.06 : 0.95)) / 1000) * 1000 });
  for (const b of items) run('INSERT OR REPLACE INTO gl_budgets (account_code, cost_center, period, amount, updated_by, updated_at) VALUES (?,?,?,?,?,?)', b.account_code, '', b.period, b.amount, 'cfo', nowIso());
}

function addDays(d: string, n: number) {
  return new Date(Date.parse(d) + n * 86400_000).toISOString().slice(0, 10);
}
