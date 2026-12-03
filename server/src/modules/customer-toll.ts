// Module 31 — Toll Conversion & Job Work. Customer-owned scrap/billets are kept in a separate customer
// material ledger (never in the company's stock_ledger). Conversion contracts carry the agreed yield and
// charge per MT; job orders consume customer input and produce customer FG; FG is delivered against the
// balance on Mushak 6.4 challans with a conversion invoice; reconciliation settles excess / short yield.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { setting } from '../services.ts';
import { U, r2, num, str, isDate, daysAgo, seedDay } from './customer-lib.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS toll_contracts (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, customer_id INTEGER NOT NULL REFERENCES customers(id), material_in TEXT, product_out TEXT,
  agreed_yield_pct REAL NOT NULL, charge_per_mt REAL NOT NULL, loss_tolerance_pct REAL DEFAULT 1, settlement_rate_per_mt REAL,
  quality_spec TEXT, valid_from TEXT, valid_to TEXT, status TEXT DEFAULT 'active', created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS toll_ledger (
  id INTEGER PRIMARY KEY, contract_id INTEGER REFERENCES toll_contracts(id), customer_id INTEGER, date TEXT, kind TEXT, material TEXT,
  in_kg REAL DEFAULT 0, out_kg REAL DEFAULT 0, ref_no TEXT, vehicle_no TEXT, narration TEXT, created_by TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS ix_toll_ledger ON toll_ledger(contract_id, material);
CREATE TABLE IF NOT EXISTS toll_jobs (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, contract_id INTEGER REFERENCES toll_contracts(id), date TEXT, input_kg REAL, output_kg REAL,
  yield_pct REAL, heat_ref TEXT, size_mm INTEGER, remarks TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS toll_deliveries (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, mushak64_no TEXT, contract_id INTEGER REFERENCES toll_contracts(id), date TEXT, qty_kg REAL, vehicle_no TEXT,
  invoice_id INTEGER, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS toll_invoices (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, contract_id INTEGER, customer_id INTEGER, date TEXT, kind TEXT, qty_mt REAL, rate REAL, amount REAL,
  vat_pct REAL, vat REAL, total REAL, ref TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS toll_settlements (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, contract_id INTEGER, date TEXT, issued_kg REAL, output_kg REAL, entitlement_kg REAL, variance_kg REAL,
  settled_kg REAL, direction TEXT, rate REAL, amount REAL, created_by TEXT, created_at TEXT);
`;

type User = { username: string; role: string };
const contract = (id: number) => {
  const c = one('SELECT t.*, c.name customer_name, c.code customer_code FROM toll_contracts t JOIN customers c ON c.id = t.customer_id WHERE t.id = ?', id);
  if (!c) throw new AppError('Contract not found', 404);
  return c;
};
const bal = (cid: number, material: 'input' | 'fg') => one('SELECT COALESCE(SUM(in_kg - out_kg),0) b FROM toll_ledger WHERE contract_id = ? AND material = ?', cid, material)!.b as number;

export function createContract(d: Row, user: User) {
  const cust = one('SELECT * FROM customers WHERE id = ?', Number(d.customer_id));
  if (!cust) throw new AppError('Customer not found');
  const yieldPct = num(d.agreed_yield_pct, 'Agreed yield %', { min: 50, max: 99.5 });
  const charge = num(d.charge_per_mt, 'Conversion charge / MT', { min: 1 });
  const from = d.valid_from || today(), to = d.valid_to || null;
  if (!isDate(from) || (to && (!isDate(to) || to < from))) throw new AppError('Check the contract validity dates');
  const material_in = ['Scrap', 'Billet'].includes(d.material_in) ? d.material_in : 'Scrap';
  const product_out = ['Billet', 'TMT rebar'].includes(d.product_out) ? d.product_out : 'TMT rebar';
  if (material_in === 'Billet' && product_out === 'Billet') throw new AppError('Billet → billet is not a conversion');
  const id = insert('toll_contracts', { no: nextNo('TOLL'), customer_id: cust.id, material_in, product_out, agreed_yield_pct: yieldPct, charge_per_mt: charge, loss_tolerance_pct: num(d.loss_tolerance_pct || 1, 'Loss tolerance %', { min: 0, max: 10 }), settlement_rate_per_mt: num(d.settlement_rate_per_mt || 82000, 'Settlement rate / MT', { min: 0 }), quality_spec: d.quality_spec || 'B500DWR, BDS ISO 6935-2', valid_from: from, valid_to: to, status: 'active', created_by: user.username, created_at: nowIso() });
  audit(user.username, 'toll_contracts', id, 'created', undefined, { customer: cust.code, yieldPct, charge });
  return contract(id);
}

/** Customer material received at the gate — booked only in the toll ledger. */
export function receiveInward(d: Row, user: User) {
  const c = contract(Number(d.contract_id));
  if (c.status !== 'active') throw new AppError('Contract is not active');
  const kg = num(d.qty_kg, 'Quantity (kg)', { min: 100, max: 2_000_000 });
  const no = nextNo('TIN');
  const id = insert('toll_ledger', { contract_id: c.id, customer_id: c.customer_id, date: d.date && isDate(d.date) ? d.date : today(), kind: 'inward', material: 'input', in_kg: kg, ref_no: no, vehicle_no: d.vehicle_no || null, narration: d.narration || `${c.material_in} received`, created_by: user.username, created_at: nowIso() });
  audit(user.username, 'toll_ledger', id, 'inward', undefined, { contract: c.no, kg });
  return { id, no, input_balance_kg: r2(bal(c.id, 'input')) };
}

/** Production against a job order: consumes customer input, credits customer FG. */
export function recordJob(d: Row, user: User) {
  return tx(() => {
    const c = contract(Number(d.contract_id));
    const input = num(d.input_kg, 'Input (kg)', { min: 100 });
    const output = num(d.output_kg, 'Output (kg)', { min: 1 });
    const avail = bal(c.id, 'input');
    if (input > avail + 0.5) throw new AppError(`Only ${r2(avail)} kg of customer ${c.material_in.toLowerCase()} is available`);
    if (output > input) throw new AppError('Output cannot exceed input');
    const y = (output / input) * 100;
    if (y < 60) throw new AppError(`Yield ${r2(y)}% is implausible — check the weights`);
    const no = nextNo('TJO');
    const date = d.date && isDate(d.date) ? d.date : today();
    insert('toll_jobs', { no, contract_id: c.id, date, input_kg: input, output_kg: output, yield_pct: r2(y), heat_ref: d.heat_ref || null, size_mm: d.size_mm || null, remarks: d.remarks || null, created_by: user.username, created_at: nowIso() });
    insert('toll_ledger', { contract_id: c.id, customer_id: c.customer_id, date, kind: 'issue', material: 'input', out_kg: input, ref_no: no, narration: 'Issued to production', created_by: user.username, created_at: nowIso() });
    insert('toll_ledger', { contract_id: c.id, customer_id: c.customer_id, date, kind: 'output', material: 'fg', in_kg: output, ref_no: no, narration: `${c.product_out} produced${d.size_mm ? ` (${d.size_mm} mm)` : ''}`, created_by: user.username, created_at: nowIso() });
    audit(user.username, 'toll_jobs', no, 'produced', undefined, { contract: c.no, input, output, yield: r2(y) });
    return { no, yield_pct: r2(y), input_balance_kg: r2(bal(c.id, 'input')), fg_balance_kg: r2(bal(c.id, 'fg')) };
  });
}

/** FG delivery against the customer's balance: Mushak 6.4 challan + conversion invoice (charge + VAT) to AR. */
export function deliverFg(d: Row, user: User) {
  return tx(() => {
    const c = contract(Number(d.contract_id));
    const kg = num(d.qty_kg, 'Quantity (kg)', { min: 100 });
    const avail = bal(c.id, 'fg');
    if (kg > avail + 0.5) throw new AppError(`Only ${r2(avail)} kg of finished goods is available for ${c.customer_name}`);
    const vehicle = str(d.vehicle_no, 'Vehicle no.');
    const date = today();
    const no = nextNo('TDL'), m64 = nextNo('M64');
    const vatPct = setting('vat_rate_pct', 15);
    const amount = r2((kg / 1000) * c.charge_per_mt), vat = r2((amount * vatPct) / 100);
    const invNo = nextNo('TINV');
    const invId = insert('toll_invoices', { no: invNo, contract_id: c.id, customer_id: c.customer_id, date, kind: 'conversion', qty_mt: r2(kg / 1000), rate: c.charge_per_mt, amount, vat_pct: vatPct, vat, total: r2(amount + vat), ref: m64, created_by: user.username, created_at: nowIso() });
    insert('toll_deliveries', { no, mushak64_no: m64, contract_id: c.id, date, qty_kg: kg, vehicle_no: vehicle, invoice_id: invId, created_by: user.username, created_at: nowIso() });
    insert('toll_ledger', { contract_id: c.id, customer_id: c.customer_id, date, kind: 'delivery', material: 'fg', out_kg: kg, ref_no: m64, vehicle_no: vehicle, narration: 'Delivered to customer', created_by: user.username, created_at: nowIso() });
    // The conversion charge is the only thing the customer owes us (the steel is theirs).
    insert('ar_ledger', { date, customer_id: c.customer_id, doc_type: 'Invoice', doc_no: invNo, narration: `Toll conversion ${r2(kg / 1000)} MT · ${m64}`, debit: r2(amount + vat) });
    audit(user.username, 'toll_deliveries', no, 'delivered', undefined, { contract: c.no, kg, mushak64: m64, invoice: invNo, amount, vat });
    return { no, mushak64_no: m64, invoice_no: invNo, amount, vat, fg_balance_kg: r2(bal(c.id, 'fg')) };
  });
}

/**
 * Reconciliation per contract. Entitlement = input issued × agreed yield. If actual output is below entitlement
 * by more than the tolerance, the mill owes the customer the shortfall; above it, the excess belongs to the mill.
 * Already-settled quantities are netted off.
 */
export function reconcile(id: number) {
  const c = contract(id);
  const s = one(`SELECT COALESCE(SUM(CASE WHEN kind='inward' THEN in_kg END),0) inward, COALESCE(SUM(CASE WHEN kind='issue' THEN out_kg END),0) issued,
      COALESCE(SUM(CASE WHEN kind='output' THEN in_kg END),0) output, COALESCE(SUM(CASE WHEN kind='delivery' THEN out_kg END),0) delivered,
      COALESCE(SUM(CASE WHEN kind='settlement' THEN in_kg - out_kg END),0) settled_fg FROM toll_ledger WHERE contract_id = ?`, id)!;
  const entitlement = (s.issued * c.agreed_yield_pct) / 100;
  const loss = s.issued - s.output;
  const variance = s.output + s.settled_fg - entitlement; // + excess (mill), − short (customer)
  const tol = (entitlement * c.loss_tolerance_pct) / 100;
  const actualYield = s.issued ? (s.output / s.issued) * 100 : null;
  const status = Math.abs(variance) <= tol ? 'within_tolerance' : variance < 0 ? 'short' : 'excess';
  return {
    contract: c, inward_kg: r2(s.inward), issued_kg: r2(s.issued), output_kg: r2(s.output), delivered_kg: r2(s.delivered),
    input_balance_kg: r2(s.inward - s.issued), fg_balance_kg: r2(bal(id, 'fg')), entitlement_kg: r2(entitlement), process_loss_kg: r2(loss),
    process_loss_pct: s.issued ? r2((loss / s.issued) * 100) : null, actual_yield_pct: actualYield == null ? null : r2(actualYield),
    variance_kg: r2(variance), tolerance_kg: r2(tol), status, settled_fg_kg: r2(s.settled_fg),
    settlement_value: status === 'within_tolerance' ? 0 : Math.round((Math.abs(variance) / 1000) * (c.settlement_rate_per_mt ?? 0)),
  };
}

/** Settles the variance: a shortfall is made good in FG to the customer's balance (ledger 'settlement'), an excess is taken out of their FG balance. */
export function settle(id: number, user: User) {
  return tx(() => {
    const r = reconcile(id);
    if (r.status === 'within_tolerance') throw new AppError('Variance is within tolerance — nothing to settle');
    const qty = Math.abs(r.variance_kg);
    const dir = r.status === 'short' ? 'credit_customer' : 'debit_customer';
    if (dir === 'debit_customer' && qty > r.fg_balance_kg + 0.5) throw new AppError('Customer FG balance is lower than the excess — settle in money');
    const no = nextNo('TSET');
    insert('toll_ledger', { contract_id: id, customer_id: r.contract.customer_id, date: today(), kind: 'settlement', material: 'fg', in_kg: dir === 'credit_customer' ? qty : 0, out_kg: dir === 'debit_customer' ? qty : 0, ref_no: no, narration: dir === 'credit_customer' ? `Yield shortfall made good (${r.actual_yield_pct}% vs ${r.contract.agreed_yield_pct}%)` : `Excess yield retained by mill (${r.actual_yield_pct}% vs ${r.contract.agreed_yield_pct}%)`, created_by: user.username, created_at: nowIso() });
    insert('toll_settlements', { no, contract_id: id, date: today(), issued_kg: r.issued_kg, output_kg: r.output_kg, entitlement_kg: r.entitlement_kg, variance_kg: r.variance_kg, settled_kg: qty, direction: dir, rate: r.contract.settlement_rate_per_mt, amount: r.settlement_value, created_by: user.username, created_at: nowIso() });
    audit(user.username, 'toll_settlements', no, 'settled', undefined, { contract: r.contract.no, variance: r.variance_kg, dir });
    return { no, direction: dir, qty_kg: r2(qty), after: reconcile(id) };
  });
}

export default {
  id: 'toll',
  title: 'Toll Conversion & Job Work',
  roles: { toll: 'Toll Conversion Officer' },
  access: { toll: 'w', sales_head: 'r', accounts: 'r', melt: 'r', mill: 'r' },
  schema: SCHEMA,
  routes(api) {
    api.get('/toll/contracts', allow('toll'), (_req, res) =>
      res.json(all('SELECT t.*, c.name customer_name, c.code customer_code FROM toll_contracts t JOIN customers c ON c.id = t.customer_id ORDER BY t.id DESC').map((t) => {
        const r = reconcile(t.id);
        return { ...t, input_balance_kg: r.input_balance_kg, fg_balance_kg: r.fg_balance_kg, actual_yield_pct: r.actual_yield_pct, recon_status: r.status, variance_kg: r.variance_kg };
      })));
    api.post('/toll/contracts', allow('toll', 'w'), (req, res) => res.json(createContract(req.body ?? {}, U(req))));
    api.get('/toll/contracts/:id', allow('toll'), (req, res) => {
      const id = Number(req.params.id);
      res.json({
        recon: reconcile(id), ledger: all('SELECT * FROM toll_ledger WHERE contract_id = ? ORDER BY date, id', id),
        jobs: all('SELECT * FROM toll_jobs WHERE contract_id = ? ORDER BY id DESC', id), deliveries: all('SELECT d.*, i.no invoice_no, i.total FROM toll_deliveries d LEFT JOIN toll_invoices i ON i.id = d.invoice_id WHERE d.contract_id = ? ORDER BY d.id DESC', id),
        invoices: all('SELECT * FROM toll_invoices WHERE contract_id = ? ORDER BY id DESC', id), settlements: all('SELECT * FROM toll_settlements WHERE contract_id = ? ORDER BY id DESC', id),
      });
    });
    api.post('/toll/inward', allow('toll', 'w'), (req, res) => res.json(receiveInward(req.body ?? {}, U(req))));
    api.post('/toll/jobs', allow('toll', 'w'), (req, res) => res.json(recordJob(req.body ?? {}, U(req))));
    api.post('/toll/deliveries', allow('toll', 'w'), (req, res) => res.json(deliverFg(req.body ?? {}, U(req))));
    api.post('/toll/contracts/:id/settle', allow('toll', 'w'), (req, res) => res.json(settle(Number(req.params.id), U(req))));
    api.get('/toll/deliveries/:id/challan', allow('toll'), (req, res) => {
      const d = one(`SELECT d.*, t.no contract_no, t.product_out, t.material_in, t.charge_per_mt, c.name customer_name, c.code customer_code, c.bin customer_bin, c.district, i.no invoice_no, i.amount, i.vat, i.vat_pct, i.total
        FROM toll_deliveries d JOIN toll_contracts t ON t.id = d.contract_id JOIN customers c ON c.id = t.customer_id LEFT JOIN toll_invoices i ON i.id = d.invoice_id WHERE d.id = ?`, Number(req.params.id));
      if (!d) throw new AppError('Delivery not found', 404);
      res.json({ ...d, settings: Object.fromEntries(all("SELECT key, value FROM settings WHERE key IN ('company_name','company_address','company_bin')").map((s) => [s.key, s.value])) });
    });
  },
  seed() {
    addDemoUser('toll', 'Toll Conversion Officer', 'toll');
    const u = { username: 'toll', role: 'toll' };
    const cust = one("SELECT id FROM customers WHERE code = 'P-0002'") ?? one("SELECT id FROM customers WHERE type = 'Project' LIMIT 1");
    const dealer = one("SELECT id FROM customers WHERE type = 'Dealer' AND credit_limit > 0 ORDER BY credit_limit DESC LIMIT 1");
    if (!cust) return;
    const at = (ago: number) => setClock(new Date(Date.now() - ago * 86400_000));
    at(25);
    const c1 = createContract({ customer_id: cust.id, material_in: 'Scrap', product_out: 'TMT rebar', agreed_yield_pct: 86, charge_per_mt: 14500, loss_tolerance_pct: 0.5, settlement_rate_per_mt: 82000, valid_from: seedDay(25), valid_to: seedDay(-160) }, u);
    for (const [ago, kg, veh] of [[24, 182_400, 'CHATTA METRO-TA 11-4521'], [20, 215_800, 'CHATTA METRO-TA 13-7710'], [13, 198_250, 'CUMILLA-TA 11-2041']] as const) { at(ago); receiveInward({ contract_id: c1.id, qty_kg: kg, vehicle_no: veh }, u); }
    for (const [ago, inp, out, size] of [[22, 150_000, 128_400, 16], [17, 160_000, 136_200, 20], [10, 170_000, 144_900, 12], [5, 110_000, 93_100, 16]] as const) { at(ago); recordJob({ contract_id: c1.id, input_kg: inp, output_kg: out, size_mm: size, heat_ref: `Campaign ${ago}` }, u); }
    for (const [ago, kg] of [[20, 96_000], [15, 120_000], [8, 130_000], [3, 60_000]] as const) { at(ago); deliverFg({ contract_id: c1.id, qty_kg: kg, vehicle_no: 'DHAKA METRO-TA 15-' + (3000 + ago) }, u); }
    if (dealer) {
      at(9);
      const c2 = createContract({ customer_id: dealer.id, material_in: 'Billet', product_out: 'TMT rebar', agreed_yield_pct: 95.5, charge_per_mt: 6800, loss_tolerance_pct: 0.5, settlement_rate_per_mt: 84000 }, u);
      receiveInward({ contract_id: c2.id, qty_kg: 120_000, vehicle_no: 'CHATTA METRO-TA 18-1102' }, u);
      at(6); recordJob({ contract_id: c2.id, input_kg: 80_000, output_kg: 76_640, size_mm: 12 }, u);
      at(2); deliverFg({ contract_id: c2.id, qty_kg: 50_000, vehicle_no: 'CHATTA METRO-TA 12-8890' }, u);
    }
    setClock(null);
  },
} satisfies ModuleDef;
