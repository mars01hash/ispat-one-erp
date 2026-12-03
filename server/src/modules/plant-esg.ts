// Module 37 — ESG, Carbon & Sustainability. Scope 1 (natural gas, electrodes, lime calcination, charge carbon, diesel) and
// Scope 2 (grid kWh × emission factor) from the core heat / rolling logs and the energy meters; tCO2 per MT liquid, billet
// and rebar; recycled content; per-dispatch embedded-emissions statement (CBAM-style); water, slag/dust utilisation;
// social KPIs (LTIFR, training hours, overtime and wage compliance); annual ESG data pack (CSV). All factors configurable.
import type { ModuleDef } from '../modules.ts';
import { all, one, run, insert, audit, nowIso, today, fiscalYear, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { setting as coreSetting } from '../services.ts';
import { defineRegister, regCreate } from '../registers.ts';
import { r1, r2, r3, U, addDays, monthOf, monthRange, prevMonth, realToday, csv, tableExists, prng } from './plant-common.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS esg_factors (key TEXT PRIMARY KEY, label TEXT, value REAL, unit TEXT, category TEXT, source TEXT, updated_by TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS esg_installation (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS esg_waste (month TEXT, stream TEXT, generated_t REAL, utilised_t REAL, route TEXT, updated_by TEXT, PRIMARY KEY (month, stream));
`;

const FACTORS: [key: string, label: string, value: number, unit: string, category: string, source: string][] = [
  ['grid_ef', 'Grid electricity emission factor', 0.62, 'kg CO₂/kWh', 'Scope 2', 'Bangladesh national grid (configurable; update annually)'],
  ['gas_ef', 'Natural gas', 1.92, 'kg CO₂/m³', 'Scope 1', 'IPCC 2006 default 56.1 t/TJ × 0.0343 GJ/m³'],
  ['electrode_ef', 'Graphite electrode consumption', 3.66, 'kg CO₂/kg', 'Scope 1', 'Stoichiometric C → CO₂ (44/12)'],
  ['lime_ef', 'Lime (CaO) calcination', 0.785, 'kg CO₂/kg', 'Scope 1', 'Stoichiometric CaCO₃ → CaO (process emission)'],
  ['carbon_ef', 'Charge / injection carbon', 3.3, 'kg CO₂/kg', 'Scope 1', '90 % fixed carbon × 44/12'],
  ['carbon_kg_per_t', 'Charge carbon norm', 10, 'kg/t liquid', 'Activity', 'Melt shop norm (no meter)'],
  ['diesel_l_per_t', 'Yard & mobile-equipment diesel', 0.9, 'L/t charge', 'Activity', 'Fuel log average'],
  ['diesel_ef', 'Diesel', 2.68, 'kg CO₂/L', 'Scope 1', 'IPCC 2006 default'],
  ['aux_melt_share', 'Share of utilities power allocated to melt shop', 0.6, 'fraction', 'Allocation', 'Engineering estimate'],
  ['slag_kg_per_t', 'EAF/LRF slag generation', 120, 'kg/t liquid', 'Environment', 'Slag yard weighbridge average'],
  ['dust_kg_per_t', 'Bag-filter dust generation', 15, 'kg/t liquid', 'Environment', 'Bag-filter hopper average'],
  ['water_m3_per_t', 'Water intensity (fallback when no meter)', 3, 'm³/t liquid', 'Environment', 'Used only without water meter readings'],
  ['min_wage_gross', 'Minimum gross wage benchmark (workers)', 12500, 'Tk/month', 'Social', 'Wage board benchmark — configurable'],
  ['max_ot_hours_day', 'Maximum overtime per day', 2, 'hours', 'Social', 'BLA s.100/108: 10 h/day total'],
];
export const f = (k: string) => Number(one('SELECT value FROM esg_factors WHERE key = ?', k)?.value ?? FACTORS.find((x) => x[0] === k)![2]);
const INSTALLATION: Record<string, string> = {
  installation_name: 'Meghna Demo Steel Mills Ltd. — Sitakunda Plant', address: 'Plot 12, Baro Kumira, Sitakunda, Chattogram', country: 'Bangladesh (BD)', unlocode: 'BD CGP',
  production_route: 'Electric arc furnace (scrap-based) → LRF → continuous casting → hot rolling with QT (TMT)', cn_code: '7214 20 00 — bars and rods of iron/non-alloy steel, hot-rolled, with deformations',
  operator_contact: 'Head of Sustainability, sustainability@example.com', methodology: 'Actual activity data per heat / rolling shift × configurable emission factors; Scope 2 from metered grid electricity',
};
const inst = () => ({ ...INSTALLATION, ...Object.fromEntries(all('SELECT key, value FROM esg_installation').map((x) => [x.key, x.value])) });
const VIRGIN = ['DRI', 'PIG'];

/* ───────────── Carbon accounting ───────────── */

const hasEnergy = () => tableExists('energy_readings') && !!one('SELECT id FROM energy_readings LIMIT 1');

/** Daily auxiliary power (kWh) from the energy meters, split melt / mill; zero when the energy module has no data. */
function auxByDate(from: string, to: string) {
  if (!hasEnergy()) return {} as Record<string, { melt: number; mill: number; colony: number; water: number; incomer: number; feeders: number }>;
  const rows = all('SELECT r.date, m.code, r.consumption FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE r.date BETWEEN ? AND ?', from, to);
  const out: Record<string, any> = {};
  const share = f('aux_melt_share');
  for (const r of rows) {
    const d = (out[r.date] ??= { melt: 0, mill: 0, colony: 0, water: 0, incomer: 0, feeders: 0 });
    if (r.code === 'F-CCM') d.melt += r.consumption;
    if (r.code === 'F-AUX') { d.melt += r.consumption * share; d.mill += r.consumption * (1 - share); }
    if (r.code === 'F-COL') d.colony += r.consumption;
    if (r.code === 'W-PLANT') d.water += r.consumption;
    if (r.code === 'INC-132') d.incomer += r.consumption;
    if (['F-EAF', 'F-LRF', 'F-CCM', 'F-MILL', 'F-AUX'].includes(r.code)) d.feeders += r.consumption;
  }
  return out;
}

/** Per-heat melt-shop emissions (kg CO₂), split direct / indirect. `auxPerT` = auxiliary kWh per t liquid on that day. */
function heatCo2(h: Row, auxPerT = 0) {
  const liq = h.liquid_kg / 1000;
  const charge = h.metallic_charge_kg / 1000;
  const direct = h.electrode_kg * f('electrode_ef') + h.lime_kg * f('lime_ef') + liq * f('carbon_kg_per_t') * f('carbon_ef') + charge * f('diesel_l_per_t') * f('diesel_ef');
  const indirect = ((h.kwh ?? 0) + (h.lrf_kwh ?? 0) + auxPerT * liq) * f('grid_ef');
  return { direct, indirect, electrode: h.electrode_kg * f('electrode_ef'), lime: h.lime_kg * f('lime_ef'), carbon: liq * f('carbon_kg_per_t') * f('carbon_ef'), diesel: charge * f('diesel_l_per_t') * f('diesel_ef') };
}
function shiftCo2(s: Row, auxPerT = 0) {
  const direct = s.gas_nm3 * f('gas_ef');
  const indirect = ((s.kwh ?? 0) + auxPerT * (s.fg_kg / 1000)) * f('grid_ef');
  return { direct, indirect };
}

export function carbon(from: string, to: string) {
  const aux = auxByDate(from, to);
  const heats = all('SELECT * FROM heats WHERE date BETWEEN ? AND ?', from, to);
  const shifts = all('SELECT * FROM rolling_shifts WHERE date BETWEEN ? AND ? AND fg_kg > 0', from, to);
  const liqByDay: Record<string, number> = {}, rebByDay: Record<string, number> = {};
  for (const h of heats) liqByDay[h.date] = (liqByDay[h.date] ?? 0) + h.liquid_kg / 1000;
  for (const s of shifts) rebByDay[s.date] = (rebByDay[s.date] ?? 0) + s.fg_kg / 1000;
  const days: Record<string, Row> = {};
  const day = (d: string) => (days[d] ??= { date: d, gas: 0, electrode: 0, lime: 0, carbon: 0, diesel: 0, s2_melt: 0, s2_mill: 0, s2_other: 0, melt_direct: 0, mill_direct: 0, liquid: 0, billet: 0, rebar: 0, billet_rolled: 0 });
  for (const h of heats) {
    const c = heatCo2(h, liqByDay[h.date] ? (aux[h.date]?.melt ?? 0) / liqByDay[h.date] : 0);
    const x = day(h.date);
    x.electrode += c.electrode; x.lime += c.lime; x.carbon += c.carbon; x.diesel += c.diesel; x.s2_melt += c.indirect; x.melt_direct += c.direct;
    x.liquid += h.liquid_kg / 1000; x.billet += h.billet_kg / 1000;
  }
  for (const s of shifts) {
    const c = shiftCo2(s, rebByDay[s.date] ? (aux[s.date]?.mill ?? 0) / rebByDay[s.date] : 0);
    const x = day(s.date);
    x.gas += c.direct; x.mill_direct += c.direct; x.s2_mill += c.indirect; x.rebar += s.fg_kg / 1000; x.billet_rolled += s.billet_kg / 1000;
  }
  for (const [d, a] of Object.entries(aux)) {
    const x = day(d);
    x.s2_other += (a.colony + Math.max(0, a.incomer - a.feeders)) * f('grid_ef'); // colony + transformer losses: reported, not allocated to product
  }
  const series = Object.values(days).sort((a, b) => (a.date < b.date ? -1 : 1)).map((x) => {
    const melt = x.melt_direct + x.s2_melt, mill = x.mill_direct + x.s2_mill;
    const perBillet = x.billet ? melt / x.billet : null;
    return {
      date: x.date, liquid_mt: r1(x.liquid), rebar_mt: r1(x.rebar), scope1_t: r2((x.melt_direct + x.mill_direct) / 1000), scope2_t: r2((x.s2_melt + x.s2_mill + x.s2_other) / 1000),
      t_per_t_liquid: x.liquid ? r3(melt / x.liquid / 1000) : null, t_per_t_billet: perBillet == null ? null : r3(perBillet / 1000),
      t_per_t_rebar: x.rebar && perBillet != null ? r3(((perBillet * x.billet_rolled) / x.rebar + mill / x.rebar) / 1000) : null,
    };
  });
  const T = Object.values(days).reduce((a, x) => { for (const k of Object.keys(x)) if (k !== 'date') a[k] = (a[k] ?? 0) + x[k]; return a; }, {} as Row);
  const melt = (T.melt_direct ?? 0) + (T.s2_melt ?? 0), mill = (T.mill_direct ?? 0) + (T.s2_mill ?? 0);
  const perBillet = T.billet ? melt / T.billet : 0;
  const perRebarDirect = T.rebar ? ((T.melt_direct / (T.billet || 1)) * T.billet_rolled + T.mill_direct) / T.rebar : 0;
  const perRebarIndirect = T.rebar ? ((T.s2_melt / (T.billet || 1)) * T.billet_rolled + T.s2_mill) / T.rebar : 0;
  return {
    from, to, energy_meters_used: hasEnergy(),
    totals: {
      scope1_t: r1(((T.melt_direct ?? 0) + (T.mill_direct ?? 0)) / 1000), scope2_t: r1(((T.s2_melt ?? 0) + (T.s2_mill ?? 0) + (T.s2_other ?? 0)) / 1000),
      liquid_mt: r1(T.liquid ?? 0), billet_mt: r1(T.billet ?? 0), rebar_mt: r1(T.rebar ?? 0),
      t_per_t_liquid: T.liquid ? r3(melt / T.liquid / 1000) : null, t_per_t_billet: T.billet ? r3(perBillet / 1000) : null,
      t_per_t_rebar: T.rebar ? r3(perRebarDirect / 1000 + perRebarIndirect / 1000) : null, rebar_direct_t_per_t: T.rebar ? r3(perRebarDirect / 1000) : null, rebar_indirect_t_per_t: T.rebar ? r3(perRebarIndirect / 1000) : null,
    },
    breakdown: [
      { source: 'Natural gas (RHF)', scope: 1, t: r1((T.gas ?? 0) / 1000) }, { source: 'Graphite electrodes', scope: 1, t: r1((T.electrode ?? 0) / 1000) },
      { source: 'Lime calcination', scope: 1, t: r1((T.lime ?? 0) / 1000) }, { source: 'Charge / injection carbon', scope: 1, t: r1((T.carbon ?? 0) / 1000) },
      { source: 'Diesel (yard & mobile)', scope: 1, t: r1((T.diesel ?? 0) / 1000) }, { source: 'Grid power — melt shop', scope: 2, t: r1((T.s2_melt ?? 0) / 1000) },
      { source: 'Grid power — rolling mill', scope: 2, t: r1((T.s2_mill ?? 0) / 1000) }, { source: 'Grid power — colony, offices & losses', scope: 2, t: r1((T.s2_other ?? 0) / 1000) },
    ],
    series,
  };
}

/** Recycled (scrap-based) metallic content: external + home scrap vs DRI / pig iron (virgin). */
export function recycled(from: string, to: string) {
  const rows = all('SELECT g.code, SUM(c.weight_kg) kg FROM heat_charges c JOIN scrap_grades g ON g.id = c.scrap_grade_id JOIN heats h ON h.id = c.heat_id WHERE h.date BETWEEN ? AND ? GROUP BY g.code', from, to);
  const tot = rows.reduce((s, r) => s + r.kg, 0), virgin = rows.filter((r) => VIRGIN.includes(r.code)).reduce((s, r) => s + r.kg, 0), home = rows.find((r) => r.code === 'RET')?.kg ?? 0;
  return {
    recycled_pct: tot ? r1(((tot - virgin) / tot) * 100) : null, post_consumer_pct: tot - home ? r1(((tot - virgin - home) / (tot - home)) * 100) : null,
    by_grade: rows.map((r) => ({ code: r.code, mt: r1(r.kg / 1000), share_pct: tot ? r1((r.kg / tot) * 100) : 0, virgin: VIRGIN.includes(r.code) })),
  };
}

function environment(from: string, to: string) {
  const liq = (one('SELECT COALESCE(SUM(liquid_kg),0)/1000.0 v FROM heats WHERE date BETWEEN ? AND ?', from, to)!.v as number);
  const water = hasEnergy() ? (one("SELECT COALESCE(SUM(r.consumption),0) v FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE m.code = 'W-PLANT' AND r.date BETWEEN ? AND ?", from, to)!.v as number) : 0;
  const waterM3 = water || liq * f('water_m3_per_t');
  const scale = (one('SELECT COALESCE(SUM(scale_loss_kg),0)/1000.0 v FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!.v as number);
  const logged = all('SELECT stream, SUM(generated_t) g, SUM(utilised_t) u FROM esg_waste WHERE month BETWEEN ? AND ? GROUP BY stream', monthOf(from), monthOf(to));
  const lg = Object.fromEntries(logged.map((x) => [x.stream, x]));
  const est = { 'EAF slag': (liq * f('slag_kg_per_t')) / 1000, 'Bag-filter dust': (liq * f('dust_kg_per_t')) / 1000, 'Mill scale': scale };
  const waste = Object.entries(est).map(([stream, e]) => {
    const g = lg[stream]?.g ?? e, u = lg[stream]?.u ?? null;
    return { stream, generated_t: r1(g), utilised_t: u == null ? null : r1(u), utilisation_pct: u == null || !g ? null : r1((u / g) * 100), basis: lg[stream] ? 'logged' : 'estimated (no log yet)' };
  });
  return { water_m3: Math.round(waterM3), water_m3_per_t: liq ? r2(waterM3 / liq) : null, water_basis: water ? 'metered' : 'factor', waste };
}

function social(from: string, to: string) {
  const out: Row = { ltifr: null, lti: null, man_hours: null, training_hours: 0, ot_compliance_pct: null, wage_compliance_pct: null, headcount: null, women_pct: null };
  const hr = tableExists('hr_attendance') && !!one('SELECT id FROM hr_attendance LIMIT 1');
  let mh = 0;
  if (hr) {
    const a = one("SELECT COALESCE(SUM(hours),0) h, COUNT(*) FILTER (WHERE status = 'P') p, COUNT(*) FILTER (WHERE status = 'P' AND ot_hours > ?) over FROM hr_attendance WHERE date BETWEEN ? AND ?", f('max_ot_hours_day'), from, to)!;
    mh = a.h;
    out.man_hours = Math.round(a.h);
    out.ot_compliance_pct = a.p ? r1(((a.p - a.over) / a.p) * 100) : null;
    const w = one("SELECT COUNT(*) n, COUNT(*) FILTER (WHERE basic + house_rent + medical + conveyance + food >= ?) ok FROM hr_employees WHERE status = 'active' AND category = 'worker'", f('min_wage_gross'))!;
    out.wage_compliance_pct = w.n ? r1((w.ok / w.n) * 100) : null;
    const hc = one("SELECT COUNT(*) n, COUNT(*) FILTER (WHERE gender = 'F') women FROM hr_employees WHERE status = 'active'")!;
    out.headcount = hc.n; out.women_pct = hc.n ? r1((hc.women / hc.n) * 100) : null;
  }
  if (tableExists('reg_hse_incidents')) {
    const lti = one("SELECT COUNT(*) n FROM reg_hse_incidents WHERE type = 'Lost time injury' AND occurred_at BETWEEN ? AND ?", from, to)!.n as number;
    out.lti = lti;
    if (mh) out.ltifr = r2((lti * 1_000_000) / mh);
    out.lost_days = one("SELECT COALESCE(SUM(days_lost),0) n FROM reg_hse_incidents WHERE occurred_at BETWEEN ? AND ?", from, to)!.n;
  }
  out.training_hours = r1(one('SELECT COALESCE(SUM(participants * hours),0) h FROM reg_esg_training WHERE date BETWEEN ? AND ?', from, to)!.h);
  out.training_hours_per_employee = out.headcount ? r2(out.training_hours / out.headcount) : null;
  return out;
}

/* ───────────── Per-dispatch embedded emissions ───────────── */

export function dispatchReport(id: number) {
  const d = one(`SELECT d.*, o.no do_no, c.name customer, c.code customer_code, c.district FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id WHERE d.id = ?`, id);
  if (!d) throw new AppError('Dispatch not found', 404);
  const bundles = all('SELECT * FROM bundles WHERE dispatch_id = ?', id);
  if (!bundles.length) throw new AppError('No bundles on this dispatch');
  const dates = [...new Set([...all(`SELECT DISTINCT h.date FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE b.dispatch_id = ?`, id), ...all('SELECT DISTINCT r.date FROM bundles b JOIN rolling_shifts r ON r.id = b.rolling_shift_id WHERE b.dispatch_id = ?', id)].map((x) => x.date))].sort();
  const aux = auxByDate(dates[0], dates[dates.length - 1]);
  const liqDay = Object.fromEntries(all(`SELECT date, SUM(liquid_kg)/1000.0 v FROM heats WHERE date IN (${dates.map(() => '?').join(',')}) GROUP BY date`, ...dates).map((x) => [x.date, x.v]));
  const rebDay = Object.fromEntries(all(`SELECT date, SUM(fg_kg)/1000.0 v FROM rolling_shifts WHERE date IN (${dates.map(() => '?').join(',')}) GROUP BY date`, ...dates).map((x) => [x.date, x.v]));
  const groups: Record<string, Row> = {};
  for (const b of bundles) {
    const k = `${b.heat_id}|${b.rolling_shift_id}`;
    (groups[k] ??= { heat_id: b.heat_id, rs_id: b.rolling_shift_id, size_mm: b.size_mm, kg: 0, bundles: 0 });
    groups[k].kg += b.actual_kg; groups[k].bundles++;
  }
  let dir = 0, ind = 0, kg = 0, recNum = 0;
  const lines = Object.values(groups).map((g) => {
    const h = one('SELECT * FROM heats WHERE id = ?', g.heat_id)!;
    const s = one('SELECT * FROM rolling_shifts WHERE id = ?', g.rs_id)!;
    const hc = heatCo2(h, liqDay[h.date] ? (aux[h.date]?.melt ?? 0) / liqDay[h.date] : 0);
    const sc = shiftCo2(s, rebDay[s.date] ? (aux[s.date]?.mill ?? 0) / rebDay[s.date] : 0);
    const billetPerRebar = s.billet_kg / s.fg_kg;
    const dPerT = ((hc.direct / (h.billet_kg / 1000)) * billetPerRebar + sc.direct / (s.fg_kg / 1000)) / 1000;
    const iPerT = ((hc.indirect / (h.billet_kg / 1000)) * billetPerRebar + sc.indirect / (s.fg_kg / 1000)) / 1000;
    const ch = all('SELECT g.code, c.weight_kg FROM heat_charges c JOIN scrap_grades g ON g.id = c.scrap_grade_id WHERE c.heat_id = ?', h.id);
    const chT = ch.reduce((a, c) => a + c.weight_kg, 0);
    const rec = chT ? (ch.filter((c) => !VIRGIN.includes(c.code)).reduce((a, c) => a + c.weight_kg, 0) / chT) * 100 : 0;
    dir += dPerT * g.kg; ind += iPerT * g.kg; kg += g.kg; recNum += rec * g.kg;
    return { heat_no: h.heat_no, heat_date: h.date, rolling_no: s.no, rolling_date: s.date, size_mm: g.size_mm, bundles: g.bundles, mt: r3(g.kg / 1000), direct_t_per_t: r3(dPerT), indirect_t_per_t: r3(iPerT), total_t_per_t: r3(dPerT + iPerT), recycled_pct: r1(rec) };
  });
  return {
    installation: inst(), dispatch: { id: d.id, no: d.no, date: d.date, do_no: d.do_no, customer: d.customer, customer_code: d.customer_code, destination: d.district, vehicle_no: d.vehicle_no, mushak_no: d.mushak_no, net_kg: d.net_kg, bundle_kg: d.bundle_kg },
    period: { from: dates[0], to: dates[dates.length - 1] }, quantity_t: r3(kg / 1000), lines,
    specific: { direct_t_per_t: r3(dir / kg), indirect_t_per_t: r3(ind / kg), total_t_per_t: r3((dir + ind) / kg) },
    embedded: { direct_t: r3(dir / 1000), indirect_t: r3(ind / 1000), total_t: r3((dir + ind) / 1000) },
    recycled_pct: r1(recNum / kg), factors: all('SELECT key, label, value, unit, source FROM esg_factors ORDER BY rowid'), generated_at: nowIso(),
  };
}

/* ───────────── Annual data pack ───────────── */

export function dataPack(fy: string) {
  if (!/^\d{4}-\d{2}$/.test(fy)) throw new AppError('Fiscal year must look like 2026-27');
  const y = +fy.slice(0, 4);
  const from = `${y}-07-01`, to0 = `${y + 1}-06-30`, to = to0 > today() ? today() : to0;
  const c = carbon(from, to), rc = recycled(from, to), env = environment(from, to), soc = social(from, to);
  const rows: Row[] = [];
  const add = (category: string, metric: string, value: any, unit: string, source: string) => rows.push({ fiscal_year: fy, period_from: from, period_to: to, category, metric, value: value ?? '', unit, source });
  add('Production', 'Liquid steel', c.totals.liquid_mt, 't', 'Heat logs'); add('Production', 'Billets cast', c.totals.billet_mt, 't', 'Heat logs'); add('Production', 'TMT rebar rolled', c.totals.rebar_mt, 't', 'Rolling shift reports');
  add('Climate', 'Scope 1 emissions', c.totals.scope1_t, 't CO₂', 'Activity × factors'); add('Climate', 'Scope 2 emissions (location-based)', c.totals.scope2_t, 't CO₂', c.energy_meters_used ? 'Metered grid kWh × grid factor' : 'Heat/mill kWh × grid factor');
  for (const b of c.breakdown) add('Climate', `— ${b.source} (Scope ${b.scope})`, b.t, 't CO₂', 'Activity × factors');
  add('Climate', 'Intensity — liquid steel', c.totals.t_per_t_liquid, 't CO₂/t', 'Melt shop boundary'); add('Climate', 'Intensity — billet', c.totals.t_per_t_billet, 't CO₂/t', 'Melt shop + CCM');
  add('Climate', 'Intensity — rebar (cradle-to-gate, own operations)', c.totals.t_per_t_rebar, 't CO₂/t', 'Melt + mill');
  add('Materials', 'Recycled metallic content', rc.recycled_pct, '%', 'Heat charge records'); add('Materials', 'Post-consumer scrap content (excl. home scrap)', rc.post_consumer_pct, '%', 'Heat charge records');
  add('Environment', 'Water withdrawal', env.water_m3, 'm³', env.water_basis); add('Environment', 'Water intensity', env.water_m3_per_t, 'm³/t liquid', env.water_basis);
  for (const w of env.waste) { add('Environment', `${w.stream} generated`, w.generated_t, 't', w.basis); add('Environment', `${w.stream} utilisation`, w.utilisation_pct, '%', w.basis); }
  add('Social', 'Headcount (active)', soc.headcount, 'persons', 'HR master'); add('Social', 'Women in workforce', soc.women_pct, '%', 'HR master');
  add('Social', 'Man-hours worked', soc.man_hours, 'h', 'Attendance'); add('Social', 'Lost-time injuries', soc.lti, 'count', 'HSE incident register'); add('Social', 'LTIFR', soc.ltifr, 'per 1,000,000 h', 'HSE + attendance');
  add('Social', 'Training hours', soc.training_hours, 'h', 'Training register'); add('Social', 'Overtime within legal daily limit', soc.ot_compliance_pct, '% of shifts', 'Attendance');
  add('Social', 'Workers at or above wage benchmark', soc.wage_compliance_pct, '%', 'Payroll master');
  for (const x of all('SELECT * FROM esg_factors ORDER BY rowid')) add('Factors', x.label, x.value, x.unit, x.source);
  return csv(rows);
}

export default {
  id: 'esg',
  title: 'ESG, Carbon & Sustainability',
  order: 64,
  access: { hse: 'w', energy: 'w', sales_head: 'r', dispatch: 'r', ppc: 'r' },
  schema: SCHEMA,
  init() {
    defineRegister({
      key: 'esg_training', title: 'Training log', module: 'esg', numbering: 'TRN',
      description: 'Safety, skills and compliance training sessions (feeds training-hours KPI).',
      fields: [
        { k: 'topic', label: 'Topic', type: 'text', required: true },
        { k: 'date', label: 'Date', type: 'date', required: true },
        { k: 'department', label: 'Department', type: 'select', options: ['Melt shop', 'CCM', 'Rolling mill', 'Maintenance', 'Quality control', 'Stores & yard', 'Admin, HR & Accounts', 'Sales & dispatch', 'Security', 'All'] },
        { k: 'category', label: 'Category', type: 'select', options: ['Safety', 'Technical skills', 'Environment', 'Compliance / ethics', 'Crane & lifting', 'First aid / fire'] },
        { k: 'participants', label: 'Participants', type: 'number', required: true },
        { k: 'hours', label: 'Hours per participant', type: 'number', required: true },
        { k: 'trainer', label: 'Trainer', type: 'text' },
      ],
      hooks: { beforeSave: (d) => { if (d.participants != null && !(d.participants > 0)) throw new AppError('Participants must be positive'); if (d.hours != null && !(d.hours > 0 && d.hours <= 80)) throw new AppError('Hours must be between 0 and 80'); } },
    });
  },
  routes(api) {
    const r = allow('esg', 'r'), w = allow('esg', 'w');
    const range = (q: any) => ({ from: String(q.from || addDays(today(), -29)), to: String(q.to || today()) });
    api.get('/esg/overview', r, (req, res) => {
      const { from, to } = range(req.query);
      res.json({ ...carbon(from, to), recycled: recycled(from, to), environment: environment(from, to), social: social(from, to), installation: inst() });
    });
    api.get('/esg/factors', r, (_req, res) => res.json(all('SELECT * FROM esg_factors ORDER BY rowid')));
    api.put('/esg/factors/:key', w, (req, res) => {
      const x = one('SELECT * FROM esg_factors WHERE key = ?', req.params.key);
      if (!x) throw new AppError('Unknown factor', 404);
      const v = Number(req.body.value);
      if (!(v >= 0) || !Number.isFinite(v)) throw new AppError('Value must be zero or more');
      if (x.unit === 'fraction' && v > 1) throw new AppError('A fraction must be between 0 and 1');
      run('UPDATE esg_factors SET value = ?, source = COALESCE(?, source), updated_by = ?, updated_at = ? WHERE key = ?', v, req.body.source ?? null, U(req).username, nowIso(), x.key);
      audit(U(req).username, 'esg_factor', x.key, 'updated', { value: x.value }, { value: v, source: req.body.source });
      res.json(one('SELECT * FROM esg_factors WHERE key = ?', x.key));
    });
    api.get('/esg/installation', r, (_req, res) => res.json(inst()));
    api.put('/esg/installation', w, (req, res) => {
      for (const [k, v] of Object.entries(req.body ?? {})) {
        if (!(k in INSTALLATION)) continue;
        if (!String(v).trim()) throw new AppError(`${k.replace(/_/g, ' ')} cannot be blank`);
        run('INSERT OR REPLACE INTO esg_installation (key, value) VALUES (?, ?)', k, String(v).trim());
      }
      audit(U(req).username, 'esg_installation', null, 'updated', undefined, req.body);
      res.json(inst());
    });
    api.get('/esg/waste', r, (_req, res) => res.json(all('SELECT * FROM esg_waste ORDER BY month DESC, stream')));
    api.post('/esg/waste', w, (req, res) => {
      const d = req.body ?? {};
      monthRange(String(d.month));
      if (!['EAF slag', 'Bag-filter dust', 'Mill scale'].includes(d.stream)) throw new AppError('Select the waste stream');
      if (!(+d.generated_t >= 0) || !(+d.utilised_t >= 0) || +d.utilised_t > +d.generated_t * 1.5) throw new AppError('Tonnages must be zero or more (utilised can include stock drawn down, up to 150 %)');
      run('INSERT OR REPLACE INTO esg_waste (month, stream, generated_t, utilised_t, route, updated_by) VALUES (?,?,?,?,?,?)', d.month, d.stream, +d.generated_t, +d.utilised_t, d.route ?? null, U(req).username);
      audit(U(req).username, 'esg_waste', `${d.month}/${d.stream}`, 'logged', undefined, d);
      res.json({ ok: true });
    });
    api.get('/esg/dispatches', r, (req, res) => res.json(all(`SELECT d.id, d.no, d.date, d.vehicle_no, d.bundle_kg, c.name customer, c.district FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id
      WHERE d.status = 'completed' ${req.query.q ? 'AND (d.no LIKE ? OR c.name LIKE ?)' : ''} ORDER BY d.id DESC LIMIT 100`, ...(req.query.q ? [`%${req.query.q}%`, `%${req.query.q}%`] : []))));
    api.get('/esg/dispatch/:id', r, (req, res) => res.json(dispatchReport(+req.params.id)));
    api.get('/esg/datapack.csv', r, (req, res) => {
      const fy = String(req.query.fy || fiscalYear());
      const out = dataPack(fy);
      audit(U(req).username, 'esg_datapack', fy, 'exported');
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="esg-data-pack-${fy}.csv"`);
      res.send(out);
    });
  },
  dashboard() {
    const t = today();
    const now = carbon(addDays(t, -7), addDays(t, -1)).totals.t_per_t_rebar, before = carbon(addDays(t, -28), addDays(t, -8)).totals.t_per_t_rebar;
    if (now && before && now > before * 1.05) return { alerts: [{ level: 'info', text: `Carbon intensity up ${r1(((now - before) / before) * 100)}% this week (${now} t CO₂/t rebar)`, link: '/esg' }] };
    return { alerts: [] };
  },
  seed() {
    const t = realToday();
    const grid = coreSetting('grid_ef_kg_per_kwh', 0.62);
    for (const [key, label, value, unit, category, source] of FACTORS) run('INSERT OR IGNORE INTO esg_factors (key, label, value, unit, category, source, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?)', key, label, key === 'grid_ef' ? grid : value, unit, category, source, 'system', nowIso());
    const m1 = prevMonth(monthOf(t)), { from, to } = monthRange(m1);
    const liq = (one('SELECT COALESCE(SUM(liquid_kg),0)/1000.0 v FROM heats WHERE date BETWEEN ? AND ?', from, to)!.v as number);
    const scale = (one('SELECT COALESCE(SUM(scale_loss_kg),0)/1000.0 v FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!.v as number);
    const waste: [string, number, number, string][] = [
      ['EAF slag', (liq * 118) / 1000, 0.86, 'Crushed & sold as road-base aggregate (metal recovered by magnet)'], ['Bag-filter dust', (liq * 14.5) / 1000, 0.32, 'Zinc recovery (export) / secured landfill'],
      ['Mill scale', scale, 1.0, 'Sold to sinter plant / cement'],
    ];
    for (const [stream, g, u, route] of waste) if (g > 0) run('INSERT OR REPLACE INTO esg_waste (month, stream, generated_t, utilised_t, route, updated_by) VALUES (?,?,?,?,?,?)', m1, stream, r1(g), r1(g * u), route, 'hse');
    const rnd = prng(37);
    const u = { username: 'hse', role: 'hse' };
    const topics: [string, string, string, number, number][] = [
      ['Hot-work & ladle handling safety', 'Melt shop', 'Safety', 32, 2], ['LOTO refresher', 'Maintenance', 'Safety', 16, 3], ['EOT crane operator certification', 'Stores & yard', 'Crane & lifting', 8, 8],
      ['Cobble & guide change safe practice', 'Rolling mill', 'Technical skills', 36, 2], ['Fire drill & extinguisher use', 'All', 'First aid / fire', 120, 1], ['Anti-harassment & grievance policy', 'Admin, HR & Accounts', 'Compliance / ethics', 20, 1.5],
      ['Bag-filter operation & dust handling', 'Melt shop', 'Environment', 12, 2], ['First aid at work', 'Security', 'First aid / fire', 10, 4],
    ];
    for (const [topic, department, category, participants, hours] of topics) regCreate('esg_training', { topic, department, category, participants, hours, date: addDays(t, -Math.floor(rnd() * 55) - 1), trainer: category === 'Safety' ? 'HSE Officer' : 'External trainer' }, u);
  },
} satisfies ModuleDef;
