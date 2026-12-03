// Module 13 — Energy & Utilities. Feeder meters with daily readings (derived from the core heat / rolling logs or entered),
// kWh/MT by area, peak/off-peak split, maximum demand & power factor, grid interruptions with production impact,
// utility bill reconciliation (PDB / REB power, Titas gas), energy cost allocation to cost centres and a load-shedding plan.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { db, all, one, run, insert, update, tx, audit, nextNo, nowIso, today, localDate, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { r0, r1, r2, r3, U, addDays, monthRange, monthOf, prevMonth, realToday, production, prng } from './plant-common.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS energy_settings (key TEXT PRIMARY KEY, value REAL);
CREATE TABLE IF NOT EXISTS energy_meters (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, utility TEXT, unit TEXT, area TEXT, cost_center TEXT, provider TEXT, account_no TEXT,
  is_main INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS energy_readings (
  id INTEGER PRIMARY KEY, meter_id INTEGER REFERENCES energy_meters(id), date TEXT, consumption REAL, peak REAL DEFAULT 0, offpeak REAL DEFAULT 0,
  max_kva REAL, pf REAL, source TEXT, entered_by TEXT, entered_at TEXT, UNIQUE (meter_id, date));
CREATE INDEX IF NOT EXISTS ix_energy_read_date ON energy_readings(date);
CREATE TABLE IF NOT EXISTS energy_interruptions (
  id INTEGER PRIMARY KEY, date TEXT, start_ts TEXT, end_ts TEXT, minutes REAL, type TEXT, provider TEXT, feeder TEXT, voltage_kv REAL,
  areas_affected TEXT, production_loss_mt REAL DEFAULT 0, heats_delayed INTEGER DEFAULT 0, source_ref TEXT, remarks TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS energy_bills (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, provider TEXT, utility TEXT, account_no TEXT, meter_code TEXT, month TEXT, period_from TEXT, period_to TEXT,
  billed_units REAL, billed_peak REAL, billed_offpeak REAL, demand_kva REAL, billed_pf REAL, energy_charge REAL, demand_charge REAL, pf_penalty REAL,
  other_charges REAL DEFAULT 0, vat REAL, total REAL, due_date TEXT, status TEXT, metered_units REAL, variance_pct REAL, expected_amount REAL,
  remarks TEXT, journal_no TEXT, created_by TEXT, created_at TEXT, verified_by TEXT);
CREATE TABLE IF NOT EXISTS energy_load_plan (
  id INTEGER PRIMARY KEY, priority INTEGER, load_name TEXT, area TEXT, kw REAL, action TEXT, impact_mt_per_hr REAL DEFAULT 0, essential INTEGER DEFAULT 0);
`;

const DEFAULTS: Record<string, number> = {
  pdb_offpeak_rate: 9.35, pdb_peak_rate: 13.09, pdb_demand_charge_per_kva: 90, reb_rate: 10.3, gas_rate_per_m3: 30.75, water_rate_per_m3: 0,
  vat_pct: 5, pf_threshold: 0.95, pf_penalty_pct_per_point: 1, bill_variance_tolerance_pct: 1, peak_start_hour: 17, peak_end_hour: 23, contract_demand_kva: 42000,
};
export const enSetting = (k: string) => Number(one('SELECT value FROM energy_settings WHERE key = ?', k)?.value ?? DEFAULTS[k]);

const METERS: [code: string, name: string, utility: string, unit: string, area: string, cc: string, provider: string, account: string, main: number][] = [
  ['INC-132', 'Grid incomer 132 kV (main tariff meter)', 'power', 'kWh', 'Substation', 'UTIL', 'PDB', 'PDB/CTG/HT-132/00457', 1],
  ['F-EAF', 'EAF-1 furnace transformer feeder', 'power', 'kWh', 'Melt shop', 'MELT', 'PDB', '', 0],
  ['F-LRF', 'LRF-1 feeder', 'power', 'kWh', 'Melt shop', 'MELT', 'PDB', '', 0],
  ['F-CCM', 'CCM & melt-shop auxiliaries', 'power', 'kWh', 'Melt shop', 'MELT', 'PDB', '', 0],
  ['F-MILL', 'Rolling mill drives & RHF auxiliaries', 'power', 'kWh', 'Rolling mill', 'MILL', 'PDB', '', 0],
  ['F-AUX', 'Utilities — compressors, pumps, cooling towers', 'power', 'kWh', 'Utilities', 'UTIL', 'PDB', '', 0],
  ['F-COL', 'Colony, offices & street lighting (11 kV)', 'power', 'kWh', 'Colony & admin', 'ADMIN', 'REB', 'CTG-PBS2/11KV/30981', 1],
  ['G-RHF', 'RHF natural gas (Titas RMS)', 'gas', 'm³', 'Rolling mill', 'MILL', 'Titas', 'TGTDCL/IND/CTG/77810', 1],
  ['W-PLANT', 'Plant make-up water (deep tube-wells)', 'water', 'm³', 'Utilities', 'UTIL', 'Own', '', 1],
];
const PDB_FEEDERS = ['F-EAF', 'F-LRF', 'F-CCM', 'F-MILL', 'F-AUX'];
const meterId = (code: string) => one('SELECT id FROM energy_meters WHERE code = ?', code)?.id as number;

/** Rebuilds derived daily readings from the core heat & rolling logs (manual readings are never overwritten). */
export function deriveReadings(from: string, to: string) {
  const rnd = prng(Number(from.replace(/-/g, '')) % 100000);
  const ids = Object.fromEntries(all('SELECT code, id FROM energy_meters').map((m) => [m.code, m.id]));
  const manual = new Set(all("SELECT meter_id || '|' || date k FROM energy_readings WHERE source = 'manual' AND date BETWEEN ? AND ?", from, to).map((x) => x.k));
  const ins = db.prepare(`INSERT INTO energy_readings (meter_id, date, consumption, peak, offpeak, max_kva, pf, source, entered_by, entered_at) VALUES (?,?,?,?,?,?,?,'derived','system',?)
    ON CONFLICT(meter_id, date) DO UPDATE SET consumption = excluded.consumption, peak = excluded.peak, offpeak = excluded.offpeak, max_kva = excluded.max_kva, pf = excluded.pf, entered_at = excluded.entered_at WHERE energy_readings.source = 'derived'`);
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const h = one('SELECT COUNT(*) n, COALESCE(SUM(kwh),0) eaf, COALESCE(SUM(lrf_kwh),0) lrf, COALESCE(SUM(liquid_kg),0)/1000.0 liq FROM heats WHERE date = ?', d)!;
    const m = one('SELECT COUNT(*) n, COALESCE(SUM(kwh),0) kwh, COALESCE(SUM(gas_nm3),0) gas, COALESCE(SUM(rolling_hours),0) hrs FROM rolling_shifts WHERE date = ?', d)!;
    if (!h.n && !m.n) continue;
    const ccm = h.liq * (14 + rnd() * 3);
    const aux = (h.eaf + h.lrf + m.kwh) * (0.075 + rnd() * 0.015) + 9000;
    const col = 3400 + rnd() * 700;
    const pf = r3(0.946 + rnd() * 0.03 - (rnd() < 0.15 ? 0.03 : 0));
    const peakShare = { 'F-EAF': 0.1 + rnd() * 0.06, 'F-LRF': 0.14, 'F-CCM': 0.22, 'F-MILL': 0.24, 'F-AUX': 0.25, 'F-COL': 0.42 } as Record<string, number>;
    const vals: Record<string, number> = { 'F-EAF': h.eaf, 'F-LRF': h.lrf, 'F-CCM': ccm, 'F-MILL': m.kwh, 'F-AUX': aux, 'F-COL': col };
    const arcHours = Math.max(1, h.n * 0.95);
    const kva = ((h.eaf / arcHours) * 1.18 + h.lrf / Math.max(1, h.n * 0.5) * 0.4 + m.kwh / Math.max(8, m.hrs) + aux / 24 + ccm / 24) / pf;
    const put = (code: string, cons: number, peakSh: number, maxKva: number | null, pfv: number | null) => {
      if (manual.has(`${ids[code]}|${d}`)) return;
      const c = r0(cons), pk = r0(cons * peakSh);
      ins.run(ids[code], d, c, pk, c - pk, maxKva == null ? null : r0(maxKva), pfv, nowIso());
      n++;
    };
    for (const code of PDB_FEEDERS) put(code, vals[code], peakShare[code], null, null);
    const feederSum = PDB_FEEDERS.reduce((s, c) => s + vals[c], 0);
    const feederPeak = PDB_FEEDERS.reduce((s, c) => s + vals[c] * peakShare[c], 0);
    const loss = 1.011 + rnd() * 0.004; // transformer + cable losses between tariff meter and feeder meters
    put('INC-132', feederSum * loss, feederPeak / feederSum, kva, pf);
    put('F-COL', col, peakShare['F-COL'], 820 + rnd() * 120, r3(0.9 + rnd() * 0.05));
    put('G-RHF', m.gas * 0.985, 0.25, null, null); // Titas bills in m³ at base conditions; RHF meter reads Nm³ — close enough after correction
    put('W-PLANT', h.liq * (2.6 + rnd() * 0.6) + 180, 0, null, null);
  }
  return { readings: n };
}

/* ───────────── Analytics ───────────── */

const meterSum = (code: string, from: string, to: string, col = 'consumption') => one(`SELECT COALESCE(SUM(r.${col}),0) v FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE m.code = ? AND r.date BETWEEN ? AND ?`, code, from, to)!.v as number;

export function overview(from: string, to: string) {
  const p = production(from, to);
  const s = (c: string) => meterSum(c, from, to);
  const melt = s('F-EAF') + s('F-LRF') + s('F-CCM'), mill = s('F-MILL'), aux = s('F-AUX'), inc = s('INC-132'), col = s('F-COL'), gas = s('G-RHF'), water = s('W-PLANT');
  const peak = meterSum('INC-132', from, to, 'peak');
  const md = one("SELECT r.date, r.max_kva, r.pf FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE m.code = 'INC-132' AND r.date BETWEEN ? AND ? ORDER BY r.max_kva DESC LIMIT 1", from, to);
  const pfs = all("SELECT r.pf, r.consumption FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE m.code = 'INC-132' AND r.date BETWEEN ? AND ? AND r.pf IS NOT NULL", from, to);
  const pfAvg = pfs.reduce((a, x) => a + x.pf * x.consumption, 0) / (pfs.reduce((a, x) => a + x.consumption, 0) || 1);
  const intr = one('SELECT COUNT(*) n, COALESCE(SUM(minutes),0) m, COALESCE(SUM(production_loss_mt),0) loss FROM energy_interruptions WHERE date BETWEEN ? AND ?', from, to)!;
  const daily = all(`SELECT r.date, m.code, r.consumption, r.max_kva, r.pf FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE r.date BETWEEN ? AND ? ORDER BY r.date`, from, to);
  const liq = Object.fromEntries(all('SELECT date, SUM(liquid_kg)/1000.0 mt FROM heats WHERE date BETWEEN ? AND ? GROUP BY date', from, to).map((x) => [x.date, x.mt]));
  const reb = Object.fromEntries(all('SELECT date, SUM(fg_kg)/1000.0 mt FROM rolling_shifts WHERE date BETWEEN ? AND ? GROUP BY date', from, to).map((x) => [x.date, x.mt]));
  const byDate: Record<string, Row> = {};
  for (const r of daily) {
    const d = (byDate[r.date] ??= { date: r.date, melt: 0, mill: 0, aux: 0, colony: 0, incomer: 0, gas: 0, max_kva: null, pf: null });
    if (['F-EAF', 'F-LRF', 'F-CCM'].includes(r.code)) d.melt += r.consumption;
    else if (r.code === 'F-MILL') d.mill += r.consumption;
    else if (r.code === 'F-AUX') d.aux += r.consumption;
    else if (r.code === 'F-COL') d.colony += r.consumption;
    else if (r.code === 'G-RHF') d.gas += r.consumption;
    else if (r.code === 'INC-132') { d.incomer = r.consumption; d.max_kva = r.max_kva; d.pf = r.pf; }
  }
  const series = Object.values(byDate).map((d) => ({ ...d, melt_mwh: r1(d.melt / 1000), mill_mwh: r1(d.mill / 1000), aux_mwh: r1(d.aux / 1000), melt_kwh_per_mt: liq[d.date] ? r0(d.melt / liq[d.date]) : null, mill_kwh_per_mt: reb[d.date] ? r0(d.mill / reb[d.date]) : null }));
  const alloc = allocation(from, to);
  return {
    from, to, production: { liquid_mt: r1(p.liquid_mt), rebar_mt: r1(p.rebar_mt) },
    kpis: {
      melt_kwh_per_mt: p.liquid_mt ? r0(melt / p.liquid_mt) : null, eaf_kwh_per_mt: p.liquid_mt ? r0(s('F-EAF') / p.liquid_mt) : null, mill_kwh_per_mt: p.rebar_mt ? r0(mill / p.rebar_mt) : null,
      aux_kwh_per_mt: p.liquid_mt ? r1(aux / p.liquid_mt) : null, total_kwh_per_mt_rebar: p.rebar_mt ? r0(inc / p.rebar_mt) : null, gas_m3_per_mt: p.rebar_mt ? r1(gas / p.rebar_mt) : null,
      water_m3_per_mt: p.liquid_mt ? r2(water / p.liquid_mt) : null, peak_share_pct: inc ? r1((peak / inc) * 100) : null, max_demand_kva: md?.max_kva ?? null, max_demand_date: md?.date ?? null,
      contract_demand_kva: enSetting('contract_demand_kva'), pf_avg: pfs.length ? r3(pfAvg) : null, pf_min: pfs.length ? Math.min(...pfs.map((x) => x.pf)) : null, pf_days_below: pfs.filter((x) => x.pf < enSetting('pf_threshold')).length,
      grid_mwh: r1(inc / 1000), colony_mwh: r1(col / 1000), losses_pct: inc ? r2(((inc - PDB_FEEDERS.reduce((a, c) => a + s(c), 0)) / inc) * 100) : null,
      interruptions: intr.n, interruption_min: intr.m, interruption_loss_mt: r1(intr.loss), energy_cost: alloc.total_cost, energy_cost_per_mt: p.rebar_mt ? r0(alloc.total_cost / p.rebar_mt) : null,
    },
    series,
  };
}

/** Blended rate per unit for a provider/month: actual bill if present, else the tariff. */
function blendedRate(provider: string, month: string) {
  const b = one("SELECT SUM(total - vat) amt, SUM(billed_units) u FROM energy_bills WHERE provider = ? AND month = ? AND status != 'disputed'", provider, month);
  if (b?.u) return { rate: b.amt / b.u, basis: 'bill' };
  if (provider === 'PDB') return { rate: enSetting('pdb_offpeak_rate') * 0.82 + enSetting('pdb_peak_rate') * 0.18 + 0.35, basis: 'tariff' };
  if (provider === 'REB') return { rate: enSetting('reb_rate'), basis: 'tariff' };
  if (provider === 'Titas') return { rate: enSetting('gas_rate_per_m3'), basis: 'tariff' };
  return { rate: enSetting('water_rate_per_m3'), basis: 'tariff' };
}

/** Energy cost by cost centre. PDB incomer losses are shared pro rata across the PDB feeders. */
export function allocation(from: string, to: string) {
  const month = monthOf(to);
  const meters = all('SELECT * FROM energy_meters WHERE active = 1 AND (is_main = 0 OR code IN (?, ?, ?))', 'F-COL', 'G-RHF', 'W-PLANT');
  const inc = meterSum('INC-132', from, to);
  const feederTotal = PDB_FEEDERS.reduce((s, c) => s + meterSum(c, from, to), 0);
  const lossFactor = feederTotal ? inc / feederTotal : 1;
  const lines = meters.filter((m) => m.code !== 'INC-132').map((m) => {
    const units = meterSum(m.code, from, to);
    const billed = m.provider === 'PDB' ? units * lossFactor : units;
    const { rate, basis } = blendedRate(m.provider, month);
    return { meter: m.code, name: m.name, utility: m.utility, unit: m.unit, cost_center: m.cost_center, provider: m.provider, units: r0(units), units_incl_losses: r0(billed), rate: r2(rate), rate_basis: basis, cost: r0(billed * rate) };
  });
  const byCc: Record<string, Row> = {};
  for (const l of lines) {
    const c = (byCc[l.cost_center] ??= { cost_center: l.cost_center, power_kwh: 0, gas_m3: 0, water_m3: 0, cost: 0 });
    if (l.utility === 'power') c.power_kwh += l.units_incl_losses; else if (l.utility === 'gas') c.gas_m3 += l.units; else c.water_m3 += l.units;
    c.cost += l.cost;
  }
  const p = production(from, to);
  const ccs = Object.values(byCc).map((c) => ({ ...c, per_mt: c.cost_center === 'MELT' && p.liquid_mt ? r0(c.cost / p.liquid_mt) : c.cost_center === 'MILL' && p.rebar_mt ? r0(c.cost / p.rebar_mt) : null, per_mt_basis: c.cost_center === 'MELT' ? 'per MT liquid' : c.cost_center === 'MILL' ? 'per MT rebar' : '' }));
  return { from, to, loss_factor: r3(lossFactor), lines, cost_centers: ccs, total_cost: r0(lines.reduce((s, l) => s + l.cost, 0)) };
}

/** Bill amount the tariff would give for given units (used to check the utility's arithmetic). */
function expectedBill(provider: string, units: number, peak: number, kva: number, pf: number) {
  let energy = 0, demand = 0, pen = 0;
  if (provider === 'PDB') {
    energy = (units - peak) * enSetting('pdb_offpeak_rate') + peak * enSetting('pdb_peak_rate');
    demand = Math.max(kva, enSetting('contract_demand_kva') * 0.8) * enSetting('pdb_demand_charge_per_kva');
    const th = enSetting('pf_threshold');
    if (pf && pf < th) pen = energy * (enSetting('pf_penalty_pct_per_point') / 100) * Math.round((th - pf) * 100);
  } else if (provider === 'REB') energy = units * enSetting('reb_rate');
  else if (provider === 'Titas') energy = units * enSetting('gas_rate_per_m3');
  const vat = (energy + demand + pen) * (enSetting('vat_pct') / 100);
  return { energy: r2(energy), demand: r2(demand), pf_penalty: r2(pen), vat: r2(vat), total: r2(energy + demand + pen + vat) };
}

export function recordBill(d: Row, user: { username: string }) {
  return tx(() => {
    const m = one('SELECT * FROM energy_meters WHERE code = ? AND is_main = 1', d.meter_code);
    if (!m || !['PDB', 'REB', 'Titas'].includes(m.provider)) throw new AppError('Select the billed (tariff) meter');
    if (!(+d.billed_units > 0)) throw new AppError('Billed units must be positive');
    if (!d.period_from || !d.period_to || d.period_to < d.period_from) throw new AppError('Billing period is invalid');
    const total = +d.total;
    if (!(total > 0)) throw new AppError('Bill total must be positive');
    const metered = meterSum(m.code, d.period_from, d.period_to);
    const peakM = meterSum(m.code, d.period_from, d.period_to, 'peak');
    const kva = one('SELECT MAX(max_kva) k FROM energy_readings WHERE meter_id = ? AND date BETWEEN ? AND ?', m.id, d.period_from, d.period_to)!.k ?? 0;
    const pfRows = all('SELECT pf, consumption FROM energy_readings WHERE meter_id = ? AND date BETWEEN ? AND ? AND pf IS NOT NULL', m.id, d.period_from, d.period_to);
    const pf = pfRows.length ? pfRows.reduce((a, x) => a + x.pf * x.consumption, 0) / pfRows.reduce((a, x) => a + x.consumption, 0) : 0;
    const exp = expectedBill(m.provider, metered, peakM, kva, pf);
    const no = nextNo('EBILL');
    const id = insert('energy_bills', {
      no, provider: m.provider, utility: m.utility, account_no: m.account_no, meter_code: m.code, month: d.month ?? monthOf(d.period_to), period_from: d.period_from, period_to: d.period_to,
      billed_units: +d.billed_units, billed_peak: +d.billed_peak || 0, billed_offpeak: +d.billed_units - (+d.billed_peak || 0), demand_kva: +d.demand_kva || 0, billed_pf: +d.billed_pf || null,
      energy_charge: +d.energy_charge || 0, demand_charge: +d.demand_charge || 0, pf_penalty: +d.pf_penalty || 0, other_charges: +d.other_charges || 0, vat: +d.vat || 0, total,
      due_date: d.due_date ?? null, status: 'received', metered_units: r0(metered), variance_pct: metered ? r2(((+d.billed_units - metered) / metered) * 100) : null, expected_amount: exp.total,
      remarks: d.remarks ?? null, created_by: user.username, created_at: nowIso(),
    });
    audit(user.username, 'energy_bill', id, 'recorded', undefined, { no, provider: m.provider, billed_units: d.billed_units, metered, total });
    return one('SELECT * FROM energy_bills WHERE id = ?', id);
  });
}

export function billAction(id: number, action: string, d: Row, user: { username: string }) {
  return tx(() => {
    const b = one('SELECT * FROM energy_bills WHERE id = ?', id);
    if (!b) throw new AppError('Bill not found', 404);
    if (action === 'verify') {
      if (b.status !== 'received') throw new AppError(`Bill is ${b.status}`);
      if (b.created_by === user.username) throw new AppError('Segregation of duties: someone other than the person who entered the bill must verify it', 403);
      update('energy_bills', id, { status: 'verified', verified_by: user.username });
    } else if (action === 'dispute') {
      if (!['received', 'verified'].includes(b.status)) throw new AppError(`Bill is ${b.status}`);
      if (!d.remarks || String(d.remarks).length < 5) throw new AppError('Give the reason for the dispute');
      update('energy_bills', id, { status: 'disputed', remarks: d.remarks });
    } else if (action === 'post') {
      if (b.status !== 'verified') throw new AppError('Verify the bill before posting');
      // Split the bill (net of VAT) across cost centres in proportion to metered consumption.
      const alloc = allocation(b.period_from, b.period_to).lines.filter((l) => l.provider === b.provider);
      const units = alloc.reduce((s, l) => s + l.units_incl_losses, 0) || 1;
      const account = b.utility === 'gas' ? '5210' : '5200';
      const lines = alloc.map((l) => ({ account, debit: r2((b.total * l.units_incl_losses) / units), cost_center: l.cost_center, memo: l.meter }));
      const drift = r2(b.total - lines.reduce((s, l) => s + l.debit, 0));
      if (lines.length) lines[0].debit = r2(lines[0].debit + drift);
      const j = postJournal({ date: b.period_to, ref_type: 'ENERGY_BILL', ref_no: b.no, narration: `${b.provider} ${b.utility} bill ${b.month} · A/c ${b.account_no}`, lines: [...lines, { account: '2500', credit: b.total }], user: user.username });
      update('energy_bills', id, { status: 'posted', journal_no: j.no });
    } else throw new AppError('Unknown action');
    audit(user.username, 'energy_bill', id, action, { status: b.status }, d);
    return one('SELECT * FROM energy_bills WHERE id = ?', id);
  });
}

export function loadShedPlan(shedKw: number) {
  if (!(shedKw > 0)) throw new AppError('Enter the load to shed (kW)');
  const loads = all('SELECT * FROM energy_load_plan ORDER BY priority');
  let acc = 0, impact = 0;
  const steps: Row[] = [];
  for (const l of loads) {
    if (acc >= shedKw) break;
    if (l.essential) continue;
    acc += l.kw;
    impact += l.impact_mt_per_hr;
    steps.push({ ...l, cumulative_kw: acc });
  }
  return { shed_kw: shedKw, achieved_kw: acc, met: acc >= shedKw, production_impact_mt_per_hr: r1(impact), steps, protected: loads.filter((l) => l.essential) };
}

export default {
  id: 'energy',
  title: 'Energy & Utilities',
  order: 62,
  roles: { energy: 'Energy Manager' },
  access: { energy: 'w', melt: 'r', mill: 'r', accounts: 'r', ppc: 'r', maintenance: 'r' },
  schema: SCHEMA,
  routes(api) {
    const r = allow('energy', 'r'), w = allow('energy', 'w');
    const range = (q: any) => ({ from: String(q.from || addDays(today(), -29)), to: String(q.to || today()) });
    api.get('/energy/overview', r, (req, res) => { const { from, to } = range(req.query); res.json(overview(from, to)); });
    api.get('/energy/meters', r, (_req, res) => res.json(all('SELECT * FROM energy_meters ORDER BY id')));
    api.get('/energy/readings', r, (req, res) => {
      const { from, to } = range(req.query);
      res.json(all('SELECT r.*, m.code, m.name, m.unit FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE r.date BETWEEN ? AND ? ORDER BY r.date DESC, m.id', from, to));
    });
    api.post('/energy/readings', w, (req, res) => {
      const d = req.body ?? {};
      const m = one('SELECT * FROM energy_meters WHERE id = ?', d.meter_id);
      if (!m) throw new AppError('Select the meter');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date ?? '') || d.date > today()) throw new AppError('Reading date is invalid or in the future');
      const cons = +d.consumption, peak = +d.peak || 0;
      if (!(cons >= 0) || peak < 0 || peak > cons) throw new AppError('Consumption must be ≥ 0 and peak units cannot exceed it');
      if (d.pf != null && d.pf !== '' && !(+d.pf > 0 && +d.pf <= 1)) throw new AppError('Power factor must be between 0 and 1');
      const old = one('SELECT * FROM energy_readings WHERE meter_id = ? AND date = ?', m.id, d.date);
      run(`INSERT INTO energy_readings (meter_id, date, consumption, peak, offpeak, max_kva, pf, source, entered_by, entered_at) VALUES (?,?,?,?,?,?,?,'manual',?,?)
        ON CONFLICT(meter_id, date) DO UPDATE SET consumption = excluded.consumption, peak = excluded.peak, offpeak = excluded.offpeak, max_kva = excluded.max_kva, pf = excluded.pf, source = 'manual', entered_by = excluded.entered_by, entered_at = excluded.entered_at`,
        m.id, d.date, cons, peak, cons - peak, +d.max_kva || null, d.pf ? +d.pf : null, U(req).username, nowIso());
      audit(U(req).username, 'energy_reading', `${m.code}/${d.date}`, old ? 'corrected' : 'entered', old ? { consumption: old.consumption, source: old.source } : undefined, d);
      res.json({ ok: true });
    });
    api.post('/energy/readings/derive', w, (req, res) => {
      const { from, to } = range(req.body ?? {});
      const out = tx(() => deriveReadings(from, to));
      audit(U(req).username, 'energy_reading', null, 'derived', undefined, { from, to, ...out });
      res.json(out);
    });
    api.get('/energy/interruptions', r, (req, res) => { const { from, to } = range(req.query); res.json(all('SELECT * FROM energy_interruptions WHERE date BETWEEN ? AND ? ORDER BY start_ts DESC', from, to)); });
    api.post('/energy/interruptions', w, (req, res) => {
      const d = req.body ?? {};
      const s = new Date(d.start_ts), e = new Date(d.end_ts);
      if (isNaN(+s) || isNaN(+e) || e <= s) throw new AppError('End must be after start');
      if (!['Grid outage', 'Voltage dip', 'Load shedding', 'Feeder tripping', 'Gas pressure low'].includes(d.type)) throw new AppError('Select the type');
      const id = insert('energy_interruptions', { date: localDate(s), start_ts: s.toISOString(), end_ts: e.toISOString(), minutes: r0((+e - +s) / 60000), type: d.type, provider: d.provider ?? 'PDB', feeder: d.feeder ?? '132 kV incomer', voltage_kv: +d.voltage_kv || null, areas_affected: d.areas_affected ?? 'Melt shop, Rolling mill', production_loss_mt: +d.production_loss_mt || 0, heats_delayed: +d.heats_delayed || 0, remarks: d.remarks ?? null, created_by: U(req).username });
      audit(U(req).username, 'energy_interruption', id, 'logged', undefined, d);
      res.json(one('SELECT * FROM energy_interruptions WHERE id = ?', id));
    });
    api.get('/energy/bills', r, (_req, res) => res.json(all('SELECT * FROM energy_bills ORDER BY period_to DESC, id DESC')));
    api.post('/energy/bills', w, (req, res) => res.json(recordBill(req.body ?? {}, U(req))));
    api.post('/energy/bills/:id/:action', w, (req, res) => res.json(billAction(+req.params.id, req.params.action as string, req.body ?? {}, U(req))));
    api.get('/energy/allocation', r, (req, res) => {
      const month = String(req.query.month || prevMonth(monthOf(today())));
      const { from, to } = monthRange(month);
      res.json({ month, ...allocation(from, to > today() ? today() : to) });
    });
    api.get('/energy/load-plan', r, (_req, res) => res.json(all('SELECT * FROM energy_load_plan ORDER BY priority')));
    api.post('/energy/load-plan/simulate', r, (req, res) => res.json(loadShedPlan(+req.body.shed_kw)));
    api.put('/energy/load-plan/:id', w, (req, res) => {
      const l = one('SELECT * FROM energy_load_plan WHERE id = ?', +req.params.id);
      if (!l) throw new AppError('Not found', 404);
      const patch = { priority: Math.round(+req.body.priority), kw: +req.body.kw, essential: req.body.essential ? 1 : 0, action: req.body.action ?? l.action, impact_mt_per_hr: +req.body.impact_mt_per_hr || 0 };
      if (!(patch.kw >= 0) || !(patch.priority >= 1)) throw new AppError('Priority ≥ 1 and kW ≥ 0');
      update('energy_load_plan', l.id, patch);
      audit(U(req).username, 'energy_load_plan', l.id, 'updated', l, patch);
      res.json(one('SELECT * FROM energy_load_plan WHERE id = ?', l.id));
    });
    api.get('/energy/settings', r, (_req, res) => res.json(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, enSetting(k)]))));
    api.put('/energy/settings', w, (req, res) => {
      for (const [k, v] of Object.entries(req.body ?? {})) {
        if (!(k in DEFAULTS) || !(Number(v) >= 0)) continue;
        audit(U(req).username, 'energy_setting', k, 'updated', { value: enSetting(k) }, { value: Number(v) });
        run('INSERT OR REPLACE INTO energy_settings (key, value) VALUES (?, ?)', k, Number(v));
      }
      res.json({ ok: true });
    });
  },
  dashboard() {
    const alerts = [];
    const from = addDays(today(), -6);
    const low = one("SELECT COUNT(*) n, MIN(r.pf) pf FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE m.code = 'INC-132' AND r.date >= ? AND r.pf < ?", from, enSetting('pf_threshold'))!;
    if (low.n) alerts.push({ level: 'warning', text: `Power factor below ${enSetting('pf_threshold')} on ${low.n} day(s) this week (min ${low.pf}) — PF penalty risk`, link: '/energy' });
    const bills = all("SELECT no, provider, variance_pct FROM energy_bills WHERE status IN ('received','verified') AND ABS(variance_pct) > ?", enSetting('bill_variance_tolerance_pct'));
    for (const b of bills) alerts.push({ level: 'warning', text: `${b.provider} bill ${b.no} differs from metered consumption by ${b.variance_pct}%`, link: '/energy?tab=bills' });
    return { alerts };
  },
  seed() {
    addDemoUser('energy', 'Energy Manager', 'energy');
    const u = { username: 'energy' };
    const t = realToday();
    const first = one('SELECT MIN(date) d FROM heats')?.d ?? addDays(t, -30);
    tx(() => {
      for (const [k, v] of Object.entries(DEFAULTS)) run('INSERT OR IGNORE INTO energy_settings (key, value) VALUES (?, ?)', k, v);
      for (const [code, name, utility, unit, area, cc, provider, account, main] of METERS) insert('energy_meters', { code, name, utility, unit, area, cost_center: cc, provider, account_no: account, is_main: main });
      deriveReadings(first, t);
      // Grid interruptions: every power delay in the heat / rolling logs, plus voltage dips that the SVC rode through.
      const rnd = prng(4242);
      for (const h of all("SELECT 'heat' k, heat_no ref, date, tap_time ts, delay_min, liquid_kg FROM heats WHERE delay_code = 'PW' AND delay_min > 0 UNION ALL SELECT 'mill', no, date, NULL, delay_min, fg_kg FROM rolling_shifts WHERE delay_code = 'PW' AND delay_min > 0")) {
        const start = h.ts ? new Date(Date.parse(h.ts) - (30 + rnd() * 60) * 60_000) : new Date(Date.parse(`${h.date}T00:00:00+06:00`) + (8 + rnd() * 14) * 3600_000);
        const end = new Date(+start + h.delay_min * 60_000);
        const isHeat = h.k === 'heat';
        insert('energy_interruptions', {
          date: h.date, start_ts: start.toISOString(), end_ts: end.toISOString(), minutes: h.delay_min, type: rnd() < 0.35 ? 'Load shedding' : rnd() < 0.7 ? 'Grid outage' : 'Feeder tripping', provider: 'PDB', feeder: '132 kV Baroaulia–Kumira line', voltage_kv: 132,
          areas_affected: isHeat ? 'Melt shop (EAF/LRF)' : 'Rolling mill', production_loss_mt: r1(isHeat ? (h.delay_min / 60) * 25 : (h.delay_min / 60) * (h.liquid_kg / 1000 / 7.5)), heats_delayed: isHeat ? 1 : 0, source_ref: h.ref,
          remarks: isHeat ? `Heat ${h.ref} power-on delayed` : `Mill stopped (${h.ref})`, created_by: 'energy',
        });
      }
      for (let i = 0; i < 6; i++) {
        const d = addDays(t, -Math.floor(rnd() * 28) - 1);
        const s = new Date(Date.parse(`${d}T00:00:00+06:00`) + rnd() * 86400_000);
        insert('energy_interruptions', { date: d, start_ts: s.toISOString(), end_ts: new Date(+s + 2 * 60_000).toISOString(), minutes: 2, type: 'Voltage dip', provider: 'PDB', feeder: '132 kV incomer', voltage_kv: 132, areas_affected: 'None (SVC compensated)', production_loss_mt: 0, heats_delayed: 0, remarks: `Dip to ${Math.round(82 + rnd() * 8)} % for 180 ms`, created_by: 'energy' });
      }
      const loads: [number, string, string, number, string, number, number][] = [
        [1, 'Colony air-conditioning & non-essential lighting', 'Colony', 420, 'Switch off via colony feeder timer', 0, 0], [2, 'Office HVAC (chillers)', 'Admin', 160, 'Chiller to standby', 0, 0],
        [3, 'Air compressor 2 (standby duty)', 'Utilities', 250, 'Unload compressor 2', 0, 0], [4, 'Scrap yard magnet crane & shredder', 'Scrap yard', 380, 'Stop yard handling', 0, 0],
        [5, 'LRF-1 (hold heat on minimum power)', 'Melt shop', 6500, 'Hold ladle temperature, delay treatment', 3, 0], [6, 'EAF-1 (stop melting, no new power-on)', 'Melt shop', 29000, 'Finish current heat, no new heat in peak', 25, 0],
        [7, 'Rolling mill (stop after current billet)', 'Rolling mill', 6800, 'Hold billets in RHF at soak temperature', 9.5, 0],
        [8, 'CCM strands & mould cooling water', 'Melt shop', 900, 'Never shed while casting', 0, 1], [9, 'Cooling tower pumps & emergency water', 'Utilities', 1100, 'Never shed', 0, 1], [10, 'Melt shop EOT crane 50 t', 'Melt shop', 450, 'Never shed with a ladle on hook', 0, 1],
      ];
      for (const [priority, load_name, area, kw, action, impact, essential] of loads) insert('energy_load_plan', { priority, load_name, area, kw, action, impact_mt_per_hr: impact, essential });
    });
    // Last month's bills, recorded from the utility statements; Titas bill shows the usual pressure-correction gap.
    const month = prevMonth(monthOf(t));
    const { from, to } = monthRange(month);
    const pf = first > from ? first : from;
    const bills: [string, number][] = [['INC-132', 1.004], ['F-COL', 0.998], ['G-RHF', 1.026]];
    for (const [code, factor] of bills) {
      const units = r0(meterSum(code, pf, to) * factor);
      if (!units) continue;
      const m = one('SELECT * FROM energy_meters WHERE code = ?', code)!;
      const peak = r0(meterSum(code, pf, to, 'peak') * factor);
      const kva = one('SELECT MAX(max_kva) k FROM energy_readings WHERE meter_id = ? AND date BETWEEN ? AND ?', m.id, pf, to)!.k ?? 0;
      const e = expectedBill(m.provider, units, peak, kva, m.provider === 'PDB' ? 0.955 : 0);
      recordBill({ meter_code: code, month, period_from: pf, period_to: to, billed_units: units, billed_peak: peak, demand_kva: kva, billed_pf: m.provider === 'PDB' ? 0.955 : null, energy_charge: e.energy, demand_charge: e.demand, pf_penalty: e.pf_penalty, vat: e.vat, total: e.total, due_date: addDays(to, 20) }, u);
    }
    const pdb = one("SELECT id FROM energy_bills WHERE provider = 'PDB' ORDER BY id DESC");
    if (pdb) billAction(pdb.id, 'verify', {}, { username: 'accounts' });
  },
} satisfies ModuleDef;
