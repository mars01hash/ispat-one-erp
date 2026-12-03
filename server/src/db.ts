// Database access, schema, numbering and the hash-chained audit log.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// On Vercel only /tmp is writable (per instance, not shared, not persistent).
const DB_PATH = process.env.ISPAT_DB ?? (process.env.VERCEL ? '/tmp/ispatone.db' : resolve(import.meta.dirname, '../data/ispatone.db'));
if (DB_PATH !== ':memory:') mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

export type Row = Record<string, any>;

export const all = (sql: string, ...p: any[]): Row[] => db.prepare(sql).all(...p) as Row[];
export const one = (sql: string, ...p: any[]): Row | undefined => db.prepare(sql).get(...p) as Row | undefined;
export const run = (sql: string, ...p: any[]) => db.prepare(sql).run(...p);
export const insert = (table: string, data: Row): number => {
  const keys = Object.keys(data);
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  return Number(run(sql, ...keys.map((k) => toDb(data[k]))).lastInsertRowid);
};
export const update = (table: string, id: number, data: Row) => {
  const keys = Object.keys(data);
  run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(',')} WHERE id = ?`, ...keys.map((k) => toDb(data[k])), id);
};
const toDb = (v: any) => (v === undefined ? null : typeof v === 'object' && v !== null ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 1 : 0) : v);

let txDepth = 0;
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

export class AppError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Clock that seed scripts can move into the past. */
let clockOverride: Date | null = null;
export const setClock = (d: Date | null) => (clockOverride = d);
export const now = () => (clockOverride ?? new Date());
export const nowIso = () => now().toISOString();
export const today = () => localDate(now());
export const localDate = (d: Date) => {
  const z = new Date(d.getTime() + 6 * 3600_000); // Asia/Dhaka (UTC+6)
  return z.toISOString().slice(0, 10);
};

/** Bangladesh fiscal year runs July–June, e.g. 2026-27. */
export function fiscalYear(d = now()) {
  const dt = new Date(d.getTime() + 6 * 3600_000);
  const y = dt.getUTCFullYear();
  const start = dt.getUTCMonth() >= 6 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Configurable document numbering: PO/CTG/2026-27/000123 etc. */
export function nextNo(series: string, parts: { plant?: string; zone?: string; furnace?: string; mill?: string; shift?: string } = {}) {
  const fy = fiscalYear();
  const d = new Date(now().getTime() + 6 * 3600_000);
  const yy = String(d.getUTCFullYear()).slice(2);
  const ymd = yy + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
  const plant = parts.plant ?? 'CTG';
  const fmt: Record<string, [string, number, string]> = {
    PO: [`PO/${plant}/${fy}/`, 5, `PO|${plant}|${fy}`],
    MRR: [`MRR/${plant}/${fy}/`, 5, `MRR|${plant}|${fy}`],
    GE: [`GE/${plant}/${ymd}/`, 4, `GE|${plant}|${ymd}`],
    WB: [`WB/${plant}/${ymd}/`, 4, `WB|${plant}|${ymd}`],
    HEAT: [`${parts.furnace ?? 'E1'}-${yy}-`, 5, `HEAT|${parts.furnace}|${yy}`],
    RS: [`RS/${parts.mill ?? 'M1'}/${ymd}/`, 3, `RS|${parts.mill}|${ymd}`],
    BDL: [`${parts.mill ?? 'M1'}${ymd}${parts.shift ?? 'A'}`, 4, `BDL|${parts.mill}|${ymd}|${parts.shift}`],
    DO: [`DO/${parts.zone ?? 'GEN'}/${fy}/`, 6, `DO|${parts.zone}|${fy}`],
    RCPT: [`RV/${fy}/`, 6, `RCPT|${fy}`],
    DSP: [`DSP/${plant}/${fy}/`, 6, `DSP|${plant}|${fy}`],
    M63: [`M63/${plant}/${fy}/`, 6, `M63|${plant}|${fy}`],
    CH: [`CH/${plant}/${fy}/`, 6, `CH|${plant}|${fy}`],
    GP: [`GP/${plant}/${ymd}/`, 4, `GP|${plant}|${ymd}`],
    QC: [`QC/${fy}/`, 6, `QC|${fy}`],
    MTC: [`MTC/${fy}/`, 6, `MTC|${fy}`],
    APR: [`APR/${fy}/`, 5, `APR|${fy}`],
    JV: [`JV/${fy}/`, 6, `JV|${fy}`],
  };
  // Any other series (used by add-on modules): PREFIX/2026-27/000001
  const [prefix, width, key] = fmt[series] ?? [`${series}/${fy}/`, 6, `${series}|${fy}`];
  run('INSERT INTO number_series (key, last) VALUES (?, 0) ON CONFLICT(key) DO NOTHING', key);
  run('UPDATE number_series SET last = last + 1 WHERE key = ?', key);
  const n = one('SELECT last FROM number_series WHERE key = ?', key)!.last;
  return prefix + String(n).padStart(width, '0');
}

/** Immutable, hash-chained audit log: each row's hash covers the previous row's hash. */
export function audit(user: string, entity: string, entityId: number | string | null, action: string, oldVal?: any, newVal?: any, ip = '') {
  const prev = one('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1')?.hash ?? 'GENESIS';
  const ts = nowIso();
  const o = oldVal === undefined ? null : JSON.stringify(oldVal);
  const n = newVal === undefined ? null : JSON.stringify(newVal);
  const hash = createHash('sha256').update([prev, ts, user, entity, entityId, action, o, n].join('|')).digest('hex');
  insert('audit_log', { ts, username: user, entity, entity_id: entityId == null ? null : String(entityId), action, old_value: o, new_value: n, ip, prev_hash: prev, hash });
}

export function verifyAuditChain() {
  let prev = 'GENESIS';
  for (const r of all('SELECT * FROM audit_log ORDER BY id')) {
    const h = createHash('sha256').update([prev, r.ts, r.username, r.entity, r.entity_id, r.action, r.old_value, r.new_value].join('|')).digest('hex');
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true };
}

export function migrate() {
  db.exec(SCHEMA);
  // Links from a login to a party, for portals (dealer, vendor, employee self-service).
  const cols = all('PRAGMA table_info(users)').map((c) => c.name);
  for (const c of ['customer_id', 'vendor_id', 'employee_id']) if (!cols.includes(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} INTEGER`);
}

/** Adds columns that are missing from an existing table (used by module schemas as they evolve). */
export function ensureColumns(table: string, defs: Record<string, string>) {
  const cols = all(`PRAGMA table_info(${table})`).map((c) => c.name);
  for (const [c, type] of Object.entries(defs)) if (!cols.includes(c)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c} ${type}`);
}

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS number_series (key TEXT PRIMARY KEY, last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password_hash TEXT NOT NULL,
  role TEXT NOT NULL, plant TEXT DEFAULT 'CTG', zone TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, ts TEXT, username TEXT, entity TEXT, entity_id TEXT, action TEXT,
  old_value TEXT, new_value TEXT, ip TEXT, prev_hash TEXT, hash TEXT);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is immutable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit log is immutable'); END;

-- Masters
CREATE TABLE IF NOT EXISTS plants (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, address TEXT, bin TEXT);
CREATE TABLE IF NOT EXISTS zones (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, name_bn TEXT, freight_per_mt REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS scrap_grades (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, yield_factor REAL, std_deduction_pct REAL, rate_per_mt REAL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS steel_grades (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, standard TEXT,
  c_max REAL, mn_max REAL, si_max REAL, s_max REAL, p_max REAL, cu_max REAL, cev_max REAL,
  ys_min REAL, ys_max REAL, ts_ys_min REAL, elong_min REAL, agt_min REAL);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, line TEXT DEFAULT 'TMT', grade TEXT, size_mm INTEGER,
  kg_per_m REAL, length_m REAL DEFAULT 12, pcs_per_bundle INTEGER, brand TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, category TEXT, uom TEXT, rate REAL DEFAULT 0, reorder_level REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS vendors (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, type TEXT, origin TEXT DEFAULT 'Local', phone TEXT, tin TEXT, bin TEXT,
  address TEXT, rating REAL DEFAULT 3, blacklisted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, type TEXT DEFAULT 'Dealer', zone TEXT, district TEXT, phone TEXT,
  credit_limit REAL DEFAULT 0, credit_days INTEGER DEFAULT 0, security_deposit REAL DEFAULT 0, bin TEXT, tin TEXT,
  sales_officer TEXT, active INTEGER DEFAULT 1, blocked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY, reg_no TEXT UNIQUE, type TEXT, ownership TEXT DEFAULT 'Hired', transporter TEXT,
  std_tare_kg REAL, capacity_mt REAL);
CREATE TABLE IF NOT EXISTS price_list (
  id INTEGER PRIMARY KEY, product_id INTEGER REFERENCES products(id), zone TEXT, price_per_mt REAL,
  effective_from TEXT, created_by TEXT);

-- Approvals (workflow engine)
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY, no TEXT, type TEXT, ref_table TEXT, ref_id INTEGER, title TEXT, reason TEXT, payload TEXT,
  requested_by TEXT, requested_at TEXT, status TEXT DEFAULT 'pending', decided_by TEXT, decided_at TEXT, remarks TEXT);

-- Procurement
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, date TEXT, vendor_id INTEGER REFERENCES vendors(id), type TEXT, status TEXT,
  remarks TEXT, created_by TEXT, approved_by TEXT);
CREATE TABLE IF NOT EXISTS po_lines (
  id INTEGER PRIMARY KEY, po_id INTEGER REFERENCES purchase_orders(id), scrap_grade_id INTEGER, item_id INTEGER,
  qty_mt REAL, rate_per_mt REAL, received_mt REAL DEFAULT 0);

-- Gate & weighbridge
CREATE TABLE IF NOT EXISTS gate_entries (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, purpose TEXT, vehicle_no TEXT, driver TEXT, driver_phone TEXT,
  vendor_id INTEGER, po_id INTEGER, do_id INTEGER, supplier_weight_kg REAL, status TEXT,
  in_time TEXT, out_time TEXT, created_by TEXT, sim_load_kg REAL, sim_tare_kg REAL);
CREATE TABLE IF NOT EXISTS weighments (
  id INTEGER PRIMARY KEY, no TEXT, gate_entry_id INTEGER REFERENCES gate_entries(id), seq INTEGER, kind TEXT,
  weight_kg REAL, source TEXT, status TEXT DEFAULT 'posted', reason TEXT, approved_by TEXT, bridge TEXT, ts TEXT, operator TEXT);

-- Scrap yard
CREATE TABLE IF NOT EXISTS scrap_receipts (
  id INTEGER PRIMARY KEY, no TEXT, gate_entry_id INTEGER UNIQUE REFERENCES gate_entries(id), vendor_id INTEGER, po_id INTEGER,
  gross_kg REAL, tare_kg REAL, net_kg REAL, deduction_kg REAL, accepted_kg REAL, amount REAL,
  graded_by TEXT, graded_at TEXT, status TEXT, radiation_ok INTEGER DEFAULT 1, remarks TEXT);
CREATE TABLE IF NOT EXISTS scrap_grading_lines (
  id INTEGER PRIMARY KEY, receipt_id INTEGER REFERENCES scrap_receipts(id), scrap_grade_id INTEGER, pct REAL,
  moisture_pct REAL DEFAULT 0, dust_pct REAL DEFAULT 0, nonferrous_pct REAL DEFAULT 0, other_pct REAL DEFAULT 0,
  net_kg REAL, deduction_kg REAL, accepted_kg REAL, rate_per_mt REAL, amount REAL);

-- Inventory: single stock ledger for scrap / billet / FG / stores
CREATE TABLE IF NOT EXISTS stock_ledger (
  id INTEGER PRIMARY KEY, ts TEXT, date TEXT, kind TEXT, ref_key TEXT, location TEXT,
  qty_in_kg REAL DEFAULT 0, qty_out_kg REAL DEFAULT 0, rate_per_mt REAL, doc_type TEXT, doc_no TEXT);
CREATE INDEX IF NOT EXISTS ix_stock_kind ON stock_ledger(kind, ref_key);

-- Melt shop & CCM
CREATE TABLE IF NOT EXISTS heats (
  id INTEGER PRIMARY KEY, heat_no TEXT UNIQUE, furnace TEXT, date TEXT, shift TEXT, crew TEXT, grade TEXT, status TEXT,
  power_on TEXT, tap_time TEXT, kwh REAL, lrf_kwh REAL, oxygen_nm3 REAL, electrode_kg REAL, lime_kg REAL,
  tap_temp REAL, liquid_kg REAL, metallic_charge_kg REAL, yield_pct REAL,
  chem_c REAL, chem_mn REAL, chem_si REAL, chem_s REAL, chem_p REAL, chem_cu REAL, chem_cev REAL, chem_ok INTEGER,
  ccm_section TEXT, billet_pcs INTEGER, billet_kg REAL, casting_yield_pct REAL, created_by TEXT, delay_min INTEGER DEFAULT 0, delay_code TEXT);
CREATE TABLE IF NOT EXISTS heat_charges (
  id INTEGER PRIMARY KEY, heat_id INTEGER REFERENCES heats(id), scrap_grade_id INTEGER, weight_kg REAL, rate_per_mt REAL);

-- Rolling mill
CREATE TABLE IF NOT EXISTS rolling_shifts (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, mill TEXT, date TEXT, shift TEXT, crew TEXT, product_id INTEGER, size_mm INTEGER,
  billet_kg REAL, hot_charge_pct REAL, fg_kg REAL, end_cut_kg REAL, missroll_kg REAL, scale_loss_kg REAL,
  gas_nm3 REAL, kwh REAL, rolling_hours REAL, delay_min INTEGER DEFAULT 0, delay_code TEXT, yield_pct REAL, created_by TEXT);
CREATE TABLE IF NOT EXISTS rolling_inputs (
  id INTEGER PRIMARY KEY, rolling_shift_id INTEGER REFERENCES rolling_shifts(id), heat_id INTEGER, weight_kg REAL);
CREATE TABLE IF NOT EXISTS bundles (
  id INTEGER PRIMARY KEY, bundle_no TEXT UNIQUE, qr_token TEXT UNIQUE, rolling_shift_id INTEGER, heat_id INTEGER,
  product_id INTEGER, size_mm INTEGER, pcs INTEGER, theoretical_kg REAL, actual_kg REAL, location TEXT,
  status TEXT, produced_at TEXT, dispatch_id INTEGER, scans INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_bundle_status ON bundles(status, size_mm);

-- Quality
CREATE TABLE IF NOT EXISTS qc_tests (
  id INTEGER PRIMARY KEY, no TEXT, heat_id INTEGER, size_mm INTEGER, ys REAL, uts REAL, ts_ys REAL, elongation REAL, agt REAL,
  bend_ok INTEGER, rebend_ok INTEGER, kg_per_m REAL, result TEXT, remarks TEXT, tested_by TEXT, tested_at TEXT);

-- Sales
CREATE TABLE IF NOT EXISTS delivery_orders (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, date TEXT, customer_id INTEGER REFERENCES customers(id), zone TEXT, status TEXT,
  total_mt REAL, total_amount REAL, valid_until TEXT, credit_override INTEGER DEFAULT 0, remarks TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS do_lines (
  id INTEGER PRIMARY KEY, do_id INTEGER REFERENCES delivery_orders(id), product_id INTEGER, size_mm INTEGER,
  qty_mt REAL, rate_per_mt REAL, lifted_mt REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY, no TEXT, date TEXT, customer_id INTEGER, amount REAL, mode TEXT, bank TEXT, reference TEXT,
  status TEXT, created_by TEXT, verified_by TEXT, verified_at TEXT);
CREATE TABLE IF NOT EXISTS ar_ledger (
  id INTEGER PRIMARY KEY, date TEXT, customer_id INTEGER, doc_type TEXT, doc_no TEXT, narration TEXT, debit REAL DEFAULT 0, credit REAL DEFAULT 0);
CREATE TABLE IF NOT EXISTS ap_ledger (
  id INTEGER PRIMARY KEY, date TEXT, vendor_id INTEGER, doc_type TEXT, doc_no TEXT, narration TEXT, debit REAL DEFAULT 0, credit REAL DEFAULT 0);

-- Dispatch
CREATE TABLE IF NOT EXISTS dispatches (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, date TEXT, do_id INTEGER REFERENCES delivery_orders(id), gate_entry_id INTEGER,
  vehicle_no TEXT, driver TEXT, status TEXT, tare_kg REAL, gross_kg REAL, net_kg REAL, bundle_kg REAL, variance_pct REAL,
  amount REAL, vat_amount REAL, mushak_no TEXT, challan_no TEXT, gate_pass_no TEXT, mtc_no TEXT, created_by TEXT, completed_at TEXT);
`;
