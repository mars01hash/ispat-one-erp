// Module 29 — Ship-breaking yard: vessel acquisition (LDT, price/LDT, LC), permissions & NOC checklist,
// IHM / hazmat removal log, cutting progress by block, recovery by category with recovery % vs LDT,
// transfer of recovered melting scrap / plate into the core scrap yard (stock ledger, doc type SBY) and vessel P&L.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { stockMove } from '../services.ts';
import { U, r2, r1, num, str, isDate, daysAgo, seedDay } from './customer-lib.ts';

export const RECOVERY_CATEGORIES = ['Re-rollable plate', 'Melting scrap', 'Machinery & generators', 'Non-ferrous', 'Oil & lubricants', 'Furniture & misc'];
/** Categories that can be moved into the mill's scrap yard. */
const TRANSFERABLE = ['Re-rollable plate', 'Melting scrap'];
export const PERMITS = [
  'Ministry of Industries — import permission', 'DoE environmental clearance (NOC)', 'Explosives Dept. gas-free certificate', 'Port / Customs clearance (Bill of Entry)',
  'Inventory of Hazardous Materials (IHM) verified', 'Ship Recycling Plan approved (HKC-aligned)', 'Yard beaching permission',
];
export const BLOCKS = ['Bow & forepeak', 'Cargo hold 1–2', 'Cargo hold 3–4', 'Cargo hold 5–6', 'Engine room', 'Accommodation / superstructure', 'Stern & rudder', 'Double bottom & tanks'];
export const COST_HEADS = ['Customs duty & VAT', 'Beaching & towing', 'Labour', 'Gas & oxygen', 'Hazmat disposal', 'Permits & fees', 'Finance cost (LC)', 'Other'];

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS sb_vessels (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, name TEXT NOT NULL, imo TEXT, type TEXT, flag TEXT, built INTEGER, ldt REAL NOT NULL,
  price_per_ldt_usd REAL, fx_rate REAL, lc_ref TEXT, cash_buyer TEXT, beached_on TEXT, status TEXT DEFAULT 'acquired',
  created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS sb_permits (id INTEGER PRIMARY KEY, vessel_id INTEGER REFERENCES sb_vessels(id), item TEXT, status TEXT DEFAULT 'pending', ref_no TEXT, date TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS sb_hazmat (
  id INTEGER PRIMARY KEY, vessel_id INTEGER REFERENCES sb_vessels(id), date TEXT, material TEXT, qty REAL, unit TEXT, location TEXT,
  disposed_to TEXT, manifest_no TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS sb_blocks (
  id INTEGER PRIMARY KEY, vessel_id INTEGER REFERENCES sb_vessels(id), block TEXT, est_ldt REAL, cut_pct REAL DEFAULT 0, updated_at TEXT);
CREATE TABLE IF NOT EXISTS sb_cutting_log (
  id INTEGER PRIMARY KEY, block_id INTEGER REFERENCES sb_blocks(id), date TEXT, pct_done REAL, workers INTEGER, lpg_kg REAL, oxygen_m3 REAL, permit_no TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS sb_recovery (
  id INTEGER PRIMARY KEY, vessel_id INTEGER REFERENCES sb_vessels(id), date TEXT, category TEXT, grade_code TEXT, description TEXT,
  qty_kg REAL, rate_per_mt REAL, transferred_kg REAL DEFAULT 0, sold_kg REAL DEFAULT 0, sale_amount REAL DEFAULT 0, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS sb_transfers (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, recovery_id INTEGER REFERENCES sb_recovery(id), vessel_id INTEGER, date TEXT, grade_code TEXT, qty_kg REAL,
  rate_per_mt REAL, mushak65_no TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS sb_costs (id INTEGER PRIMARY KEY, vessel_id INTEGER REFERENCES sb_vessels(id), date TEXT, head TEXT, amount REAL, remarks TEXT, created_by TEXT);
`;

type User = { username: string; role: string };
const vessel = (id: number) => {
  const v = one('SELECT * FROM sb_vessels WHERE id = ?', id);
  if (!v) throw new AppError('Vessel not found', 404);
  return v;
};

export function createVessel(d: Row, user: User) {
  const name = str(d.name, 'Vessel name');
  const ldt = num(d.ldt, 'LDT', { min: 500, max: 80000 });
  const price = num(d.price_per_ldt_usd, 'Price / LDT (USD)', { min: 100, max: 1500 });
  const fx = num(d.fx_rate || 120, 'Exchange rate', { min: 50, max: 300 });
  if (d.imo && !/^\d{7}$/.test(String(d.imo))) throw new AppError('IMO number has 7 digits');
  if (d.imo && one('SELECT id FROM sb_vessels WHERE imo = ?', String(d.imo))) throw new AppError('A vessel with this IMO number already exists');
  return tx(() => {
    const id = insert('sb_vessels', { no: nextNo('SBV'), name, imo: d.imo || null, type: d.type || 'Bulk carrier', flag: d.flag || null, built: d.built || null, ldt, price_per_ldt_usd: price, fx_rate: fx, lc_ref: d.lc_ref || null, cash_buyer: d.cash_buyer || null, status: 'acquired', created_by: user.username, created_at: nowIso() });
    for (const item of PERMITS) insert('sb_permits', { vessel_id: id, item, status: 'pending' });
    // Split LDT across standard blocks (engine room and double bottom are heavier).
    const w = [0.1, 0.15, 0.15, 0.15, 0.14, 0.08, 0.08, 0.15];
    BLOCKS.forEach((b, i) => insert('sb_blocks', { vessel_id: id, block: b, est_ldt: r1(ldt * w[i]), cut_pct: 0, updated_at: nowIso() }));
    audit(user.username, 'sb_vessels', id, 'created', undefined, { name, ldt, price, fx });
    return one('SELECT * FROM sb_vessels WHERE id = ?', id)!;
  });
}

export function setPermit(permitId: number, d: Row, user: User) {
  const p = one('SELECT * FROM sb_permits WHERE id = ?', permitId);
  if (!p) throw new AppError('Checklist item not found', 404);
  const status = ['pending', 'obtained', 'not_applicable'].includes(d.status) ? d.status : null;
  if (!status) throw new AppError('Invalid status');
  if (status === 'obtained' && !String(d.ref_no ?? '').trim()) throw new AppError('Enter the reference / certificate number');
  update('sb_permits', p.id, { status, ref_no: d.ref_no || null, date: d.date && isDate(d.date) ? d.date : today(), updated_by: user.username });
  audit(user.username, 'sb_permits', p.id, 'updated', { status: p.status }, { status, ref_no: d.ref_no });
  return one('SELECT * FROM sb_permits WHERE id = ?', p.id);
}

/** Beaching is allowed only when the permission, DoE NOC, gas-free certificate and IHM are in place. */
export function beachVessel(id: number, date: string, user: User) {
  const v = vessel(id);
  if (v.status !== 'acquired') throw new AppError('Vessel is already beached');
  const missing = all("SELECT item FROM sb_permits WHERE vessel_id = ? AND status = 'pending'", id).map((p) => p.item)
    .filter((i) => /permission|NOC|gas-free|IHM/i.test(i));
  if (missing.length) throw new AppError(`Cannot beach: pending ${missing.join(', ')}`);
  update('sb_vessels', id, { status: 'beached', beached_on: date && isDate(date) ? date : today() });
  audit(user.username, 'sb_vessels', id, 'beached', { status: v.status }, { status: 'beached' });
  return vessel(id);
}

export function logCutting(d: Row, user: User) {
  const b = one('SELECT b.*, v.status vstatus FROM sb_blocks b JOIN sb_vessels v ON v.id = b.vessel_id WHERE b.id = ?', Number(d.block_id));
  if (!b) throw new AppError('Block not found');
  if (!['beached', 'cutting'].includes(b.vstatus)) throw new AppError('Cutting starts after the vessel is beached');
  const pct = num(d.cut_pct, 'Cumulative % cut', { min: 0, max: 100 });
  if (pct < b.cut_pct) throw new AppError(`Progress cannot go back (currently ${b.cut_pct}%)`);
  const workers = num(d.workers || 0, 'Workers', { min: 0, max: 500, int: true });
  if (workers > 0 && !d.permit_no) throw new AppError('Hot-work permit number is required when workers are deployed');
  return tx(() => {
    insert('sb_cutting_log', { block_id: b.id, date: d.date && isDate(d.date) ? d.date : today(), pct_done: pct, workers, lpg_kg: num(d.lpg_kg || 0, 'LPG (kg)', { min: 0 }), oxygen_m3: num(d.oxygen_m3 || 0, 'Oxygen (m³)', { min: 0 }), permit_no: d.permit_no || null, created_by: user.username });
    update('sb_blocks', b.id, { cut_pct: pct, updated_at: nowIso() });
    if (b.vstatus === 'beached') update('sb_vessels', b.vessel_id, { status: 'cutting' });
    const left = one('SELECT COUNT(*) n FROM sb_blocks WHERE vessel_id = ? AND cut_pct < 100', b.vessel_id)!.n;
    if (!left) update('sb_vessels', b.vessel_id, { status: 'completed' });
    audit(user.username, 'sb_blocks', b.id, 'cutting', { cut_pct: b.cut_pct }, { cut_pct: pct, workers });
    return one('SELECT * FROM sb_blocks WHERE id = ?', b.id);
  });
}

export function recordRecovery(d: Row, user: User) {
  const v = vessel(Number(d.vessel_id));
  if (v.status === 'acquired') throw new AppError('Recovery starts after beaching');
  const category = String(d.category ?? '');
  if (!RECOVERY_CATEGORIES.includes(category)) throw new AppError('Choose a recovery category');
  const qty = num(d.qty_kg, 'Quantity (kg)', { min: 1 });
  let grade: string | null = null;
  if (TRANSFERABLE.includes(category)) {
    grade = String(d.grade_code || (category === 'Re-rollable plate' ? 'PNS' : 'SHIP'));
    if (!one('SELECT id FROM scrap_grades WHERE code = ?', grade)) throw new AppError(`Unknown scrap grade ${grade}`);
  }
  const total = one('SELECT COALESCE(SUM(qty_kg),0) k FROM sb_recovery WHERE vessel_id = ?', v.id)!.k;
  if ((total + qty) / 1000 > v.ldt * 1.02) throw new AppError(`Recovered weight would exceed the vessel's LDT (${v.ldt} t)`);
  const rate = num(d.rate_per_mt || (grade ? one('SELECT rate_per_mt FROM scrap_grades WHERE code = ?', grade)!.rate_per_mt : 0), 'Value / MT', { min: 0 });
  return tx(() => {
    const id = insert('sb_recovery', { vessel_id: v.id, date: d.date && isDate(d.date) ? d.date : today(), category, grade_code: grade, description: d.description || null, qty_kg: qty, rate_per_mt: rate, created_by: user.username, created_at: nowIso() });
    audit(user.username, 'sb_recovery', id, 'created', undefined, { vessel: v.no, category, grade, qty });
    return one('SELECT * FROM sb_recovery WHERE id = ?', id);
  });
}

/** Moves recovered scrap/plate into the mill's scrap yard: core stock ledger receipt (kind scrap, doc SBY) + Mushak 6.5 ref. */
export function transferToYard(recoveryId: number, qtyKg: number, user: User) {
  return tx(() => {
    const r = one('SELECT * FROM sb_recovery WHERE id = ?', recoveryId);
    if (!r) throw new AppError('Recovery lot not found', 404);
    if (!TRANSFERABLE.includes(r.category) || !r.grade_code) throw new AppError(`${r.category} cannot be transferred to the scrap yard`);
    const qty = num(qtyKg, 'Quantity (kg)', { min: 1 });
    const left = r.qty_kg - r.transferred_kg - r.sold_kg;
    if (qty > left + 0.01) throw new AppError(`Only ${r2(left)} kg left in this lot`);
    const v = vessel(r.vessel_id);
    const no = nextNo('SBY');
    const m65 = nextNo('M65');
    stockMove({ kind: 'scrap', ref_key: r.grade_code, location: 'Scrap yard · ship-breaking', in_kg: qty, rate: r.rate_per_mt, doc_type: 'SBY', doc_no: no });
    insert('sb_transfers', { no, recovery_id: r.id, vessel_id: v.id, date: today(), grade_code: r.grade_code, qty_kg: qty, rate_per_mt: r.rate_per_mt, mushak65_no: m65, created_by: user.username, created_at: nowIso() });
    update('sb_recovery', r.id, { transferred_kg: r2(r.transferred_kg + qty) });
    audit(user.username, 'sb_transfers', no, 'transferred', undefined, { vessel: v.no, grade: r.grade_code, qty, mushak65: m65 });
    return { no, mushak65_no: m65, qty_kg: qty, grade: r.grade_code };
  });
}

export function sellRecovery(recoveryId: number, qtyKg: number, amount: number, user: User) {
  return tx(() => {
    const r = one('SELECT * FROM sb_recovery WHERE id = ?', recoveryId);
    if (!r) throw new AppError('Recovery lot not found', 404);
    const qty = num(qtyKg, 'Quantity (kg)', { min: 1 });
    const amt = num(amount, 'Sale amount', { min: 0 });
    const left = r.qty_kg - r.transferred_kg - r.sold_kg;
    if (qty > left + 0.01) throw new AppError(`Only ${r2(left)} kg left in this lot`);
    update('sb_recovery', r.id, { sold_kg: r2(r.sold_kg + qty), sale_amount: r2(r.sale_amount + amt) });
    audit(user.username, 'sb_recovery', r.id, 'sold', undefined, { qty, amount: amt });
    return one('SELECT * FROM sb_recovery WHERE id = ?', r.id);
  });
}

export function addCost(d: Row, user: User) {
  const v = vessel(Number(d.vessel_id));
  if (!COST_HEADS.includes(d.head)) throw new AppError('Choose a cost head');
  const amount = num(d.amount, 'Amount', { min: 1 });
  const id = insert('sb_costs', { vessel_id: v.id, date: d.date && isDate(d.date) ? d.date : today(), head: d.head, amount, remarks: d.remarks || null, created_by: user.username });
  audit(user.username, 'sb_costs', id, 'created', undefined, { vessel: v.no, head: d.head, amount });
  return { id };
}

export function addHazmat(d: Row, user: User) {
  const v = vessel(Number(d.vessel_id));
  const material = str(d.material, 'Material');
  const qty = num(d.qty, 'Quantity', { min: 0.001 });
  const id = insert('sb_hazmat', { vessel_id: v.id, date: d.date && isDate(d.date) ? d.date : today(), material, qty, unit: d.unit || 'kg', location: d.location || null, disposed_to: str(d.disposed_to, 'Disposed to / TSDF'), manifest_no: d.manifest_no || null, created_by: user.username });
  audit(user.username, 'sb_hazmat', id, 'created', undefined, { vessel: v.no, material, qty });
  return { id };
}

/** Vessel P&L: acquisition (LDT × USD/LDT × FX) + duties + yard costs vs. value of everything recovered. */
export function vesselSummary(id: number) {
  const v = vessel(id);
  const acquisition = v.ldt * v.price_per_ldt_usd * v.fx_rate;
  const costs = all('SELECT head, SUM(amount) amount FROM sb_costs WHERE vessel_id = ? GROUP BY head ORDER BY amount DESC', id);
  const yardCost = costs.reduce((s, c) => s + c.amount, 0);
  const recovery = all(`SELECT category, SUM(qty_kg) kg, SUM(transferred_kg) transferred_kg, SUM(sold_kg) sold_kg, SUM(sale_amount) sale_amount,
      SUM(qty_kg / 1000.0 * rate_per_mt) book_value FROM sb_recovery WHERE vessel_id = ? GROUP BY category ORDER BY kg DESC`, id).map((r) => ({ ...r, kg: r2(r.kg), pct_of_ldt: r2((r.kg / 1000 / v.ldt) * 100) }));
  const recoveredKg = recovery.reduce((s, r) => s + r.kg, 0);
  // Value: sold portion at sale price, the rest at book rate.
  const lots = all('SELECT * FROM sb_recovery WHERE vessel_id = ?', id);
  const value = lots.reduce((s, l) => s + l.sale_amount + ((l.qty_kg - l.sold_kg) / 1000) * l.rate_per_mt, 0);
  const blocks = all('SELECT * FROM sb_blocks WHERE vessel_id = ? ORDER BY id', id);
  const progress = blocks.reduce((s, b) => s + b.est_ldt * b.cut_pct, 0) / Math.max(1, blocks.reduce((s, b) => s + b.est_ldt, 0));
  const totalCost = acquisition + yardCost;
  const expectedValue = recoveredKg ? value / (recoveredKg / 1000) * v.ldt * 0.92 : null;
  return {
    vessel: v, acquisition_bdt: Math.round(acquisition), costs, yard_cost: Math.round(yardCost), total_cost: Math.round(totalCost), cost_per_ldt: Math.round(totalCost / v.ldt),
    recovery, recovered_mt: r2(recoveredKg / 1000), recovery_pct: r2((recoveredKg / 1000 / v.ldt) * 100), recovery_value: Math.round(value),
    profit_to_date: Math.round(value - totalCost), projected_profit: expectedValue != null ? Math.round(expectedValue - totalCost) : null,
    cutting_pct: r1(progress), blocks,
    permits: all('SELECT * FROM sb_permits WHERE vessel_id = ? ORDER BY id', id),
    hazmat: all('SELECT * FROM sb_hazmat WHERE vessel_id = ? ORDER BY date DESC, id DESC', id),
    lots: lots.map((l) => ({ ...l, balance_kg: r2(l.qty_kg - l.transferred_kg - l.sold_kg) })).reverse(),
    transfers: all('SELECT * FROM sb_transfers WHERE vessel_id = ? ORDER BY id DESC', id),
    cutting_log: all('SELECT l.*, b.block FROM sb_cutting_log l JOIN sb_blocks b ON b.id = l.block_id WHERE b.vessel_id = ? ORDER BY l.id DESC LIMIT 60', id),
  };
}

export default {
  id: 'shipbreak',
  title: 'Ship-breaking yard',
  roles: { shipbreak: 'Ship-breaking Yard Manager' },
  access: { shipbreak: 'w', grader: 'r', procurement: 'r', accounts: 'r' },
  schema: SCHEMA,
  routes(api) {
    api.get('/shipbreak/meta', allow('shipbreak'), (_req, res) => res.json({ categories: RECOVERY_CATEGORIES, transferable: TRANSFERABLE, cost_heads: COST_HEADS, grades: all("SELECT code, name, rate_per_mt FROM scrap_grades WHERE active = 1 AND code IN ('SHIP','PNS','HMS1','HMS2','HMS8020')") }));
    api.get('/shipbreak/vessels', allow('shipbreak'), (_req, res) =>
      res.json(all('SELECT * FROM sb_vessels ORDER BY id DESC').map((v) => {
        const s = vesselSummary(v.id);
        return { ...v, recovery_pct: s.recovery_pct, cutting_pct: s.cutting_pct, total_cost: s.total_cost, recovery_value: s.recovery_value, profit_to_date: s.profit_to_date, pending_permits: s.permits.filter((p: Row) => p.status === 'pending').length };
      })));
    api.get('/shipbreak/vessels/:id', allow('shipbreak'), (req, res) => res.json(vesselSummary(Number(req.params.id))));
    api.post('/shipbreak/vessels', allow('shipbreak', 'w'), (req, res) => res.json(createVessel(req.body ?? {}, U(req))));
    api.post('/shipbreak/vessels/:id/beach', allow('shipbreak', 'w'), (req, res) => res.json(beachVessel(Number(req.params.id), req.body?.date, U(req))));
    api.put('/shipbreak/permits/:id', allow('shipbreak', 'w'), (req, res) => res.json(setPermit(Number(req.params.id), req.body ?? {}, U(req))));
    api.post('/shipbreak/cutting', allow('shipbreak', 'w'), (req, res) => res.json(logCutting(req.body ?? {}, U(req))));
    api.post('/shipbreak/recovery', allow('shipbreak', 'w'), (req, res) => res.json(recordRecovery(req.body ?? {}, U(req))));
    api.post('/shipbreak/recovery/:id/transfer', allow('shipbreak', 'w'), (req, res) => res.json(transferToYard(Number(req.params.id), req.body?.qty_kg, U(req))));
    api.post('/shipbreak/recovery/:id/sell', allow('shipbreak', 'w'), (req, res) => res.json(sellRecovery(Number(req.params.id), req.body?.qty_kg, req.body?.amount, U(req))));
    api.post('/shipbreak/costs', allow('shipbreak', 'w'), (req, res) => res.json(addCost(req.body ?? {}, U(req))));
    api.post('/shipbreak/hazmat', allow('shipbreak', 'w'), (req, res) => res.json(addHazmat(req.body ?? {}, U(req))));
  },
  dashboard() {
    const p = one("SELECT COUNT(DISTINCT v.id) n FROM sb_vessels v JOIN sb_permits p ON p.vessel_id = v.id WHERE v.status = 'acquired' AND p.status = 'pending'")!.n;
    return { alerts: p ? [{ level: 'info', text: `${p} vessel(s) waiting for permits before beaching`, link: '/shipbreak' }] : [] };
  },
  seed() {
    addDemoUser('shipyard', 'Ship-breaking Yard Manager', 'shipbreak');
    const u = { username: 'shipyard', role: 'shipbreak' };
    const at = (ago: number) => setClock(new Date(Date.now() - ago * 86400_000));
    // Vessel 1: beached 40 days ago, well into cutting with transfers to the mill
    at(70);
    const v1 = createVessel({ name: 'MV Ocean Pride', imo: '9165431', type: 'Bulk carrier', flag: 'Palau', built: 1998, ldt: 9850, price_per_ldt_usd: 470, fx_rate: 121.5, lc_ref: 'LC/IBBL/SB/2026/0142', cash_buyer: 'GMS Inc.' }, u);
    for (const p of all('SELECT id, item FROM sb_permits WHERE vessel_id = ?', v1.id)) setPermit(p.id, { status: 'obtained', ref_no: 'REF-' + (1000 + p.id) }, u);
    addCost({ vessel_id: v1.id, head: 'Customs duty & VAT', amount: 55_000_000 }, u);
    addCost({ vessel_id: v1.id, head: 'Beaching & towing', amount: 3_200_000 }, u);
    addCost({ vessel_id: v1.id, head: 'Finance cost (LC)', amount: 9_800_000 }, u);
    at(40); beachVessel(v1.id, seedDay(40), u);
    addHazmat({ vessel_id: v1.id, material: 'Asbestos insulation (pipe lagging)', qty: 3.2, unit: 't', location: 'Engine room', disposed_to: 'DoE-approved TSDF, Sitakunda', manifest_no: 'HZ-0451' }, u);
    addHazmat({ vessel_id: v1.id, material: 'Oil sludge & bilge water', qty: 46, unit: 'm³', location: 'Double bottom tanks', disposed_to: 'Licensed waste-oil recycler', manifest_no: 'HZ-0452' }, u);
    const blocks = all('SELECT * FROM sb_blocks WHERE vessel_id = ? ORDER BY id', v1.id);
    const progress = [100, 100, 85, 60, 45, 100, 30, 20];
    blocks.forEach((b, i) => {
      for (const step of [0.4, 0.75, 1]) { at(Math.round(38 - step * 30)); logCutting({ block_id: b.id, cut_pct: Math.round(progress[i] * step), workers: 18 + i, lpg_kg: 160, oxygen_m3: 420, permit_no: `HW-${2600 + b.id}` }, u); }
    });
    const lots: [number, string, string | null, number, number][] = [
      [35, 'Re-rollable plate', 'PNS', 1_250_000, 80000], [30, 'Melting scrap', 'SHIP', 1_640_000, 64000], [24, 'Melting scrap', 'HMS1', 520_000, 61500],
      [20, 'Re-rollable plate', 'PNS', 980_000, 80000], [16, 'Machinery & generators', null, 145_000, 210000], [12, 'Non-ferrous', null, 38_000, 520000],
      [10, 'Melting scrap', 'SHIP', 1_380_000, 64000], [6, 'Oil & lubricants', null, 22_000, 65000], [4, 'Furniture & misc', null, 31_000, 15000], [2, 'Melting scrap', 'SHIP', 760_000, 64000],
    ];
    for (const [ago, category, grade, kg, rate] of lots) {
      at(ago);
      const r = recordRecovery({ vessel_id: v1.id, category, grade_code: grade, qty_kg: kg, rate_per_mt: rate, description: category }, u)!;
      if (grade && ago > 3) transferToYard(r.id, Math.round(kg * (ago > 15 ? 1 : 0.6)), u);
      if (!grade && ago > 5) sellRecovery(r.id, kg, Math.round((kg / 1000) * rate * 1.04), u);
    }
    for (const [ago, head, amt] of [[30, 'Labour', 6_400_000], [30, 'Gas & oxygen', 2_900_000], [15, 'Labour', 5_900_000], [15, 'Gas & oxygen', 2_600_000], [12, 'Hazmat disposal', 1_150_000]] as const) { at(ago); addCost({ vessel_id: v1.id, head, amount: amt }, u); }
    // Vessel 2: acquired, still waiting for the gas-free certificate and IHM verification
    at(12);
    const v2 = createVessel({ name: 'MT Gulf Venture', imo: '9204557', type: 'Oil tanker', flag: 'Comoros', built: 2000, ldt: 14200, price_per_ldt_usd: 480, fx_rate: 122, lc_ref: 'LC/SBL/SB/2026/0177', cash_buyer: 'Best Oasis Ltd.' }, u);
    for (const p of all('SELECT id, item FROM sb_permits WHERE vessel_id = ?', v2.id)) if (!/gas-free|IHM|beaching|Recycling Plan/i.test(p.item)) setPermit(p.id, { status: 'obtained', ref_no: 'REF-' + (2000 + p.id) }, u);
    addCost({ vessel_id: v2.id, head: 'Customs duty & VAT', amount: 79_000_000 }, u);
    setClock(null);
  },
} satisfies ModuleDef;
