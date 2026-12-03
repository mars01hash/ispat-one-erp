// Plant group: PPC (LP charge mix, MPS, campaigns), Maintenance, Energy, HR & Payroll + ESS, ESG.
process.env.ISPAT_DB = ':memory:';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { migrate, one, all, verifyAuditChain } = await import('../src/db.ts');
await import('../src/gl.ts');
const { seed } = await import('../src/seed.ts');
const { loadModules, MODULE_DEFS } = await import('../src/modules.ts');
const S = await import('../src/services.ts');
migrate();
await loadModules();
seed();
// Seed only the modules this suite depends on, so work-in-progress elsewhere cannot break it.
const t0 = Date.now();
for (const m of MODULE_DEFS.filter((m) => ['hse', 'ppc', 'maint', 'energy', 'hr', 'ess', 'esg'].includes(m.id))) m.seed?.();
const seedMs = Date.now() - t0;

const { solveLP } = await import('../src/modules/plant-lp.ts');
const P = await import('../src/modules/plant-ppc.ts');
const M = await import('../src/modules/plant-maint.ts');
const E = await import('../src/modules/plant-energy.ts');
const H = await import('../src/modules/plant-hr.ts');
const G = await import('../src/modules/plant-esg.ts');
const { addDays, monthRange } = await import('../src/modules/plant-common.ts');

const u = (username: string, role: string, employee_id?: number) => ({ username, role, employee_id });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≉ ${b}`);
const today = () => new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);

test('plant seeds are fast', () => assert.ok(seedMs < 4000, `plant seeds took ${seedMs} ms`));

/* ───────── LP solver ───────── */

test('LP: textbook maximisation (Hillier & Lieberman) — optimum (2, 6), value 36', () => {
  const r = solveLP([-3, -5], [{ a: [1, 0], op: '<=', b: 4 }, { a: [0, 2], op: '<=', b: 12 }, { a: [3, 2], op: '<=', b: 18 }]);
  assert.equal(r.status, 'optimal');
  near(r.x[0], 2); near(r.x[1], 6); near(r.objective, -36);
});

test('LP: ≥ and = constraints (two-phase), infeasible and unbounded detection', () => {
  const a = solveLP([2, 3], [{ a: [1, 1], op: '>=', b: 4 }, { a: [1, 3], op: '>=', b: 6 }, { a: [1, 0], op: '<=', b: 3 }]);
  near(a.x[0], 3); near(a.x[1], 1); near(a.objective, 9);
  const b = solveLP([10, 20], [{ a: [1, 1], op: '=', b: 1 }, { a: [0.3, 0.1], op: '<=', b: 0.2 }]);
  near(b.x[0], 0.5); near(b.objective, 15);
  assert.equal(solveLP([1, 1], [{ a: [1, 1], op: '<=', b: 1 }, { a: [1, 1], op: '>=', b: 2 }]).status, 'infeasible');
  assert.equal(solveLP([-1, 0], [{ a: [1, -1], op: '<=', b: 1 }]).status, 'unbounded');
  const neg = solveLP([1], [{ a: [-1], op: '<=', b: -5 }]); // x ≥ 5 written with negative rhs
  near(neg.x[0], 5);
});

test('LP: hand-solved two-grade charge blend with a copper limit', () => {
  // Grade A: Tk 50/t, yield 0.90, Cu 0.40 %; grade B: Tk 60/t, yield 0.95, Cu 0.10 %. Need 90 t liquid with Cu ≤ 0.25 %.
  // Cu row: 0.4a + 0.1b ≤ 0.25(0.9a + 0.95b) ⇒ 0.175a ≤ 0.1375b. Both rows bind at the optimum:
  const ratio = 0.1375 / 0.175, b = 90 / (0.9 * ratio + 0.95), a = ratio * b;
  const r = solveLP([50, 60], [{ a: [0.9, 0.95], op: '>=', b: 90 }, { a: [0.4 - 0.25 * 0.9, 0.1 - 0.25 * 0.95], op: '<=', b: 0 }]);
  assert.equal(r.status, 'optimal');
  near(r.x[0], a); near(r.x[1], b); near(r.objective, 50 * a + 60 * b);
  assert.ok(r.objective < (90 / 0.95) * 60, 'cheaper than all-B');
});

/* ───────── PPC ───────── */

test('charge-mix optimiser: optimal mix meets every constraint and beats overrides', () => {
  const inp = P.mixDefaults();
  const opt: any = P.optimiseMix(inp);
  assert.equal(opt.status, 'optimal');
  assert.deepEqual(opt.violations, []);
  assert.ok(opt.liquid_mt >= inp.heats * inp.liquid_per_heat_mt - 1e-6);
  assert.ok(opt.chemistry.cu <= inp.cu_max + 1e-9 && opt.chemistry.s <= inp.s_max + 1e-9 && opt.chemistry.p <= inp.p_max + 1e-9);
  for (const m of opt.mix) assert.ok(m.mt <= m.stock_mt + 1e-6, `${m.code} within stock`);
  assert.ok(opt.binding.length > 0, 'reports binding constraints');
  // Any feasible alternative (move 5 t between two used grades keeping liquid) costs at least as much.
  const used = opt.mix.filter((m: any) => m.mt > 6);
  for (const from of used) for (const to of opt.mix) {
    if (to.code === from.code) continue;
    const alt = opt.mix.map((m: any) => ({ code: m.code, mt: m.code === from.code ? m.mt - 5 : m.code === to.code ? m.mt + (5 * from.yield_factor) / to.yield_factor : m.mt }));
    const ev: any = P.evaluateMix(inp, alt);
    if (!ev.violations.length) assert.ok(ev.cost >= opt.cost - 1, `${from.code}→${to.code} cheaper: ${ev.cost} < ${opt.cost}`);
  }
  // Tight copper limit is infeasible with a sensible message; override needs a reason.
  const bad: any = P.optimiseMix({ ...inp, cu_max: 0.01 });
  assert.equal(bad.status, 'infeasible');
  assert.throws(() => P.saveMix({ inputs: inp, override: [{ code: 'LOCAL', mt: 10 }] }, u('ppc', 'ppc')), /reason/);
  const saved = P.saveMix({ inputs: inp }, u('ppc', 'ppc'))!;
  assert.equal(saved.status, 'optimal');
});

test('MPS and campaign sequencing minimise size changes', () => {
  const rt = { 10: { min_campaign_mt: 50 }, 12: { min_campaign_mt: 50 }, 16: { min_campaign_mt: 50 } } as any;
  const s = P.sequenceCampaigns([{ size_mm: 16, plan_mt: 300 }, { size_mm: 10, plan_mt: 200 }, { size_mm: 12, plan_mt: 400 }], 2, rt);
  assert.deepEqual(s.seq.map((x) => x.size_mm), [10, 12, 16, 12, 10]);
  assert.equal(s.changes, 4); // 2 passes × (3 sizes − 1)
  assert.ok(s.changes <= s.naive_changes);
  near(s.seq.reduce((a, x) => a + x.mt, 0), 900);
  const month = today().slice(0, 7);
  const mps = P.generateMps(month, u('ppc', 'ppc'));
  assert.ok(mps.rows.length >= 5 && mps.saved);
  for (const r of mps.rows) assert.ok(Math.abs(r.net_req_mt - Math.max(0, r.open_do_mt + r.forecast_mt + r.norm_mt - r.stock_mt)) < 0.2);
  const c = P.generateCampaigns({ month, start_date: today() }, u('ppc', 'ppc'));
  assert.ok(c.campaigns.length > 0);
  for (let i = 1; i < c.campaigns.length; i++) assert.ok(c.campaigns[i].start_ts >= c.campaigns[i - 1].end_ts, 'campaigns do not overlap');
  const pva = P.planVsActual(addDays(today(), -20), addDays(today(), -1));
  assert.ok(pva.totals.plan_mt > 0 && pva.totals.attainment_pct! > 50);
  const mat = P.materials(7);
  assert.ok(mat.scrap.length && mat.consumables.length);
});

/* ───────── Maintenance ───────── */

test('breakdown → work order → downtime, with MTBF / MTTR / availability arithmetic', () => {
  const area = one("SELECT id FROM maint_assets WHERE code = 'UTIL'")!.id;
  assert.throws(() => M.createWorkOrder({ asset_id: area, title: 'x' }, u('maint', 'maintenance')), /Describe/);
  // Fresh equipment so the KPI row only reflects this test.
  const eqId = Number(all("INSERT INTO maint_assets (code, name, level, parent_id, area, line, criticality, status, cost_center) VALUES ('TEST-PMP', 'Test pump', 'equipment', ?, 'UTIL', 'none', 'B', 'running', 'UTIL') RETURNING id", area)[0].id);
  const mk = (minsAgo: number, dur: number) => {
    const w = M.createWorkOrder({ asset_id: eqId, title: 'Pump seal leak', failure_start: new Date(Date.now() - minsAgo * 60_000).toISOString() }, u('mill', 'mill'));
    assert.equal(one('SELECT status FROM maint_assets WHERE id = ?', eqId)!.status, 'down');
    assert.throws(() => M.completeWorkOrder(w.id, { labour_hours: 2 }, u('maint', 'maintenance')), /Root cause/);
    M.completeWorkOrder(w.id, { labour_hours: 2, root_cause: 'Seal worn', failure_end: new Date(Date.now() - (minsAgo - dur) * 60_000).toISOString(), spares: [{ item: 'Mechanical seal', qty: 1, rate: 5000 }] }, u('maint', 'maintenance'));
    assert.throws(() => M.closeWorkOrder(w.id, u('maint', 'maintenance')), /Segregation/);
    M.closeWorkOrder(w.id, u('mill', 'mill'));
    return w.id;
  };
  mk(300, 60);
  mk(150, 120);
  assert.equal(one('SELECT status FROM maint_assets WHERE id = ?', eqId)!.status, 'running');
  const k = M.kpis(30);
  const row = k.equipment.find((x) => x.id === eqId)!;
  assert.equal(row.failures, 2);
  near(row.downtime_h, 3);
  near(row.mttr_h!, 1.5);
  near(row.mtbf_h!, (30 * 24 - 3) / 2, 1e-3);
  near(row.availability_pct, ((30 * 1440 - 180) / (30 * 1440)) * 100, 1e-3);
  assert.equal(row.cost, 2 * (2 * 380 + 5000));
  assert.ok(k.totals.pm_compliance_pct! > 0 && k.totals.cost_per_mt! > 0);
});

test('tonnage-based PM raises a work order; completing it resets the counter; roll regrooving limits', () => {
  const plan = one("SELECT p.* FROM maint_pm_plans p JOIN maint_assets a ON a.id = p.asset_id WHERE a.code = 'SHR-DIV'")!;
  all('UPDATE maint_pm_plans SET last_done_counter = last_done_counter - interval_mt WHERE id = ? RETURNING id', plan.id);
  const g = M.generatePmWorkOrders(u('maint', 'maintenance'));
  const wo = one("SELECT * FROM maint_work_orders WHERE pm_plan_id = ? AND status = 'open'", plan.id)!;
  assert.ok(g.created.includes(wo.no));
  assert.equal(M.generatePmWorkOrders(u('maint', 'maintenance')).created.includes(wo.no), false, 'no duplicate');
  M.completeWorkOrder(wo.id, { labour_hours: 2 }, u('maint', 'maintenance'));
  near(one('SELECT last_done_counter c FROM maint_pm_plans WHERE id = ?', plan.id)!.c, M.counter('mill_mt'), 1e-3);
  const roll = one("SELECT * FROM maint_rolls WHERE status = 'spare' AND stand_group = 'Finishing' ORDER BY current_dia_mm LIMIT 1")!;
  assert.throws(() => M.rollAction(roll.id, 'regroove', { cut_mm: roll.current_dia_mm - roll.scrap_dia_mm + 1 }, u('maint', 'maintenance')), /scrap the roll/);
  const after = M.rollAction(roll.id, 'regroove', { cut_mm: 1 }, u('maint', 'maintenance'))!;
  near(after.current_dia_mm, roll.current_dia_mm - 1);
  assert.throws(() => M.rollAction(roll.id, 'assign', { stand: 'R1' }, u('maint', 'maintenance')), /cannot go into/);
});

/* ───────── Energy ───────── */

test('energy: readings derived from production, bill reconciliation, SoD and GL posting', () => {
  const o = E.overview(addDays(today(), -29), today());
  assert.ok(o.kpis.melt_kwh_per_mt! > 300 && o.kpis.melt_kwh_per_mt! < 700);
  assert.ok(o.kpis.mill_kwh_per_mt! > 50 && o.kpis.max_demand_kva! > 0);
  const d = addDays(today(), -3);
  const eaf = one("SELECT r.consumption c FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE m.code = 'F-EAF' AND r.date = ?", d)!.c;
  near(eaf, one('SELECT SUM(kwh) k FROM heats WHERE date = ?', d)!.k, 1e-3);
  const titas = one("SELECT * FROM energy_bills WHERE provider = 'Titas'")!;
  near(titas.variance_pct, Math.round(((titas.billed_units - titas.metered_units) / titas.metered_units) * 10000) / 100, 0.02);
  assert.throws(() => E.billAction(titas.id, 'post', {}, u('energy', 'energy')), /Verify/);
  assert.throws(() => E.billAction(titas.id, 'verify', {}, u('energy', 'energy')), /Segregation/);
  E.billAction(titas.id, 'verify', {}, u('accounts', 'accounts'));
  const posted = E.billAction(titas.id, 'post', {}, u('energy', 'energy'))!;
  const j = all('SELECT SUM(debit) dr, SUM(credit) cr FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE j.no = ?', posted.journal_no)[0];
  near(j.dr, titas.total, 1e-6); near(j.cr, titas.total, 1e-6);
  const plan = E.loadShedPlan(5000);
  assert.ok(plan.met && plan.steps.every((s) => !s.essential));
});

/* ───────── HR & payroll ───────── */

test('payroll arithmetic: OT at 2× basic hourly, absence, PF, net', () => {
  const run = one("SELECT * FROM hr_payroll_runs WHERE status = 'pending_approval'")!;
  const ps = all('SELECT p.*, e.basic eb, e.pf_member FROM hr_payslips p JOIN hr_employees e ON e.id = p.employee_id WHERE p.run_id = ?', run.id);
  assert.ok(ps.length > 140);
  for (const p of ps) {
    if (p.ot_hours) near(p.ot_amount, p.ot_hours * (p.eb / 208) * 2, 1e-3);
    near(p.absence_deduction, (p.eb / p.days_in_month) * (p.absent + p.unpaid_leave), 1e-3);
    if (p.pf_member) near(p.pf_employee, p.basic * 0.1, 1e-3);
    near(p.net, p.gross - p.total_deduction, 1e-3);
    near(p.gross, p.basic + p.house_rent + p.medical + p.conveyance + p.food + p.ot_amount + p.attendance_bonus + p.incentive + p.festival_bonus, 1e-3);
  }
  // Incentive pool = rebar MT × rate, shared among mill crews by days present.
  const { from, to } = monthRange(run.month);
  const reb = one('SELECT SUM(fg_kg)/1000.0 v FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!.v;
  const millPaid = ps.filter((p) => p.department === 'Rolling mill').reduce((a, p) => a + p.incentive, 0);
  near(millPaid, reb * 15, 1e-3);
  // A mid-month joiner is pro-rated.
  const pr = ps.find((p) => p.employed_days < p.days_in_month)!;
  near(pr.basic, (pr.eb * pr.employed_days) / pr.days_in_month, 1e-3);
});

test('payroll maker-checker: requester cannot approve; approval posts a balanced journal', () => {
  const run = one("SELECT * FROM hr_payroll_runs WHERE status = 'pending_approval'")!;
  assert.throws(() => S.decideApproval(run.approval_id, 'approved', '', u('hr', 'plant_head')), /own request/);
  assert.throws(() => S.decideApproval(run.approval_id, 'approved', '', u('accounts', 'accounts')), /cannot decide/);
  S.decideApproval(run.approval_id, 'approved', 'ok', u('planthead', 'plant_head'));
  const r = one('SELECT * FROM hr_payroll_runs WHERE id = ?', run.id)!;
  assert.equal(r.status, 'approved');
  const lines = all('SELECT l.* FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE j.no = ?', r.journal_no);
  const sum = (k: string, acc?: string) => lines.filter((l) => !acc || l.account_code === acc).reduce((a, l) => a + l[k], 0);
  near(sum('debit'), sum('credit'), 1e-6);
  near(sum('credit', '2400'), r.net, 1e-6);
  assert.throws(() => H.recomputeRun(run.id, u('hr', 'hr')), /no longer/);
  H.payRun(run.id, u('hr', 'hr'));
  assert.equal(one('SELECT status FROM hr_payroll_runs WHERE id = ?', run.id)!.status, 'paid');
});

test('leave & ESS: balance and overlap checks, SoD on approval, settlement arithmetic', () => {
  const emp = one("SELECT * FROM users WHERE username = 'emp'")!;
  const me = u('emp', 'employee', emp.employee_id);
  const bal = H.leaveBalances(emp.employee_id).find((b) => b.code === 'CL')!;
  assert.throws(() => H.applyLeave({ employee_id: emp.employee_id, type: 'CL', from_date: addDays(today(), 20), to_date: addDays(today(), 20 + Math.ceil(bal.balance) + 2) }, me), /balance/);
  const pending = one("SELECT * FROM hr_leaves WHERE employee_id = ? AND status = 'applied'", emp.employee_id)!;
  assert.throws(() => H.applyLeave({ employee_id: emp.employee_id, type: 'SL', from_date: pending.from_date, to_date: pending.from_date }, me), /Overlaps/);
  assert.throws(() => H.decideLeave(pending.id, 'approved', '', me), /yourself|own|Segregation/);
  H.decideLeave(pending.id, 'approved', '', u('hr', 'hr'));
  const e = one("SELECT * FROM hr_employees WHERE status = 'active' AND join_date < ? AND category = 'staff' ORDER BY join_date LIMIT 1", addDays(today(), -11 * 365))!;
  const q = H.settlementQuote(e.id, { date: today(), reason: 'retirement' });
  const yrs = q.components.gratuity_years;
  near(q.components.gratuity, 45 * yrs * (e.basic / 30), 1e-6); // >10 years → 45 days' basic per year
  const sum = q.components.unpaid_salary + q.components.leave_encashment + q.components.notice_pay + q.components.gratuity + q.components.pf_refund - q.components.notice_shortfall_deduction - q.components.advance_recovery;
  near(q.net, sum, 1e-3);
  const res = H.settlementQuote(e.id, { date: today(), reason: 'resignation', notice_served_days: 20 });
  near(res.components.notice_shortfall_deduction, 40 * (e.basic / 30), 1e-3);
  const mh = H.manHours(addDays(today(), -7), addDays(today(), -1));
  assert.ok(mh.man_hours > 100 * 8 * 5);
});

/* ───────── ESG ───────── */

test('ESG: tCO2/t liquid matches hand calculation; dispatch statement and data pack', () => {
  const d = addDays(today(), -4);
  const c = G.carbon(d, d);
  const hs = all('SELECT * FROM heats WHERE date = ?', d);
  const liq = hs.reduce((a, h) => a + h.liquid_kg / 1000, 0);
  const aux = all("SELECT m.code, r.consumption c FROM energy_readings r JOIN energy_meters m ON m.id = r.meter_id WHERE r.date = ? AND m.code IN ('F-CCM','F-AUX')", d);
  const auxMelt = aux.reduce((a, x) => a + (x.code === 'F-CCM' ? x.c : x.c * 0.6), 0);
  const kg = hs.reduce((a, h) => a + h.electrode_kg * 3.66 + h.lime_kg * 0.785 + (h.liquid_kg / 1000) * 10 * 3.3 + (h.metallic_charge_kg / 1000) * 0.9 * 2.68 + (h.kwh + h.lrf_kwh) * 0.62, 0) + auxMelt * 0.62;
  near(c.totals.t_per_t_liquid!, Math.round((kg / liq / 1000) * 1000) / 1000, 1e-9);
  assert.ok(c.totals.t_per_t_rebar! > c.totals.t_per_t_billet!);
  const dsp = one("SELECT id FROM dispatches WHERE status = 'completed' ORDER BY id DESC")!;
  const rep = G.dispatchReport(dsp.id);
  near(rep.embedded.total_t, rep.specific.total_t_per_t * rep.quantity_t, 0.01);
  assert.ok(rep.installation.production_route && rep.period.from);
  const pack = G.dataPack('2026-27');
  assert.match(pack, /^fiscal_year,period_from/);
  assert.match(pack, /Scope 1 emissions/);
  assert.match(pack, /LTIFR/);
});

test('audit chain intact after all plant activity', () => assert.deepEqual(verifyAuditChain(), { ok: true }));
