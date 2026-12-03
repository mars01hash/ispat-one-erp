// Module 07 — Production Planning & Control. Demand → MPS by size → rolling campaign sequence (Gantt) → daily plan →
// melt-shop plan → plan vs actual; material requirement with shortage alerts; least-cost charge-mix optimiser (exact LP).
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { db, all, one, run, insert, tx, audit, nextNo, nowIso, today, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { avgRate } from '../services.ts';
import { solveLP, type LpConstraint } from './plant-lp.ts';
import { r0, r1, r2, r3, U, addDays, daysBetween, monthRange, monthOf, realToday, production } from './plant-common.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS ppc_settings (key TEXT PRIMARY KEY, value REAL);
CREATE TABLE IF NOT EXISTS ppc_mill_rates (size_mm INTEGER PRIMARY KEY, mt_per_hr REAL, changeover_min REAL, min_campaign_mt REAL DEFAULT 60);
CREATE TABLE IF NOT EXISTS ppc_forecast (month TEXT, size_mm INTEGER, qty_mt REAL, updated_by TEXT, updated_at TEXT, PRIMARY KEY (month, size_mm));
CREATE TABLE IF NOT EXISTS ppc_stock_norms (size_mm INTEGER PRIMARY KEY, norm_mt REAL);
CREATE TABLE IF NOT EXISTS ppc_billet_sales (month TEXT PRIMARY KEY, qty_mt REAL);
CREATE TABLE IF NOT EXISTS ppc_mps (
  id INTEGER PRIMARY KEY, month TEXT, size_mm INTEGER, open_do_mt REAL, forecast_mt REAL, norm_mt REAL, stock_mt REAL,
  net_req_mt REAL, plan_mt REAL, created_by TEXT, created_at TEXT, UNIQUE (month, size_mm));
CREATE TABLE IF NOT EXISTS ppc_campaigns (
  id INTEGER PRIMARY KEY, plan_no TEXT, seq INTEGER, size_mm INTEGER, plan_mt REAL, mt_per_hr REAL, hours REAL, changeover_min REAL,
  start_ts TEXT, end_ts TEXT, status TEXT DEFAULT 'planned', created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS ppc_daily_plan (date TEXT, size_mm INTEGER, plan_mt REAL, plan_hours REAL, source TEXT, PRIMARY KEY (date, size_mm));
CREATE TABLE IF NOT EXISTS ppc_scrap_chem (code TEXT PRIMARY KEY, cu REAL, s REAL, p REAL, min_share REAL DEFAULT 0, max_share REAL DEFAULT 1, use INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS ppc_consumables (
  code TEXT PRIMARY KEY, name TEXT, uom TEXT, norm_per_mt REAL, stock_qty REAL, counted_on TEXT, lead_days INTEGER, source_col TEXT);
CREATE TABLE IF NOT EXISTS ppc_charge_plans (
  id INTEGER PRIMARY KEY, no TEXT, date TEXT, status TEXT, heats REAL, liquid_mt REAL, charge_mt REAL, cost REAL, cost_per_mt_liquid REAL,
  mix TEXT, inputs TEXT, optimum_cost_per_mt REAL, reason TEXT, created_by TEXT, created_at TEXT);
`;

const DEFAULTS: Record<string, number> = {
  mill_hours_per_day: 22, max_heats_per_day: 8, max_charge_per_heat_mt: 50, cu_max: 0.25, s_max: 0.04, p_max: 0.04,
  ret_cu: 1, ret_s: 0.6, ret_p: 0.5, reserve_mt: 0, campaign_cycles: 2,
};
export const ppcSetting = (k: string) => Number(one('SELECT value FROM ppc_settings WHERE key = ?', k)?.value ?? DEFAULTS[k]);

// Typical residual chemistry of each scrap grade (wt %), with blending limits. Planner-editable.
const CHEM: Record<string, [number, number, number, number, number]> = {
  // code: [Cu, S, P, min share, max share]
  HMS1: [0.2, 0.035, 0.03, 0, 1], HMS2: [0.3, 0.045, 0.035, 0, 1], HMS8020: [0.25, 0.04, 0.032, 0, 1], SHRED: [0.22, 0.03, 0.025, 0, 0.4],
  PNS: [0.12, 0.025, 0.025, 0, 1], SHIP: [0.1, 0.02, 0.022, 0, 1], LOCAL: [0.4, 0.05, 0.045, 0, 0.25], DRI: [0.005, 0.01, 0.06, 0, 0.3],
  PIG: [0.02, 0.03, 0.1, 0, 0.15], RET: [0.25, 0.03, 0.03, 0, 0.1],
};

/* ───────────── Demand & MPS ───────────── */

const fgStock = () => Object.fromEntries(all("SELECT p.size_mm, COALESCE(SUM(s.qty_in_kg - s.qty_out_kg),0)/1000.0 mt FROM products p LEFT JOIN stock_ledger s ON s.kind = 'fg' AND s.ref_key = p.code GROUP BY p.size_mm").map((x) => [x.size_mm, x.mt]));
const openDo = () => Object.fromEntries(all("SELECT l.size_mm, SUM(l.qty_mt - l.lifted_mt) mt FROM do_lines l JOIN delivery_orders d ON d.id = l.do_id WHERE d.status IN ('approved','partially_lifted') GROUP BY l.size_mm").map((x) => [x.size_mm, Math.max(0, x.mt)]));
const sizes = () => all('SELECT DISTINCT size_mm FROM products WHERE active = 1 ORDER BY size_mm').map((x) => x.size_mm as number);
const rates = () => Object.fromEntries(all('SELECT * FROM ppc_mill_rates').map((x) => [x.size_mm, x]));

/** Demand vs stock for a month: open DOs + remaining forecast + stock norm − FG stock = net requirement; capped to mill capacity. */
export function mpsDemand(month: string) {
  const { from, to, days } = monthRange(month);
  const t = today();
  const remDays = t > to ? 0 : t < from ? days : daysBetween(t, to) + 1;
  const fc = Object.fromEntries(all('SELECT size_mm, qty_mt FROM ppc_forecast WHERE month = ?', month).map((x) => [x.size_mm, x.qty_mt]));
  const norms = Object.fromEntries(all('SELECT * FROM ppc_stock_norms').map((x) => [x.size_mm, x.norm_mt]));
  const stock = fgStock(), dos = openDo(), rt = rates();
  const saved = Object.fromEntries(all('SELECT * FROM ppc_mps WHERE month = ?', month).map((x) => [x.size_mm, x]));
  const rows = sizes().map((size) => {
    const forecast = (fc[size] ?? 0) * (remDays / days);
    const net = Math.max(0, (dos[size] ?? 0) + forecast + (norms[size] ?? 0) - (stock[size] ?? 0));
    const rate = rt[size]?.mt_per_hr ?? 9;
    return { size_mm: size, open_do_mt: r1(dos[size] ?? 0), forecast_full_mt: r1(fc[size] ?? 0), forecast_mt: r1(forecast), norm_mt: r1(norms[size] ?? 0), stock_mt: r1(stock[size] ?? 0), net_req_mt: r1(net), mt_per_hr: rate, hours: r1(net / rate), plan_mt: saved[size]?.plan_mt ?? null };
  });
  // Roll/size changes eat into mill time: (sizes × cycles − 1) changes at the average changeover time.
  const active = rows.filter((r) => r.net_req_mt > 0).length;
  const avgCo = Object.values(rt).reduce((s, x: any) => s + x.changeover_min, 0) / Math.max(1, Object.values(rt).length);
  const changeoverHours = active ? ((active * ppcSetting('campaign_cycles') - 1) * avgCo) / 60 : 0;
  const capHours = Math.max(0, remDays * ppcSetting('mill_hours_per_day') - changeoverHours);
  const needHours = rows.reduce((s, r) => s + r.hours, 0);
  return { month, days, remaining_days: remDays, changeover_hours: r1(changeoverHours), capacity_hours: r1(capHours), required_hours: r1(needHours), utilisation_pct: capHours ? r1((needHours / capHours) * 100) : null, rows, saved: Object.keys(saved).length > 0 };
}

export function generateMps(month: string, user: { username: string }) {
  return tx(() => {
    const d = mpsDemand(month);
    const scale = d.required_hours > d.capacity_hours && d.required_hours > 0 ? d.capacity_hours / d.required_hours : 1;
    run('DELETE FROM ppc_mps WHERE month = ?', month);
    for (const r of d.rows) {
      const plan = Math.round((r.net_req_mt * scale) / 10) * 10;
      insert('ppc_mps', { month, size_mm: r.size_mm, open_do_mt: r.open_do_mt, forecast_mt: r.forecast_mt, norm_mt: r.norm_mt, stock_mt: r.stock_mt, net_req_mt: r.net_req_mt, plan_mt: plan, created_by: user.username, created_at: nowIso() });
    }
    audit(user.username, 'ppc_mps', month, 'generated', undefined, { scale: r3(scale), total_mt: d.rows.reduce((s, r) => s + Math.round((r.net_req_mt * scale) / 10) * 10, 0) });
    return mpsDemand(month);
  });
}

/* ───────────── Rolling campaign planner ───────────── */

const tsMs = (local: string) => Date.parse(local + ':00Z');
const msTs = (ms: number) => new Date(ms).toISOString().slice(0, 16);

/** Number of size changes in a sequence of sizes. */
export const sizeChanges = (seq: number[]) => seq.reduce((n, s, i) => n + (i > 0 && s !== seq[i - 1] ? 1 : 0), 0);

/**
 * Sequence the month's plan into campaigns. Each size is split over `cycles` passes; odd passes run small → large and
 * even passes large → small, so the last size of one pass continues into the next (no extra roll change) and every
 * pass needs only (sizes − 1) changes — the minimum possible for visiting every size once per pass.
 */
export function sequenceCampaigns(plan: { size_mm: number; plan_mt: number }[], cycles: number, rt: Record<number, Row>) {
  const items = plan.filter((p) => p.plan_mt > 0).sort((a, b) => a.size_mm - b.size_mm);
  const passes: { size_mm: number; mt: number }[][] = Array.from({ length: cycles }, () => []);
  for (const it of items) {
    const minC = rt[it.size_mm]?.min_campaign_mt ?? 60;
    const parts = Math.max(1, Math.min(cycles, Math.floor(it.plan_mt / minC)));
    for (let k = 0; k < parts; k++) passes[k].push({ size_mm: it.size_mm, mt: it.plan_mt / parts });
  }
  const seq: { size_mm: number; mt: number }[] = [];
  passes.forEach((p, k) => {
    const ordered = k % 2 === 0 ? p : [...p].reverse();
    for (const c of ordered) {
      const last = seq[seq.length - 1];
      if (last && last.size_mm === c.size_mm) last.mt += c.mt; else seq.push({ ...c });
    }
  });
  // Naive alternative for comparison: roll in descending order of tonnage, repeated every pass.
  const naive: number[] = [];
  passes.forEach((p) => [...p].sort((a, b) => b.mt - a.mt).forEach((c) => { if (naive[naive.length - 1] !== c.size_mm) naive.push(c.size_mm); }));
  return { seq, changes: sizeChanges(seq.map((s) => s.size_mm)), naive_changes: sizeChanges(naive) };
}

export function generateCampaigns(d: { month: string; start_date?: string; cycles?: number }, user: { username: string }) {
  return tx(() => {
    const plan = all('SELECT size_mm, plan_mt FROM ppc_mps WHERE month = ?', d.month);
    if (!plan.some((p) => p.plan_mt > 0)) throw new AppError('Generate (or enter) the MPS for this month first');
    const cycles = Math.max(1, Math.min(4, Math.round(d.cycles ?? ppcSetting('campaign_cycles'))));
    const start = d.start_date || (today() > `${d.month}-01` ? today() : `${d.month}-01`);
    const rt = rates();
    const { seq, changes, naive_changes } = sequenceCampaigns(plan as any, cycles, rt);
    const planNo = nextNo('CMP');
    const stretch = 24 / ppcSetting('mill_hours_per_day'); // planned stoppages spread across the day
    let t = tsMs(`${start}T06:00`);
    run("UPDATE ppc_campaigns SET status = 'superseded' WHERE status = 'planned'");
    let prev: number | null = null;
    seq.forEach((c, i) => {
      const r = rt[c.size_mm] ?? { mt_per_hr: 9, changeover_min: 60 };
      const co = prev != null && prev !== c.size_mm ? Math.max(r.changeover_min, rt[prev]?.changeover_min ?? 0) : 0;
      t += co * 60_000;
      const hours = c.mt / r.mt_per_hr;
      const end = t + hours * stretch * 3600_000;
      insert('ppc_campaigns', { plan_no: planNo, seq: i + 1, size_mm: c.size_mm, plan_mt: r1(c.mt), mt_per_hr: r.mt_per_hr, hours: r2(hours), changeover_min: co, start_ts: msTs(t), end_ts: msTs(end), status: 'planned', created_by: user.username, created_at: nowIso() });
      t = end;
      prev = c.size_mm;
    });
    // Daily plan: split each campaign's tonnage over the calendar days it spans.
    run("DELETE FROM ppc_daily_plan WHERE date >= ? AND source = 'campaign'", start);
    const daily: Record<string, Record<number, { mt: number; h: number }>> = {};
    for (const c of all("SELECT * FROM ppc_campaigns WHERE plan_no = ?", planNo)) {
      const s = tsMs(c.start_ts), e = tsMs(c.end_ts);
      for (let day = c.start_ts.slice(0, 10); tsMs(`${day}T00:00`) < e; day = addDays(day, 1)) {
        const ds = Math.max(s, tsMs(`${day}T00:00`)), de = Math.min(e, tsMs(`${addDays(day, 1)}T00:00`));
        if (de <= ds) continue;
        const f = (de - ds) / (e - s);
        daily[day] ??= {};
        daily[day][c.size_mm] ??= { mt: 0, h: 0 };
        daily[day][c.size_mm].mt += c.plan_mt * f;
        daily[day][c.size_mm].h += c.hours * f;
      }
    }
    const ins = db.prepare("INSERT OR REPLACE INTO ppc_daily_plan (date, size_mm, plan_mt, plan_hours, source) VALUES (?, ?, ?, ?, 'campaign')");
    for (const [date, bySize] of Object.entries(daily)) for (const [size, v] of Object.entries(bySize)) ins.run(date, Number(size), r1(v.mt), r2(v.h));
    audit(user.username, 'ppc_campaign', planNo, 'generated', undefined, { month: d.month, start, cycles, campaigns: seq.length, changes, naive_changes });
    return campaigns(planNo);
  });
}

export function campaigns(planNo?: string) {
  const no = planNo ?? one("SELECT plan_no FROM ppc_campaigns WHERE status = 'planned' ORDER BY id DESC LIMIT 1")?.plan_no;
  if (!no) return { plan_no: null, campaigns: [], changes: 0, total_mt: 0, hours: 0, changeover_hours: 0 };
  const rows = all('SELECT * FROM ppc_campaigns WHERE plan_no = ? ORDER BY seq', no);
  return {
    plan_no: no, campaigns: rows, changes: sizeChanges(rows.map((r) => r.size_mm)), total_mt: r1(rows.reduce((s, r) => s + r.plan_mt, 0)),
    hours: r1(rows.reduce((s, r) => s + r.hours, 0)), changeover_hours: r1(rows.reduce((s, r) => s + r.changeover_min, 0) / 60),
    start: rows[0]?.start_ts, end: rows[rows.length - 1]?.end_ts,
  };
}

/* ───────────── Melt-shop plan & plan vs actual ───────────── */

/** Process norms from the last 30 days of actuals (with sane fallbacks). */
export function norms() {
  const from = addDays(realToday(), -30);
  const h = one('SELECT COUNT(*) n, SUM(liquid_kg) liq, SUM(billet_kg) bil, SUM(metallic_charge_kg) ch FROM heats WHERE date >= ?', from)!;
  const r = one('SELECT SUM(fg_kg) fg, SUM(billet_kg) bil FROM rolling_shifts WHERE date >= ?', from)!;
  return {
    liquid_per_heat_mt: h.n ? r2(h.liq / h.n / 1000) : 40, casting_yield: h.liq ? h.bil / h.liq : 0.97, metallic_yield: h.ch ? h.liq / h.ch : 0.89,
    rolling_yield: r.bil ? r.fg / r.bil : 0.95,
  };
}

const dailyPlanMap = (from: string, to: string) => {
  const m: Record<string, number> = {};
  for (const x of all('SELECT date, SUM(plan_mt) mt FROM ppc_daily_plan WHERE date BETWEEN ? AND ? GROUP BY date', from, to)) m[x.date] = x.mt;
  return m;
};

export function meltPlan(days: number) {
  const n = norms();
  const start = today();
  const plan = dailyPlanMap(start, addDays(start, days - 1));
  const billetSalesDay = (month: string) => (one('SELECT qty_mt FROM ppc_billet_sales WHERE month = ?', month)?.qty_mt ?? 0) / monthRange(month).days;
  let billetStock = one("SELECT COALESCE(SUM(qty_in_kg - qty_out_kg),0)/1000.0 mt FROM stock_ledger WHERE kind = 'billet'")!.mt as number;
  const bufferMt = billetStock;
  const maxHeats = ppcSetting('max_heats_per_day');
  const rows = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(start, i);
    const rebar = plan[date] ?? 0;
    const billetMill = rebar / n.rolling_yield;
    const billetSales = billetSalesDay(monthOf(date));
    const need = billetMill + billetSales;
    // Use billet yard stock first, keeping one day's mill feed as buffer.
    const fromStock = Math.max(0, Math.min(need, billetStock - billetMill));
    billetStock -= fromStock;
    const billetToMake = need - fromStock;
    const liquid = billetToMake / n.casting_yield;
    const heats = Math.ceil(liquid / n.liquid_per_heat_mt - 0.05);
    rows.push({ date, rebar_mt: r1(rebar), billet_mill_mt: r1(billetMill), billet_sales_mt: r1(billetSales), from_stock_mt: r1(fromStock), billet_to_cast_mt: r1(billetToMake), liquid_mt: r1(liquid), heats, grade: 'B500DWR', section: '150x150', over_capacity: heats > maxHeats });
    billetStock += heats * n.liquid_per_heat_mt * n.casting_yield - billetToMake;
  }
  return { norms: { ...n, casting_yield: r3(n.casting_yield), metallic_yield: r3(n.metallic_yield), rolling_yield: r3(n.rolling_yield) }, billet_stock_mt: r1(bufferMt), max_heats_per_day: maxHeats, rows };
}

export function planVsActual(from: string, to: string) {
  const n = norms();
  const plan = all('SELECT date, size_mm, plan_mt FROM ppc_daily_plan WHERE date BETWEEN ? AND ?', from, to);
  const act = all('SELECT date, size_mm, SUM(fg_kg)/1000.0 mt FROM rolling_shifts WHERE date BETWEEN ? AND ? GROUP BY date, size_mm', from, to);
  const heats = Object.fromEntries(all('SELECT date, COUNT(*) n, SUM(liquid_kg)/1000.0 liq FROM heats WHERE date BETWEEN ? AND ? GROUP BY date', from, to).map((x) => [x.date, x]));
  const days: Row[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const p = plan.filter((x) => x.date === d), a = act.filter((x) => x.date === d);
    const planMt = p.reduce((s, x) => s + x.plan_mt, 0), actMt = a.reduce((s, x) => s + x.mt, 0);
    // Mix adherence: tonnage rolled in the planned size, up to plan, as % of plan.
    const matched = p.reduce((s, x) => s + Math.min(x.plan_mt, a.find((y) => y.size_mm === x.size_mm)?.mt ?? 0), 0);
    const planHeats = planMt ? Math.ceil(planMt / n.rolling_yield / n.casting_yield / n.liquid_per_heat_mt - 0.05) : 0;
    if (!planMt && !actMt && !heats[d]) continue;
    days.push({
      date: d, plan_mt: r1(planMt), actual_mt: r1(actMt), attainment_pct: planMt ? r1((actMt / planMt) * 100) : null, adherence_pct: planMt ? r1((matched / planMt) * 100) : null,
      plan_sizes: p.map((x) => x.size_mm).sort((x, y) => x - y).join(', '), actual_sizes: a.map((x) => x.size_mm).sort((x, y) => x - y).join(', '),
      plan_heats: planHeats, actual_heats: heats[d]?.n ?? 0, liquid_mt: r1(heats[d]?.liq ?? 0),
    });
  }
  const past = days.filter((d) => d.date < today() && d.plan_mt);
  const tp = past.reduce((s, d) => s + d.plan_mt, 0), ta = past.reduce((s, d) => s + d.actual_mt, 0);
  const tm = past.reduce((s, d) => s + (d.adherence_pct ?? 0) * d.plan_mt / 100, 0);
  return { from, to, days, totals: { plan_mt: r1(tp), actual_mt: r1(ta), attainment_pct: tp ? r1((ta / tp) * 100) : null, adherence_pct: tp ? r1((tm / tp) * 100) : null } };
}

/* ───────────── Material requirement ───────────── */

export function yardStock() {
  return all(`SELECT g.id, g.code, g.name, g.yield_factor, g.rate_per_mt,
      COALESCE((SELECT SUM(qty_in_kg - qty_out_kg) FROM stock_ledger s WHERE s.kind IN ('scrap','return') AND s.ref_key = g.code),0)/1000.0 AS stock_mt
    FROM scrap_grades g WHERE g.active = 1 ORDER BY g.id`).map((g) => ({ ...g, rate: r0(avgRate(g.code === 'RET' ? 'return' : 'scrap', g.code, g.rate_per_mt)) }));
}

export function materials(days: number) {
  const mp = meltPlan(days);
  const liquid = mp.rows.reduce((s, r) => s + r.liquid_mt, 0);
  const n = mp.norms;
  const latest = one("SELECT mix FROM ppc_charge_plans ORDER BY id DESC LIMIT 1");
  let shares: Record<string, number> = {};
  let basis = 'Last saved charge-mix plan';
  if (latest) {
    const mix = JSON.parse(latest.mix) as { code: string; mt: number }[];
    const tot = mix.reduce((s, m) => s + m.mt, 0);
    for (const m of mix) shares[m.code] = tot ? m.mt / tot : 0;
  } else {
    basis = 'Actual charge mix, last 30 days';
    const rows = all('SELECT g.code, SUM(c.weight_kg) kg FROM heat_charges c JOIN scrap_grades g ON g.id = c.scrap_grade_id JOIN heats h ON h.id = c.heat_id WHERE h.date >= ? GROUP BY g.code', addDays(today(), -30));
    const tot = rows.reduce((s, r) => s + r.kg, 0);
    for (const r of rows) shares[r.code] = tot ? r.kg / tot : 0;
  }
  const charge = liquid / (n.metallic_yield || 0.89);
  const openPo = Object.fromEntries(all("SELECT g.code, SUM(l.qty_mt - l.received_mt) mt FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE p.status = 'approved' GROUP BY g.code").map((x) => [x.code, Math.max(0, x.mt)]));
  const from = addDays(today(), -30);
  const used = Object.fromEntries(all('SELECT g.code, SUM(c.weight_kg)/1000.0 mt FROM heat_charges c JOIN scrap_grades g ON g.id = c.scrap_grade_id JOIN heats h ON h.id = c.heat_id WHERE h.date >= ? GROUP BY g.code', from).map((x) => [x.code, x.mt]));
  // Return scrap (end cuts, miss-rolls, casting losses) arises internally: expected arisings at the last-30-day rate.
  const retPerDay = (one("SELECT COALESCE(SUM(qty_in_kg),0)/1000.0 mt FROM stock_ledger WHERE kind = 'return' AND doc_type IN ('HEAT','RS') AND date >= ?", from)!.mt as number) / 30;
  const scrap = yardStock().filter((g) => shares[g.code] || g.stock_mt > 0.5).map((g) => {
    const req = charge * (shares[g.code] ?? 0);
    const daily = (used[g.code] ?? 0) / 30;
    const arising = g.code === 'RET' ? retPerDay * days : 0;
    const status = req > g.stock_mt + arising + (openPo[g.code] ?? 0) + 1e-6 ? 'shortage' : req > g.stock_mt + arising + 1e-6 ? 'needs_po_delivery' : 'ok';
    return { code: g.code, name: g.name, share_pct: r1((shares[g.code] ?? 0) * 100), required_mt: r1(req), stock_mt: r1(g.stock_mt), arising_mt: r1(arising), open_po_mt: r1(openPo[g.code] ?? 0), shortfall_mt: r1(Math.max(0, req - g.stock_mt - arising)), cover_days: daily ? r1(g.stock_mt / daily) : null, status };
  });
  const cons = all('SELECT * FROM ppc_consumables ORDER BY code').map((c) => {
    const liqSince = one('SELECT COALESCE(SUM(liquid_kg),0)/1000.0 mt FROM heats WHERE date > ?', c.counted_on ?? '0000')!.mt as number;
    const usedSince = c.source_col ? (one(`SELECT COALESCE(SUM(${c.source_col}),0) q FROM heats WHERE date > ?`, c.counted_on ?? '0000')!.q as number) : liqSince * c.norm_per_mt;
    const onHand = Math.max(0, c.stock_qty - usedSince);
    const req = liquid * c.norm_per_mt;
    const perDay = n.liquid_per_heat_mt * 6 * c.norm_per_mt;
    const cover = perDay ? onHand / perDay : null;
    return { ...c, on_hand: r0(onHand), required: r0(req), shortfall: r0(Math.max(0, req - onHand)), cover_days: cover == null ? null : r1(cover), status: req > onHand ? 'shortage' : cover != null && cover < (c.lead_days ?? 7) ? 'reorder' : 'ok' };
  });
  return { days, liquid_mt: r1(liquid), charge_mt: r1(charge), basis, scrap, consumables: cons };
}

/* ───────────── Charge-mix optimiser ───────────── */

export interface MixGrade { code: string; use?: boolean; cu: number; s: number; p: number; min_share: number; max_share: number; stock_mt?: number; rate?: number; yield_factor?: number }
export interface MixInput { heats: number; liquid_per_heat_mt: number; max_charge_per_heat_mt: number; cu_max: number; s_max: number; p_max: number; ret_cu: number; ret_s: number; ret_p: number; reserve_mt?: number; grades: MixGrade[] }

export function mixDefaults(): MixInput & { grades: (MixGrade & { name: string })[] } {
  const chem = Object.fromEntries(all('SELECT * FROM ppc_scrap_chem').map((x) => [x.code, x]));
  return {
    heats: 6, liquid_per_heat_mt: norms().liquid_per_heat_mt, max_charge_per_heat_mt: ppcSetting('max_charge_per_heat_mt'),
    cu_max: ppcSetting('cu_max'), s_max: ppcSetting('s_max'), p_max: ppcSetting('p_max'), ret_cu: ppcSetting('ret_cu'), ret_s: ppcSetting('ret_s'), ret_p: ppcSetting('ret_p'), reserve_mt: ppcSetting('reserve_mt'),
    grades: yardStock().map((g) => {
      const c = chem[g.code] ?? { cu: 0.25, s: 0.04, p: 0.035, min_share: 0, max_share: 1, use: 1 };
      return { code: g.code, name: g.name, use: !!c.use, cu: c.cu, s: c.s, p: c.p, min_share: c.min_share, max_share: c.max_share, stock_mt: r2(g.stock_mt), rate: g.rate, yield_factor: g.yield_factor };
    }),
  };
}

type Built = { codes: MixGrade[]; c: number[]; cons: (LpConstraint & { key: string; label: string })[]; liquid: number };

/** Builds the LP. Variables: MT of each usable grade. Live stock and weighted-average landed rate always come from the ledger. */
function buildMix(inp: MixInput): Built {
  const live = Object.fromEntries(yardStock().map((g) => [g.code, g]));
  const reserve = Math.max(0, +(inp.reserve_mt ?? 0));
  const codes = inp.grades.filter((g) => g.use !== false && live[g.code]).map((g) => ({ ...g, stock_mt: Math.max(0, live[g.code].stock_mt - reserve), rate: live[g.code].rate, yield_factor: live[g.code].yield_factor }))
    .filter((g) => (g.stock_mt ?? 0) > 0.01 || (g.min_share ?? 0) > 0);
  const n = codes.length;
  const liquid = +inp.heats * +inp.liquid_per_heat_mt;
  const z = () => new Array(n).fill(0);
  const cons: Built['cons'] = [];
  const row = (fn: (g: MixGrade, j: number) => number) => codes.map(fn);
  cons.push({ key: 'liquid', label: `Liquid steel ≥ ${r1(liquid)} MT`, a: row((g) => g.yield_factor!), op: '>=', b: liquid });
  cons.push({ key: 'charge', label: `Furnace charge ≤ ${r1(inp.heats * inp.max_charge_per_heat_mt)} MT`, a: row(() => 1), op: '<=', b: +inp.heats * +inp.max_charge_per_heat_mt });
  for (const [el, max, ret] of [['cu', inp.cu_max, inp.ret_cu], ['s', inp.s_max, inp.ret_s], ['p', inp.p_max, inp.ret_p]] as const)
    cons.push({ key: el, label: `Residual ${el === 'cu' ? 'Cu' : el.toUpperCase()} ≤ ${max}%`, a: row((g) => ret * (g as any)[el] - max * g.yield_factor!), op: '<=', b: 0 });
  codes.forEach((g, j) => {
    const a = z(); a[j] = 1;
    cons.push({ key: `stock:${g.code}`, label: `${g.code} yard stock ${r1(g.stock_mt!)} MT`, a, op: '<=', b: g.stock_mt! });
    if (g.max_share < 1) cons.push({ key: `max:${g.code}`, label: `${g.code} ≤ ${r1(g.max_share * 100)}% of charge`, a: row((_, k) => (k === j ? 1 : 0) - g.max_share), op: '<=', b: 0 });
    if (g.min_share > 0) cons.push({ key: `min:${g.code}`, label: `${g.code} ≥ ${r1(g.min_share * 100)}% of charge`, a: row((_, k) => (k === j ? 1 : 0) - g.min_share), op: '>=', b: 0 });
  });
  return { codes, c: codes.map((g) => g.rate!), cons, liquid };
}

/** Summarises a mix (MT by grade): cost, liquid, chemistry and every constraint it breaks. */
function describeMix(inp: MixInput, b: Built, x: number[]) {
  const charge = x.reduce((s, v) => s + v, 0);
  const liq = x.reduce((s, v, j) => s + v * b.codes[j].yield_factor!, 0);
  const cost = x.reduce((s, v, j) => s + v * b.codes[j].rate!, 0);
  const chem = (el: 'cu' | 's' | 'p', ret: number) => (liq ? (x.reduce((s, v, j) => s + v * b.codes[j][el], 0) * ret) / liq : 0);
  const violations = b.cons.filter((k) => {
    const lhs = k.a.reduce((s, v, j) => s + v * x[j], 0);
    const tol = 1e-6 * Math.max(1, Math.abs(k.b), charge);
    return k.op === '<=' ? lhs > k.b + tol : k.op === '>=' ? lhs < k.b - tol : Math.abs(lhs - k.b) > tol;
  }).map((k) => k.label);
  return {
    mix: b.codes.map((g, j) => ({ code: g.code, mt: r2(x[j]), share_pct: charge ? r1((x[j] / charge) * 100) : 0, rate: g.rate, yield_factor: g.yield_factor, cost: r0(x[j] * g.rate!), stock_mt: r2(g.stock_mt!) })),
    charge_mt: r2(charge), liquid_mt: r2(liq), yield_pct: charge ? r2((liq / charge) * 100) : 0, cost: r0(cost), cost_per_mt_liquid: liq ? r0(cost / liq) : null,
    chemistry: { cu: r3(chem('cu', inp.ret_cu)), s: r3(chem('s', inp.ret_s)), p: r3(chem('p', inp.ret_p)) }, violations,
  };
}

export function optimiseMix(inp: MixInput) {
  for (const k of ['heats', 'liquid_per_heat_mt', 'max_charge_per_heat_mt'] as const) if (!(+inp[k] > 0)) throw new AppError(`${k.replace(/_/g, ' ')} must be positive`);
  for (const g of inp.grades) {
    if (g.min_share < 0 || g.max_share > 1 || g.min_share > g.max_share) throw new AppError(`${g.code}: shares must satisfy 0 ≤ min ≤ max ≤ 100%`);
  }
  const b = buildMix(inp);
  if (!b.codes.length) throw new AppError('No usable scrap grade has stock in the yard');
  const res = solveLP(b.c, b.cons);
  if (res.status !== 'optimal') {
    const totalLiq = b.codes.reduce((s, g) => s + g.stock_mt! * g.yield_factor!, 0);
    const hint = totalLiq < b.liquid ? `the yard holds only ~${r1(totalLiq)} MT of liquid-equivalent metallics` : 'the residual limits and share bounds cannot all be met with the grades in stock — relax Cu/S/P limits or share bounds';
    return { status: res.status, message: `No feasible charge mix: ${hint}.`, inputs: inp };
  }
  const desc = describeMix(inp, b, res.x);
  // Binding constraints and their marginal value: re-solve with the bound relaxed a little.
  const binding = b.cons.map((k, i) => ({ k, i })).filter(({ i }) => res.slack[i] < 1e-6 * Math.max(1, Math.abs(b.cons[i].b))).map(({ k }) => {
    let impact: number | null = null, per = '';
    const relax = (mut: (x: MixInput) => void, unit: string) => {
      const copy: MixInput = JSON.parse(JSON.stringify(inp));
      mut(copy);
      const bb = buildMix(copy);
      const rr = solveLP(bb.c, bb.cons);
      if (rr.status === 'optimal') { impact = r0(rr.objective / bb.liquid - res.objective / b.liquid); per = unit; }
    };
    if (k.key === 'liquid') { const bb = { ...b, cons: b.cons.map((c) => (c.key === 'liquid' ? { ...c, b: c.b + 1 } : c)) }; const rr = solveLP(bb.c, bb.cons); if (rr.status === 'optimal') { impact = r0(rr.objective - res.objective); per = 'Tk per extra MT liquid (marginal cost)'; } }
    else if (k.key === 'charge') relax((x) => (x.max_charge_per_heat_mt += 1), 'Tk/MT liquid if charge +1 MT per heat');
    else if (['cu', 's', 'p'].includes(k.key)) relax((x) => ((x as any)[`${k.key}_max`] += k.key === 'cu' ? 0.01 : 0.001), `Tk/MT liquid if limit +${k.key === 'cu' ? '0.01' : '0.001'}%`);
    else if (k.key.startsWith('stock:')) { const code = k.key.slice(6); const bb = { ...b, cons: b.cons.map((c) => (c.key === k.key ? { ...c, b: c.b + 1 } : c)) }; const rr = solveLP(bb.c, bb.cons); if (rr.status === 'optimal') { impact = r0((rr.objective - res.objective) / b.liquid * 1000) / 1000; per = `Tk/MT liquid per +1 MT ${code}`; } }
    else if (k.key.startsWith('max:')) relax((x) => { const g = x.grades.find((y) => y.code === k.key.slice(4))!; g.max_share = Math.min(1, g.max_share + 0.01); }, 'Tk/MT liquid if share cap +1 pp');
    else if (k.key.startsWith('min:')) relax((x) => { const g = x.grades.find((y) => y.code === k.key.slice(4))!; g.min_share = Math.max(0, g.min_share - 0.01); }, 'Tk/MT liquid if minimum −1 pp');
    return { key: k.key, label: k.label, impact, per };
  });
  return { status: 'optimal' as const, ...desc, binding, iterations: res.iterations, inputs: inp };
}

export function evaluateMix(inp: MixInput, override: { code: string; mt: number }[]) {
  const b = buildMix(inp);
  const x = b.codes.map((g) => Math.max(0, +(override.find((o) => o.code === g.code)?.mt ?? 0)));
  const unknown = override.filter((o) => +o.mt > 0 && !b.codes.some((g) => g.code === o.code)).map((o) => `${o.code} is not usable (excluded or no stock)`);
  const desc = describeMix(inp, b, x);
  return { ...desc, violations: [...unknown, ...desc.violations] };
}

export function saveMix(d: { inputs: MixInput; override?: { code: string; mt: number }[]; reason?: string }, user: { username: string }) {
  return tx(() => {
    const opt = optimiseMix(d.inputs);
    if (opt.status !== 'optimal') throw new AppError(opt.message!);
    let chosen: any = opt, status = 'optimal';
    if (d.override?.length) {
      if (!d.reason || d.reason.trim().length < 5) throw new AppError('Give a reason for overriding the optimal mix');
      chosen = evaluateMix(d.inputs, d.override);
      if (chosen.violations.some((v: string) => /stock|not usable/.test(v))) throw new AppError(`Override not possible: ${chosen.violations.join('; ')}`);
      status = 'override';
    }
    const no = nextNo('CMX');
    const id = insert('ppc_charge_plans', {
      no, date: today(), status, heats: d.inputs.heats, liquid_mt: chosen.liquid_mt, charge_mt: chosen.charge_mt, cost: chosen.cost, cost_per_mt_liquid: chosen.cost_per_mt_liquid,
      mix: JSON.stringify(chosen.mix.filter((m: any) => m.mt > 0)), inputs: JSON.stringify(d.inputs), optimum_cost_per_mt: opt.cost_per_mt_liquid, reason: d.reason ?? null, created_by: user.username, created_at: nowIso(),
    });
    audit(user.username, 'ppc_charge_plan', id, status === 'override' ? 'override_saved' : 'saved', undefined, { no, cost_per_mt_liquid: chosen.cost_per_mt_liquid, optimum: opt.cost_per_mt_liquid, violations: chosen.violations, reason: d.reason });
    return one('SELECT * FROM ppc_charge_plans WHERE id = ?', id);
  });
}

/* ───────────── Module ───────────── */

export default {
  id: 'ppc',
  title: 'Production Planning & Control',
  order: 60,
  roles: { ppc: 'PPC Manager' },
  access: { ppc: 'w', melt: 'r', mill: 'r', sales_head: 'r', procurement: 'r' },
  schema: SCHEMA,
  routes(api) {
    const r = allow('ppc', 'r'), w = allow('ppc', 'w');
    api.get('/ppc/overview', r, (_req, res) => {
      const t = today();
      const month = monthOf(t);
      const pva = planVsActual(addDays(t, -7), addDays(t, -1));
      const mat = materials(7);
      const dos = openDo(), st = fgStock();
      res.json({
        month, backlog_mt: r1(Object.values(dos).reduce((s, v) => s + v, 0)), fg_stock_mt: r1(Object.values(st).reduce((s, v) => s + v, 0)),
        week: pva.totals, campaign: campaigns(), mps: mpsDemand(month),
        shortages: [...mat.scrap.filter((s) => s.status !== 'ok').map((s) => ({ item: s.code, status: s.status, shortfall: s.shortfall_mt, uom: 'MT' })), ...mat.consumables.filter((c) => c.status !== 'ok').map((c) => ({ item: c.name, status: c.status, shortfall: c.shortfall, uom: c.uom }))],
        last_mix: one('SELECT * FROM ppc_charge_plans ORDER BY id DESC LIMIT 1') ?? null,
      });
    });
    api.get('/ppc/mps', r, (req, res) => res.json(mpsDemand(String(req.query.month || monthOf(today())))));
    api.post('/ppc/mps/generate', w, (req, res) => res.json(generateMps(String(req.body.month || monthOf(today())), U(req))));
    api.put('/ppc/mps/:month/:size', w, (req, res) => {
      const v = +req.body.plan_mt;
      if (!(v >= 0)) throw new AppError('Plan must be zero or more');
      const row = one('SELECT * FROM ppc_mps WHERE month = ? AND size_mm = ?', req.params.month, +req.params.size);
      if (!row) throw new AppError('Generate the MPS for this month first', 404);
      run('UPDATE ppc_mps SET plan_mt = ? WHERE id = ?', v, row.id);
      audit(U(req).username, 'ppc_mps', row.id, 'plan_changed', { plan_mt: row.plan_mt }, { plan_mt: v });
      res.json({ ok: true });
    });
    api.put('/ppc/forecast', w, (req, res) => {
      const { month, size_mm, qty_mt } = req.body;
      monthRange(String(month));
      if (!(+qty_mt >= 0)) throw new AppError('Forecast must be zero or more');
      const old = one('SELECT qty_mt FROM ppc_forecast WHERE month = ? AND size_mm = ?', month, +size_mm);
      run('INSERT OR REPLACE INTO ppc_forecast (month, size_mm, qty_mt, updated_by, updated_at) VALUES (?,?,?,?,?)', month, +size_mm, +qty_mt, U(req).username, nowIso());
      audit(U(req).username, 'ppc_forecast', `${month}/${size_mm}`, 'updated', old, { qty_mt: +qty_mt });
      res.json({ ok: true });
    });
    api.put('/ppc/norms/:size', w, (req, res) => {
      const v = +req.body.norm_mt;
      if (!(v >= 0)) throw new AppError('Norm must be zero or more');
      const old = one('SELECT norm_mt FROM ppc_stock_norms WHERE size_mm = ?', +req.params.size);
      run('INSERT OR REPLACE INTO ppc_stock_norms (size_mm, norm_mt) VALUES (?, ?)', +req.params.size, v);
      audit(U(req).username, 'ppc_stock_norm', req.params.size as string, 'updated', old, { norm_mt: v });
      res.json({ ok: true });
    });
    api.get('/ppc/rates', r, (_req, res) => res.json(all('SELECT * FROM ppc_mill_rates ORDER BY size_mm')));
    api.put('/ppc/rates/:size', w, (req, res) => {
      const { mt_per_hr, changeover_min, min_campaign_mt } = req.body;
      if (!(+mt_per_hr > 0) || !(+changeover_min >= 0)) throw new AppError('Rate must be positive and changeover zero or more');
      const old = one('SELECT * FROM ppc_mill_rates WHERE size_mm = ?', +req.params.size);
      run('INSERT OR REPLACE INTO ppc_mill_rates (size_mm, mt_per_hr, changeover_min, min_campaign_mt) VALUES (?,?,?,?)', +req.params.size, +mt_per_hr, +changeover_min, +min_campaign_mt || 60);
      audit(U(req).username, 'ppc_mill_rate', req.params.size as string, 'updated', old, req.body);
      res.json({ ok: true });
    });
    api.put('/ppc/billet-sales', w, (req, res) => {
      monthRange(String(req.body.month));
      if (!(+req.body.qty_mt >= 0)) throw new AppError('Quantity must be zero or more');
      run('INSERT OR REPLACE INTO ppc_billet_sales (month, qty_mt) VALUES (?, ?)', req.body.month, +req.body.qty_mt);
      audit(U(req).username, 'ppc_billet_sales', req.body.month, 'updated', undefined, req.body);
      res.json({ ok: true });
    });
    api.get('/ppc/billet-sales', r, (_req, res) => res.json(all('SELECT * FROM ppc_billet_sales ORDER BY month DESC')));
    api.get('/ppc/campaigns', r, (req, res) => res.json(campaigns((req.query.plan_no as string) || undefined)));
    api.post('/ppc/campaigns/generate', w, (req, res) => res.json(generateCampaigns({ month: String(req.body.month || monthOf(today())), start_date: req.body.start_date, cycles: req.body.cycles ? +req.body.cycles : undefined }, U(req))));
    api.get('/ppc/melt-plan', r, (req, res) => res.json(meltPlan(Math.min(31, Math.max(1, Number(req.query.days) || 14)))));
    api.get('/ppc/plan-vs-actual', r, (req, res) => res.json(planVsActual(String(req.query.from || addDays(today(), -30)), String(req.query.to || today()))));
    api.get('/ppc/materials', r, (req, res) => res.json(materials(Math.min(31, Math.max(1, Number(req.query.days) || 7)))));
    api.put('/ppc/consumables/:code', w, (req, res) => {
      const c = one('SELECT * FROM ppc_consumables WHERE code = ?', req.params.code);
      if (!c) throw new AppError('Unknown item', 404);
      const patch: Row = {};
      if (req.body.stock_qty != null) { if (!(+req.body.stock_qty >= 0)) throw new AppError('Stock must be zero or more'); patch.stock_qty = +req.body.stock_qty; patch.counted_on = today(); }
      if (req.body.norm_per_mt != null) { if (!(+req.body.norm_per_mt >= 0)) throw new AppError('Norm must be zero or more'); patch.norm_per_mt = +req.body.norm_per_mt; }
      if (req.body.lead_days != null) patch.lead_days = Math.max(0, Math.round(+req.body.lead_days));
      for (const [k, v] of Object.entries(patch)) run(`UPDATE ppc_consumables SET ${k} = ? WHERE code = ?`, v, c.code);
      audit(U(req).username, 'ppc_consumable', c.code, 'updated', { stock_qty: c.stock_qty, norm_per_mt: c.norm_per_mt }, patch);
      res.json({ ok: true });
    });
    api.get('/ppc/charge-mix/defaults', r, (_req, res) => res.json(mixDefaults()));
    api.post('/ppc/charge-mix/solve', r, (req, res) => res.json(optimiseMix(req.body)));
    api.post('/ppc/charge-mix/evaluate', r, (req, res) => res.json(evaluateMix(req.body.inputs, req.body.override ?? [])));
    api.post('/ppc/charge-mix/save', w, (req, res) => res.json(saveMix(req.body, U(req))));
    api.get('/ppc/charge-mix/plans', r, (_req, res) => res.json(all('SELECT * FROM ppc_charge_plans ORDER BY id DESC LIMIT 50')));
    api.put('/ppc/scrap-chem/:code', w, (req, res) => {
      const { cu, s, p, min_share, max_share, use } = req.body;
      for (const v of [cu, s, p]) if (!(+v >= 0 && +v < 5)) throw new AppError('Residuals must be between 0 and 5 %');
      if (!(+min_share >= 0 && +max_share <= 1 && +min_share <= +max_share)) throw new AppError('Shares must satisfy 0 ≤ min ≤ max ≤ 1');
      const old = one('SELECT * FROM ppc_scrap_chem WHERE code = ?', req.params.code);
      run('INSERT OR REPLACE INTO ppc_scrap_chem (code, cu, s, p, min_share, max_share, use) VALUES (?,?,?,?,?,?,?)', req.params.code, +cu, +s, +p, +min_share, +max_share, use ? 1 : 0);
      audit(U(req).username, 'ppc_scrap_chem', req.params.code as string, 'updated', old, req.body);
      res.json({ ok: true });
    });
    api.get('/ppc/settings', r, (_req, res) => res.json(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, ppcSetting(k)]))));
    api.put('/ppc/settings', w, (req, res) => {
      for (const [k, v] of Object.entries(req.body ?? {})) {
        if (!(k in DEFAULTS)) continue;
        if (!(Number(v) >= 0)) throw new AppError(`${k} must be zero or more`);
        const old = ppcSetting(k);
        run('INSERT OR REPLACE INTO ppc_settings (key, value) VALUES (?, ?)', k, Number(v));
        audit(U(req).username, 'ppc_setting', k, 'updated', { value: old }, { value: Number(v) });
      }
      res.json({ ok: true });
    });
  },
  dashboard() {
    const m = materials(7);
    const short = m.scrap.filter((s) => s.status === 'shortage').length + m.consumables.filter((c) => c.status === 'shortage').length;
    const reorder = m.consumables.filter((c) => c.status === 'reorder').length + m.scrap.filter((s) => s.status === 'needs_po_delivery').length;
    const alerts = [];
    if (short) alerts.push({ level: 'danger', text: `PPC: ${short} material shortage(s) against the 7-day melt plan`, link: '/ppc?tab=materials' });
    else if (reorder) alerts.push({ level: 'warning', text: `PPC: ${reorder} material(s) below lead-time cover — raise PO / expedite`, link: '/ppc?tab=materials' });
    return { alerts };
  },
  seed() {
    addDemoUser('ppc', 'PPC Manager', 'ppc');
    const u = { username: 'ppc' };
    const t = realToday();
    const hist = Object.fromEntries(all('SELECT size_mm, SUM(fg_kg)/1000.0/SUM(rolling_hours) rate FROM rolling_shifts WHERE rolling_hours > 0 GROUP BY size_mm').map((x) => [x.size_mm, x.rate]));
    const avg = Object.values(hist).length ? Object.values(hist).reduce((s, v) => s + v, 0) / Object.values(hist).length : 9.5;
    const normMt: Record<number, number> = { 8: 80, 10: 150, 12: 260, 16: 200, 20: 120, 22: 60, 25: 100, 28: 50, 32: 60, 40: 40 };
    const sold = Object.fromEntries(all('SELECT b.size_mm, SUM(b.actual_kg)/1000.0 mt FROM bundles b JOIN dispatches d ON d.id = b.dispatch_id WHERE d.date >= ? GROUP BY b.size_mm', addDays(t, -30)).map((x) => [x.size_mm, x.mt]));
    tx(() => {
      for (const [k, v] of Object.entries(DEFAULTS)) run('INSERT OR IGNORE INTO ppc_settings (key, value) VALUES (?, ?)', k, v);
      for (const size of sizes()) {
        const rate = hist[size] ?? (size <= 10 ? avg * 0.85 : avg);
        run('INSERT OR REPLACE INTO ppc_mill_rates (size_mm, mt_per_hr, changeover_min, min_campaign_mt) VALUES (?,?,?,?)', size, r2(rate), size <= 10 ? 75 : size <= 16 ? 60 : 50, 60);
        run('INSERT OR REPLACE INTO ppc_stock_norms (size_mm, norm_mt) VALUES (?, ?)', size, normMt[size] ?? 50);
        const month = monthOf(t);
        const { days } = monthRange(month);
        const base = Math.max(20, Math.round(((sold[size] ?? 0) * days) / 30 * 1.05 / 10) * 10);
        run('INSERT OR REPLACE INTO ppc_forecast (month, size_mm, qty_mt, updated_by, updated_at) VALUES (?,?,?,?,?)', month, size, base, 'ppc', nowIso());
        const next = monthOf(addDays(monthRange(month).to, 1));
        run('INSERT OR REPLACE INTO ppc_forecast (month, size_mm, qty_mt, updated_by, updated_at) VALUES (?,?,?,?,?)', next, size, Math.round(base * 1.08 / 10) * 10, 'ppc', nowIso());
      }
      run('INSERT OR REPLACE INTO ppc_billet_sales (month, qty_mt) VALUES (?, ?)', monthOf(t), 300);
      for (const [code, [cu, s, p, mn, mx]] of Object.entries(CHEM)) run('INSERT OR IGNORE INTO ppc_scrap_chem (code, cu, s, p, min_share, max_share, use) VALUES (?,?,?,?,?,?,1)', code, cu, s, p, mn, mx);
      const counted = addDays(t, -10);
      const cons: [string, string, string, number, number, number, string | null][] = [
        ['ELEC', 'Graphite electrodes (UHP 450)', 'kg', 1.85, 26000, 45, 'electrode_kg'], ['LIME', 'Burnt lime', 'kg', 40, 520000, 7, 'lime_kg'],
        ['O2', 'Oxygen', 'Nm³', 32, 260000, 3, 'oxygen_nm3'], ['FESIMN', 'Ferro-silico-manganese', 'kg', 11, 95000, 21, null],
        ['FESI', 'Ferro-silicon 75', 'kg', 2.6, 14000, 21, null], ['CARB', 'Carbon raiser / injection coke', 'kg', 10, 120000, 14, null],
        ['REFR', 'Fettling mass & refractories', 'kg', 7, 52000, 30, null],
      ];
      for (const [code, name, uom, norm, stock, lead, col] of cons) run('INSERT OR REPLACE INTO ppc_consumables (code, name, uom, norm_per_mt, stock_qty, counted_on, lead_days, source_col) VALUES (?,?,?,?,?,?,?,?)', code, name, uom, norm, stock, counted, lead, col);
      // Historical daily plan for the last 30 days: what the planner scheduled; mostly matches the mill, with a few deviations.
      const ins = db.prepare("INSERT OR REPLACE INTO ppc_daily_plan (date, size_mm, plan_mt, plan_hours, source) VALUES (?, ?, ?, ?, 'history')");
      let k = 7;
      for (const d of all('SELECT date, size_mm, SUM(rolling_hours) hrs FROM rolling_shifts WHERE date < ? GROUP BY date, size_mm ORDER BY date', t)) {
        k = (k * 31 + 11) % 97;
        const rate = hist[d.size_mm] ?? avg;
        const size = k % 9 === 0 ? (d.size_mm === 12 ? 16 : 12) : d.size_mm; // ~11% of slots: planner had a different size
        const hrs = Math.min(8, d.hrs * (1 + ((k % 10) - 3) / 100));
        ins.run(d.date, size, Math.round(rate * hrs), r2(hrs));
      }
    });
    generateMps(monthOf(t), u);
    try { generateCampaigns({ month: monthOf(t), start_date: t }, u); } catch (e) { console.error('ppc seed campaigns:', (e as Error).message); }
    try {
      const def = mixDefaults();
      if (optimiseMix(def).status === 'optimal') saveMix({ inputs: def }, u);
    } catch (e) { console.error('ppc seed charge mix:', (e as Error).message); }
  },
} satisfies ModuleDef;
