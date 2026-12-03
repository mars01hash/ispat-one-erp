// Module 19 — VAT, Tax & Statutory (Bangladesh, VAT & SD Act 2012 / Rules 2016).
// Mushak registers are generated from transactions: 6.1 purchases (MRR, purchase invoices, LC imports if that module exists),
// 6.2 sales (dispatch invoices), 6.2.1 combined, 6.6 VDS certificates (vendor payments recorded here), 6.7 credit / 6.8 debit notes,
// and the 9.1 monthly return (build → submit with treasury challan → locked). Every rate comes from vat_rules; none is hard-coded.
// NOTE: form layouts and rates are illustrative and must be confirmed with the company's VAT consultant / NBR before go-live.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { allow } from '../auth.ts';
import { all, one, run, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { postJournal } from '../gl.ts';
import { setting } from '../services.ts';
import { r2, U, q, isPeriod, isDate, monthEnd, addMonths, isoToLocal, assertOpen, tableExists, csvCell, type FUser } from './finance-lib.ts';

export const RULES: [string, string, string, string, number, string][] = [
  // code, kind, label, section / reference, rate %, notes
  ['OUT_STD', 'output', 'Output VAT — standard-rated supply (TMT rebar)', 'VAT & SD Act 2012 s.15', 15, 'Invoices take the rate from settings.vat_rate_pct; the 6.2 register flags any difference.'],
  ['IN_STD', 'input', 'Input VAT — standard-rated local purchase (Mushak 6.3 held)', 'Rule 46 / s.46', 15, ''],
  ['IN_RED', 'input', 'Input VAT — reduced-rate utilities (electricity, gas)', 'SRO (confirm)', 5, ''],
  ['IN_SCRAP', 'input', 'Input VAT on scrap from unregistered sellers', 'confirm with VAT consultant', 0, 'Rate > 0 treats the MRR value as VAT-inclusive; the input credit is reclassed from scrap inventory on return submission.'],
  ['IN_EXEMPT', 'input', 'Exempt / non-creditable purchase', '—', 0, ''],
  ['VDS_SUPPLY', 'vds', 'VDS — supply of goods', 'Rule 40 / SRO (confirm)', 2, 'Deducted on the gross bill value when paying the supplier.'],
  ['VDS_SERVICE', 'vds', 'VDS — services (contractors, security, transport)', 'SRO (confirm)', 7.5, ''],
  ['VDS_NONE', 'vds', 'No VDS (exempt supplier / below threshold)', '—', 0, ''],
  ['TDS_GOODS', 'tds', 'TDS — supply of goods', 'ITA 2023 s.89 (confirm)', 3, ''],
  ['TDS_SERVICE', 'tds', 'TDS — contractors & services', 'ITA 2023 s.89 (confirm)', 7, ''],
  ['TDS_NONE', 'tds', 'No TDS', '—', 0, ''],
];
export const rule = (code: string) => {
  const r = one('SELECT * FROM vat_rules WHERE code = ? AND active = 1', code);
  if (!r) throw new AppError(`Unknown or inactive VAT/tax rule ${code}`);
  return r;
};

/** Refuse writes dated in a month whose 9.1 return has been submitted. */
export function assertVatOpen(date: string) {
  assertOpen(date);
  const r = one('SELECT status FROM vat_returns WHERE period = ?', date.slice(0, 7));
  if (r?.status === 'submitted') throw new AppError(`Mushak 9.1 for ${date.slice(0, 7)} has been submitted; the period is locked for VAT`);
}

/* ───────────────────────────── Registers ───────────────────────────── */

/** Import rows from an LC/commercial module if one exists (detected from sqlite_master; that module's code is never imported). */
function importRows(from: string, to: string): Row[] {
  const out: Row[] = [];
  for (const t of all("SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'lc\\_%' ESCAPE '\\' OR name LIKE 'commercial\\_%' ESCAPE '\\')")) {
    try {
      const cols = all(`PRAGMA table_info(${t.name})`).map((c) => c.name as string);
      const vatCol = cols.find((c) => /^(import_)?vat(_amount|_bdt)?$/.test(c));
      const dateCol = cols.find((c) => /^(be_date|assessment_date|cleared_on|clearance_date|release_date|date)$/.test(c));
      const valCol = cols.find((c) => /^(assessable_value|assessable_bdt|cif_bdt|landed_value|value_bdt)$/.test(c));
      if (!vatCol || !dateCol || !valCol) continue;
      const atCol = cols.find((c) => /^(at|at_amount|at_tax|advance_tax)$/.test(c));
      const noCol = cols.find((c) => /^(boe_no|be_no|no|lc_no)$/.test(c)) ?? 'id';
      for (const r of all(`SELECT ${noCol} no, ${dateCol} d, ${valCol} value, ${vatCol} vat${atCol ? `, ${atCol} at` : ''} FROM ${t.name} WHERE ${dateCol} BETWEEN ? AND ? AND COALESCE(${vatCol},0) > 0`, from, to + 'T99'))
        out.push({ source: 'Import', table: t.name, date: isoToLocal(r.d), no: String(r.no), party: 'Customs (Bill of Entry)', bin: '', description: `Import VAT${r.at ? ` + AT ৳${r2(r.at)}` : ''}`, qty_kg: null, value: r2(r.value), vat: r2(r.vat) });
    } catch { /* a table with an unexpected shape is skipped */ }
  }
  return out;
}

export function purchaseRegister(from: string, to: string) {
  const scrap = rule('IN_SCRAP');
  const mrr = all(`SELECT r.no, a.date, r.accepted_kg, r.amount, v.name party, v.bin, v.id vendor_id,
      (SELECT GROUP_CONCAT(g.code, ', ') FROM scrap_grading_lines l JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE l.receipt_id = r.id) grades
    FROM scrap_receipts r JOIN (SELECT doc_no, MIN(date) date FROM ap_ledger WHERE doc_type = 'Bill' GROUP BY doc_no) a ON a.doc_no = r.no
    LEFT JOIN vendors v ON v.id = r.vendor_id WHERE r.status = 'posted' AND a.date BETWEEN ? AND ? ORDER BY a.date, r.no`, from, to)
    .map((m) => {
      const vat = scrap.rate_pct > 0 ? r2((m.amount * scrap.rate_pct) / (100 + scrap.rate_pct)) : 0;
      return { source: 'MRR', date: m.date, no: m.no, party: m.party, bin: m.bin, description: `Scrap ${m.grades ?? ''}`, qty_kg: m.accepted_kg, value: r2(m.amount - vat), vat, rule: 'IN_SCRAP' };
    });
  const inv = all(`SELECT p.*, v.name party, v.bin FROM vat_purchases p LEFT JOIN vendors v ON v.id = p.vendor_id WHERE p.date BETWEEN ? AND ? ORDER BY p.date, p.no`, from, to)
    .map((p) => ({ source: 'Purchase invoice', date: p.date, no: p.no, supplier_invoice: p.supplier_invoice, party: p.party, bin: p.bin, description: p.description, qty_kg: null, value: p.value, vat: p.vat_amount, rule: p.rule_code }));
  const rows = [...mrr, ...inv, ...importRows(from, to)].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { from, to, rows, totals: { value: r2(rows.reduce((s, r) => s + r.value, 0)), vat: r2(rows.reduce((s, r) => s + r.vat, 0)), count: rows.length } };
}

export function salesRegister(from: string, to: string) {
  const std = setting('vat_rate_pct', 0);
  const rows = all(`SELECT d.id, d.no dispatch_no, d.mushak_no no, d.completed_at, d.date, d.amount value, d.vat_amount vat, d.bundle_kg qty_kg, d.vehicle_no,
      c.name party, c.bin, (SELECT GROUP_CONCAT(DISTINCT b.size_mm) FROM bundles b WHERE b.dispatch_id = d.id) sizes
    FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id LEFT JOIN customers c ON c.id = o.customer_id
    WHERE d.status = 'completed' AND d.mushak_no IS NOT NULL ORDER BY d.completed_at`)
    .map((d) => ({ ...d, date: isoToLocal(d.completed_at) ?? d.date, description: `TMT rebar ${d.sizes ? d.sizes.split(',').sort((a: string, b: string) => +a - +b).join('/') + ' mm' : ''}`, rate_pct: d.value ? r2((d.vat / d.value) * 100) : 0 }))
    .filter((d) => d.date >= from && d.date <= to);
  const off = rows.filter((r) => Math.abs(r.rate_pct - std) > 0.05).length;
  return { from, to, rows, totals: { value: r2(rows.reduce((s, r) => s + r.value, 0)), vat: r2(rows.reduce((s, r) => s + r.vat, 0)), qty_kg: r2(rows.reduce((s, r) => s + (r.qty_kg ?? 0), 0)), count: rows.length }, rate_mismatches: off, standard_rate: std };
}

export function combinedRegister(from: string, to: string) {
  const p = purchaseRegister(from, to).rows.map((r) => ({ ...r, kind: 'purchase' }));
  const s = salesRegister(from, to).rows.map((r) => ({ date: r.date, no: r.no, party: r.party, bin: r.bin, description: r.description, qty_kg: r.qty_kg, value: r.value, vat: r.vat, kind: 'sale' }));
  let net = 0;
  const rows = [...p, ...s].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === 'purchase' ? -1 : 1))
    .map((r) => ({ ...r, net_vat: r2((net += r.kind === 'sale' ? r.vat : -r.vat)) }));
  return { from, to, rows };
}

/* ───────────────────────────── Transactions ───────────────────────────── */

export function createPurchase(d: Row, user: FUser) {
  return tx(() => {
    const date = d.date || today();
    assertVatOpen(date);
    const v = one('SELECT * FROM vendors WHERE id = ?', d.vendor_id);
    if (!v) throw new AppError('Choose the supplier');
    const value = r2(+d.value);
    if (!(value > 0)) throw new AppError('Enter the taxable value');
    const ru = rule(d.rule_code || 'IN_STD');
    if (ru.kind !== 'input') throw new AppError('Choose an input-VAT rule');
    const account = d.account_code || '5810';
    const a = one('SELECT * FROM gl_accounts WHERE code = ?', account);
    if (!a || !['expense', 'asset'].includes(a.type)) throw new AppError('Charge the purchase to an expense or asset account');
    const vat = r2((value * ru.rate_pct) / 100), total = r2(value + vat);
    const no = nextNo('VPI');
    const j = postJournal({ date, ref_type: 'VAT-PUR', ref_no: no, narration: `${v.name} · ${d.description ?? ''} · Mushak 6.3 ${d.supplier_invoice ?? ''}`, user: user.username, lines: [
      { account, debit: value, cost_center: d.cost_center || null as any }, { account: '1400', debit: vat, memo: ru.code },
      { account: '2100', credit: total, party_type: 'vendor', party_id: v.id },
    ] });
    const id = insert('vat_purchases', { no, date, vendor_id: v.id, supplier_invoice: d.supplier_invoice ?? null, description: d.description ?? '', account_code: account, cost_center: d.cost_center || null, value, rule_code: ru.code, vat_rate: ru.rate_pct, vat_amount: vat, total, created_by: user.username, created_at: nowIso(), journal_id: j.id });
    insert('ap_ledger', { date, vendor_id: v.id, doc_type: 'Bill', doc_no: no, narration: `${d.description ?? 'Purchase'} · VAT ${ru.rate_pct}%`, credit: total });
    audit(user.username, 'vat_purchase', id, 'created', undefined, { no, value, vat });
    return one('SELECT * FROM vat_purchases WHERE id = ?', id)!;
  });
}

const vendorPayable = (vid: number) => one('SELECT COALESCE(SUM(credit - debit),0) b FROM ap_ledger WHERE vendor_id = ?', vid)!.b as number;

/** Vendor payment with VAT deducted at source and income tax deducted at source (Dr AP gross / Cr bank net + VDS + TDS payable). */
export function createPayment(d: Row, user: FUser) {
  return tx(() => {
    const date = d.date || today();
    assertVatOpen(date);
    const v = one('SELECT * FROM vendors WHERE id = ?', d.vendor_id);
    if (!v) throw new AppError('Choose the supplier');
    const gross = r2(+d.gross);
    if (!(gross > 0)) throw new AppError('Enter the bill amount being settled');
    const payable = vendorPayable(v.id);
    if (gross > payable + 1) throw new AppError(`Supplier payable is only ৳${Math.round(payable).toLocaleString('en-IN')}`);
    const vr = rule(d.vds_rule || 'VDS_NONE'), tr = rule(d.tds_rule || 'TDS_NONE');
    if (vr.kind !== 'vds' || tr.kind !== 'tds') throw new AppError('Choose a VDS rule and a TDS rule');
    const vds = r2((gross * vr.rate_pct) / 100), tds = r2((gross * tr.rate_pct) / 100), net = r2(gross - vds - tds);
    const no = nextNo('VPAY');
    const cert = vds > 0 ? nextNo('M66') : null, tcert = tds > 0 ? nextNo('TDSC') : null;
    const j = postJournal({ date, ref_type: 'VAT-PAY', ref_no: no, narration: `Payment to ${v.name}${d.bill_ref ? ' against ' + d.bill_ref : ''} · VDS ${vr.rate_pct}% · TDS ${tr.rate_pct}%`, user: user.username, lines: [
      { account: '2100', debit: gross, party_type: 'vendor', party_id: v.id }, { account: '1120', credit: net, cost_center: 'FIN', memo: d.reference ?? null as any },
      { account: '2210', credit: vds, memo: cert ?? undefined }, { account: '2220', credit: tds, memo: tcert ?? undefined },
    ] });
    const id = insert('vat_payments', { no, date, vendor_id: v.id, bill_ref: d.bill_ref ?? null, gross, vds_rule: vr.code, vds_rate: vr.rate_pct, vds_amount: vds, tds_rule: tr.code, tds_rate: tr.rate_pct, tds_amount: tds, net_paid: net, bank: d.bank ?? 'Islami Bank — CD 0117', reference: d.reference ?? null, cert_no: cert, tds_cert_no: tcert, created_by: user.username, created_at: nowIso(), journal_id: j.id });
    insert('ap_ledger', { date, vendor_id: v.id, doc_type: 'Payment', doc_no: no, narration: `Paid ৳${net} + VDS ${vds} + TDS ${tds}`, debit: gross });
    audit(user.username, 'vat_payment', id, 'created', undefined, { no, gross, vds, tds, net });
    return one('SELECT * FROM vat_payments WHERE id = ?', id)!;
  });
}

/** Mushak 6.7 credit note (to a customer, reduces output VAT) / 6.8 debit note (to a supplier, reduces input VAT). */
export function createNote(d: Row, user: FUser) {
  return tx(() => {
    const type = d.type === 'debit' ? 'debit' : 'credit';
    const date = d.date || today();
    assertVatOpen(date);
    const value = r2(+d.value);
    if (!(value > 0)) throw new AppError('Enter the value');
    if (!d.reason?.trim()) throw new AppError('Give the reason (return, rate difference, short supply …)');
    const ru = rule(d.rule_code || (type === 'credit' ? 'OUT_STD' : 'IN_STD'));
    const vat = r2((value * ru.rate_pct) / 100), total = r2(value + vat);
    let party: Row | undefined, lines;
    if (type === 'credit') {
      party = one('SELECT * FROM customers WHERE id = ?', d.party_id);
      if (!party) throw new AppError('Choose the customer');
      lines = [{ account: '4100', debit: value, cost_center: 'SALES' }, { account: '2200', debit: vat }, { account: '1200', credit: total, party_type: 'customer', party_id: party.id }];
    } else {
      party = one('SELECT * FROM vendors WHERE id = ?', d.party_id);
      if (!party) throw new AppError('Choose the supplier');
      const acc = d.account_code || '1330';
      if (!one('SELECT id FROM gl_accounts WHERE code = ?', acc)) throw new AppError('Unknown GL account');
      lines = [{ account: '2100', debit: total, party_type: 'vendor', party_id: party.id }, { account: acc, credit: value }, { account: '1400', credit: vat }];
    }
    const no = nextNo(type === 'credit' ? 'M67' : 'M68');
    const j = postJournal({ date, ref_type: type === 'credit' ? 'VAT-CN' : 'VAT-DN', ref_no: no, narration: `Mushak ${type === 'credit' ? '6.7 credit' : '6.8 debit'} note · ${party.name} · ${d.reason}`, user: user.username, lines });
    const id = insert('vat_notes', { no, type, date, party_id: party.id, against_ref: d.against_ref ?? null, value, rule_code: ru.code, vat_rate: ru.rate_pct, vat, total, reason: d.reason, created_by: user.username, created_at: nowIso(), journal_id: j.id });
    if (type === 'credit') insert('ar_ledger', { date, customer_id: party.id, doc_type: 'Credit Note', doc_no: no, narration: d.reason, credit: total });
    else insert('ap_ledger', { date, vendor_id: party.id, doc_type: 'Debit Note', doc_no: no, narration: d.reason, debit: total });
    audit(user.username, 'vat_note', id, 'created', undefined, { no, type, value, vat });
    return one('SELECT * FROM vat_notes WHERE id = ?', id)!;
  });
}

/* ───────────────────────────── Mushak 9.1 ───────────────────────────── */

export function compute91(period: string) {
  const from = `${period}-01`, to = monthEnd(period);
  const s = salesRegister(from, to), p = purchaseRegister(from, to);
  const notes = all('SELECT * FROM vat_notes WHERE date BETWEEN ? AND ?', from, to);
  const pays = all('SELECT * FROM vat_payments WHERE date BETWEEN ? AND ?', from, to);
  const decreasing = r2(notes.filter((n) => n.type === 'credit').reduce((t, n) => t + n.vat, 0));
  const increasing = r2(notes.filter((n) => n.type === 'debit').reduce((t, n) => t + n.vat, 0));
  const vds = r2(pays.reduce((t, x) => t + x.vds_amount, 0)), tds = r2(pays.reduce((t, x) => t + x.tds_amount, 0));
  const prev = one("SELECT * FROM vat_returns WHERE period < ? AND status = 'submitted' ORDER BY period DESC LIMIT 1", period);
  const carry = prev ? r2(prev.closing_credit ?? 0) : 0;
  const outputNet = r2(s.totals.vat - decreasing), inputNet = r2(p.totals.vat - increasing);
  const scrapInput = r2(p.rows.filter((r) => r.source === 'MRR').reduce((t, r) => t + r.vat, 0));
  const net = r2(outputNet - inputNet - carry);
  return {
    period, from, to,
    supplies: { value: s.totals.value, vat: s.totals.vat, invoices: s.totals.count },
    purchases: { value: p.totals.value, vat: p.totals.vat, documents: p.totals.count, scrap_input: scrapInput, by_source: Object.entries(p.rows.reduce((m: Record<string, Row>, r) => { (m[r.source] ??= { value: 0, vat: 0, n: 0 }); m[r.source].value = r2(m[r.source].value + r.value); m[r.source].vat = r2(m[r.source].vat + r.vat); m[r.source].n++; return m; }, {})).map(([source, v]) => ({ source, ...v })) },
    increasing_adj: increasing, decreasing_adj: decreasing, carry_forward: carry, vds_deducted: vds, tds_deducted: tds,
    output_net: outputNet, input_net: inputNet, net_payable: Math.max(0, net), closing_credit: Math.max(0, -net),
    total_deposit: r2(Math.max(0, net) + vds),
  };
}

export function build91(period: string, user: FUser) {
  if (!isPeriod(period)) throw new AppError('Period must be YYYY-MM');
  return tx(() => {
    const ex = one('SELECT * FROM vat_returns WHERE period = ?', period);
    if (ex?.status === 'submitted') throw new AppError(`Mushak 9.1 for ${period} is submitted and locked`);
    const c = compute91(period);
    const data = { output_value: c.supplies.value, output_vat: c.supplies.vat, input_value: c.purchases.value, input_vat: c.purchases.vat, increasing_adj: c.increasing_adj, decreasing_adj: c.decreasing_adj,
      carry_forward: c.carry_forward, vds_deducted: c.vds_deducted, tds_deducted: c.tds_deducted, net_payable: c.net_payable, closing_credit: c.closing_credit, data: JSON.stringify(c), built_by: user.username, built_at: nowIso() };
    if (ex) update('vat_returns', ex.id, data);
    else insert('vat_returns', { period, status: 'draft', ...data });
    audit(user.username, 'vat_return', period, 'built', undefined, { net_payable: c.net_payable, vds: c.vds_deducted });
    return one('SELECT * FROM vat_returns WHERE period = ?', period)!;
  });
}

export function submit91(period: string, d: Row, user: FUser) {
  return tx(() => {
    const r = build91(period, user);
    const c = JSON.parse(r.data);
    const due = r2(c.net_payable + c.vds_deducted);
    const date = d.challan_date || today();
    if (!isDate(date) || date <= monthEnd(period)) throw new AppError('Challan / submission date must be after the return period');
    assertOpen(date);
    if (due > 0 && (!d.challan_no?.trim() || !(r2(+d.challan_amount) >= due - 0.5))) throw new AppError(`Record the treasury challan (number and amount ≥ ৳${due.toLocaleString('en-IN')}) before submitting`);
    const offset = r2(Math.min(c.input_net + c.carry_forward, c.output_net));
    const lines = [
      { account: '1400', debit: c.purchases.scrap_input, memo: 'Input VAT on scrap (rule IN_SCRAP)' }, { account: '1300', credit: c.purchases.scrap_input },
      { account: '2200', debit: Math.max(0, offset), memo: 'Input VAT set off' }, { account: '1400', credit: Math.max(0, offset) },
      { account: '2200', debit: c.net_payable, memo: d.challan_no }, { account: '2210', debit: c.vds_deducted, memo: d.challan_no },
      { account: '1120', credit: r2(c.net_payable + c.vds_deducted), cost_center: 'FIN', memo: d.challan_no },
    ];
    const j = lines.some((l) => (l.debit ?? 0) > 0) ? postJournal({ date, ref_type: 'VAT-91', ref_no: period, narration: `Mushak 9.1 ${period} · set-off & treasury challan ${d.challan_no ?? ''}`, user: user.username, lines }) : null;
    update('vat_returns', r.id, { status: 'submitted', challan_no: d.challan_no ?? null, challan_date: date, challan_bank: d.challan_bank ?? 'Sonali Bank, Laldighi', challan_amount: r2(+d.challan_amount || 0), submitted_by: user.username, submitted_at: nowIso(), journal_id: j?.id ?? null });
    audit(user.username, 'vat_return', period, 'submitted', { status: 'draft' }, { challan: d.challan_no, amount: d.challan_amount });
    return one('SELECT * FROM vat_returns WHERE id = ?', r.id)!;
  });
}

/** Export layout (documented here and on screen). NBR e-return field mapping to be confirmed with the VAT consultant. */
export function export91(period: string, format: 'json' | 'csv') {
  const r = one('SELECT * FROM vat_returns WHERE period = ?', period);
  if (!r) throw new AppError('Build the return first', 404);
  const c = JSON.parse(r.data);
  const co = { name: one("SELECT value FROM settings WHERE key = 'company_name'")?.value ?? '', bin: one("SELECT value FROM settings WHERE key = 'company_bin'")?.value ?? '' };
  const fields: [string, string, string, number, number][] = [
    // part, code, description, value, vat
    ['3', 'S-STD', 'Supply — standard rated (Mushak 6.2)', c.supplies.value, c.supplies.vat],
    ['4', 'P-LOCAL', 'Purchases — local, creditable (Mushak 6.1)', c.purchases.by_source.filter((x: Row) => x.source !== 'Import').reduce((s: number, x: Row) => s + x.value, 0), c.purchases.by_source.filter((x: Row) => x.source !== 'Import').reduce((s: number, x: Row) => s + x.vat, 0)],
    ['4', 'P-IMPORT', 'Purchases — import (Bill of Entry)', c.purchases.by_source.filter((x: Row) => x.source === 'Import').reduce((s: number, x: Row) => s + x.value, 0), c.purchases.by_source.filter((x: Row) => x.source === 'Import').reduce((s: number, x: Row) => s + x.vat, 0)],
    ['5', 'ADJ-INC', 'Increasing adjustment — debit notes (Mushak 6.8)', 0, c.increasing_adj],
    ['6', 'ADJ-DEC', 'Decreasing adjustment — credit notes (Mushak 6.7)', 0, c.decreasing_adj],
    ['7', 'CF', 'Closing balance of last tax period carried forward', 0, c.carry_forward],
    ['7', 'NET', 'Net tax payable', 0, c.net_payable],
    ['7', 'VDS', 'VAT deducted at source as withholding entity (Mushak 6.6)', 0, c.vds_deducted],
    ['8', 'CREDIT', 'Closing credit carried to next period', 0, c.closing_credit],
    ['9', 'CHALLAN', `Treasury challan ${r.challan_no ?? ''} ${r.challan_date ?? ''}`, 0, r.challan_amount ?? 0],
  ];
  const payload = { layout: 'ISPATONE-MUSHAK-9.1/v1', note: 'Field codes are IspatOne codes; NBR e-return mapping to be confirmed.', company: co, period, status: r.status, fields: fields.map(([part, code, description, value, vat]) => ({ part, code, description, value: r2(value), vat: r2(vat) })), generated_at: nowIso() };
  if (format === 'json') return { filename: `mushak-9.1-${period}.json`, mime: 'application/json', body: JSON.stringify(payload, null, 2) };
  const csv = ['layout,period,bin,part,code,description,value_bdt,vat_bdt', ...payload.fields.map((f) => [payload.layout, period, co.bin, f.part, f.code, f.description, f.value, f.vat].map(csvCell).join(','))].join('\n');
  return { filename: `mushak-9.1-${period}.csv`, mime: 'text/csv', body: csv };
}

/* ───────────────────────────── Module ───────────────────────────── */

const W = allow('vat', 'w'), R = allow('vat', 'r');
const range = (req: any) => {
  const to = q(req, 'to') || today();
  const from = q(req, 'from') || `${to.slice(0, 7)}-01`;
  if (!isDate(from) || !isDate(to)) throw new AppError('Dates must be YYYY-MM-DD');
  return { from, to };
};

export default {
  id: 'vat',
  title: 'VAT, Tax & Statutory',
  order: 63,
  roles: { vat_officer: 'VAT Officer' },
  access: { vat_officer: 'w', accounts: 'w', fin_controller: 'w' },
  schema: /* sql */ `
    CREATE TABLE IF NOT EXISTS vat_rules (id INTEGER PRIMARY KEY, code TEXT UNIQUE, kind TEXT, label TEXT, section TEXT, rate_pct REAL, active INTEGER DEFAULT 1, effective_from TEXT, notes TEXT, updated_by TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS vat_purchases (id INTEGER PRIMARY KEY, no TEXT UNIQUE, date TEXT, vendor_id INTEGER, supplier_invoice TEXT, description TEXT, account_code TEXT, cost_center TEXT,
      value REAL, rule_code TEXT, vat_rate REAL, vat_amount REAL, total REAL, created_by TEXT, created_at TEXT, journal_id INTEGER);
    CREATE TABLE IF NOT EXISTS vat_payments (id INTEGER PRIMARY KEY, no TEXT UNIQUE, date TEXT, vendor_id INTEGER, bill_ref TEXT, gross REAL, vds_rule TEXT, vds_rate REAL, vds_amount REAL,
      tds_rule TEXT, tds_rate REAL, tds_amount REAL, net_paid REAL, bank TEXT, reference TEXT, cert_no TEXT, tds_cert_no TEXT, created_by TEXT, created_at TEXT, journal_id INTEGER);
    CREATE TABLE IF NOT EXISTS vat_notes (id INTEGER PRIMARY KEY, no TEXT UNIQUE, type TEXT, date TEXT, party_id INTEGER, against_ref TEXT, value REAL, rule_code TEXT, vat_rate REAL, vat REAL, total REAL,
      reason TEXT, created_by TEXT, created_at TEXT, journal_id INTEGER);
    CREATE TABLE IF NOT EXISTS vat_returns (id INTEGER PRIMARY KEY, period TEXT UNIQUE, status TEXT, output_value REAL, output_vat REAL, input_value REAL, input_vat REAL, increasing_adj REAL,
      decreasing_adj REAL, carry_forward REAL, vds_deducted REAL, tds_deducted REAL, net_payable REAL, closing_credit REAL, data TEXT, built_by TEXT, built_at TEXT,
      challan_no TEXT, challan_date TEXT, challan_bank TEXT, challan_amount REAL, submitted_by TEXT, submitted_at TEXT, journal_id INTEGER);
  `,
  init() {
    for (const [code, kind, label, section, rate, notes] of RULES)
      run('INSERT OR IGNORE INTO vat_rules (code, kind, label, section, rate_pct, effective_from, notes) VALUES (?,?,?,?,?,?,?)', code, kind, label, section, rate, '2026-07-01', notes);
  },
  routes(api) {
    api.get('/vat/rules', R, (_req, res) => res.json(all('SELECT * FROM vat_rules ORDER BY kind, code')));
    api.put('/vat/rules/:code', W, (req, res) => {
      const r = one('SELECT * FROM vat_rules WHERE code = ?', req.params.code);
      if (!r) throw new AppError('Unknown rule', 404);
      const rate = Number(req.body.rate_pct);
      if (!(rate >= 0 && rate <= 100)) throw new AppError('Rate must be 0–100%');
      const patch = { rate_pct: rate, active: req.body.active === false || req.body.active === 0 ? 0 : 1, section: req.body.section ?? r.section, effective_from: req.body.effective_from ?? r.effective_from, notes: req.body.notes ?? r.notes, updated_by: U(req).username, updated_at: nowIso() };
      update('vat_rules', r.id, patch);
      audit(U(req).username, 'vat_rule', r.code, 'updated', { rate_pct: r.rate_pct, active: r.active }, { rate_pct: patch.rate_pct, active: patch.active });
      res.json(one('SELECT * FROM vat_rules WHERE id = ?', r.id));
    });
    api.post('/vat/rules', W, (req, res) => {
      const { code, kind, label, section, rate_pct, notes } = req.body ?? {};
      if (!/^[A-Z0-9_]{3,20}$/.test(code ?? '') || !['output', 'input', 'vds', 'tds'].includes(kind) || !label || !(+rate_pct >= 0)) throw new AppError('Code (A-Z, 0-9, _), kind, label and rate are required');
      const id = insert('vat_rules', { code, kind, label, section: section ?? '', rate_pct: +rate_pct, effective_from: today(), notes: notes ?? '', updated_by: U(req).username, updated_at: nowIso() });
      audit(U(req).username, 'vat_rule', code, 'created', undefined, { kind, rate_pct });
      res.json(one('SELECT * FROM vat_rules WHERE id = ?', id));
    });
    api.get('/vat/summary', R, (_req, res) => {
      const p = today().slice(0, 7), prev = addMonths(p, -1);
      res.json({ current: compute91(p), previous_return: one('SELECT * FROM vat_returns WHERE period = ?', prev) ?? null, returns: all('SELECT id, period, status, output_vat, input_vat, net_payable, vds_deducted, challan_no, challan_date, submitted_by FROM vat_returns ORDER BY period DESC'),
        vds_payable: r2(one("SELECT COALESCE(SUM(credit - debit),0) b FROM gl_lines WHERE account_code = '2210'")!.b), tds_payable: r2(one("SELECT COALESCE(SUM(credit - debit),0) b FROM gl_lines WHERE account_code = '2220'")!.b) });
    });
    api.get('/vat/m61', R, (req, res) => { const { from, to } = range(req); res.json(purchaseRegister(from, to)); });
    api.get('/vat/m62', R, (req, res) => { const { from, to } = range(req); res.json(salesRegister(from, to)); });
    api.get('/vat/m621', R, (req, res) => { const { from, to } = range(req); res.json(combinedRegister(from, to)); });
    api.get('/vat/purchases', R, (_req, res) => res.json(all('SELECT p.*, v.name vendor FROM vat_purchases p LEFT JOIN vendors v ON v.id = p.vendor_id ORDER BY p.date DESC, p.id DESC LIMIT 500')));
    api.post('/vat/purchases', W, (req, res) => res.json(createPurchase(req.body ?? {}, U(req))));
    api.get('/vat/payments', R, (_req, res) => res.json(all('SELECT p.*, v.name vendor, v.bin vendor_bin, v.tin vendor_tin FROM vat_payments p LEFT JOIN vendors v ON v.id = p.vendor_id ORDER BY p.date DESC, p.id DESC LIMIT 500')));
    api.post('/vat/payments', W, (req, res) => res.json(createPayment(req.body ?? {}, U(req))));
    api.get('/vat/payables', R, (_req, res) => res.json(all(`SELECT v.id, v.name, v.type, v.bin, ROUND(SUM(a.credit - a.debit),2) payable FROM ap_ledger a JOIN vendors v ON v.id = a.vendor_id GROUP BY v.id HAVING payable > 1 ORDER BY payable DESC`)));
    api.get('/vat/m66/:id', R, (req, res) => {
      const p = one(`SELECT p.*, v.name vendor, v.bin vendor_bin, v.address vendor_address FROM vat_payments p LEFT JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ? AND p.vds_amount > 0`, Number(req.params.id));
      if (!p) throw new AppError('Certificate not found', 404);
      res.json({ ...p, company: { name: one("SELECT value FROM settings WHERE key = 'company_name'")?.value, bin: one("SELECT value FROM settings WHERE key = 'company_bin'")?.value, address: one("SELECT value FROM settings WHERE key = 'company_address'")?.value } });
    });
    api.get('/vat/notes', R, (req, res) => {
      const t = q(req, 'type');
      res.json(all(`SELECT n.*, CASE n.type WHEN 'credit' THEN (SELECT name FROM customers WHERE id = n.party_id) ELSE (SELECT name FROM vendors WHERE id = n.party_id) END party,
        CASE n.type WHEN 'credit' THEN (SELECT bin FROM customers WHERE id = n.party_id) ELSE (SELECT bin FROM vendors WHERE id = n.party_id) END party_bin
        FROM vat_notes n WHERE (? = '' OR n.type = ?) ORDER BY n.date DESC, n.id DESC`, t, t));
    });
    api.post('/vat/notes', W, (req, res) => res.json(createNote(req.body ?? {}, U(req))));
    api.get('/vat/returns/:period', R, (req, res) => {
      const p = String(req.params.period);
      if (!isPeriod(p)) throw new AppError('Period must be YYYY-MM');
      const r = one('SELECT * FROM vat_returns WHERE period = ?', p);
      res.json(r ? { ...r, data: JSON.parse(r.data) } : { period: p, status: 'not built', data: compute91(p) });
    });
    api.post('/vat/returns/:period/build', W, (req, res) => { const r = build91(String(req.params.period), U(req)); res.json({ ...r, data: JSON.parse(r.data) }); });
    api.post('/vat/returns/:period/submit', W, (req, res) => { const r = submit91(String(req.params.period), req.body ?? {}, U(req)); res.json({ ...r, data: JSON.parse(r.data) }); });
    api.get('/vat/returns/:period/export', R, (req, res) => {
      const f = export91(String(req.params.period), q(req, 'format') === 'json' ? 'json' : 'csv');
      res.json(f);
    });
  },
  dashboard() {
    const prev = addMonths(today().slice(0, 7), -1);
    const r = one('SELECT status FROM vat_returns WHERE period = ?', prev);
    const day = Number(today().slice(8, 10));
    if (r?.status !== 'submitted' && one("SELECT id FROM dispatches WHERE status = 'completed' AND substr(date,1,7) = ? LIMIT 1", prev))
      return { alerts: [{ level: day > 10 ? 'danger' : 'warning', text: `Mushak 9.1 for ${prev} not submitted (due by the 15th)`, link: '/vat' }] };
    return { alerts: [] };
  },
  seed() {
    addDemoUser('vat', 'VAT Officer', 'vat_officer');
    const vat = { username: 'vat', role: 'vat_officer' }, accounts = { username: 'accounts', role: 'accounts' };
    const T = today(), thisP = T.slice(0, 7), lastP = addMonths(thisP, -1);
    const at = (d: string, h = 12) => setClock(new Date(`${d}T${String(h - 6).padStart(2, '0')}:15:00Z`));
    const vend: [string, string, string][] = [['V-F01', 'Chattogram Electrode & Refractory Co.', 'Stores'], ['V-F02', 'Bangladesh Power Development Board', 'Utility'], ['V-F03', 'Karnaphuli Industrial Services Ltd.', 'Services'], ['V-F04', 'Padma Rolls & Spares Ltd.', 'Stores']];
    for (const [code, name, type] of vend) if (!one('SELECT id FROM vendors WHERE code = ?', code)) insert('vendors', { code, name, type, origin: 'Local', bin: `00${Math.floor(1e6 + Math.random() * 8e6)}-0102`, tin: String(Math.floor(1e11 + Math.random() * 8e11)), rating: 4 });
    const vid = (code: string) => one('SELECT id FROM vendors WHERE code = ?', code)!.id;
    try {
      const purchases: [number, string, string, string, string, number, string, string][] = [
        // days into period, vendor, description, account, rule, value, cost centre, period
        [3, 'V-F01', 'Graphite electrodes 450 mm UHP', '1330', 'IN_STD', 48_60_000, 'MELT', lastP], [8, 'V-F04', 'Mill rolls & guides', '1330', 'IN_STD', 22_40_000, 'MILL', lastP],
        [12, 'V-F03', 'Security & housekeeping services — Nov', '5810', 'IN_STD', 6_80_000, 'ADMIN', lastP], [15, 'V-F02', 'Electricity — auxiliary & colony feeders', '5200', 'IN_RED', 18_25_000, 'ADMIN', lastP],
        [20, 'V-F01', 'Magnesia-carbon refractory bricks', '1330', 'IN_STD', 31_50_000, 'MELT', lastP], [26, 'V-F03', 'Crane & EOT maintenance contract', '5800', 'IN_STD', 4_20_000, 'MILL', lastP],
        [1, 'V-F04', 'Bearings & gearbox spares', '1330', 'IN_STD', 9_75_000, 'MILL', thisP], [1, 'V-F01', 'Ferro-silico-manganese additions', '1330', 'IN_STD', 14_30_000, 'MELT', thisP],
      ];
      for (const [d, v, description, account_code, rule_code, value, cc, p] of purchases) {
        const date = `${p}-${String(d).padStart(2, '0')}`;
        if (date > T) continue;
        at(date, 11);
        createPurchase({ date, vendor_id: vid(v), supplier_invoice: `M6.3-${Math.floor(10000 + Math.random() * 89999)}`, description, account_code, rule_code, value, cost_center: cc }, vat);
      }
      // Supplier payments with VDS/TDS (scrap suppliers and service providers).
      const scrapVendors = all("SELECT v.id, v.code, ROUND(SUM(a.credit - a.debit),2) payable FROM ap_ledger a JOIN vendors v ON v.id = a.vendor_id WHERE v.code NOT LIKE 'V-F%' GROUP BY v.id HAVING payable > 0 ORDER BY payable DESC LIMIT 6");
      scrapVendors.forEach((v, i) => {
        const date = `${lastP}-${String(18 + i).padStart(2, '0')}`;
        at(date, 14);
        createPayment({ date, vendor_id: v.id, gross: Math.round(v.payable * 0.55 / 1000) * 1000, vds_rule: 'VDS_SUPPLY', tds_rule: 'TDS_GOODS', bill_ref: 'MRR bills to 15th', reference: `RTGS-${71000 + i}` }, accounts);
      });
      at(`${lastP}-28`, 15);
      createPayment({ date: `${lastP}-28`, vendor_id: vid('V-F03'), gross: Math.round((6_80_000 * 1.15) / 1000) * 1000, vds_rule: 'VDS_SERVICE', tds_rule: 'TDS_SERVICE', bill_ref: 'Security services Nov', reference: 'CHQ-004512' }, accounts);
      // 6.7 credit note (rate difference to a dealer) and 6.8 debit note (refractory returned).
      const dealer = one("SELECT o.customer_id, d.mushak_no FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE d.status = 'completed' AND substr(d.date,1,7) = ? ORDER BY d.id LIMIT 1", lastP);
      if (dealer) { at(`${lastP}-22`, 12); createNote({ type: 'credit', date: `${lastP}-22`, party_id: dealer.customer_id, against_ref: dealer.mushak_no, value: 1_85_000, reason: 'Price-protection credit after list-price revision' }, vat); }
      at(`${lastP}-27`, 12);
      createNote({ type: 'debit', date: `${lastP}-27`, party_id: vid('V-F01'), against_ref: 'Refractory bricks', value: 2_40_000, account_code: '1330', reason: 'Cracked refractory bricks returned to supplier' }, vat);
      // Last month's 9.1 submitted with treasury challan; this month's kept as a draft.
      at(T, 10);
      const c = compute91(lastP);
      submit91(lastP, { challan_no: `TC-${lastP.replace('-', '')}-0457`, challan_date: T, challan_bank: 'Sonali Bank, Laldighi Branch', challan_amount: c.total_deposit }, vat);
      build91(thisP, vat);
    } finally {
      setClock(null);
    }
  },
} satisfies ModuleDef;
