// Module 18 — Product costing extras: configurable standard cost per stage, monthly actual-vs-standard variance analysis
// (price, usage, yield) from core heats / rolling shifts, a what-if scenario simulator and break-even analysis.
// The core Finance screen keeps the actual cost per MT; this module adds the standard-costing layer on top of it.
import type { ModuleDef } from '../modules.ts';
import { allow } from '../auth.ts';
import { all, one, run, update, audit, nowIso, today, AppError, type Row } from '../db.ts';
import { r2, U, q, isPeriod, monthEnd, addMonths, type FUser } from './finance-lib.ts';

// stage, element, label, uom, std qty per MT of stage output, std price per uom, variance label for quantity
const STANDARDS: [string, string, string, string, number, number, string][] = [
  ['melt', 'scrap', 'Metallic charge (scrap mix)', 'MT', 1.145, 57000, 'yield'],
  ['melt', 'power', 'Power — EAF + LRF', 'kWh', 590, 11.0, 'usage'],
  ['melt', 'electrode', 'Graphite electrodes', 'kg', 1.9, 500, 'usage'],
  ['melt', 'oxygen', 'Oxygen', 'Nm³', 32, 27, 'usage'],
  ['melt', 'lime', 'Lime & fluxes', 'kg', 42, 14, 'usage'],
  ['melt', 'conversion', 'Melt-shop labour & overhead', 'MT liquid', 1.1, 3100, 'efficiency'],
  ['mill', 'billet', 'Billets charged', 'MT', 1.045, 0, 'yield'],
  ['mill', 'gas', 'Reheating furnace gas', 'Nm³', 30, 30, 'usage'],
  ['mill', 'power', 'Mill power', 'kWh', 115, 11.0, 'usage'],
  ['mill', 'conversion', 'Mill labour & overhead', 'MT FG', 1, 2500, 'efficiency'],
  ['mill', 'credit', 'End-cut & miss-roll credit (at return-scrap value)', 'MT', -0.03, 52000, 'yield'],
];
// Actual input prices until stores / utility bills feed them (configurable).
const PARAMS: [string, string, number][] = [
  ['act_power_tariff', 'Actual power tariff (BDT/kWh)', 11.5], ['act_electrode_price', 'Actual electrode price (BDT/kg)', 520], ['act_oxygen_price', 'Actual oxygen price (BDT/Nm³)', 28],
  ['act_lime_price', 'Actual lime price (BDT/kg)', 14], ['act_gas_price', 'Actual gas price (BDT/Nm³)', 31], ['act_melt_conv', 'Actual melt conversion (BDT/MT liquid)', 3200],
  ['act_mill_conv', 'Actual mill conversion (BDT/MT FG)', 2600], ['return_scrap_value', 'Return-scrap credit (BDT/MT)', 52000],
  ['fixed_cost_month', 'Fixed costs per month if GL has none (BDT)', 6_50_00_000], ['import_scrap_usd', 'Imported HMS 80:20 CFR (USD/MT)', 395],
  ['fx_rate', 'Exchange rate (BDT/USD)', 122], ['import_share_pct', 'Imported share of scrap mix (%)', 35],
];
export const param = (k: string) => Number(one('SELECT value FROM cost_params WHERE key = ?', k)?.value ?? PARAMS.find((p) => p[0] === k)?.[2] ?? 0);
const std = (stage: string) => all('SELECT * FROM cost_standards WHERE stage = ? AND active = 1 ORDER BY id', stage);

export function standardCost() {
  const melt = std('melt').map((s) => ({ ...s, cost: r2(s.std_qty * s.std_price) }));
  const billet = r2(melt.reduce((t, s) => t + s.cost, 0));
  const mill = std('mill').map((s) => { const price = s.element === 'billet' ? billet : s.std_price; return { ...s, std_price: price, cost: r2(s.std_qty * price) }; });
  return { melt, mill, billet_per_mt: billet, rebar_per_mt: r2(mill.reduce((t, s) => t + s.cost, 0)) };
}

type Line = { element: string; label: string; uom: string; basis: string; act_qty: number; std_qty: number; act_price: number; std_price: number };
const finish = (l: Line) => {
  const act_cost = r2(l.act_qty * l.act_price), std_cost = r2(l.std_qty * l.std_price);
  return { ...l, act_qty: r2(l.act_qty), std_qty: r2(l.std_qty), act_price: r2(l.act_price), std_price: r2(l.std_price), act_cost, std_cost,
    price_var: r2((l.act_price - l.std_price) * l.act_qty), qty_var: r2((l.act_qty - l.std_qty) * l.std_price), total_var: r2(act_cost - std_cost) };
};

/** Actual vs standard for one month. Positive variance = adverse (cost above standard). */
export function variance(period: string) {
  if (!isPeriod(period)) throw new AppError('Period must be YYYY-MM');
  const from = `${period}-01`, to = monthEnd(period);
  const sc = standardCost();
  const h = one(`SELECT COUNT(*) n, COALESCE(SUM(billet_kg),0)/1000.0 billet, COALESCE(SUM(metallic_charge_kg),0)/1000.0 metallic, COALESCE(SUM(liquid_kg),0)/1000.0 liquid,
      COALESCE(SUM(kwh + COALESCE(lrf_kwh,0)),0) kwh, COALESCE(SUM(electrode_kg),0) electrode, COALESCE(SUM(oxygen_nm3),0) oxygen, COALESCE(SUM(lime_kg),0) lime
    FROM heats WHERE date BETWEEN ? AND ?`, from, to)!;
  const scrapCost = one('SELECT COALESCE(SUM(c.weight_kg * c.rate_per_mt),0)/1000.0 v FROM heat_charges c JOIN heats h ON h.id = c.heat_id WHERE h.date BETWEEN ? AND ?', from, to)!.v;
  const ms = Object.fromEntries(sc.melt.map((s) => [s.element, s]));
  const melt: ReturnType<typeof finish>[] = [];
  if (h.billet > 0) {
    const out = h.billet;
    const m = (el: string, act_qty: number, act_price: number) => ms[el] && melt.push(finish({ element: el, label: ms[el].label, uom: ms[el].uom, basis: ms[el].variance_label, act_qty, std_qty: ms[el].std_qty * out, act_price, std_price: ms[el].std_price }));
    m('scrap', h.metallic, h.metallic ? scrapCost / h.metallic : 0);
    m('power', h.kwh, param('act_power_tariff'));
    m('electrode', h.electrode, param('act_electrode_price'));
    m('oxygen', h.oxygen, param('act_oxygen_price'));
    m('lime', h.lime, param('act_lime_price'));
    m('conversion', h.liquid, param('act_melt_conv'));
  }
  const rs = one(`SELECT COUNT(*) n, COALESCE(SUM(fg_kg),0)/1000.0 fg, COALESCE(SUM(billet_kg),0)/1000.0 billet, COALESCE(SUM(gas_nm3),0) gas, COALESCE(SUM(kwh),0) kwh,
      COALESCE(SUM(end_cut_kg + missroll_kg),0)/1000.0 credit FROM rolling_shifts WHERE date BETWEEN ? AND ?`, from, to)!;
  const billetCost = one(`SELECT COALESCE(SUM(s.qty_out_kg * s.rate_per_mt),0)/1000.0 v FROM stock_ledger s JOIN rolling_shifts r ON r.no = s.doc_no
    WHERE s.doc_type = 'RS' AND s.kind = 'billet' AND r.date BETWEEN ? AND ?`, from, to)!.v;
  const mls = Object.fromEntries(sc.mill.map((s) => [s.element, s]));
  const mill: ReturnType<typeof finish>[] = [];
  if (rs.fg > 0) {
    const out = rs.fg;
    const m = (el: string, act_qty: number, act_price: number) => mls[el] && mill.push(finish({ element: el, label: mls[el].label, uom: mls[el].uom, basis: mls[el].variance_label, act_qty, std_qty: mls[el].std_qty * out, act_price, std_price: mls[el].std_price }));
    m('billet', rs.billet, rs.billet ? billetCost / rs.billet : 0);
    m('gas', rs.gas, param('act_gas_price'));
    m('power', rs.kwh, param('act_power_tariff'));
    m('conversion', rs.fg, param('act_mill_conv'));
    m('credit', -rs.credit, param('return_scrap_value'));
  }
  const tot = (a: ReturnType<typeof finish>[], k: 'act_cost' | 'std_cost' | 'price_var' | 'qty_var' | 'total_var') => r2(a.reduce((t, x) => t + x[k], 0));
  const stage = (lines: ReturnType<typeof finish>[], output: number) => ({
    lines, output_mt: r2(output), act_cost: tot(lines, 'act_cost'), std_cost: tot(lines, 'std_cost'), price_var: tot(lines, 'price_var'), qty_var: tot(lines, 'qty_var'), total_var: tot(lines, 'total_var'),
    act_per_mt: output ? r2(tot(lines, 'act_cost') / output) : null, std_per_mt: output ? r2(tot(lines, 'std_cost') / output) : null,
  });
  return {
    period, heats: h.n, shifts: rs.n, standards: { billet_per_mt: sc.billet_per_mt, rebar_per_mt: sc.rebar_per_mt },
    melt: { ...stage(melt, h.billet), melt_yield_pct: h.metallic ? r2((h.billet / h.metallic) * 100) : null, std_yield_pct: ms.scrap ? r2(100 / ms.scrap.std_qty) : null },
    mill: { ...stage(mill, rs.fg), mill_yield_pct: rs.billet ? r2((rs.fg / rs.billet) * 100) : null, std_yield_pct: mls.billet ? r2(100 / mls.billet.std_qty) : null },
  };
}

/** Recent actuals used as the simulator's starting point. */
export function baseline() {
  const to = today(), from = new Date(Date.parse(to) - 30 * 86400_000).toISOString().slice(0, 10);
  const sc = standardCost();
  const h = one('SELECT COALESCE(SUM(billet_kg),0) b, COALESCE(SUM(metallic_charge_kg),0) m, COALESCE(SUM(kwh + COALESCE(lrf_kwh,0)),0) kwh FROM heats WHERE date BETWEEN ? AND ?', from, to)!;
  const scrap = one('SELECT COALESCE(SUM(c.weight_kg * c.rate_per_mt) / NULLIF(SUM(c.weight_kg),0),0) r FROM heat_charges c JOIN heats h ON h.id = c.heat_id WHERE h.date BETWEEN ? AND ?', from, to)!.r;
  const rs = one('SELECT COALESCE(SUM(fg_kg),0) fg, COALESCE(SUM(billet_kg),0) b FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!;
  const sales = one("SELECT COALESCE(SUM(amount),0) v, COALESCE(SUM(bundle_kg),0) kg FROM dispatches WHERE status = 'completed' AND date BETWEEN ? AND ?", from, to)!;
  const lastP = addMonths(to.slice(0, 7), -1);
  const fixedGl = one(`SELECT COALESCE(SUM(l.debit - l.credit),0) v FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id JOIN gl_accounts a ON a.code = l.account_code
    WHERE a.type = 'expense' AND a.code NOT IN ('5100','5110','5950') AND substr(j.date,1,7) = ?`, lastP)!.v;
  const share = param('import_share_pct');
  const localPrice = share < 100 ? (scrap - (share / 100) * param('import_scrap_usd') * param('fx_rate')) / (1 - share / 100) : scrap;
  return {
    scrap_price_local: Math.round(localPrice || sc.melt.find((s) => s.element === 'scrap')?.std_price || 57000), import_share_pct: share, import_scrap_usd: param('import_scrap_usd'), fx_rate: param('fx_rate'),
    power_tariff: param('act_power_tariff'), melt_yield_pct: h.m ? r2((h.b / h.m) * 100) : r2(100 / 1.145), mill_yield_pct: rs.b ? r2((rs.fg / rs.b) * 100) : 95.7,
    melt_kwh_per_mt: h.b ? r2(h.kwh / (h.b / 1000)) : 590, selling_price: sales.kg ? Math.round(sales.v / (sales.kg / 1000)) : 90000,
    volume_mt_month: Math.round(rs.fg / 1000) || 12000, fixed_cost_month: Math.round(fixedGl > 0 ? fixedGl : param('fixed_cost_month')), fixed_source: fixedGl > 0 ? `GL expenses ${lastP} (excl. COGS & tax)` : 'parameter',
  };
}

export function simulate(inp: Row) {
  const b = baseline();
  const v = (k: string) => (inp[k] === undefined || inp[k] === '' || inp[k] === null ? (b as Row)[k] : Number(inp[k]));
  const sc = standardCost();
  const el = (stage: 'melt' | 'mill', e: string) => (stage === 'melt' ? sc.melt : sc.mill).find((s) => s.element === e);
  const share = v('import_share_pct') / 100;
  const scrapMix = (1 - share) * v('scrap_price_local') + share * v('import_scrap_usd') * v('fx_rate');
  const meltYield = v('melt_yield_pct') / 100, millYield = v('mill_yield_pct') / 100, tariff = v('power_tariff');
  const meltOther = ['electrode', 'oxygen', 'lime', 'conversion'].reduce((t, e) => t + (el('melt', e)?.cost ?? 0), 0);
  const billet = scrapMix / meltYield + v('melt_kwh_per_mt') * tariff + meltOther;
  const credit = (1 / millYield - 1) * 0.6 * param('return_scrap_value'); // ~60 % of mill loss returns as end-cut / miss-roll scrap
  const millOther = (el('mill', 'gas')?.cost ?? 0) + (el('mill', 'conversion')?.cost ?? 0) + (el('mill', 'power')?.std_qty ?? 115) * tariff;
  const rebar = billet / millYield + millOther - credit;
  const price = v('selling_price'), margin = price - rebar, volume = v('volume_mt_month'), fixed = v('fixed_cost_month');
  const out = {
    inputs: { scrap_price_local: v('scrap_price_local'), import_share_pct: v('import_share_pct'), import_scrap_usd: v('import_scrap_usd'), fx_rate: v('fx_rate'), power_tariff: tariff, melt_yield_pct: v('melt_yield_pct'), mill_yield_pct: v('mill_yield_pct'), melt_kwh_per_mt: v('melt_kwh_per_mt'), selling_price: price, volume_mt_month: volume, fixed_cost_month: fixed },
    scrap_mix_per_mt: r2(scrapMix), billet_cost_per_mt: r2(billet), rebar_cost_per_mt: r2(rebar), margin_per_mt: r2(margin), margin_pct: price ? r2((margin / price) * 100) : 0,
    contribution_month: r2(margin * volume), profit_month: r2(margin * volume - fixed), break_even_mt: margin > 0 ? Math.round(fixed / margin) : null,
    break_even_price: volume > 0 ? r2(rebar + fixed / volume) : null, baseline: b,
  };
  return out;
}

/** Sensitivity of margin/MT to scrap price and selling price (each ±3 steps). */
export function sensitivity(inp: Row) {
  const base = simulate(inp);
  const sStep = 2000, pStep = 2000;
  const scrap = [-3, -2, -1, 0, 1, 2, 3].map((i) => base.inputs.scrap_price_local + i * sStep);
  const price = [-3, -2, -1, 0, 1, 2, 3].map((i) => base.inputs.selling_price + i * pStep);
  return { scrap, price, grid: scrap.map((s) => price.map((p) => simulate({ ...inp, scrap_price_local: s, selling_price: p }).margin_per_mt)) };
}

const W = allow('costing', 'w'), R = allow('costing', 'r');
export default {
  id: 'costing',
  title: 'Product costing (standards & variances)',
  order: 64,
  access: { accounts: 'w', fin_controller: 'w', melt: 'r', mill: 'r', sales_head: 'r' },
  schema: /* sql */ `
    CREATE TABLE IF NOT EXISTS cost_standards (id INTEGER PRIMARY KEY, stage TEXT, element TEXT, label TEXT, uom TEXT, std_qty REAL, std_price REAL, variance_label TEXT, active INTEGER DEFAULT 1,
      updated_by TEXT, updated_at TEXT, UNIQUE(stage, element));
    CREATE TABLE IF NOT EXISTS cost_params (key TEXT PRIMARY KEY, label TEXT, value REAL, updated_by TEXT, updated_at TEXT);
  `,
  init() {
    for (const [stage, element, label, uom, qty, price, vl] of STANDARDS)
      run('INSERT OR IGNORE INTO cost_standards (stage, element, label, uom, std_qty, std_price, variance_label) VALUES (?,?,?,?,?,?,?)', stage, element, label, uom, qty, price, vl);
    for (const [key, label, value] of PARAMS) run('INSERT OR IGNORE INTO cost_params (key, label, value) VALUES (?,?,?)', key, label, value);
  },
  routes(api) {
    api.get('/costing/standards', R, (_req, res) => res.json({ ...standardCost(), params: all('SELECT * FROM cost_params ORDER BY rowid') }));
    api.put('/costing/standards/:id', W, (req, res) => {
      const s = one('SELECT * FROM cost_standards WHERE id = ?', Number(req.params.id));
      if (!s) throw new AppError('Standard not found', 404);
      const qty = Number(req.body.std_qty ?? s.std_qty), price = Number(req.body.std_price ?? s.std_price);
      if (!Number.isFinite(qty) || !Number.isFinite(price) || price < 0) throw new AppError('Quantity and price must be numbers (price ≥ 0)');
      update('cost_standards', s.id, { std_qty: qty, std_price: price, updated_by: U(req).username, updated_at: nowIso() });
      audit(U(req).username, 'cost_standard', s.id, 'updated', { std_qty: s.std_qty, std_price: s.std_price }, { std_qty: qty, std_price: price });
      res.json(standardCost());
    });
    api.put('/costing/params/:key', W, (req, res) => {
      const p = one('SELECT * FROM cost_params WHERE key = ?', req.params.key);
      if (!p) throw new AppError('Unknown parameter', 404);
      const v = Number(req.body.value);
      if (!Number.isFinite(v)) throw new AppError('Value must be a number');
      run('UPDATE cost_params SET value = ?, updated_by = ?, updated_at = ? WHERE key = ?', v, U(req).username, nowIso(), p.key);
      audit(U(req).username, 'cost_param', p.key, 'updated', { value: p.value }, { value: v });
      res.json({ ok: true });
    });
    api.get('/costing/variance', R, (req, res) => res.json(variance(q(req, 'period') || today().slice(0, 7))));
    api.get('/costing/trend', R, (_req, res) => {
      const out = [];
      for (let i = 5; i >= 0; i--) {
        const p = addMonths(today().slice(0, 7), -i);
        const v = variance(p);
        if (v.heats || v.shifts) out.push({ period: p, billet_act: v.melt.act_per_mt, billet_std: v.melt.std_per_mt, rebar_act: v.mill.act_per_mt, rebar_std: v.mill.std_per_mt, melt_var: v.melt.total_var, mill_var: v.mill.total_var });
      }
      res.json(out);
    });
    api.get('/costing/baseline', R, (_req, res) => res.json(baseline()));
    api.post('/costing/simulate', R, (req, res) => res.json({ ...simulate(req.body ?? {}), sensitivity: sensitivity(req.body ?? {}) }));
  },
} satisfies ModuleDef;

export type { FUser };
