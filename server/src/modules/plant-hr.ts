// Module 20 — HR & Payroll (Bangladesh Labour Act 2006 style; every rate is configurable in hr_settings) and
// Employee Self-Service. Employee master, rosters & attendance, leave, salary structure, overtime at 2× basic hourly rate,
// production incentive per MT from the core heat / rolling logs, PF / tax / advance / absence deductions, festival bonus,
// monthly payroll with maker-checker approval → GL, payslips, bank / MFS advice, and final settlement.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { db, all, one, run, insert, update, tx, audit, nextNo, nowIso, today, AppError, type Row } from '../db.ts';
import { allow, ROLES } from '../auth.ts';
import { requestApproval, approvalEffects, decideApproval } from '../services.ts';
import { postJournal } from '../gl.ts';
import { r0, r2, U, addDays, daysBetween, dayOfWeek, monthRange, prevMonth, monthOf, realToday, mask, csv, prng } from './plant-common.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS hr_settings (key TEXT PRIMARY KEY, value REAL);
CREATE TABLE IF NOT EXISTS hr_employees (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, gender TEXT, dob TEXT, nid TEXT, phone TEXT, category TEXT, grade TEXT, department TEXT,
  designation TEXT, shift_group TEXT, weekly_off INTEGER DEFAULT 5, join_date TEXT, status TEXT DEFAULT 'active', separation_date TEXT, separation_reason TEXT,
  pay_mode TEXT, bank_name TEXT, account_no TEXT, basic REAL, house_rent REAL, medical REAL, conveyance REAL, food REAL, pf_member INTEGER DEFAULT 0,
  pf_opening REAL DEFAULT 0, el_opening REAL DEFAULT 0, tax_monthly REAL DEFAULT 0, cost_center TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS hr_attendance (
  id INTEGER PRIMARY KEY, employee_id INTEGER REFERENCES hr_employees(id), date TEXT, shift TEXT, status TEXT, in_time TEXT, out_time TEXT,
  hours REAL DEFAULT 0, ot_hours REAL DEFAULT 0, late_min INTEGER DEFAULT 0, source TEXT, UNIQUE (employee_id, date));
CREATE INDEX IF NOT EXISTS ix_hr_att_date ON hr_attendance(date);
CREATE TABLE IF NOT EXISTS hr_holidays (date TEXT PRIMARY KEY, name TEXT);
CREATE TABLE IF NOT EXISTS hr_leave_types (code TEXT PRIMARY KEY, name TEXT, days_per_year REAL, paid INTEGER DEFAULT 1, gender TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS hr_leaves (
  id INTEGER PRIMARY KEY, no TEXT, employee_id INTEGER REFERENCES hr_employees(id), type TEXT, from_date TEXT, to_date TEXT, days REAL, reason TEXT,
  status TEXT, applied_by TEXT, applied_at TEXT, decided_by TEXT, decided_at TEXT, remarks TEXT);
CREATE TABLE IF NOT EXISTS hr_advances (
  id INTEGER PRIMARY KEY, no TEXT, employee_id INTEGER REFERENCES hr_employees(id), date TEXT, amount REAL, installment REAL, recovered REAL DEFAULT 0,
  status TEXT DEFAULT 'open', purpose TEXT, created_by TEXT);
CREATE TABLE IF NOT EXISTS hr_payroll_runs (
  id INTEGER PRIMARY KEY, no TEXT, month TEXT, status TEXT, festival_bonus TEXT, employees INTEGER, gross REAL, deductions REAL, net REAL, employer_pf REAL,
  created_by TEXT, created_at TEXT, submitted_by TEXT, submitted_at TEXT, approval_id INTEGER, approved_by TEXT, approved_at TEXT, journal_no TEXT,
  paid_by TEXT, paid_at TEXT, pay_journal_no TEXT, remarks TEXT);
CREATE TABLE IF NOT EXISTS hr_payslips (
  id INTEGER PRIMARY KEY, run_id INTEGER REFERENCES hr_payroll_runs(id), employee_id INTEGER REFERENCES hr_employees(id), month TEXT,
  days_in_month INTEGER, employed_days INTEGER, present INTEGER, absent INTEGER, paid_leave INTEGER, unpaid_leave INTEGER, weekly_off INTEGER, holidays INTEGER,
  late_days INTEGER, ot_hours REAL, man_hours REAL, basic REAL, house_rent REAL, medical REAL, conveyance REAL, food REAL, ot_rate REAL, ot_amount REAL,
  attendance_bonus REAL, incentive REAL, festival_bonus REAL, gross REAL, absence_deduction REAL, pf_employee REAL, tax REAL, advance REAL,
  total_deduction REAL, net REAL, pf_employer REAL, pay_mode TEXT, bank_name TEXT, account_no TEXT, department TEXT, cost_center TEXT, UNIQUE (run_id, employee_id));
CREATE TABLE IF NOT EXISTS hr_settlements (
  id INTEGER PRIMARY KEY, no TEXT, employee_id INTEGER REFERENCES hr_employees(id), separation_date TEXT, reason TEXT, details TEXT, net REAL,
  status TEXT, journal_no TEXT, created_by TEXT, created_at TEXT);
`;

const DEFAULTS: Record<string, number> = {
  std_hours_per_month: 208, ot_multiplier: 2, attendance_bonus_worker: 700, attendance_bonus_max_late_days: 3,
  incentive_melt_per_mt: 18, incentive_mill_per_mt: 15, pf_employee_pct: 10, pf_employer_pct: 10, pf_vesting_years: 5,
  festival_bonus_pct_basic: 100, festival_bonus_min_service_months: 12, el_days_per_worked_days: 18, notice_days: 60,
  gratuity_days_per_year: 30, gratuity_days_per_year_10plus: 45, shift_hours: 8,
};
export const hrSetting = (k: string) => Number(one('SELECT value FROM hr_settings WHERE key = ?', k)?.value ?? DEFAULTS[k]);
const DEPT_CC: Record<string, string> = { 'Melt shop': 'MELT', CCM: 'MELT', 'Rolling mill': 'MILL', Maintenance: 'MAINT', 'Quality control': 'QC', 'Stores & yard': 'YARD', 'Admin, HR & Accounts': 'ADMIN', 'Sales & dispatch': 'SALES', Security: 'ADMIN' };
const INCENTIVE_POOL: Record<string, 'melt' | 'mill'> = { 'Melt shop': 'melt', CCM: 'melt', 'Rolling mill': 'mill' };
const SHIFT_TIMES: Record<string, [string, string]> = { A: ['06:00', '14:00'], B: ['14:00', '22:00'], C: ['22:00', '06:00'], G: ['09:00', '17:00'] };
type User = { username: string; role?: string; employee_id?: number | null };

const publicEmp = (e: Row) => ({ ...e, account_no: mask(e.account_no), nid: mask(e.nid), gross_fixed: r2(e.basic + e.house_rent + e.medical + e.conveyance + e.food) });

/** Rotating roster: shift groups A/B/C rotate weekly (A→B→C); general staff work the G shift. */
export function rosterShift(group: string, date: string) {
  if (group === 'G') return 'G';
  const order = ['A', 'B', 'C'];
  const week = Math.floor(daysBetween('2026-01-04', date) / 7); // weeks start Sunday
  return order[(order.indexOf(group) + ((week % 3) + 3)) % 3];
}

/* ───────────── Leave ───────────── */

const leaveDaysIn = (l: Row, from: string, to: string) => {
  const s = l.from_date > from ? l.from_date : from, e = l.to_date < to ? l.to_date : to;
  return e < s ? 0 : daysBetween(s, e) + 1;
};

export function leaveBalances(empId: number, asOf = today()) {
  const e = one('SELECT * FROM hr_employees WHERE id = ?', empId);
  if (!e) throw new AppError('Employee not found', 404);
  const y = asOf.slice(0, 4), yFrom = `${y}-01-01`, yTo = `${y}-12-31`;
  const start = e.join_date > yFrom ? e.join_date : yFrom;
  const monthsInYear = Math.min(12, Math.max(0, Math.ceil((daysBetween(start, yTo) + 1) / 30.4)));
  const taken = all("SELECT * FROM hr_leaves WHERE employee_id = ? AND status = 'approved' AND to_date >= ? AND from_date <= ?", empId, yFrom, yTo);
  const pending = all("SELECT * FROM hr_leaves WHERE employee_id = ? AND status = 'applied'", empId);
  const worked = one("SELECT COUNT(*) n FROM hr_attendance WHERE employee_id = ? AND status = 'P'", empId)!.n as number;
  return all('SELECT * FROM hr_leave_types ORDER BY rowid').filter((t) => !t.gender || t.gender === e.gender).map((t) => {
    const entitled = t.code === 'EL' ? e.el_opening + worked / hrSetting('el_days_per_worked_days') : t.code === 'ML' ? t.days_per_year : (t.days_per_year * monthsInYear) / 12;
    const used = taken.filter((l) => l.type === t.code).reduce((s, l) => s + (t.code === 'EL' ? l.days : leaveDaysIn(l, yFrom, yTo)), 0);
    const pend = pending.filter((l) => l.type === t.code).reduce((s, l) => s + l.days, 0);
    return { code: t.code, name: t.name, paid: t.paid, entitled: r2(entitled), taken: used, pending: pend, balance: r2(entitled - used) };
  });
}

export function applyLeave(d: { employee_id: number; type: string; from_date: string; to_date: string; reason?: string }, user: User) {
  return tx(() => {
    const e = one("SELECT * FROM hr_employees WHERE id = ? AND status = 'active'", d.employee_id);
    if (!e) throw new AppError('Employee not found or not active');
    const t = one('SELECT * FROM hr_leave_types WHERE code = ?', d.type);
    if (!t) throw new AppError('Select the leave type');
    if (t.gender && t.gender !== e.gender) throw new AppError(`${t.name} is not applicable`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.from_date ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(d.to_date ?? '') || d.to_date < d.from_date) throw new AppError('Leave dates are invalid');
    if (d.from_date < addDays(today(), -30)) throw new AppError('Leave cannot be applied more than 30 days back');
    const days = daysBetween(d.from_date, d.to_date) + 1;
    if (days > 120) throw new AppError('Leave period is too long');
    const clash = one("SELECT no FROM hr_leaves WHERE employee_id = ? AND status IN ('applied','approved') AND from_date <= ? AND to_date >= ?", e.id, d.to_date, d.from_date);
    if (clash) throw new AppError(`Overlaps leave ${clash.no}`);
    if (t.paid) {
      const b = leaveBalances(e.id, d.from_date).find((x) => x.code === t.code);
      if (b && b.balance - b.pending < days - 1e-9) throw new AppError(`Not enough ${t.name} balance: ${r2(b.balance - b.pending)} day(s) available`);
    }
    const no = nextNo('HRLV');
    const id = insert('hr_leaves', { no, employee_id: e.id, type: t.code, from_date: d.from_date, to_date: d.to_date, days, reason: d.reason ?? null, status: 'applied', applied_by: user.username, applied_at: nowIso() });
    audit(user.username, 'hr_leave', id, 'applied', undefined, { no, employee: e.code, ...d, days });
    return one('SELECT * FROM hr_leaves WHERE id = ?', id);
  });
}

export function decideLeave(id: number, decision: 'approved' | 'rejected', remarks: string, user: User) {
  return tx(() => {
    const l = one('SELECT l.*, e.code FROM hr_leaves l JOIN hr_employees e ON e.id = l.employee_id WHERE l.id = ?', id);
    if (!l) throw new AppError('Leave not found', 404);
    if (l.status !== 'applied') throw new AppError(`Leave is already ${l.status}`);
    if (l.applied_by === user.username) throw new AppError('Segregation of duties: you cannot decide a leave you applied for', 403);
    if (user.employee_id && user.employee_id === l.employee_id) throw new AppError('You cannot approve your own leave', 403);
    if (!['approved', 'rejected'].includes(decision)) throw new AppError('Invalid decision');
    update('hr_leaves', id, { status: decision, decided_by: user.username, decided_at: nowIso(), remarks: remarks || null });
    if (decision === 'approved') run("UPDATE hr_attendance SET status = 'L', hours = 0, ot_hours = 0 WHERE employee_id = ? AND date BETWEEN ? AND ? AND status = 'A'", l.employee_id, l.from_date, l.to_date);
    audit(user.username, 'hr_leave', id, decision, { status: 'applied' }, { status: decision, remarks });
    return one('SELECT * FROM hr_leaves WHERE id = ?', id);
  });
}

/* ───────────── Payroll ───────────── */

export function manHours(from: string, to: string) {
  const t = one("SELECT COALESCE(SUM(hours),0) h, COALESCE(SUM(ot_hours),0) ot, COUNT(DISTINCT employee_id) heads, COUNT(*) FILTER (WHERE status = 'P') shifts FROM hr_attendance WHERE date BETWEEN ? AND ?", from, to)!;
  const dept = all("SELECT e.department, COALESCE(SUM(a.hours),0) hours, COALESCE(SUM(a.ot_hours),0) ot_hours FROM hr_attendance a JOIN hr_employees e ON e.id = a.employee_id WHERE a.date BETWEEN ? AND ? GROUP BY e.department ORDER BY hours DESC", from, to);
  return { from, to, man_hours: r2(t.h), ot_hours: r2(t.ot), headcount: t.heads, shifts_worked: t.shifts, by_department: dept };
}

/** Computes one payslip. Pure arithmetic on attendance, leave, settings and the incentive pools. */
export function computePayslip(e: Row, month: string, pools: { melt: number; mill: number; meltDays: number; millDays: number }, festival: boolean) {
  const { from, to, days } = monthRange(month);
  const s = e.join_date > from ? e.join_date : from;
  const end = e.separation_date && e.separation_date < to ? e.separation_date : to;
  const employed = end < s ? 0 : daysBetween(s, end) + 1;
  const att = all('SELECT * FROM hr_attendance WHERE employee_id = ? AND date BETWEEN ? AND ?', e.id, s, end);
  const leaves = all("SELECT l.*, t.paid FROM hr_leaves l JOIN hr_leave_types t ON t.code = l.type WHERE l.employee_id = ? AND l.status = 'approved' AND l.to_date >= ? AND l.from_date <= ?", e.id, s, end);
  const holidays = new Set(all('SELECT date FROM hr_holidays WHERE date BETWEEN ? AND ?', s, end).map((h) => h.date));
  const byDate = Object.fromEntries(att.map((a) => [a.date, a]));
  let present = 0, absent = 0, paidLeave = 0, unpaidLeave = 0, wo = 0, hol = 0, late = 0, ot = 0, hours = 0;
  for (let d = s; d <= end; d = addDays(d, 1)) {
    const lv = leaves.find((l) => l.from_date <= d && l.to_date >= d);
    const a = byDate[d];
    if (a?.status === 'P') { present++; ot += a.ot_hours; hours += a.hours; if (a.late_min > 0) late++; }
    else if (lv) lv.paid ? paidLeave++ : unpaidLeave++;
    else if (a?.status === 'W') wo++;
    else if (a?.status === 'H' || holidays.has(d)) hol++;
    else absent++; // marked absent, or no attendance record for a working day
  }
  const f = employed / days;
  const basic = e.basic * f, hr = e.house_rent * f, med = e.medical * f, conv = e.conveyance * f, food = e.food * f;
  const otEligible = e.category !== 'management';
  const otRate = otEligible ? (e.basic / hrSetting('std_hours_per_month')) * hrSetting('ot_multiplier') : 0;
  const otAmt = ot * otRate;
  const attBonus = e.category === 'worker' && employed === days && absent === 0 && unpaidLeave === 0 && late <= hrSetting('attendance_bonus_max_late_days') ? hrSetting('attendance_bonus_worker') : 0;
  const pool = INCENTIVE_POOL[e.department];
  const incentive = pool && e.category !== 'management' ? (pool === 'melt' ? (pools.meltDays ? (pools.melt * present) / pools.meltDays : 0) : pools.millDays ? (pools.mill * present) / pools.millDays : 0) : 0;
  const serviceMonths = daysBetween(e.join_date, to) / 30.4;
  const fest = festival && serviceMonths >= hrSetting('festival_bonus_min_service_months') ? (e.basic * hrSetting('festival_bonus_pct_basic')) / 100 : 0;
  const gross = basic + hr + med + conv + food + otAmt + attBonus + incentive + fest;
  const absenceDed = (e.basic / days) * (absent + unpaidLeave);
  const pfEmp = e.pf_member ? (basic * hrSetting('pf_employee_pct')) / 100 : 0;
  const pfEr = e.pf_member ? (basic * hrSetting('pf_employer_pct')) / 100 : 0;
  const tax = employed ? e.tax_monthly : 0;
  const adv = all("SELECT * FROM hr_advances WHERE employee_id = ? AND status = 'open' AND date <= ?", e.id, to).reduce((sum, a) => sum + Math.min(a.installment, a.amount - a.recovered), 0);
  const capped = Math.max(0, Math.min(adv, gross - absenceDed - pfEmp - tax));
  const totalDed = absenceDed + pfEmp + tax + capped;
  return {
    employee_id: e.id, month, days_in_month: days, employed_days: employed, present, absent, paid_leave: paidLeave, unpaid_leave: unpaidLeave, weekly_off: wo, holidays: hol, late_days: late,
    ot_hours: r2(ot), man_hours: r2(hours), basic: r2(basic), house_rent: r2(hr), medical: r2(med), conveyance: r2(conv), food: r2(food), ot_rate: r2(otRate), ot_amount: r2(otAmt),
    attendance_bonus: r2(attBonus), incentive: r2(incentive), festival_bonus: r2(fest), gross: r2(gross), absence_deduction: r2(absenceDed), pf_employee: r2(pfEmp), tax: r2(tax), advance: r2(capped),
    total_deduction: r2(totalDed), net: r2(gross - totalDed), pf_employer: r2(pfEr), pay_mode: e.pay_mode, bank_name: e.bank_name, account_no: e.account_no, department: e.department, cost_center: e.cost_center ?? DEPT_CC[e.department] ?? 'ADMIN',
  };
}

/** Incentive pools: Tk/MT × liquid steel (melt shop + CCM crews) and × rebar (mill crews), shared by days present. */
function incentivePools(month: string, emps: Row[]) {
  const { from, to } = monthRange(month);
  const liq = one('SELECT COALESCE(SUM(liquid_kg),0)/1000.0 mt FROM heats WHERE date BETWEEN ? AND ?', from, to)!.mt as number;
  const reb = one('SELECT COALESCE(SUM(fg_kg),0)/1000.0 mt FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!.mt as number;
  const days = (pool: string) => {
    const ids = emps.filter((e) => INCENTIVE_POOL[e.department] === pool && e.category !== 'management').map((e) => e.id);
    if (!ids.length) return 0;
    return one(`SELECT COUNT(*) n FROM hr_attendance WHERE status = 'P' AND date BETWEEN ? AND ? AND employee_id IN (${ids.join(',')})`, from, to)!.n as number;
  };
  return { melt: liq * hrSetting('incentive_melt_per_mt'), mill: reb * hrSetting('incentive_mill_per_mt'), meltDays: days('melt'), millDays: days('mill'), liquid_mt: liq, rebar_mt: reb };
}

const payrollEmployees = (month: string) => {
  const { from, to } = monthRange(month);
  // Employees separated with a final settlement are paid through the settlement, not the payroll.
  return all(`SELECT * FROM hr_employees WHERE join_date <= ? AND (separation_date IS NULL OR separation_date >= ?)
    AND id NOT IN (SELECT employee_id FROM hr_settlements WHERE status != 'cancelled' AND separation_date <= ?) ORDER BY code`, to, from, to);
};

function fillRun(runId: number, month: string, festival: boolean) {
  run('DELETE FROM hr_payslips WHERE run_id = ?', runId);
  const emps = payrollEmployees(month);
  const pools = incentivePools(month, emps);
  const cols = ['run_id', ...Object.keys(computePayslip(emps[0], month, pools, festival))];
  const ins = db.prepare(`INSERT INTO hr_payslips (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  let gross = 0, ded = 0, net = 0, er = 0;
  for (const e of emps) {
    const p = computePayslip(e, month, pools, festival);
    if (p.net < 0) throw new AppError(`${e.code} ${e.name}: deductions exceed earnings`);
    ins.run(runId, ...Object.values(p).map((v) => (v === undefined ? null : v)) as any[]);
    gross += p.gross; ded += p.total_deduction; net += p.net; er += p.pf_employer;
  }
  update('hr_payroll_runs', runId, { employees: emps.length, gross: r2(gross), deductions: r2(ded), net: r2(net), employer_pf: r2(er) });
  return { pools };
}

export function createPayrollRun(d: { month: string; festival_bonus?: string | null }, user: User) {
  return tx(() => {
    const { to } = monthRange(d.month);
    if (to >= today()) throw new AppError('Payroll can only be run for a completed month');
    if (one("SELECT no FROM hr_payroll_runs WHERE month = ? AND status != 'cancelled'", d.month)) throw new AppError(`A payroll run for ${d.month} already exists`);
    if (!payrollEmployees(d.month).length) throw new AppError('No employees on the rolls for that month');
    if (d.festival_bonus && !['Eid-ul-Fitr', 'Eid-ul-Adha', 'Durga Puja', 'Christmas', 'Buddha Purnima'].includes(d.festival_bonus)) throw new AppError('Unknown festival');
    const no = nextNo('PAY');
    const id = insert('hr_payroll_runs', { no, month: d.month, status: 'draft', festival_bonus: d.festival_bonus || null, created_by: user.username, created_at: nowIso() });
    const { pools } = fillRun(id, d.month, !!d.festival_bonus);
    audit(user.username, 'hr_payroll_run', id, 'created', undefined, { no, month: d.month, festival_bonus: d.festival_bonus ?? null, liquid_mt: r2(pools.liquid_mt), rebar_mt: r2(pools.rebar_mt) });
    return one('SELECT * FROM hr_payroll_runs WHERE id = ?', id)!;
  });
}

const runRow = (id: number) => {
  const r = one('SELECT * FROM hr_payroll_runs WHERE id = ?', id);
  if (!r) throw new AppError('Payroll run not found', 404);
  return r;
};

export function recomputeRun(id: number, user: User) {
  return tx(() => {
    const r = runRow(id);
    if (!['draft', 'rejected'].includes(r.status)) throw new AppError(`Run is ${r.status.replace('_', ' ')} — it can no longer be recomputed`);
    fillRun(id, r.month, !!r.festival_bonus);
    update('hr_payroll_runs', id, { status: 'draft' });
    audit(user.username, 'hr_payroll_run', id, 'recomputed');
    return runRow(id);
  });
}

export function submitRun(id: number, user: User) {
  return tx(() => {
    const r = runRow(id);
    if (!['draft', 'rejected'].includes(r.status)) throw new AppError(`Run is ${r.status.replace('_', ' ')}`);
    const aid = requestApproval('payroll_approval', 'hr_payroll_runs', id, `Payroll ${r.month} · ${r.employees} employees`, `Net pay ৳${r0(r.net).toLocaleString('en-IN')} (gross ৳${r0(r.gross).toLocaleString('en-IN')})${r.festival_bonus ? ` incl. ${r.festival_bonus} bonus` : ''}`, { net: r.net, gross: r.gross, employees: r.employees }, user);
    update('hr_payroll_runs', id, { status: 'pending_approval', submitted_by: user.username, submitted_at: nowIso(), approval_id: aid });
    audit(user.username, 'hr_payroll_run', id, 'submitted', { status: r.status }, { status: 'pending_approval', approval_id: aid });
    return runRow(id);
  });
}

/** GL: Dr 5300 wages (by cost centre), Dr 5310 employer PF + festival bonus; Cr 2400 net pay, 2410 PF (both shares), 2220 TDS, 1510 advances. */
export function postPayroll(id: number, user: User) {
  const r = runRow(id);
  const ps = all('SELECT * FROM hr_payslips WHERE run_id = ?', id);
  const byCc: Record<string, { wages: number; benefits: number }> = {};
  for (const p of ps) {
    const c = (byCc[p.cost_center] ??= { wages: 0, benefits: 0 });
    c.wages += p.gross - p.festival_bonus - p.absence_deduction;
    c.benefits += p.festival_bonus + p.pf_employer;
  }
  const s = (k: string) => r2(ps.reduce((a, p) => a + p[k], 0));
  const lines = [
    ...Object.entries(byCc).flatMap(([cc, v]) => [{ account: '5300', debit: r2(v.wages), cost_center: cc }, { account: '5310', debit: r2(v.benefits), cost_center: cc }]),
    { account: '2400', credit: s('net') }, { account: '2410', credit: r2(s('pf_employee') + s('pf_employer')) }, { account: '2220', credit: s('tax') }, { account: '1510', credit: s('advance') },
  ];
  const dr = lines.reduce((a, l: any) => a + (l.debit ?? 0), 0), cr = lines.reduce((a, l: any) => a + (l.credit ?? 0), 0);
  (lines[0] as any).debit = r2((lines[0] as any).debit + (cr - dr)); // absorb rounding pennies
  const { to } = monthRange(r.month);
  return postJournal({ date: to, ref_type: 'PAYROLL', ref_no: r.no, narration: `Payroll ${r.month}${r.festival_bonus ? ` + ${r.festival_bonus} bonus` : ''} · ${r.employees} employees`, source: 'hr', lines, user: user.username });
}

export function payRun(id: number, user: User) {
  return tx(() => {
    const r = runRow(id);
    if (r.status !== 'approved') throw new AppError('Only an approved payroll can be paid');
    const cash = r2(one("SELECT COALESCE(SUM(net),0) v FROM hr_payslips WHERE run_id = ? AND pay_mode = 'cash'", id)!.v);
    const j = postJournal({ date: today(), ref_type: 'PAYROLL_PAY', ref_no: r.no, narration: `Salary disbursement ${r.month} (bank/MFS advice + cash)`, source: 'hr', user: user.username, lines: [{ account: '2400', debit: r.net }, { account: '1120', credit: r2(r.net - cash) }, { account: '1110', credit: cash }] });
    update('hr_payroll_runs', id, { status: 'paid', paid_by: user.username, paid_at: nowIso(), pay_journal_no: j.no });
    audit(user.username, 'hr_payroll_run', id, 'paid', { status: 'approved' }, { status: 'paid', journal: j.no });
    return runRow(id);
  });
}

/* ───────────── Final settlement ───────────── */

export function settlementQuote(empId: number, d: { date: string; reason: string; notice_served_days?: number }) {
  const e = one('SELECT * FROM hr_employees WHERE id = ?', empId);
  if (!e) throw new AppError('Employee not found', 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date ?? '') || d.date < e.join_date) throw new AppError('Separation date is invalid');
  const reasons = ['resignation', 'retirement', 'termination', 'retrenchment', 'dismissal', 'death'];
  if (!reasons.includes(d.reason)) throw new AppError(`Reason must be one of ${reasons.join(', ')}`);
  const gross = e.basic + e.house_rent + e.medical + e.conveyance + e.food, perDay = gross / 30, basicDay = e.basic / 30;
  // Unpaid salary: from the day after the last month that went through payroll up to the separation date.
  const lastPaid = one("SELECT MAX(r.month) m FROM hr_payslips p JOIN hr_payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status IN ('approved','paid')", empId)?.m;
  const winFrom = lastPaid ? addDays(monthRange(lastPaid).to, 1) : e.join_date;
  const absent = winFrom <= d.date ? (one("SELECT COUNT(*) n FROM hr_attendance WHERE employee_id = ? AND date BETWEEN ? AND ? AND status = 'A'", empId, winFrom, d.date)!.n as number) : 0;
  const payDays = Math.max(0, (winFrom <= d.date ? daysBetween(winFrom, d.date) + 1 : 0) - absent);
  const salary = perDay * payDays;
  const el = leaveBalances(empId, d.date).find((b) => b.code === 'EL')?.balance ?? 0;
  const encash = Math.max(0, el) * perDay;
  const years = daysBetween(e.join_date, d.date) / 365.25;
  const yrs = Math.floor(years) + (years - Math.floor(years) >= 0.5 ? 1 : 0); // a part year over six months counts as a year
  let gDays = 0, gBasis = '';
  if (d.reason === 'resignation') { gDays = years >= 10 ? 30 : years >= 5 ? 14 : 0; gBasis = 'BLA s.27(4): 14 days/yr after 5 yrs, 30 days/yr after 10 yrs'; }
  else if (d.reason !== 'dismissal') { gDays = years >= 10 ? hrSetting('gratuity_days_per_year_10plus') : years >= 1 ? hrSetting('gratuity_days_per_year') : 0; gBasis = `${hrSetting('gratuity_days_per_year')} days' basic per completed year (${hrSetting('gratuity_days_per_year_10plus')} after 10 yrs)`; }
  else gBasis = 'No gratuity on dismissal for misconduct';
  const gratuity = gDays * yrs * basicDay;
  const pf = one("SELECT COALESCE(SUM(p.pf_employee),0) emp, COALESCE(SUM(p.pf_employer),0) er FROM hr_payslips p JOIN hr_payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status IN ('approved','paid')", empId)!;
  const vested = years >= hrSetting('pf_vesting_years');
  const pfRefund = e.pf_member ? e.pf_opening + pf.emp + (vested ? pf.er : 0) : 0;
  const notice = hrSetting('notice_days');
  const served = Math.max(0, Math.round(+(d.notice_served_days ?? notice)));
  const noticeDed = d.reason === 'resignation' && served < notice ? (notice - served) * basicDay : 0;
  const noticePay = ['termination', 'retrenchment'].includes(d.reason) ? (e.category === 'worker' ? 120 : 60) * basicDay : 0;
  const advance = all("SELECT * FROM hr_advances WHERE employee_id = ? AND status = 'open'", empId).reduce((s, a) => s + (a.amount - a.recovered), 0);
  const earnings = salary + encash + noticePay;
  const net = earnings + gratuity + pfRefund - noticeDed - advance;
  return {
    employee: publicEmp(e), date: d.date, reason: d.reason, service_years: r2(years), components: {
      unpaid_salary: r2(salary), unpaid_days: payDays, window_from: winFrom, el_balance_days: r2(el), leave_encashment: r2(encash), notice_pay: r2(noticePay),
      gratuity: r2(gratuity), gratuity_days_per_year: gDays, gratuity_years: yrs, gratuity_basis: gBasis, pf_refund: r2(pfRefund), pf_employer_vested: vested,
      notice_required_days: notice, notice_served_days: served, notice_shortfall_deduction: r2(noticeDed), advance_recovery: r2(advance),
    },
    net: r2(net),
  };
}

export function settle(empId: number, d: { date: string; reason: string; notice_served_days?: number }, user: User) {
  return tx(() => {
    const e = one('SELECT * FROM hr_employees WHERE id = ?', empId);
    if (!e || e.status !== 'active') throw new AppError('Employee is not active');
    if (one("SELECT no FROM hr_payroll_runs WHERE status IN ('draft','pending_approval') AND month >= ?", d.date.slice(0, 7)))
      throw new AppError('A payroll run covering the separation month is in progress — finish or cancel it first');
    const q = settlementQuote(empId, d);
    if (q.net < 0) throw new AppError('Deductions exceed dues — recover the difference before settling');
    const c = q.components;
    const no = nextNo('FS');
    const j = postJournal({
      date: d.date > today() ? today() : d.date, ref_type: 'FINAL_SETTLEMENT', ref_no: no, narration: `Final settlement ${e.code} ${e.name} (${d.reason})`, source: 'hr', user: user.username,
      lines: [
        { account: '5300', debit: r2(c.unpaid_salary + c.leave_encashment + c.notice_pay), cost_center: e.cost_center }, { account: '5310', debit: c.gratuity, cost_center: e.cost_center },
        { account: '2410', debit: c.pf_refund }, { account: '2400', credit: q.net }, { account: '1510', credit: c.advance_recovery }, { account: '4500', credit: c.notice_shortfall_deduction },
      ],
    });
    const id = insert('hr_settlements', { no, employee_id: empId, separation_date: d.date, reason: d.reason, details: JSON.stringify(q.components), net: q.net, status: 'settled', journal_no: j.no, created_by: user.username, created_at: nowIso() });
    update('hr_employees', empId, { status: 'separated', separation_date: d.date, separation_reason: d.reason, updated_at: nowIso() });
    run("UPDATE hr_advances SET recovered = amount, status = 'closed' WHERE employee_id = ? AND status = 'open'", empId);
    audit(user.username, 'hr_settlement', id, 'settled', undefined, { no, employee: e.code, net: q.net, components: c });
    return { ...one('SELECT * FROM hr_settlements WHERE id = ?', id)!, quote: q };
  });
}

/* ───────────── Employee master ───────────── */

const EMP_FIELDS = ['name', 'gender', 'dob', 'nid', 'phone', 'category', 'grade', 'department', 'designation', 'shift_group', 'weekly_off', 'join_date', 'pay_mode', 'bank_name', 'account_no', 'basic', 'house_rent', 'medical', 'conveyance', 'food', 'pf_member', 'tax_monthly'];
function validateEmp(d: Row, existing?: Row) {
  const v = { ...existing, ...d };
  if (!v.name?.trim()) throw new AppError('Name is required');
  if (!['worker', 'staff', 'management'].includes(v.category)) throw new AppError('Category must be worker, staff or management');
  if (!DEPT_CC[v.department]) throw new AppError('Select a department');
  if (!['A', 'B', 'C', 'G'].includes(v.shift_group)) throw new AppError('Shift group must be A, B, C or G');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.join_date ?? '')) throw new AppError('Joining date is required');
  if (!(+v.basic > 0)) throw new AppError('Basic salary must be positive');
  for (const k of ['house_rent', 'medical', 'conveyance', 'food', 'tax_monthly']) if (+v[k] < 0) throw new AppError(`${k.replace('_', ' ')} cannot be negative`);
  if (!['bank', 'bkash', 'nagad', 'cash'].includes(v.pay_mode)) throw new AppError('Pay mode must be bank, bkash, nagad or cash');
  if (v.pay_mode === 'bank' && (!v.bank_name || !/^\d{10,17}$/.test(v.account_no ?? ''))) throw new AppError('Bank name and a 10–17 digit account number are required');
  if (['bkash', 'nagad'].includes(v.pay_mode) && !/^01\d{9}$/.test(v.account_no ?? '')) throw new AppError('MFS wallet must be an 11-digit mobile number starting 01');
}

/* ───────────── Seed ───────────── */

const MALE = ['Md. Rafiqul', 'Md. Shahidul', 'Kamal', 'Jamal', 'Mizanur', 'Habibur', 'Anwar', 'Delwar', 'Sohel', 'Rubel', 'Shakil', 'Nazmul', 'Faruk', 'Alamgir', 'Monir', 'Shafiqul', 'Mostafa', 'Iqbal', 'Harun', 'Babul', 'Sabbir', 'Tanvir', 'Rakibul', 'Arif', 'Jahangir', 'Belal', 'Selim', 'Nurul', 'Kawsar', 'Abul', 'Mamun', 'Masud', 'Rashed', 'Ziaur', 'Bipul', 'Sujit', 'Pradip', 'Liton', 'Emon', 'Sumon'];
const FEMALE = ['Nasrin', 'Shirin', 'Tania', 'Rokeya', 'Fatema', 'Sharmin', 'Ayesha', 'Jesmin', 'Farzana', 'Sumaiya'];
const LAST = ['Islam', 'Hossain', 'Rahman', 'Uddin', 'Ahmed', 'Miah', 'Sarker', 'Chowdhury', 'Khan', 'Alam', 'Haque', 'Kabir', 'Talukder', 'Bhuiyan', 'Molla', 'Sheikh'];
const HINDU_LAST = ['Das', 'Barua', 'Dey', 'Nath'];
const BANKS = ['Islami Bank Bangladesh, Agrabad', 'Dutch-Bangla Bank, Sitakunda', 'Sonali Bank, Kumira', 'BRAC Bank, Agrabad'];
const DEPTS: [dept: string, workers: number, staff: number, mgmt: number, shift: boolean, titles: [string, string, string]][] = [
  ['Melt shop', 30, 4, 2, true, ['Furnace helper', 'Shift in-charge (SMS)', 'Manager — Melt shop']],
  ['CCM', 12, 2, 0, true, ['CCM operator', 'CCM shift engineer', '']],
  ['Rolling mill', 33, 5, 2, true, ['Mill operator', 'Mill shift engineer', 'Manager — Rolling mill']],
  ['Maintenance', 13, 4, 1, true, ['Fitter / electrician', 'Maintenance engineer', 'Head of maintenance']],
  ['Quality control', 4, 3, 1, true, ['Sampler / lab assistant', 'QC chemist', 'QC manager']],
  ['Stores & yard', 7, 3, 0, true, ['Yard helper / crane operator', 'Store keeper', '']],
  ['Admin, HR & Accounts', 2, 8, 2, false, ['Office assistant', 'Executive', 'Manager']],
  ['Sales & dispatch', 0, 6, 0, false, ['', 'Dispatch / sales executive', '']],
  ['Security', 6, 0, 0, true, ['Security guard', '', '']],
];

const hrDef: ModuleDef = {
  id: 'hr',
  title: 'HR & Payroll',
  order: 63,
  roles: { hr: 'HR / Payroll Officer' },
  access: { hr: 'w', accounts: 'r' },
  approvers: { payroll_approval: ['admin', 'md', 'plant_head'] },
  schema: SCHEMA,
  init() {
    approvalEffects.payroll_approval = (a, ok, user) => {
      const r = runRow(a.ref_id);
      if (r.status !== 'pending_approval') throw new AppError('Payroll run is not awaiting approval');
      if (!ok) {
        update('hr_payroll_runs', r.id, { status: 'rejected', remarks: a.remarks ?? null });
        audit(user.username, 'hr_payroll_run', r.id, 'rejected');
        return;
      }
      const j = postPayroll(r.id, user);
      update('hr_payroll_runs', r.id, { status: 'approved', approved_by: user.username, approved_at: nowIso(), journal_no: j.no });
      for (const p of all('SELECT employee_id, advance FROM hr_payslips WHERE run_id = ? AND advance > 0', r.id)) {
        let left = p.advance;
        for (const adv of all("SELECT * FROM hr_advances WHERE employee_id = ? AND status = 'open' ORDER BY id", p.employee_id)) {
          if (left <= 0) break;
          const take = Math.min(left, adv.amount - adv.recovered);
          left -= take;
          update('hr_advances', adv.id, { recovered: r2(adv.recovered + take), status: adv.recovered + take >= adv.amount - 0.01 ? 'closed' : 'open' });
        }
      }
      audit(user.username, 'hr_payroll_run', r.id, 'approved', { status: 'pending_approval' }, { status: 'approved', journal: j.no });
    };
  },
  routes(api) {
    const r = allow('hr', 'r'), w = allow('hr', 'w');
    api.get('/hr/manhours', (req, res) => res.json(manHours(String(req.query.from || addDays(today(), -30)), String(req.query.to || today()))));
    api.get('/hr/overview', r, (_req, res) => {
      const t = today(), y = addDays(t, -1), m = monthOf(t);
      const att = (d: string) => one("SELECT COUNT(*) FILTER (WHERE status = 'P') p, COUNT(*) FILTER (WHERE status IN ('P','A','L')) due, COALESCE(SUM(ot_hours),0) ot FROM hr_attendance WHERE date = ?", d)!;
      const ay = att(y);
      res.json({
        headcount: all("SELECT department, category, COUNT(*) n FROM hr_employees WHERE status = 'active' GROUP BY department, category ORDER BY department"),
        active: one("SELECT COUNT(*) n FROM hr_employees WHERE status = 'active'")!.n, yesterday: { date: y, present: ay.p, rostered: ay.due, pct: ay.due ? r2((ay.p / ay.due) * 100) : null, ot_hours: ay.ot },
        mtd: manHours(`${m}-01`, t), last_month: manHours(monthRange(prevMonth(m)).from, monthRange(prevMonth(m)).to),
        pending_leaves: one("SELECT COUNT(*) n FROM hr_leaves WHERE status = 'applied'")!.n,
        runs: all('SELECT * FROM hr_payroll_runs ORDER BY month DESC LIMIT 6'),
        monthly_cost: all("SELECT r.month, SUM(p.gross) gross, SUM(p.pf_employer) er, SUM(p.ot_amount) ot, SUM(p.incentive) incentive FROM hr_payslips p JOIN hr_payroll_runs r ON r.id = p.run_id WHERE r.status != 'cancelled' GROUP BY r.month ORDER BY r.month"),
      });
    });
    api.get('/hr/employees', r, (req, res) => {
      const conds = ['1=1'], p: any[] = [];
      if (req.query.status) { conds.push('status = ?'); p.push(req.query.status); }
      if (req.query.department) { conds.push('department = ?'); p.push(req.query.department); }
      if (req.query.q) { conds.push('(name LIKE ? OR code LIKE ? OR designation LIKE ?)'); p.push(...Array(3).fill(`%${req.query.q}%`)); }
      res.json(all(`SELECT * FROM hr_employees WHERE ${conds.join(' AND ')} ORDER BY code`, ...p).map(publicEmp));
    });
    api.get('/hr/employees/:id', r, (req, res) => {
      const e = one('SELECT * FROM hr_employees WHERE id = ?', +req.params.id);
      if (!e) throw new AppError('Employee not found', 404);
      res.json({ ...publicEmp(e), balances: leaveBalances(e.id), advances: all('SELECT * FROM hr_advances WHERE employee_id = ? ORDER BY id DESC', e.id), leaves: all('SELECT * FROM hr_leaves WHERE employee_id = ? ORDER BY id DESC LIMIT 20', e.id), settlement: one('SELECT * FROM hr_settlements WHERE employee_id = ?', e.id) ?? null });
    });
    api.post('/hr/employees', w, (req, res) => {
      const d = Object.fromEntries(EMP_FIELDS.filter((k) => req.body[k] !== undefined).map((k) => [k, req.body[k]]));
      d.house_rent ??= r2(+d.basic * 0.5); d.medical ??= 750; d.conveyance ??= 450; d.food ??= 1250; d.weekly_off ??= 5;
      validateEmp(d);
      const code = `E-${String((one('SELECT COUNT(*) n FROM hr_employees')!.n as number) + 1001)}`;
      const id = tx(() => {
        const i = insert('hr_employees', { ...d, code, status: 'active', cost_center: DEPT_CC[d.department], created_at: nowIso(), updated_at: nowIso() });
        audit(U(req).username, 'hr_employee', i, 'created', undefined, { ...d, account_no: mask(d.account_no) });
        return i;
      });
      res.json(publicEmp(one('SELECT * FROM hr_employees WHERE id = ?', id)!));
    });
    api.put('/hr/employees/:id', w, (req, res) => {
      const e = one('SELECT * FROM hr_employees WHERE id = ?', +req.params.id);
      if (!e) throw new AppError('Employee not found', 404);
      const d = Object.fromEntries(EMP_FIELDS.filter((k) => req.body[k] !== undefined && req.body[k] !== e[k]).map((k) => [k, req.body[k]]));
      if (d.account_no && /•/.test(d.account_no)) delete d.account_no; // masked value echoed back — unchanged
      validateEmp(d, e);
      if (!Object.keys(d).length) return res.json(publicEmp(e));
      tx(() => {
        update('hr_employees', e.id, { ...d, cost_center: DEPT_CC[d.department ?? e.department], updated_at: nowIso() });
        const old = Object.fromEntries(Object.keys(d).map((k) => [k, k === 'account_no' ? mask(e[k]) : e[k]]));
        audit(U(req).username, 'hr_employee', e.id, 'updated', old, { ...d, ...(d.account_no ? { account_no: mask(d.account_no) } : {}) });
      });
      res.json(publicEmp(one('SELECT * FROM hr_employees WHERE id = ?', e.id)!));
    });
    api.get('/hr/attendance', r, (req, res) => {
      const date = String(req.query.date || addDays(today(), -1));
      res.json(all(`SELECT e.id employee_id, e.code, e.name, e.department, e.shift_group, a.status, a.shift, a.in_time, a.out_time, a.hours, a.ot_hours, a.late_min, a.source
        FROM hr_employees e LEFT JOIN hr_attendance a ON a.employee_id = e.id AND a.date = ? WHERE e.status = 'active' AND e.join_date <= ? ORDER BY e.department, e.code`, date, date)
        .map((x) => ({ ...x, date, roster_shift: rosterShift(x.shift_group, date) })));
    });
    api.get('/hr/attendance/summary', r, (req, res) => {
      const { from, to } = monthRange(String(req.query.month || monthOf(today())));
      res.json(all(`SELECT e.id, e.code, e.name, e.department, e.category, COUNT(*) FILTER (WHERE a.status = 'P') present, COUNT(*) FILTER (WHERE a.status = 'A') absent,
          COUNT(*) FILTER (WHERE a.status = 'L') leave, COUNT(*) FILTER (WHERE a.status IN ('W','H')) off, COALESCE(SUM(a.ot_hours),0) ot_hours, COALESCE(SUM(a.hours),0) hours,
          COUNT(*) FILTER (WHERE a.late_min > 0) late FROM hr_employees e LEFT JOIN hr_attendance a ON a.employee_id = e.id AND a.date BETWEEN ? AND ?
        WHERE e.join_date <= ? GROUP BY e.id ORDER BY e.department, e.code`, from, to, to));
    });
    api.post('/hr/attendance', w, (req, res) => {
      const d = req.body ?? {};
      const e = one('SELECT * FROM hr_employees WHERE id = ?', d.employee_id);
      if (!e) throw new AppError('Employee not found');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date ?? '') || d.date > today() || d.date < e.join_date) throw new AppError('Date is invalid');
      if (!['P', 'A', 'L', 'W', 'H'].includes(d.status)) throw new AppError('Status must be P, A, L, W or H');
      const ot = +d.ot_hours || 0;
      if (ot < 0 || ot > 4) throw new AppError('Overtime must be between 0 and 4 hours a day');
      const old = one('SELECT * FROM hr_attendance WHERE employee_id = ? AND date = ?', e.id, d.date);
      const shift = rosterShift(e.shift_group, d.date);
      const hours = d.status === 'P' ? hrSetting('shift_hours') + ot : 0;
      run(`INSERT INTO hr_attendance (employee_id, date, shift, status, in_time, out_time, hours, ot_hours, late_min, source) VALUES (?,?,?,?,?,?,?,?,?,'manual')
        ON CONFLICT(employee_id, date) DO UPDATE SET status = excluded.status, in_time = excluded.in_time, out_time = excluded.out_time, hours = excluded.hours, ot_hours = excluded.ot_hours, late_min = excluded.late_min, source = 'manual'`,
        e.id, d.date, shift, d.status, d.status === 'P' ? d.in_time ?? SHIFT_TIMES[shift][0] : null, d.status === 'P' ? d.out_time ?? SHIFT_TIMES[shift][1] : null, hours, d.status === 'P' ? ot : 0, d.status === 'P' ? Math.max(0, Math.round(+d.late_min || 0)) : 0);
      audit(U(req).username, 'hr_attendance', `${e.code}/${d.date}`, old ? 'corrected' : 'marked', old ? { status: old.status, ot_hours: old.ot_hours } : undefined, { status: d.status, ot_hours: ot });
      res.json({ ok: true });
    });
    api.get('/hr/leave-types', r, (_req, res) => res.json(all('SELECT * FROM hr_leave_types ORDER BY rowid')));
    api.get('/hr/holidays', r, (_req, res) => res.json(all('SELECT * FROM hr_holidays ORDER BY date')));
    api.get('/hr/leaves', r, (req, res) => res.json(all(`SELECT l.*, e.code, e.name, e.department FROM hr_leaves l JOIN hr_employees e ON e.id = l.employee_id ${req.query.status ? 'WHERE l.status = ?' : ''} ORDER BY l.id DESC LIMIT 300`, ...(req.query.status ? [req.query.status] : []))));
    api.post('/hr/leaves', w, (req, res) => res.json(applyLeave(req.body ?? {}, U(req))));
    api.post('/hr/leaves/:id/decide', w, (req, res) => res.json(decideLeave(+req.params.id, req.body.decision, req.body.remarks ?? '', U(req))));
    api.get('/hr/leave-balances/:id', r, (req, res) => res.json(leaveBalances(+req.params.id)));
    api.get('/hr/advances', r, (_req, res) => res.json(all('SELECT a.*, e.code, e.name FROM hr_advances a JOIN hr_employees e ON e.id = a.employee_id ORDER BY a.id DESC')));
    api.post('/hr/advances', w, (req, res) => {
      const d = req.body ?? {};
      const e = one("SELECT * FROM hr_employees WHERE id = ? AND status = 'active'", d.employee_id);
      if (!e) throw new AppError('Employee not found');
      if (!(+d.amount > 0) || !(+d.installment > 0) || +d.installment > +d.amount) throw new AppError('Amount and installment must be positive; installment ≤ amount');
      if (+d.amount > e.basic * 3) throw new AppError('Advance cannot exceed three months’ basic');
      if (one("SELECT id FROM hr_advances WHERE employee_id = ? AND status = 'open'", e.id)) throw new AppError('Employee already has an open advance');
      const id = tx(() => {
        const i = insert('hr_advances', { no: nextNo('ADV'), employee_id: e.id, date: today(), amount: +d.amount, installment: +d.installment, purpose: d.purpose ?? null, status: 'open', created_by: U(req).username });
        audit(U(req).username, 'hr_advance', i, 'created', undefined, d);
        return i;
      });
      res.json(one('SELECT * FROM hr_advances WHERE id = ?', id));
    });
    api.get('/hr/payroll', r, (_req, res) => res.json(all('SELECT * FROM hr_payroll_runs ORDER BY month DESC, id DESC')));
    api.get('/hr/payroll/:id', r, (req, res) => {
      const run_ = runRow(+req.params.id);
      res.json({ ...run_, payslips: all('SELECT p.*, e.code, e.name, e.category, e.designation FROM hr_payslips p JOIN hr_employees e ON e.id = p.employee_id WHERE p.run_id = ? ORDER BY e.code', run_.id).map((p) => ({ ...p, account_no: mask(p.account_no) })) });
    });
    api.post('/hr/payroll', w, (req, res) => res.json(createPayrollRun(req.body ?? {}, U(req))));
    api.post('/hr/payroll/:id/recompute', w, (req, res) => res.json(recomputeRun(+req.params.id, U(req))));
    api.post('/hr/payroll/:id/submit', w, (req, res) => res.json(submitRun(+req.params.id, U(req))));
    api.post('/hr/payroll/:id/pay', w, (req, res) => res.json(payRun(+req.params.id, U(req))));
    api.post('/hr/payroll/:id/cancel', w, (req, res) => {
      const run_ = runRow(+req.params.id);
      if (!['draft', 'rejected'].includes(run_.status)) throw new AppError('Only draft or rejected runs can be cancelled');
      update('hr_payroll_runs', run_.id, { status: 'cancelled' });
      audit(U(req).username, 'hr_payroll_run', run_.id, 'cancelled');
      res.json(runRow(run_.id));
    });
    /** Bank / MFS advice: full account numbers (it goes to the bank), so only for HR write and audited. */
    api.get('/hr/payroll/:id/advice.csv', w, (req, res) => {
      const run_ = runRow(+req.params.id);
      if (!['approved', 'paid'].includes(run_.status)) throw new AppError('Advice files are available only after approval');
      const channel = String(req.query.channel || 'bank');
      const modes = channel === 'mfs' ? ['bkash', 'nagad'] : channel === 'cash' ? ['cash'] : ['bank'];
      const rows = all(`SELECT e.code, e.name, p.pay_mode, p.bank_name, p.account_no, p.net FROM hr_payslips p JOIN hr_employees e ON e.id = p.employee_id WHERE p.run_id = ? AND p.pay_mode IN (${modes.map(() => '?').join(',')}) ORDER BY e.code`, run_.id, ...modes);
      const out = rows.map((x, i) => ({ sl: i + 1, employee_code: x.code, name: x.name, channel: x.pay_mode, bank_or_wallet: x.pay_mode === 'bank' ? x.bank_name : x.pay_mode, account: x.account_no, amount_bdt: x.net.toFixed(2), narration: `Salary ${run_.month}` }));
      out.push({ sl: '', employee_code: '', name: 'TOTAL', channel: '', bank_or_wallet: '', account: '', amount_bdt: rows.reduce((s, x) => s + x.net, 0).toFixed(2), narration: `${rows.length} payees` } as any);
      audit(U(req).username, 'hr_payroll_run', run_.id, 'advice_downloaded', undefined, { channel, payees: rows.length });
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', `attachment; filename="salary-advice-${run_.month}-${channel}.csv"`);
      res.send(csv(out));
    });
    /** One payslip: HR, or the employee it belongs to (approved / paid runs only). */
    api.get('/hr/payslips/:id', (req, res) => {
      const u = U(req);
      const p = one('SELECT p.*, r.no run_no, r.status run_status, r.festival_bonus festival_name, e.code, e.name, e.designation, e.category, e.grade, e.join_date FROM hr_payslips p JOIN hr_payroll_runs r ON r.id = p.run_id JOIN hr_employees e ON e.id = p.employee_id WHERE p.id = ?', +req.params.id);
      if (!p) throw new AppError('Payslip not found', 404);
      const own = u.employee_id && u.employee_id === p.employee_id;
      if (!own && !ROLES[u.role]?.access.hr) throw new AppError('You can only view your own payslips', 403);
      if (own && !['approved', 'paid'].includes(p.run_status)) throw new AppError('This payslip is not released yet', 403);
      res.json({ ...p, account_no: mask(p.account_no) });
    });
    api.get('/hr/employees/:id/settlement', r, (req, res) => res.json(settlementQuote(+req.params.id, { date: String(req.query.date || today()), reason: String(req.query.reason || 'resignation'), notice_served_days: req.query.notice_served_days != null ? +req.query.notice_served_days : undefined })));
    api.post('/hr/employees/:id/settle', w, (req, res) => res.json(settle(+req.params.id, req.body ?? {}, U(req))));
    api.get('/hr/settlements', r, (_req, res) => res.json(all('SELECT s.*, e.code, e.name, e.department FROM hr_settlements s JOIN hr_employees e ON e.id = s.employee_id ORDER BY s.id DESC')));
    api.get('/hr/settings', r, (_req, res) => res.json(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, hrSetting(k)]))));
    api.put('/hr/settings', w, (req, res) => {
      for (const [k, v] of Object.entries(req.body ?? {})) {
        if (!(k in DEFAULTS)) continue;
        if (!(Number(v) >= 0)) throw new AppError(`${k} must be zero or more`);
        audit(U(req).username, 'hr_setting', k, 'updated', { value: hrSetting(k) }, { value: Number(v) });
        run('INSERT OR REPLACE INTO hr_settings (key, value) VALUES (?, ?)', k, Number(v));
      }
      res.json({ ok: true });
    });
  },
  dashboard() {
    const alerts = [];
    const pend = one("SELECT COUNT(*) n FROM hr_payroll_runs WHERE status = 'pending_approval'")!.n;
    if (pend) alerts.push({ level: 'info', text: `${pend} payroll run(s) awaiting approval`, link: '/approvals' });
    const lv = one("SELECT COUNT(*) n FROM hr_leaves WHERE status = 'applied'")!.n;
    if (lv) alerts.push({ level: 'info', text: `${lv} leave application(s) waiting for HR`, link: '/hr?tab=leave' });
    return { alerts };
  },
  seed() {
    addDemoUser('hr', 'HR / Payroll Officer', 'hr');
    const u = { username: 'hr', role: 'hr' };
    const rnd = prng(2006);
    const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
    const t = realToday();
    const thisMonth = monthOf(t), m1 = prevMonth(thisMonth), m2 = prevMonth(m1);
    const attFrom = monthRange(m2).from;
    let empId = 0;
    tx(() => {
      for (const [k, v] of Object.entries(DEFAULTS)) run('INSERT OR IGNORE INTO hr_settings (key, value) VALUES (?, ?)', k, v);
      const lt: [string, string, number, number, string | null, string][] = [
        ['CL', 'Casual leave', 10, 1, null, 'BLA s.115: 10 days a year, not carried forward'], ['SL', 'Sick leave', 14, 1, null, 'BLA s.116: 14 days a year on full wages'],
        ['EL', 'Earned (annual) leave', 0, 1, null, 'BLA s.117: one day for every 18 days worked'], ['ML', 'Maternity leave', 112, 1, 'F', 'BLA s.46: 16 weeks with maternity benefit'],
        ['LWP', 'Leave without pay', 365, 0, null, 'Unpaid — deducted as absence'],
      ];
      for (const [code, name, d, paid, gender, note] of lt) run('INSERT OR IGNORE INTO hr_leave_types (code, name, days_per_year, paid, gender, note) VALUES (?,?,?,?,?,?)', code, name, d, paid, gender, note);
      for (const [date, name] of [[`${t.slice(0, 4)}-10-20`, 'Durga Puja (Bijoya Dashami)'], [`${t.slice(0, 4)}-12-16`, 'Victory Day'], [`${t.slice(0, 4)}-12-25`, 'Christmas Day']]) run('INSERT OR IGNORE INTO hr_holidays (date, name) VALUES (?, ?)', date, name);
      const holidays = new Set(all('SELECT date FROM hr_holidays').map((h) => h.date));

      // Employee master
      let n = 1001;
      const insEmp = db.prepare(`INSERT INTO hr_employees (code, name, gender, dob, nid, phone, category, grade, department, designation, shift_group, weekly_off, join_date, status, pay_mode, bank_name, account_no,
        basic, house_rent, medical, conveyance, food, pf_member, pf_opening, el_opening, tax_monthly, cost_center, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const [dept, nw, ns, nm, shift, titles] of DEPTS) {
        const cats: ['worker' | 'staff' | 'management', number][] = [['worker', nw], ['staff', ns], ['management', nm]];
        for (const [cat, count] of cats) for (let i = 0; i < count; i++) {
          const female = (dept.startsWith('Admin') || dept === 'Quality control' || dept === 'Sales & dispatch') && rnd() < 0.35;
          const hindu = rnd() < 0.08;
          const name = female ? `${pick(FEMALE)} ${hindu ? pick(HINDU_LAST) : pick(LAST)}` : `${pick(MALE)} ${hindu ? pick(HINDU_LAST) : pick(LAST)}`;
          const yrs = cat === 'management' ? 4 + rnd() * 10 : rnd() * 12;
          let join = addDays(t, -Math.floor(yrs * 365) - 40);
          if (n === 1020) join = `${m1}-10`; // a mid-month joiner last month (pro-rated salary)
          const basic = cat === 'worker' ? Math.round((8500 + rnd() * 7500) / 50) * 50 : cat === 'staff' ? Math.round((22000 + rnd() * 18000) / 500) * 500 : Math.round((65000 + rnd() * 45000) / 1000) * 1000;
          const grade = cat === 'worker' ? `W${1 + Math.min(3, Math.floor((basic - 8500) / 2500))}` : cat === 'staff' ? `S${1 + Math.min(2, Math.floor((basic - 22000) / 6000))}` : `M${basic > 90000 ? 2 : 1}`;
          const mfs = cat === 'worker' && rnd() < 0.6;
          const cash = dept === 'Security' && i < 2;
          const phone = '01' + pick(['3', '7', '8', '9', '5', '6']) + String(Math.floor(10_000_000 + rnd() * 89_999_999));
          const payMode = cash ? 'cash' : mfs ? pick(['bkash', 'nagad']) : 'bank';
          insEmp.run(`E-${n++}`, name, female ? 'F' : 'M', addDays('1975-01-01', Math.floor(rnd() * 9000)), String(Math.floor(1e9 + rnd() * 8.9e9)), phone, cat, grade, dept,
            titles[cat === 'worker' ? 0 : cat === 'staff' ? 1 : 2], shift && cat !== 'management' ? ['A', 'B', 'C'][i % 3] : 'G', shift && cat !== 'management' ? (i % 7) : 5, join, payMode,
            payMode === 'bank' ? pick(BANKS) : null, payMode === 'bank' ? String(Math.floor(1e12 + rnd() * 8.9e12)) : payMode === 'cash' ? null : phone,
            basic, r2(basic * 0.5), cat === 'worker' ? 750 : cat === 'staff' ? 1500 : 3000, cat === 'worker' ? 450 : cat === 'staff' ? 2000 : 5000, 1250,
            cat !== 'worker' || yrs > 1 ? 1 : 0, cat !== 'worker' || yrs > 1 ? r0(basic * 0.2 * Math.min(yrs, 8) * 12 / 10) : 0, r0(rnd() * 14), cat === 'management' ? r0(basic * 0.06) : cat === 'staff' && basic > 34000 ? 600 : 0,
            DEPT_CC[dept], nowIso(), nowIso());
        }
      }
      const emps = all('SELECT * FROM hr_employees');
      // Leave: some approved CL/SL in the period (also marks those days L in attendance).
      const leaveDays = new Map<string, string>();
      const insLv = db.prepare("INSERT INTO hr_leaves (no, employee_id, type, from_date, to_date, days, reason, status, applied_by, applied_at, decided_by, decided_at) VALUES (?,?,?,?,?,?,?, 'approved', ?, ?, 'hr', ?)");
      for (const e of emps) {
        if (rnd() > 0.35) continue;
        const start = addDays(attFrom, Math.floor(rnd() * 55));
        if (start < e.join_date) continue;
        const len = 1 + Math.floor(rnd() * 3);
        const type = rnd() < 0.6 ? 'CL' : 'SL';
        insLv.run(nextNo('HRLV'), e.id, type, start, addDays(start, len - 1), len, type === 'CL' ? pick(['Family programme', 'Personal work', 'Village visit']) : pick(['Fever', 'Stomach upset', 'Doctor visit']), 'hr', nowIso(), nowIso());
        for (let k = 0; k < len; k++) leaveDays.set(`${e.id}|${addDays(start, k)}`, type);
      }
      // Attendance: rotating A/B/C shifts, weekly off, holidays, ~2.5 % absence, late arrivals and overtime.
      const insAtt = db.prepare('INSERT INTO hr_attendance (employee_id, date, shift, status, in_time, out_time, hours, ot_hours, late_min, source) VALUES (?,?,?,?,?,?,?,?,?,?)');
      const sh = hrSetting('shift_hours');
      for (const e of emps) {
        const prod = !!INCENTIVE_POOL[e.department] || e.department === 'Maintenance';
        for (let d = attFrom > e.join_date ? attFrom : e.join_date; d < t; d = addDays(d, 1)) {
          const shift = rosterShift(e.shift_group, d);
          let status = 'P';
          if (holidays.has(d)) status = 'H';
          else if (dayOfWeek(d) === e.weekly_off) status = 'W';
          else if (leaveDays.has(`${e.id}|${d}`)) status = 'L';
          else if (rnd() < 0.025) status = 'A';
          const late = status === 'P' && rnd() < 0.06 ? 5 + Math.floor(rnd() * 35) : 0;
          const ot = status === 'P' && e.category !== 'management' && rnd() < (prod ? 0.3 : 0.08) ? [1, 1.5, 2, 2, 3][Math.floor(rnd() * 5)] : 0;
          const [tin, tout] = SHIFT_TIMES[shift];
          insAtt.run(e.id, d, shift, status, status === 'P' ? tin : null, status === 'P' ? tout : null, status === 'P' ? sh + ot : 0, ot, late, 'biometric');
        }
      }
      // Salary advances
      for (const e of emps.filter((x) => x.category === 'worker').slice(3, 60).filter(() => rnd() < 0.12)) insert('hr_advances', { no: nextNo('ADV'), employee_id: e.id, date: `${m2}-05`, amount: 15000, installment: 3000, recovered: 0, status: 'open', purpose: pick(['Medical treatment', 'Child admission', 'House repair']), created_by: 'hr' });
      empId = one("SELECT id FROM hr_employees WHERE department = 'Rolling mill' AND category = 'worker' AND pay_mode = 'bkash' ORDER BY id LIMIT 1")?.id ?? emps[40].id;
    });
    // Payroll: two months ago approved, paid and posted; last month submitted and waiting for the checker.
    const run1 = createPayrollRun({ month: m2 }, u);
    submitRun(run1.id, u);
    try {
      decideApproval(one('SELECT approval_id a FROM hr_payroll_runs WHERE id = ?', run1.id)!.a, 'approved', 'Checked against attendance register and bank advice', { username: 'md', role: 'md' });
      payRun(run1.id, u);
    } catch (e) { console.error('hr seed approval:', (e as Error).message); }
    // A resignation settled last month (so excluded from that month's payroll).
    const leaver = one("SELECT id FROM hr_employees WHERE department = 'Stores & yard' AND category = 'worker' AND join_date < ? ORDER BY join_date LIMIT 1", addDays(t, -6 * 365));
    if (leaver) try { settle(leaver.id, { date: `${m1}-15`, reason: 'resignation', notice_served_days: 60 }, u); } catch (e) { console.error('hr seed settlement:', (e as Error).message); }
    const run2 = createPayrollRun({ month: m1 }, u);
    submitRun(run2.id, u);
    const me = one('SELECT * FROM hr_employees WHERE id = ?', empId)!;
    addDemoUser('emp', me.name, 'employee', { employee_id: me.id });
    applyLeave({ employee_id: me.id, type: 'CL', from_date: addDays(t, 6), to_date: addDays(t, 7), reason: 'Sister’s wedding in Mirsharai' }, { username: 'emp' });
    const melter = one("SELECT id FROM hr_employees WHERE department = 'Melt shop' AND status = 'active' ORDER BY id LIMIT 1 OFFSET 5")!.id as number;
    applyLeave({ employee_id: melter, type: 'SL', from_date: addDays(t, -1), to_date: addDays(t, -1), reason: 'Fever, doctor’s note attached' }, { username: 'melt' });
  },
};

/* ───────────── Employee Self-Service ───────────── */

const essDef: ModuleDef = {
  id: 'ess',
  title: 'Employee Self-Service',
  order: 63,
  roles: { employee: 'Employee (self-service)' },
  access: { employee: 'w' },
  routes(api) {
    // Every login can open ESS; what it shows depends on users.employee_id (set when the login is linked to an employee).
    for (const role of Object.values(ROLES)) role.access.ess ??= 'r';
    const me = (req: any) => {
      const id = U(req).employee_id;
      if (!id) throw new AppError('Your login is not linked to an employee record — ask HR to link it', 403);
      const e = one('SELECT * FROM hr_employees WHERE id = ?', id);
      if (!e) throw new AppError('Employee record not found', 404);
      return e;
    };
    api.get('/ess/me', (req, res) => {
      const e = me(req);
      const m = monthOf(today());
      res.json({
        employee: publicEmp(e), balances: leaveBalances(e.id), leaves: all('SELECT * FROM hr_leaves WHERE employee_id = ? ORDER BY id DESC LIMIT 20', e.id),
        leave_types: all('SELECT * FROM hr_leave_types ORDER BY rowid').filter((t) => !t.gender || t.gender === e.gender),
        payslips: all("SELECT p.id, p.month, p.gross, p.total_deduction, p.net, r.status FROM hr_payslips p JOIN hr_payroll_runs r ON r.id = p.run_id WHERE p.employee_id = ? AND r.status IN ('approved','paid') ORDER BY p.month DESC", e.id),
        attendance: all('SELECT date, shift, status, in_time, out_time, hours, ot_hours, late_min FROM hr_attendance WHERE employee_id = ? AND date >= ? ORDER BY date DESC', e.id, monthRange(prevMonth(m)).from),
      });
    });
    api.post('/ess/leave', (req, res) => {
      const e = me(req);
      res.json(applyLeave({ ...req.body, employee_id: e.id }, U(req)));
    });
    api.post('/ess/leave/:id/cancel', (req, res) => {
      const e = me(req);
      const l = one('SELECT * FROM hr_leaves WHERE id = ? AND employee_id = ?', +req.params.id, e.id);
      if (!l) throw new AppError('Leave not found', 404);
      if (l.status !== 'applied') throw new AppError('Only pending applications can be withdrawn');
      update('hr_leaves', l.id, { status: 'cancelled' });
      audit(U(req).username, 'hr_leave', l.id, 'withdrawn');
      res.json({ ok: true });
    });
  },
};

export default [hrDef, essDef] satisfies ModuleDef[];
