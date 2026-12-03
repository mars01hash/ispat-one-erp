// Module 33 — Depot & Counter Sales. Regional depots hold their own stock (kept in depot_* tables; core bundles are not
// moved): factory → depot transfers on a Mushak 6.5-style challan (received by a different person than the sender),
// a quick POS (sale by bundle / piece / kg; cash, card, bKash, Nagad, Rocket, bank) with an instant Mushak 6.3-style
// receipt, day-end cash closing with variance (posts the day's sales to the GL), replenishment suggestions from sales
// velocity, and depot P&L.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { setting, priceFor, avgRate, atp } from '../services.ts';
import { r2, r3, who, pid, numIn, str, isoDate, oneOf, addDays, must, type CUser } from './commercial-common.ts';

export const MODES = ['Cash', 'Card', 'bKash', 'Nagad', 'Rocket', 'Bank transfer'] as const;
export const UNITS = ['bundle', 'piece', 'kg'] as const;
const VARIANCE_REASON_LIMIT = 500; // BDT; larger variances need a written reason

export const pieceKg = (p: Row) => r3(p.kg_per_m * (p.length_m ?? 12));
export const bundleKg = (p: Row) => r3(pieceKg(p) * p.pcs_per_bundle);
/** Convert a POS quantity in bundle / piece / kg to kg. */
export function toKg(p: Row, unit: string, qty: number) {
  if (unit === 'bundle') return r3(qty * bundleKg(p));
  if (unit === 'piece') return r3(qty * pieceKg(p));
  return r3(qty);
}
/** Expected cash in the till = opening + cash sales − cash expenses − bank deposit; variance = counted − expected. */
export function cashVariance(c: { opening: number; cash_sales: number; cash_expenses: number; deposit: number; counted: number }) {
  const expected = r2(c.opening + c.cash_sales - c.cash_expenses - c.deposit);
  return { expected, variance: r2(c.counted - expected) };
}
/** Reorder when cover falls below the reorder point; order up to (target cover + lead time), in whole bundles. */
export function replenishQty(velocityKgPerDay: number, stockKg: number, inTransitKg: number, bundle: number, o = { targetDays: 10, leadDays: 2, reorderDays: 6 }) {
  const cover = velocityKgPerDay ? (stockKg + inTransitKg) / velocityKgPerDay : Infinity;
  if (cover >= o.reorderDays) return { cover: Number.isFinite(cover) ? r2(cover) : null, bundles: 0, kg: 0 };
  const need = Math.max(0, velocityKgPerDay * (o.targetDays + o.leadDays) - stockKg - inTransitKg);
  const bundles = Math.ceil(need / bundle);
  return { cover: r2(cover), bundles, kg: r3(bundles * bundle) };
}

const depotRow = (id: number) => must(one('SELECT * FROM depot_depots WHERE id = ?', id), 'Depot');
const product = (id: number) => must(one('SELECT * FROM products WHERE id = ?', id), 'Product');
export const depotStock = (depotId: number, productId: number) => one('SELECT COALESCE(SUM(in_kg - out_kg),0) k FROM depot_ledger WHERE depot_id = ? AND product_id = ?', depotId, productId)!.k as number;
const costPerKg = (depotId: number, productId: number) => {
  const r = one('SELECT SUM(in_kg * rate_per_kg) v, SUM(in_kg) k FROM depot_ledger WHERE depot_id = ? AND product_id = ? AND in_kg > 0', depotId, productId)!;
  return r.k ? r.v / r.k : 0;
};
/** Depot retail price per kg (ex-VAT): zone price list + depot markup, rounded to 50 paisa. */
export function retailPrice(depot: Row, p: Row) {
  const mt = priceFor(p.id, depot.zone) ?? 92000;
  return Math.round(((mt / 1000) * (1 + (depot.markup_pct ?? 0) / 100)) * 2) / 2;
}
/** Depot users may only operate their own depot. */
function guard(user: CUser, depot: Row) {
  if (user.role === 'depot' && depot.manager !== user.username) throw new AppError(`You are not assigned to ${depot.name}`, 403);
}
const isClosed = (depotId: number, date: string) => !!one('SELECT id FROM depot_closings WHERE depot_id = ? AND date = ?', depotId, date);

export function createTransfer(d: Row, user: CUser) {
  return tx(() => {
    if (user.role === 'depot') throw new AppError('Transfers are raised by the factory dispatch desk; the depot receives them');
    const depot = depotRow(d.depot_id);
    const lines = (d.lines ?? []).filter((l: Row) => Number(l.bundles) > 0);
    if (!lines.length) throw new AppError('Add at least one product line');
    const no = nextNo('M65');
    let kg = 0, value = 0;
    const id = insert('depot_transfers', { no, date: isoDate(d.date ?? today(), 'Date'), depot_id: depot.id, vehicle_no: str(d.vehicle_no, 'Vehicle no'), driver: str(d.driver, 'Driver', false),
      freight: numIn(d.freight ?? 0, 'Freight', { min: 0 }), status: 'in_transit', dispatched_by: user.username, created_at: nowIso() });
    for (const l of lines) {
      const p = product(l.product_id);
      const bundles = numIn(l.bundles, 'Bundles', { gt: 0 });
      if (!Number.isInteger(bundles)) throw new AppError('Transfer whole bundles');
      const k = r3(bundles * bundleKg(p));
      const avail = atp(p.size_mm) * 1000;
      if (avail && k > avail) throw new AppError(`Only ${r2(avail / 1000)} MT of ${p.size_mm} mm released stock at the factory`);
      const rate = r2(avgRate('fg', p.code, (priceFor(p.id, 'CTG') ?? 90000) * 0.86) / 1000);
      insert('depot_transfer_lines', { transfer_id: id, product_id: p.id, bundles, kg_sent: k, rate_per_kg: rate });
      kg += k; value += k * rate;
    }
    update('depot_transfers', id, { total_kg: r3(kg), value: r2(value) });
    audit(user.username, 'depot_transfers', id, 'dispatched', undefined, { no, depot: depot.code, kg, lines });
    return one('SELECT * FROM depot_transfers WHERE id = ?', id)!;
  });
}

export function receiveTransfer(id: number, d: Row, user: CUser) {
  return tx(() => {
    const t = must(one('SELECT * FROM depot_transfers WHERE id = ?', id), 'Transfer');
    const depot = depotRow(t.depot_id);
    guard(user, depot);
    if (t.status !== 'in_transit') throw new AppError('Transfer already received');
    if (t.dispatched_by === user.username) throw new AppError('Segregation of duties: the person who dispatched cannot receive the same transfer');
    const recv: Record<string, number> = d.received ?? {};
    let short = 0;
    for (const l of all('SELECT * FROM depot_transfer_lines WHERE transfer_id = ?', t.id)) {
      const k = recv[l.id] != null ? numIn(recv[l.id], 'Received kg', { min: 0, max: l.kg_sent * 1.02 }) : l.kg_sent;
      update('depot_transfer_lines', l.id, { kg_received: k });
      short += l.kg_sent - k;
      insert('depot_ledger', { ts: nowIso(), date: today(), depot_id: depot.id, product_id: l.product_id, in_kg: k, out_kg: 0, rate_per_kg: l.rate_per_kg, doc_type: 'TRF-IN', doc_no: t.no });
    }
    const flag = short > t.total_kg * 0.005 ? 'transit_shortage' : null;
    update('depot_transfers', t.id, { status: 'received', received_by: user.username, received_at: nowIso(), shortage_kg: r3(short), flag });
    audit(user.username, 'depot_transfers', t.id, 'received', undefined, { shortage_kg: short, flag });
    return one('SELECT * FROM depot_transfers WHERE id = ?', t.id)!;
  });
}

/** Counter sale. Stock is checked per product line; non-cash payments need a transaction reference. */
export function posSale(d: Row, user: CUser) {
  return tx(() => {
    const depot = depotRow(d.depot_id);
    guard(user, depot);
    const date = today();
    if (isClosed(depot.id, date)) throw new AppError(`Cash for ${date} is already closed at ${depot.name}`);
    const mode = oneOf(d.mode, 'Payment mode', MODES);
    const ref = str(d.pay_ref, `${mode} transaction ID`, mode !== 'Cash');
    if (ref && mode !== 'Cash' && one('SELECT id FROM depot_sales WHERE pay_ref = ? AND mode = ?', ref, mode)) throw new AppError(`${mode} transaction ${ref} is already used on another sale`);
    const lines = (d.lines ?? []).filter((l: Row) => Number(l.qty) > 0);
    if (!lines.length) throw new AppError('Cart is empty');
    const prepared = new Map<number, number>();
    const out = lines.map((l: Row) => {
      const p = product(l.product_id);
      const unit = oneOf(l.unit, 'Unit', UNITS);
      const qty = numIn(l.qty, 'Quantity', { gt: 0 });
      if (unit !== 'kg' && !Number.isInteger(qty)) throw new AppError('Bundles and pieces must be whole numbers');
      const kg = toKg(p, unit, qty);
      prepared.set(p.id, (prepared.get(p.id) ?? 0) + kg);
      const stock = depotStock(depot.id, p.id);
      if (prepared.get(p.id)! > stock + 1e-6) throw new AppError(`Not enough ${p.size_mm} mm at ${depot.name}: ${r2(stock)} kg in stock`);
      const rate = retailPrice(depot, p);
      return { product_id: p.id, unit, qty, kg, rate_per_kg: rate, amount: r2(kg * rate), cost_per_kg: r2(costPerKg(depot.id, p.id)) };
    });
    const subtotal = r2(out.reduce((a: number, l: Row) => a + l.amount, 0));
    const cutting = numIn(d.cuts ?? 0, 'Cuts', { min: 0 }) * setting('depot_cut_charge', 10);
    const discount = numIn(d.discount ?? 0, 'Discount', { min: 0, max: subtotal * 0.02 + 0.01 }); // counter staff may give up to 2%
    const taxable = r2(subtotal + cutting - discount);
    const vat = r2((taxable * setting('vat_rate_pct', 15)) / 100);
    const total = Math.round(taxable + vat); // rounded to whole taka at the counter
    const tendered = mode === 'Cash' && d.tendered != null && d.tendered !== '' ? numIn(d.tendered, 'Cash tendered', { min: total }) : total;
    const row = { no: nextNo(`DS-${depot.code}`), depot_id: depot.id, date, ts: nowIso(), customer: str(d.customer || 'Walk-in customer', 'Customer'), phone: str(d.phone, 'Mobile', false), bin: str(d.bin, 'BIN', false),
      mode, pay_ref: ref, subtotal, cutting_charge: r2(cutting), discount: r2(discount), vat, round_off: r2(total - taxable - vat), total, tendered, change_due: r2(tendered - total), cashier: user.username, status: 'paid' };
    const id = insert('depot_sales', row);
    for (const l of out) {
      insert('depot_sale_lines', { sale_id: id, ...l });
      insert('depot_ledger', { ts: nowIso(), date, depot_id: depot.id, product_id: l.product_id, in_kg: 0, out_kg: l.kg, rate_per_kg: l.cost_per_kg, doc_type: 'SALE', doc_no: row.no });
    }
    audit(user.username, 'depot_sales', id, 'sold', undefined, { no: row.no, total, mode });
    return saleDoc(id);
  });
}

export function voidSale(id: number, reason: string, user: CUser) {
  return tx(() => {
    const s = must(one('SELECT * FROM depot_sales WHERE id = ?', id), 'Sale');
    const depot = depotRow(s.depot_id);
    guard(user, depot);
    if (s.status !== 'paid') throw new AppError('Sale already voided');
    if (s.date !== today() || isClosed(depot.id, s.date)) throw new AppError('Only today’s sales can be voided before the cash is closed — issue a credit note (Mushak 6.7) instead');
    str(reason, 'Reason');
    update('depot_sales', s.id, { status: 'void', void_reason: reason, voided_by: user.username });
    for (const l of all('SELECT * FROM depot_sale_lines WHERE sale_id = ?', s.id))
      insert('depot_ledger', { ts: nowIso(), date: today(), depot_id: depot.id, product_id: l.product_id, in_kg: l.kg, out_kg: 0, rate_per_kg: l.cost_per_kg, doc_type: 'VOID', doc_no: s.no });
    audit(user.username, 'depot_sales', s.id, 'void', { status: 'paid' }, { status: 'void', reason });
    return one('SELECT * FROM depot_sales WHERE id = ?', s.id)!;
  });
}

export function saleDoc(id: number) {
  const s = must(one('SELECT * FROM depot_sales WHERE id = ?', id), 'Sale');
  return { ...s, depot: depotRow(s.depot_id), lines: all('SELECT l.*, p.name product, p.size_mm FROM depot_sale_lines l JOIN products p ON p.id = l.product_id WHERE l.sale_id = ?', s.id) };
}

function dayFigures(depotId: number, date: string) {
  const s = one(`SELECT COALESCE(SUM(CASE WHEN mode = 'Cash' THEN total END),0) cash, COALESCE(SUM(CASE WHEN mode != 'Cash' THEN total END),0) non_cash, COALESCE(SUM(subtotal - discount),0) goods,
    COALESCE(SUM(cutting_charge),0) cutting, COALESCE(SUM(vat),0) vat, COALESCE(SUM(round_off),0) round_off, COUNT(*) n FROM depot_sales WHERE depot_id = ? AND date = ? AND status = 'paid'`, depotId, date)!;
  const exp = one("SELECT COALESCE(SUM(CASE WHEN paid_from = 'Cash' THEN amount END),0) cash, COALESCE(SUM(amount),0) total FROM depot_expenses WHERE depot_id = ? AND date = ?", depotId, date)!;
  const prev = one('SELECT counted_cash, bank_deposit FROM depot_closings WHERE depot_id = ? AND date < ? ORDER BY date DESC LIMIT 1', depotId, date);
  const opening = prev ? r2(prev.counted_cash - prev.bank_deposit) : depotRow(depotId).cash_float;
  const byMode = all("SELECT mode, COUNT(*) n, SUM(total) total FROM depot_sales WHERE depot_id = ? AND date = ? AND status = 'paid' GROUP BY mode", depotId, date);
  return { opening, sales: s, cash_expenses: exp.cash, expenses: exp.total, by_mode: byMode };
}

/** Day-end: count the till, record the bank deposit, post the day's sales and any variance. Locks the day. */
export function closeDay(d: Row, user: CUser) {
  return tx(() => {
    const depot = depotRow(d.depot_id);
    guard(user, depot);
    const date = isoDate(d.date ?? today(), 'Date');
    if (date > today()) throw new AppError('Cannot close a future date');
    if (isClosed(depot.id, date)) throw new AppError(`${date} is already closed`);
    const f = dayFigures(depot.id, date);
    const counted = numIn(d.counted_cash, 'Cash counted', { min: 0 });
    const deposit = numIn(d.bank_deposit ?? 0, 'Bank deposit', { min: 0 });
    // counted_cash = cash physically counted in the till before the deposit leaves; what stays becomes tomorrow's opening.
    const { expected, variance } = cashVariance({ opening: f.opening, cash_sales: f.sales.cash, cash_expenses: f.cash_expenses, deposit, counted: counted - deposit });
    const reason = str(d.reason, 'Variance reason', Math.abs(variance) > VARIANCE_REASON_LIMIT);
    if (deposit > counted + 0.01) throw new AppError('Bank deposit cannot exceed the cash counted');
    const row = { depot_id: depot.id, date, opening_cash: f.opening, cash_sales: f.sales.cash, non_cash_sales: f.sales.non_cash, cash_expenses: f.cash_expenses, bank_deposit: deposit,
      deposit_ref: str(d.deposit_ref, 'Deposit slip no', deposit > 0), expected_cash: r2(expected + deposit), counted_cash: counted, variance, reason, sales_count: f.sales.n, closed_by: user.username, closed_at: nowIso() };
    const id = insert('depot_closings', row);
    const lines = [
      { account: '1110', debit: f.sales.cash, memo: 'Cash sales', cost_center: depot.code }, { account: '1120', debit: f.sales.non_cash, memo: 'Card / MFS / bank sales', cost_center: depot.code },
      { account: '4100', credit: r2(f.sales.goods), memo: 'Counter sales', cost_center: depot.code }, { account: '4300', credit: f.sales.cutting, memo: 'Cut-to-length', cost_center: depot.code },
      { account: '2200', credit: f.sales.vat, memo: 'Output VAT (Mushak 6.3)' },
      f.sales.round_off >= 0 ? { account: '4500', credit: f.sales.round_off, memo: 'Rounding' } : { account: '5810', debit: -f.sales.round_off, memo: 'Rounding' },
      { account: '1120', debit: deposit, memo: `Deposit ${row.deposit_ref ?? ''}` }, { account: '1110', credit: deposit },
      variance < 0 ? { account: '5810', debit: -variance, memo: 'Cash shortage', cost_center: depot.code } : { account: '4500', credit: variance, memo: 'Cash excess', cost_center: depot.code },
      variance < 0 ? { account: '1110', credit: -variance } : { account: '1110', debit: variance },
    ];
    if (lines.some((l) => ((l as Row).debit ?? 0) > 0.004 || ((l as Row).credit ?? 0) > 0.004))
      postJournal({ date, ref_type: 'DEPOT-DAY', ref_no: `${depot.code}/${date}`, user: user.username, narration: `${depot.name} day-end ${date}: ${f.sales.n} sales`, lines });
    audit(user.username, 'depot_closings', id, 'closed', undefined, row);
    return one('SELECT * FROM depot_closings WHERE id = ?', id)!;
  });
}

export function addExpense(d: Row, user: CUser) {
  return tx(() => {
    const dp = depotRow(d.depot_id);
    guard(user, dp);
    const date = isoDate(d.date ?? today(), 'Date');
    if (isClosed(dp.id, date)) throw new AppError(`${date} is already closed`);
    const row = { depot_id: dp.id, date, head: oneOf(d.head, 'Head', ['Rent', 'Salaries', 'Utilities', 'Loading / unloading', 'Entertainment', 'Miscellaneous'] as const), amount: numIn(d.amount, 'Amount', { gt: 0 }),
      paid_from: oneOf(d.paid_from ?? 'Cash', 'Paid from', ['Cash', 'Bank'] as const), note: str(d.note, 'Note', false), created_by: user.username, created_at: nowIso() };
    const id = insert('depot_expenses', row);
    postJournal({ date, ref_type: 'DEPOT-EXP', ref_no: String(id), user: user.username, narration: `${dp.name}: ${row.head}`, lines: [{ account: '5810', debit: row.amount, cost_center: dp.code }, { account: row.paid_from === 'Cash' ? '1110' : '1120', credit: row.amount }] });
    audit(user.username, 'depot_expenses', id, 'created', undefined, row);
    return row;
  });
}

export function replenishment(depotId?: number) {
  const t = today(), from = addDays(t, -14);
  const o = { targetDays: setting('depot_cover_days', 10), leadDays: 2, reorderDays: 6 };
  const depots = depotId ? [depotRow(depotId)] : all('SELECT * FROM depot_depots WHERE active = 1');
  const out: Row[] = [];
  for (const dp of depots) for (const p of all('SELECT * FROM products WHERE active = 1 ORDER BY size_mm')) {
    const sold = one(`SELECT COALESCE(SUM(l.kg),0) k FROM depot_sale_lines l JOIN depot_sales s ON s.id = l.sale_id WHERE s.depot_id = ? AND l.product_id = ? AND s.status = 'paid' AND s.date > ?`, dp.id, p.id, from)!.k;
    const vel = sold / 14;
    const stock = depotStock(dp.id, p.id);
    const transit = one("SELECT COALESCE(SUM(l.kg_sent),0) k FROM depot_transfer_lines l JOIN depot_transfers t ON t.id = l.transfer_id WHERE t.depot_id = ? AND l.product_id = ? AND t.status = 'in_transit'", dp.id, p.id)!.k;
    if (!vel && !stock && !transit) continue;
    const r = replenishQty(vel, stock, transit, bundleKg(p), o);
    out.push({ depot_id: dp.id, depot: dp.name, product_id: p.id, product: p.name, size_mm: p.size_mm, velocity_kg_day: r2(vel), stock_kg: r2(stock), in_transit_kg: r2(transit), cover_days: r.cover, suggest_bundles: r.bundles, suggest_kg: r.kg, bundle_kg: bundleKg(p) });
  }
  return out;
}

export function depotPnl(from: string, to: string) {
  return all('SELECT * FROM depot_depots ORDER BY id').map((dp) => {
    const s = one(`SELECT COALESCE(SUM(subtotal - discount),0) goods, COALESCE(SUM(cutting_charge),0) cutting, COUNT(*) n FROM depot_sales WHERE depot_id = ? AND status = 'paid' AND date BETWEEN ? AND ?`, dp.id, from, to)!;
    const c = one(`SELECT COALESCE(SUM(l.kg * l.cost_per_kg),0) cogs, COALESCE(SUM(l.kg),0) kg FROM depot_sale_lines l JOIN depot_sales x ON x.id = l.sale_id WHERE x.depot_id = ? AND x.status = 'paid' AND x.date BETWEEN ? AND ?`, dp.id, from, to)!;
    const exp = one('SELECT COALESCE(SUM(amount),0) a FROM depot_expenses WHERE depot_id = ? AND date BETWEEN ? AND ?', dp.id, from, to)!.a;
    const freight = one("SELECT COALESCE(SUM(freight),0) a FROM depot_transfers WHERE depot_id = ? AND date BETWEEN ? AND ?", dp.id, from, to)!.a;
    const variance = one('SELECT COALESCE(SUM(variance),0) v FROM depot_closings WHERE depot_id = ? AND date BETWEEN ? AND ?', dp.id, from, to)!.v;
    const stockValue = all('SELECT product_id FROM depot_ledger WHERE depot_id = ? GROUP BY product_id', dp.id).reduce((a, r) => a + depotStock(dp.id, r.product_id) * costPerKg(dp.id, r.product_id), 0);
    const days = Math.max(1, (Date.parse(to) - Date.parse(from)) / 86400_000 + 1);
    const revenue = r2(s.goods + s.cutting), gross = r2(revenue - c.cogs), net = r2(gross - exp - freight + variance);
    return { depot_id: dp.id, code: dp.code, depot: dp.name, sales_count: s.n, sold_mt: r3(c.kg / 1000), revenue, cogs: r2(c.cogs), gross_margin: gross, margin_pct: revenue ? r2((gross / revenue) * 100) : null,
      expenses: r2(exp), freight: r2(freight), cash_variance: r2(variance), net_profit: net, stock_value: r2(stockValue), stock_days: c.cogs ? r2(stockValue / (c.cogs / days)) : null,
      turnover_annual: stockValue ? r2(((c.cogs / days) * 365) / stockValue) : null };
  });
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS depot_depots (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, district TEXT, zone TEXT, address TEXT, bin TEXT, manager TEXT, phone TEXT,
  cash_float REAL DEFAULT 20000, markup_pct REAL DEFAULT 3, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS depot_ledger (id INTEGER PRIMARY KEY, ts TEXT, date TEXT, depot_id INTEGER, product_id INTEGER, in_kg REAL DEFAULT 0, out_kg REAL DEFAULT 0, rate_per_kg REAL, doc_type TEXT, doc_no TEXT);
CREATE INDEX IF NOT EXISTS ix_depot_ledger ON depot_ledger(depot_id, product_id);
CREATE TABLE IF NOT EXISTS depot_transfers (id INTEGER PRIMARY KEY, no TEXT, date TEXT, depot_id INTEGER, vehicle_no TEXT, driver TEXT, freight REAL DEFAULT 0, total_kg REAL, value REAL,
  status TEXT, dispatched_by TEXT, received_by TEXT, received_at TEXT, shortage_kg REAL, flag TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS depot_transfer_lines (id INTEGER PRIMARY KEY, transfer_id INTEGER, product_id INTEGER, bundles INTEGER, kg_sent REAL, kg_received REAL, rate_per_kg REAL);
CREATE TABLE IF NOT EXISTS depot_sales (id INTEGER PRIMARY KEY, no TEXT, depot_id INTEGER, date TEXT, ts TEXT, customer TEXT, phone TEXT, bin TEXT, mode TEXT, pay_ref TEXT, subtotal REAL,
  cutting_charge REAL DEFAULT 0, discount REAL DEFAULT 0, vat REAL, round_off REAL DEFAULT 0, total REAL, tendered REAL, change_due REAL, cashier TEXT, status TEXT, void_reason TEXT, voided_by TEXT);
CREATE INDEX IF NOT EXISTS ix_depot_sales ON depot_sales(depot_id, date);
CREATE TABLE IF NOT EXISTS depot_sale_lines (id INTEGER PRIMARY KEY, sale_id INTEGER, product_id INTEGER, unit TEXT, qty REAL, kg REAL, rate_per_kg REAL, amount REAL, cost_per_kg REAL);
CREATE TABLE IF NOT EXISTS depot_closings (id INTEGER PRIMARY KEY, depot_id INTEGER, date TEXT, opening_cash REAL, cash_sales REAL, non_cash_sales REAL, cash_expenses REAL, bank_deposit REAL,
  deposit_ref TEXT, expected_cash REAL, counted_cash REAL, variance REAL, reason TEXT, sales_count INTEGER, closed_by TEXT, closed_at TEXT, UNIQUE(depot_id, date));
CREATE TABLE IF NOT EXISTS depot_expenses (id INTEGER PRIMARY KEY, depot_id INTEGER, date TEXT, head TEXT, amount REAL, paid_from TEXT, note TEXT, created_by TEXT, created_at TEXT);
`;

export default {
  id: 'depot',
  title: 'Depot & Counter Sales',
  order: 65,
  roles: { depot: 'Depot Manager' },
  access: { depot: 'w', sales_head: 'w', dispatch: 'w', accounts: 'r', sales_admin: 'r' },
  schema: SCHEMA,
  routes(api) {
    const R = allow('depot', 'r'), W = allow('depot', 'w');
    const visible = (req: any) => {
      const u = who(req);
      return all('SELECT * FROM depot_depots WHERE active = 1 ORDER BY id').filter((d) => u.role !== 'depot' || d.manager === u.username);
    };
    api.get('/depot/depots', R, (req, res) => res.json(visible(req).map((d) => {
      const f = dayFigures(d.id, today());
      return { ...d, today_sales: r2(f.sales.cash + f.sales.non_cash), today_count: f.sales.n, closed_today: isClosed(d.id, today()),
        unclosed_days: all("SELECT DISTINCT date FROM depot_sales WHERE depot_id = ? AND date < ? AND date NOT IN (SELECT date FROM depot_closings WHERE depot_id = ?)", d.id, today(), d.id).map((x) => x.date) };
    })));
    api.get('/depot/:id/catalog', R, (req, res) => {
      const dp = depotRow(pid(req));
      guard(who(req), dp);
      res.json(all('SELECT * FROM products WHERE active = 1 ORDER BY size_mm').map((p) => ({ id: p.id, name: p.name, size_mm: p.size_mm, piece_kg: pieceKg(p), bundle_kg: bundleKg(p), pcs_per_bundle: p.pcs_per_bundle,
        rate_per_kg: retailPrice(dp, p), stock_kg: r2(depotStock(dp.id, p.id)) })));
    });
    api.get('/depot/:id/day', R, (req, res) => {
      const dp = depotRow(pid(req));
      guard(who(req), dp);
      const date = isoDate(req.query.date ?? today(), 'Date');
      res.json({ ...dayFigures(dp.id, date), date, closing: one('SELECT * FROM depot_closings WHERE depot_id = ? AND date = ?', dp.id, date),
        sales: all('SELECT * FROM depot_sales WHERE depot_id = ? AND date = ? ORDER BY id DESC', dp.id, date), expenses_list: all('SELECT * FROM depot_expenses WHERE depot_id = ? AND date = ? ORDER BY id', dp.id, date) });
    });
    api.post('/depot/sales', W, (req, res) => res.json(posSale(req.body ?? {}, who(req))));
    api.get('/depot/sales/:id', R, (req, res) => {
      const s = saleDoc(pid(req));
      guard(who(req), s.depot);
      res.json({ ...s, settings: Object.fromEntries(all('SELECT key, value FROM settings').map((x) => [x.key, x.value])) });
    });
    api.post('/depot/sales/:id/void', W, (req, res) => res.json(voidSale(pid(req), String(req.body?.reason ?? ''), who(req))));
    api.post('/depot/closings', W, (req, res) => res.json(closeDay(req.body ?? {}, who(req))));
    api.get('/depot/closings', R, (req, res) => {
      const ids = visible(req).map((d) => d.id);
      res.json(all(`SELECT c.*, d.name depot FROM depot_closings c JOIN depot_depots d ON d.id = c.depot_id WHERE c.depot_id IN (${ids.map(() => '?').join(',') || 'NULL'}) ORDER BY c.date DESC, c.id DESC LIMIT 120`, ...ids));
    });
    api.post('/depot/expenses', W, (req, res) => res.json(addExpense(req.body ?? {}, who(req))));
    api.get('/depot/transfers', R, (req, res) => {
      const ids = visible(req).map((d) => d.id);
      res.json(all(`SELECT t.*, d.name depot, d.code depot_code FROM depot_transfers t JOIN depot_depots d ON d.id = t.depot_id WHERE t.depot_id IN (${ids.map(() => '?').join(',') || 'NULL'}) ORDER BY t.id DESC LIMIT 100`, ...ids)
        .map((t) => ({ ...t, lines: all('SELECT l.*, p.name product, p.size_mm FROM depot_transfer_lines l JOIN products p ON p.id = l.product_id WHERE l.transfer_id = ?', t.id) })));
    });
    api.get('/depot/transfers/:id', R, (req, res) => {
      const t = must(one('SELECT t.*, d.name depot, d.code depot_code, d.address depot_address, d.bin depot_bin FROM depot_transfers t JOIN depot_depots d ON d.id = t.depot_id WHERE t.id = ?', pid(req)), 'Transfer');
      res.json({ ...t, lines: all('SELECT l.*, p.name product, p.size_mm FROM depot_transfer_lines l JOIN products p ON p.id = l.product_id WHERE l.transfer_id = ?', t.id),
        settings: Object.fromEntries(all('SELECT key, value FROM settings').map((x) => [x.key, x.value])) });
    });
    api.post('/depot/transfers', W, (req, res) => res.json(createTransfer(req.body ?? {}, who(req))));
    api.post('/depot/transfers/:id/receive', W, (req, res) => res.json(receiveTransfer(pid(req), req.body ?? {}, who(req))));
    api.get('/depot/replenishment', R, (req, res) => {
      const ids = new Set(visible(req).map((d) => d.id));
      res.json(replenishment().filter((r) => ids.has(r.depot_id)));
    });
    api.get('/depot/pnl', R, (req, res) => {
      const ids = new Set(visible(req).map((d) => d.id));
      res.json(depotPnl(isoDate(req.query.from ?? addDays(today(), -29), 'From'), isoDate(req.query.to ?? today(), 'To')).filter((r) => ids.has(r.depot_id)));
    });
    api.get('/depot/trend', R, (req, res) => {
      const ids = visible(req).map((d) => d.id);
      const from = addDays(today(), -13);
      res.json(all(`SELECT date, ROUND(SUM(total),0) total, ROUND(SUM(CASE WHEN mode = 'Cash' THEN total ELSE 0 END),0) cash, ROUND(SUM(CASE WHEN mode != 'Cash' THEN total ELSE 0 END),0) digital
        FROM depot_sales WHERE status = 'paid' AND date >= ? AND depot_id IN (${ids.map(() => '?').join(',') || 'NULL'}) GROUP BY date ORDER BY date`, from, ...ids));
    });
  },
  dashboard() {
    const alerts: { level: string; text: string; link: string }[] = [];
    const t = today();
    const unclosed = one("SELECT COUNT(DISTINCT depot_id || date) n FROM depot_sales WHERE date < ? AND status = 'paid' AND NOT EXISTS (SELECT 1 FROM depot_closings c WHERE c.depot_id = depot_sales.depot_id AND c.date = depot_sales.date)", t)!.n;
    if (unclosed) alerts.push({ level: 'danger', text: `${unclosed} depot day(s) with sales not cash-closed`, link: '/depot' });
    const varc = one('SELECT COUNT(*) n, COALESCE(SUM(variance),0) v FROM depot_closings WHERE date >= ? AND ABS(variance) > ?', addDays(t, -7), VARIANCE_REASON_LIMIT)!;
    if (varc.n) alerts.push({ level: 'warning', text: `${varc.n} depot cash closing(s) with variance this week (net ৳${Math.round(varc.v).toLocaleString('en-IN')})`, link: '/depot' });
    const low = replenishment().filter((r) => r.suggest_bundles > 0);
    if (low.length) alerts.push({ level: 'info', text: `${low.length} depot stock line(s) below reorder cover — transfers suggested`, link: '/depot' });
    const transit = one("SELECT COUNT(*) n FROM depot_transfers WHERE status = 'in_transit' AND date < ?", addDays(t, -2))!.n;
    if (transit) alerts.push({ level: 'warning', text: `${transit} depot transfer challan(s) in transit for over 2 days`, link: '/depot' });
    return { alerts };
  },
  seed() {
    addDemoUser('depot', 'Depot Manager — Tejgaon', 'depot');
    addDemoUser('depot2', 'Depot Manager — Bogura', 'depot');
    const dispatch = { username: 'dispatch', role: 'dispatch' };
    const settings = one("SELECT value FROM settings WHERE key = 'company_bin'")?.value ?? '000123456-0101';
    insert('depot_depots', { code: 'DHK1', name: 'Tejgaon Depot, Dhaka', district: 'Dhaka', zone: 'DHK', address: '214 Tejgaon I/A, Dhaka-1208', bin: settings.replace(/-0101$/, '-0301'), manager: 'depot', phone: '01730000111', cash_float: 25000, markup_pct: 6 });
    insert('depot_depots', { code: 'BOG1', name: 'Bogura Sales Centre', district: 'Bogura', zone: 'RAJ', address: 'Banani Mor, Sherpur Road, Bogura', bin: settings.replace(/-0101$/, '-0302'), manager: 'depot2', phone: '01730000222', cash_float: 15000, markup_pct: 5 });
    const depots = all('SELECT * FROM depot_depots ORDER BY id');
    const prods = all('SELECT * FROM products WHERE size_mm IN (8,10,12,16,20,25) ORDER BY size_mm');
    const T = today();
    const clock = (ago: number, hh: number, mm = 0) => new Date(`${addDays(T, -ago)}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+06:00`);
    const at = (ago: number, fn: () => void, hh = 19) => { setClock(clock(ago, hh)); try { fn(); } finally { setClock(null); } };
    const mgr = (dp: Row) => ({ username: dp.manager, role: 'depot' });
    const cap = (p: Row, n: number) => { const a = atp(p.size_mm) * 1000; return a ? Math.min(n, Math.floor(a / bundleKg(p))) : n; };
    const mix: Record<number, number> = { 8: 1, 10: 2, 12: 9, 16: 2, 20: 2, 25: 2 };
    for (const dp of depots) {
      at(20, () => { const t = createTransfer({ depot_id: dp.id, vehicle_no: 'CHATTA METRO-TA 11-4021', driver: 'Md. Abul Kalam', freight: dp.code === 'DHK1' ? 26000 : 38000, lines: prods.map((p) => ({ product_id: p.id, bundles: cap(p, mix[p.size_mm]) })) }, dispatch);
        receiveTransfer(t.id, {}, mgr(dp)); });
      at(9, () => { const t = createTransfer({ depot_id: dp.id, vehicle_no: 'CHATTA METRO-TA 14-7730', driver: 'Nurul Islam', freight: dp.code === 'DHK1' ? 22000 : 34000, lines: prods.filter((p) => p.size_mm <= 16).map((p) => ({ product_id: p.id, bundles: cap(p, Math.ceil(mix[p.size_mm] / 2)) })).filter((l) => l.bundles > 0) }, dispatch);
        const lines = all('SELECT * FROM depot_transfer_lines WHERE transfer_id = ?', t.id);
        receiveTransfer(t.id, { received: dp.code === 'BOG1' && lines[1] ? { [lines[1].id]: r3(lines[1].kg_sent - 160) } : {} }, mgr(dp)); });
    }
    // 14 days of counter sales; the last day stays open (not cash-closed).
    const buyers = ['Walk-in customer', 'Md. Rafiq (house builder)', 'Saiful Contractor', 'Nur Hardware', 'Walk-in customer', 'Mizan Builders', 'Walk-in customer', 'Kamal (2nd floor extension)'];
    const modes: (typeof MODES[number])[] = ['Cash', 'Cash', 'Cash', 'bKash', 'Cash', 'Nagad', 'Card', 'Cash', 'Bank transfer', 'Cash'];
    let ref = 7_310_000;
    for (let ago = 14; ago >= 0; ago--) depots.forEach((dp, di) => {
      const n = 5 + ((ago * 3 + di * 5) % 6) - (di ? 1 : 0);
      for (let k = 0; k < n; k++) {
        setClock(clock(ago, 10 + Math.floor(k / 2), (k % 2) * 30));
        try {
          const p12 = prods.find((x) => x.size_mm === 12)!;
          const p = k % 3 !== 2 ? p12 : prods[(ago + k + di) % prods.length];
          const unit = (ago + k) % 9 === 0 ? 'bundle' : (['piece', 'piece', 'kg'] as const)[(ago + k) % 3];
          const qty = unit === 'bundle' ? 1 : unit === 'piece' ? 5 + ((ago * k) % 20) : 50 + ((ago + k) % 5) * 50;
          const mode = modes[(ago + k + di) % modes.length];
          const sale = (prod: Row, un: string, q: number) => posSale({ depot_id: dp.id, mode, pay_ref: mode === 'Cash' ? null : `${mode.slice(0, 2).toUpperCase()}${ref++}`, customer: buyers[(k + ago) % buyers.length],
            phone: k % 3 ? `017${String(10000000 + ago * 977 + k * 131).slice(0, 8)}` : null, cuts: un === 'piece' && k % 3 === 0 ? 6 : 0, lines: [{ product_id: prod.id, unit: un, qty: q }] }, mgr(dp));
          try { sale(p, unit, qty); } catch {
            try { sale(p12, 'piece', 8); } catch { /* stock-out: the counter would offer another size */ }
          }
        } finally { setClock(null); }
      }
      if (ago > 0) at(ago, () => {
        addExpense({ depot_id: dp.id, head: 'Loading / unloading', amount: 600 + ((ago * 37) % 5) * 100, paid_from: 'Cash', note: 'Labour' }, mgr(dp));
        if (ago === 14 || ago === 7) addExpense({ depot_id: dp.id, head: ago === 14 ? 'Rent' : 'Salaries', amount: dp.code === 'DHK1' ? (ago === 14 ? 85000 : 62000) : (ago === 14 ? 35000 : 41000), paid_from: 'Bank', note: 'Monthly' }, mgr(dp));
        const f = dayFigures(dp.id, today());
        const expectedTill = f.opening + f.sales.cash - f.cash_expenses;
        const varianceToday = dp.code === 'DHK1' && ago === 3 ? -1250 : dp.code === 'BOG1' && ago === 6 ? 200 : 0;
        const counted = Math.round(expectedTill + varianceToday);
        const deposit = Math.max(0, Math.floor((counted - dp.cash_float) / 1000) * 1000);
        closeDay({ depot_id: dp.id, counted_cash: counted, bank_deposit: deposit, deposit_ref: deposit ? `DS-${dp.code}-${today().replace(/-/g, '')}` : null, reason: varianceToday < -500 ? 'Counterfeit ৳1,000 note found and one change error; cashier warned' : null }, mgr(dp));
      });
    });
    at(1, () => createTransfer({ depot_id: depots[0].id, vehicle_no: 'CHATTA METRO-TA 11-4021', driver: 'Jamal Uddin', freight: 24000, lines: prods.filter((p) => p.size_mm === 12 || p.size_mm === 10).map((p) => ({ product_id: p.id, bundles: cap(p, 4) })) }, dispatch));
  },
} satisfies ModuleDef;
