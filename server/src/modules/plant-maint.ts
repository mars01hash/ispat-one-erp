// Module 12 — Maintenance (plant & roll shop). Equipment hierarchy, time- and tonnage-based PM with auto work orders,
// breakdown requests → work orders → downtime with delay codes, MTBF / MTTR / availability, PM compliance, cost per MT,
// and the roll shop (roll serials, stand assignment, tonnage per groove, regrooving, diameter, scrap-out).
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { db, all, one, run, insert, update, tx, audit, nextNo, nowIso, today, localDate, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { defineRegister, regCreate } from '../registers.ts';
import { r0, r1, r2, U, addDays, daysBetween, realToday, production, DELAY_CODES, prng } from './plant-common.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS maint_settings (key TEXT PRIMARY KEY, value REAL);
CREATE TABLE IF NOT EXISTS maint_assets (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, level TEXT, parent_id INTEGER REFERENCES maint_assets(id), area TEXT, line TEXT,
  criticality TEXT DEFAULT 'B', make TEXT, model TEXT, install_date TEXT, status TEXT DEFAULT 'running', cost_center TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS maint_pm_plans (
  id INTEGER PRIMARY KEY, asset_id INTEGER REFERENCES maint_assets(id), task TEXT, basis TEXT, interval_days INTEGER, interval_mt REAL, meter TEXT,
  last_done_date TEXT, last_done_counter REAL DEFAULT 0, est_hours REAL DEFAULT 2, checklist TEXT, active INTEGER DEFAULT 1, created_by TEXT);
CREATE TABLE IF NOT EXISTS maint_work_orders (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, asset_id INTEGER REFERENCES maint_assets(id), type TEXT, pm_plan_id INTEGER, title TEXT, description TEXT,
  priority TEXT DEFAULT 'Medium', status TEXT, requested_by TEXT, requested_at TEXT, due_date TEXT, assigned_to TEXT, started_at TEXT,
  failure_start TEXT, failure_end TEXT, downtime_min REAL DEFAULT 0, delay_code TEXT, root_cause TEXT, action_taken TEXT,
  labour_hours REAL DEFAULT 0, labour_cost REAL DEFAULT 0, spares_cost REAL DEFAULT 0, completed_at TEXT, completed_on TEXT,
  completed_by TEXT, closed_by TEXT, closed_at TEXT, source_ref TEXT);
CREATE INDEX IF NOT EXISTS ix_maint_wo_asset ON maint_work_orders(asset_id, type, status);
CREATE TABLE IF NOT EXISTS maint_wo_spares (id INTEGER PRIMARY KEY, wo_id INTEGER REFERENCES maint_work_orders(id), item TEXT, qty REAL, uom TEXT, rate REAL, amount REAL);
CREATE TABLE IF NOT EXISTS maint_downtime (
  id INTEGER PRIMARY KEY, asset_id INTEGER REFERENCES maint_assets(id), wo_id INTEGER, date TEXT, start_ts TEXT, end_ts TEXT, minutes REAL,
  delay_code TEXT, production_loss_mt REAL DEFAULT 0, remarks TEXT, created_by TEXT);
CREATE INDEX IF NOT EXISTS ix_maint_dt ON maint_downtime(date, asset_id);
CREATE TABLE IF NOT EXISTS maint_rolls (
  id INTEGER PRIMARY KEY, serial TEXT UNIQUE, stand_group TEXT, material TEXT, weight_kg REAL, new_dia_mm REAL, scrap_dia_mm REAL, current_dia_mm REAL,
  regroove_cut_mm REAL, grooves INTEGER, current_groove INTEGER DEFAULT 1, groove_life_mt REAL, groove_mt REAL DEFAULT 0, total_mt REAL DEFAULT 0,
  regrinds INTEGER DEFAULT 0, status TEXT DEFAULT 'spare', stand TEXT, cost REAL, received_on TEXT, scrapped_on TEXT);
CREATE TABLE IF NOT EXISTS maint_roll_events (
  id INTEGER PRIMARY KEY, roll_id INTEGER REFERENCES maint_rolls(id), ts TEXT, date TEXT, event TEXT, stand TEXT, groove INTEGER, tonnage REAL,
  dia_before REAL, dia_after REAL, remarks TEXT, username TEXT);
CREATE TABLE IF NOT EXISTS maint_meta (key TEXT PRIMARY KEY, value TEXT);
`;

const DEFAULTS: Record<string, number> = { labour_rate_per_hour: 380, pm_lookahead_days: 3, pm_tonnage_trigger_pct: 90, pm_grace_days: 1, kpi_days: 30 };
const setting = (k: string) => Number(one('SELECT value FROM maint_settings WHERE key = ?', k)?.value ?? DEFAULTS[k]);
type User = { username: string; role?: string };

/* ───────────── Counters & PM ───────────── */

/** Cumulative production counters used by tonnage-based PM (MT). */
export function counter(meter: string, upto = '9999-12-31') {
  if (meter === 'melt_mt') return one('SELECT COALESCE(SUM(liquid_kg),0)/1000.0 v FROM heats WHERE date <= ?', upto)!.v as number;
  return one('SELECT COALESCE(SUM(fg_kg),0)/1000.0 v FROM rolling_shifts WHERE date <= ?', upto)!.v as number; // mill_mt
}

/** PM plans with their due date (time-based) or remaining tonnage (tonnage-based). */
export function pmStatus() {
  const counters = { melt_mt: counter('melt_mt'), mill_mt: counter('mill_mt') } as Record<string, number>;
  const t = today();
  // Average daily tonnage → projected due date for tonnage plans.
  const perDay = { melt_mt: (counters.melt_mt - counter('melt_mt', addDays(t, -15))) / 15, mill_mt: (counters.mill_mt - counter('mill_mt', addDays(t, -15))) / 15 } as Record<string, number>;
  return all(`SELECT p.*, a.code asset_code, a.name asset_name, a.area,
      (SELECT no FROM maint_work_orders w WHERE w.pm_plan_id = p.id AND w.status IN ('open','assigned','in_progress') ORDER BY id DESC LIMIT 1) open_wo
    FROM maint_pm_plans p JOIN maint_assets a ON a.id = p.asset_id WHERE p.active = 1 ORDER BY a.code`).map((p) => {
    if (p.basis === 'tonnage') {
      const used = counters[p.meter] - (p.last_done_counter ?? 0);
      const left = p.interval_mt - used;
      const days = perDay[p.meter] > 0 ? left / perDay[p.meter] : 999;
      return { ...p, used_mt: r1(used), remaining_mt: r1(left), progress_pct: r1((used / p.interval_mt) * 100), due_date: addDays(t, Math.max(-99, Math.floor(days))), overdue: left < 0, due_now: (used / p.interval_mt) * 100 >= setting('pm_tonnage_trigger_pct') };
    }
    const due = addDays(p.last_done_date ?? t, p.interval_days);
    return { ...p, due_date: due, remaining_days: daysBetween(t, due), overdue: due < t, due_now: daysBetween(t, due) <= setting('pm_lookahead_days') };
  });
}

/** Raises a PM work order for every plan that is due (or about to be) and has no open work order. */
export function generatePmWorkOrders(user: User) {
  return tx(() => {
    const created: string[] = [];
    for (const p of pmStatus()) {
      if (!p.due_now || p.open_wo) continue;
      const no = nextNo('MWO');
      insert('maint_work_orders', {
        no, asset_id: p.asset_id, type: 'PM', pm_plan_id: p.id, title: p.task, description: p.checklist ?? null, priority: p.overdue ? 'High' : 'Medium', status: 'open',
        requested_by: user.username, requested_at: nowIso(), due_date: p.due_date < today() ? today() : p.due_date,
      });
      created.push(no);
    }
    if (created.length) audit(user.username, 'maint_pm', null, 'work_orders_generated', undefined, { created });
    return { created };
  });
}

/* ───────────── Work orders ───────────── */

const woRow = (id: number) => {
  const w = one('SELECT w.*, a.code asset_code, a.name asset_name, a.area FROM maint_work_orders w JOIN maint_assets a ON a.id = w.asset_id WHERE w.id = ?', id);
  if (!w) throw new AppError('Work order not found', 404);
  return w;
};

export function createWorkOrder(d: { asset_id: number; type?: string; title: string; description?: string; priority?: string; failure_start?: string; due_date?: string; delay_code?: string; source_ref?: string }, user: User) {
  return tx(() => {
    const a = one('SELECT * FROM maint_assets WHERE id = ?', d.asset_id);
    if (!a) throw new AppError('Select the equipment');
    if (!d.title || d.title.trim().length < 3) throw new AppError('Describe the problem / job');
    const type = d.type ?? 'BD';
    if (!['BD', 'PM', 'CM'].includes(type)) throw new AppError('Type must be BD, PM or CM');
    if (!['Low', 'Medium', 'High', 'Critical', undefined].includes(d.priority)) throw new AppError('Invalid priority');
    const failureStart = type === 'BD' ? (d.failure_start ? new Date(d.failure_start).toISOString() : nowIso()) : null;
    if (failureStart && failureStart > new Date(Date.now() + 5 * 60_000).toISOString() && !d.source_ref) throw new AppError('Failure time cannot be in the future');
    const no = nextNo('MWO');
    const id = insert('maint_work_orders', {
      no, asset_id: a.id, type, title: d.title.trim(), description: d.description ?? null, priority: d.priority ?? (type === 'BD' ? 'High' : 'Medium'), status: 'open',
      requested_by: user.username, requested_at: nowIso(), due_date: d.due_date ?? today(), failure_start: failureStart, delay_code: d.delay_code ?? (type === 'BD' ? 'M' : null), source_ref: d.source_ref ?? null,
    });
    if (type === 'BD') update('maint_assets', a.id, { status: 'down' });
    audit(user.username, 'maint_work_order', id, 'created', undefined, { no, asset: a.code, type, title: d.title });
    return woRow(id);
  });
}

export function assignWorkOrder(id: number, assigned_to: string, user: User) {
  return tx(() => {
    const w = woRow(id);
    if (!['open', 'assigned'].includes(w.status)) throw new AppError(`Work order is ${w.status}`);
    if (!assigned_to?.trim()) throw new AppError('Name the technician / team');
    update('maint_work_orders', id, { assigned_to: assigned_to.trim(), status: 'assigned' });
    audit(user.username, 'maint_work_order', id, 'assigned', { assigned_to: w.assigned_to }, { assigned_to });
    return woRow(id);
  });
}

export function startWorkOrder(id: number, user: User) {
  return tx(() => {
    const w = woRow(id);
    if (!['open', 'assigned'].includes(w.status)) throw new AppError(`Work order is ${w.status}`);
    update('maint_work_orders', id, { status: 'in_progress', started_at: nowIso(), assigned_to: w.assigned_to ?? user.username });
    audit(user.username, 'maint_work_order', id, 'started');
    return woRow(id);
  });
}

/** Completes a work order: spares and labour costed, downtime posted for breakdowns, PM plan reset. */
export function completeWorkOrder(id: number, d: { failure_end?: string; labour_hours: number; root_cause?: string; action_taken?: string; delay_code?: string; spares?: { item: string; qty: number; uom?: string; rate: number }[]; production_loss_mt?: number }, user: User) {
  return tx(() => {
    const w = woRow(id);
    if (!['open', 'assigned', 'in_progress'].includes(w.status)) throw new AppError(`Work order is ${w.status}`);
    const hours = +d.labour_hours;
    if (!(hours > 0)) throw new AppError('Enter labour hours');
    if (w.type === 'BD' && (!d.root_cause || d.root_cause.trim().length < 3)) throw new AppError('Root cause is required to complete a breakdown');
    const spares = (d.spares ?? []).filter((s) => s.item && +s.qty > 0);
    for (const s of spares) if (!(+s.rate >= 0)) throw new AppError(`Rate for ${s.item} is invalid`);
    const spareCost = spares.reduce((s, x) => s + +x.qty * +x.rate, 0);
    const done = nowIso();
    let downtime = 0;
    const patch: Row = {
      status: 'completed', labour_hours: hours, labour_cost: r2(hours * setting('labour_rate_per_hour')), spares_cost: r2(spareCost), root_cause: d.root_cause ?? null,
      action_taken: d.action_taken ?? null, completed_at: done, completed_on: today(), completed_by: user.username,
    };
    if (w.type === 'BD') {
      const end = d.failure_end ? new Date(d.failure_end).toISOString() : done;
      if (end < w.failure_start) throw new AppError('Restored time is before the failure time');
      downtime = (Date.parse(end) - Date.parse(w.failure_start)) / 60_000;
      Object.assign(patch, { failure_end: end, downtime_min: r0(downtime), delay_code: d.delay_code ?? w.delay_code ?? 'M' });
    }
    update('maint_work_orders', id, patch);
    for (const s of spares) insert('maint_wo_spares', { wo_id: id, item: s.item, qty: +s.qty, uom: s.uom ?? 'pc', rate: +s.rate, amount: r2(+s.qty * +s.rate) });
    if (w.type === 'BD') {
      const date = localDate(new Date(w.failure_start));
      insert('maint_downtime', { asset_id: w.asset_id, wo_id: id, date, start_ts: w.failure_start, end_ts: patch.failure_end, minutes: r0(downtime), delay_code: patch.delay_code, production_loss_mt: +(d.production_loss_mt ?? 0) || 0, remarks: w.title, created_by: user.username });
      if (!one("SELECT id FROM maint_work_orders WHERE asset_id = ? AND type = 'BD' AND status IN ('open','assigned','in_progress') AND id != ?", w.asset_id, id)) update('maint_assets', w.asset_id, { status: 'running' });
    }
    if (w.pm_plan_id) {
      const p = one('SELECT * FROM maint_pm_plans WHERE id = ?', w.pm_plan_id)!;
      update('maint_pm_plans', p.id, { last_done_date: today(), last_done_counter: p.basis === 'tonnage' ? r1(counter(p.meter)) : p.last_done_counter });
    }
    audit(user.username, 'maint_work_order', id, 'completed', { status: w.status }, { ...patch, spares });
    return woRow(id);
  });
}

/** Production / area owner accepts the job (must be someone other than whoever completed it). */
export function closeWorkOrder(id: number, user: User) {
  return tx(() => {
    const w = woRow(id);
    if (w.status !== 'completed') throw new AppError('Only completed work orders can be closed');
    if (w.completed_by === user.username) throw new AppError('Segregation of duties: the person who completed the job cannot close it', 403);
    update('maint_work_orders', id, { status: 'closed', closed_by: user.username, closed_at: nowIso() });
    audit(user.username, 'maint_work_order', id, 'closed');
    return woRow(id);
  });
}

/* ───────────── KPIs ───────────── */

export function kpis(days: number) {
  const to = today(), from = addDays(to, -(days - 1));
  const periodMin = days * 1440;
  const eq = all("SELECT * FROM maint_assets WHERE level = 'equipment' AND active = 1 ORDER BY area, code");
  const fails = Object.fromEntries(all("SELECT asset_id, COUNT(*) n FROM maint_work_orders WHERE type = 'BD' AND substr(failure_start,1,10) BETWEEN ? AND ? AND status != 'cancelled' GROUP BY asset_id", addDays(from, -1), to).map((x) => [x.asset_id, x.n]));
  const dt = Object.fromEntries(all('SELECT asset_id, SUM(minutes) m, SUM(production_loss_mt) loss FROM maint_downtime WHERE date BETWEEN ? AND ? GROUP BY asset_id', from, to).map((x) => [x.asset_id, x]));
  const cost = Object.fromEntries(all("SELECT asset_id, SUM(labour_cost + spares_cost) c FROM maint_work_orders WHERE completed_on BETWEEN ? AND ? GROUP BY asset_id", from, to).map((x) => [x.asset_id, x.c]));
  const rows = eq.map((a) => {
    const n = fails[a.id] ?? 0, m = dt[a.id]?.m ?? 0;
    return {
      id: a.id, code: a.code, name: a.name, area: a.area, criticality: a.criticality, status: a.status, failures: n, downtime_h: r2(m / 60),
      mtbf_h: n ? r1((periodMin - m) / 60 / n) : null, mttr_h: n ? r2(m / 60 / n) : null, availability_pct: r2(((periodMin - m) / periodMin) * 100), cost: r0(cost[a.id] ?? 0), loss_mt: r1(dt[a.id]?.loss ?? 0),
    };
  }).sort((a, b) => b.downtime_h - a.downtime_h);
  const totalFail = rows.reduce((s, r) => s + r.failures, 0), totalDt = rows.reduce((s, r) => s + r.downtime_h * 60, 0);
  // Line availability: the melt line (EAF, LRF, CCM) and the mill line (RHF … bundling) are series systems; overlapping stoppages are merged.
  const lineAvail = (line: string) => {
    const iv = all('SELECT d.start_ts s, d.end_ts e FROM maint_downtime d JOIN maint_assets a ON a.id = d.asset_id WHERE a.line = ? AND d.date BETWEEN ? AND ? ORDER BY d.start_ts', line, from, to);
    let tot = 0, cs = 0, ce = 0;
    for (const x of iv) {
      const s = Date.parse(x.s), e = Date.parse(x.e);
      if (s > ce) { tot += ce - cs; cs = s; ce = e; } else ce = Math.max(ce, e);
    }
    tot += ce - cs;
    return r2(((periodMin - tot / 60_000) / periodMin) * 100);
  };
  const pm = all("SELECT due_date, completed_on, status FROM maint_work_orders WHERE type = 'PM' AND due_date BETWEEN ? AND ? AND due_date < ? AND status != 'cancelled'", from, to, to);
  const grace = setting('pm_grace_days');
  const onTime = pm.filter((w) => w.completed_on && w.completed_on <= addDays(w.due_date, grace)).length;
  const prod = production(from, to);
  const totalCost = all('SELECT COALESCE(SUM(labour_cost),0) l, COALESCE(SUM(spares_cost),0) s FROM maint_work_orders WHERE completed_on BETWEEN ? AND ?', from, to)[0];
  const rollUse = one(`SELECT COALESCE(SUM((e.dia_before - e.dia_after) * r.weight_kg / (r.new_dia_mm - r.scrap_dia_mm)),0) kg FROM maint_roll_events e JOIN maint_rolls r ON r.id = e.roll_id
    WHERE e.event = 'regroove' AND e.date BETWEEN ? AND ?`, from, to)!.kg as number;
  const byCode = all('SELECT delay_code code, COUNT(*) n, SUM(minutes) m FROM maint_downtime WHERE date BETWEEN ? AND ? GROUP BY delay_code ORDER BY m DESC', from, to).map((x) => ({ ...x, label: DELAY_CODES[x.code] ?? x.code, hours: r1(x.m / 60) }));
  return {
    from, to, days,
    totals: {
      failures: totalFail, downtime_h: r1(totalDt / 60), // Plant-level: operating hours between any two equipment failures.
      mtbf_h: totalFail ? r1((periodMin - totalDt) / 60 / totalFail) : null, mttr_h: totalFail ? r2(totalDt / 60 / totalFail) : null,
      melt_line_availability_pct: lineAvail('melt'), mill_line_availability_pct: lineAvail('mill'),
      pm_due: pm.length, pm_on_time: onTime, pm_compliance_pct: pm.length ? r1((onTime / pm.length) * 100) : null,
      cost: r0(totalCost.l + totalCost.s), labour_cost: r0(totalCost.l), spares_cost: r0(totalCost.s), rebar_mt: r1(prod.rebar_mt),
      cost_per_mt: prod.rebar_mt ? r2((totalCost.l + totalCost.s) / prod.rebar_mt) : null, roll_kg_per_mt: prod.rebar_mt ? r2(rollUse / prod.rebar_mt) : null,
      open_wo: one("SELECT COUNT(*) n FROM maint_work_orders WHERE status IN ('open','assigned','in_progress')")!.n,
      open_bd: one("SELECT COUNT(*) n FROM maint_work_orders WHERE type = 'BD' AND status IN ('open','assigned','in_progress')")!.n,
    },
    equipment: rows, by_delay_code: byCode,
  };
}

/* ───────────── Roll shop ───────────── */

const rollEvent = (roll: Row, event: string, extra: Row, user: string) =>
  insert('maint_roll_events', { roll_id: roll.id, ts: nowIso(), date: today(), event, stand: extra.stand ?? roll.stand, groove: extra.groove ?? roll.current_groove, tonnage: extra.tonnage ?? null, dia_before: extra.dia_before ?? null, dia_after: extra.dia_after ?? null, remarks: extra.remarks ?? null, username: user });

/** Adds mill tonnage rolled since the last sync to every roll in a stand: tonnage per groove, groove changes, regroove due. */
export function syncRollTonnage(user: User) {
  return tx(() => {
    const last = Number(one("SELECT value FROM maint_meta WHERE key = 'roll_sync_shift_id'")?.value ?? 0);
    const shifts = all('SELECT id, no, date, fg_kg FROM rolling_shifts WHERE id > ? ORDER BY id', last);
    if (!shifts.length) return { shifts: 0, tonnage: 0, groove_changes: 0 };
    let changes = 0, ton = 0;
    const rolls = all("SELECT * FROM maint_rolls WHERE status IN ('in_use','due_regroove')");
    const updRoll = db.prepare('UPDATE maint_rolls SET groove_mt = ?, total_mt = ?, current_groove = ?, status = ? WHERE id = ?');
    for (const s of shifts) {
      const mt = s.fg_kg / 1000;
      ton += mt;
      for (const r of rolls) {
        if (r.status !== 'in_use') continue;
        r.groove_mt += mt; r.total_mt += mt;
        if (r.groove_mt >= r.groove_life_mt) {
          insert('maint_roll_events', { roll_id: r.id, ts: nowIso(), date: s.date, event: 'groove_change', stand: r.stand, groove: r.current_groove, tonnage: r1(r.groove_mt), remarks: `Groove ${r.current_groove} worn out after ${r1(r.groove_mt)} MT (${s.no})`, username: user.username });
          changes++;
          if (r.current_groove >= r.grooves) r.status = 'due_regroove';
          else { r.current_groove += 1; r.groove_mt = 0; }
        }
      }
    }
    for (const r of rolls) updRoll.run(r1(r.groove_mt), r1(r.total_mt), r.current_groove, r.status, r.id);
    run("INSERT OR REPLACE INTO maint_meta (key, value) VALUES ('roll_sync_shift_id', ?)", String(shifts[shifts.length - 1].id));
    audit(user.username, 'maint_rolls', null, 'tonnage_synced', undefined, { shifts: shifts.length, tonnage: r1(ton), groove_changes: changes });
    return { shifts: shifts.length, tonnage: r1(ton), groove_changes: changes };
  });
}

export function rollAction(id: number, action: string, d: Row, user: User) {
  return tx(() => {
    const r = one('SELECT * FROM maint_rolls WHERE id = ?', id);
    if (!r) throw new AppError('Roll not found', 404);
    if (r.status === 'scrapped') throw new AppError('Roll has been scrapped');
    if (action === 'assign') {
      const stand = String(d.stand ?? '').trim();
      if (!/^[RIF]\d$/.test(stand)) throw new AppError('Stand must be like R1, I3 or F6');
      if (stand[0] !== r.stand_group[0]) throw new AppError(`A ${r.stand_group} roll cannot go into stand ${stand}`);
      if (r.status !== 'spare') throw new AppError(`Roll is ${r.status.replace('_', ' ')}`);
      const inStand = one("SELECT COUNT(*) n FROM maint_rolls WHERE stand = ? AND status IN ('in_use','due_regroove')", stand)!.n;
      if (inStand >= 2) throw new AppError(`Stand ${stand} already has a roll pair — remove one first`);
      update('maint_rolls', id, { status: 'in_use', stand });
      rollEvent(r, 'assign', { stand }, user.username);
    } else if (action === 'unassign') {
      if (!['in_use', 'due_regroove'].includes(r.status)) throw new AppError('Roll is not in a stand');
      update('maint_rolls', id, { status: r.status === 'due_regroove' ? 'due_regroove' : 'spare', stand: null });
      rollEvent(r, 'unassign', { stand: r.stand }, user.username);
    } else if (action === 'regroove') {
      if (r.stand && r.status === 'in_use') throw new AppError('Take the roll out of the stand before regrooving');
      const cut = d.cut_mm != null ? +d.cut_mm : r.regroove_cut_mm;
      if (!(cut > 0)) throw new AppError('Cut depth must be positive');
      const after = r2(r.current_dia_mm - cut);
      if (after < r.scrap_dia_mm) throw new AppError(`Diameter after regrooving (${after} mm) is below the scrap diameter ${r.scrap_dia_mm} mm — scrap the roll`);
      update('maint_rolls', id, { current_dia_mm: after, current_groove: 1, groove_mt: 0, regrinds: r.regrinds + 1, status: 'spare', stand: null });
      rollEvent(r, 'regroove', { dia_before: r.current_dia_mm, dia_after: after, tonnage: r.total_mt, remarks: d.remarks }, user.username);
    } else if (action === 'scrap') {
      if (!d.remarks || String(d.remarks).trim().length < 3) throw new AppError('Give the reason for scrapping');
      update('maint_rolls', id, { status: 'scrapped', stand: null, scrapped_on: today() });
      rollEvent(r, 'scrap', { dia_before: r.current_dia_mm, tonnage: r.total_mt, remarks: d.remarks }, user.username);
    } else throw new AppError('Unknown action');
    audit(user.username, 'maint_roll', id, action, { status: r.status, stand: r.stand, dia: r.current_dia_mm }, d);
    return one('SELECT * FROM maint_rolls WHERE id = ?', id);
  });
}

/* ───────────── Seed data ───────────── */

type A = [code: string, name: string, criticality: string, line: string, cc: string, children?: [string, string][]];
const AREAS: [string, string, A[]][] = [
  ['EAF', 'Electric arc furnace', [
    ['EAF-1', 'EAF-1 furnace (40 t)', 'A', 'melt', 'MELT', [['EAF-1-ER', 'Electrode regulation & arms'], ['EAF-1-TH', 'Tilting hydraulics'], ['EAF-1-WP', 'Water-cooled panels & roof'], ['EAF-1-RS', 'Roof swing mechanism']]],
    ['EAF-TR', 'EAF furnace transformer 36 MVA', 'A', 'melt', 'MELT', [['EAF-TR-OLTC', 'On-load tap changer']]],
    ['EAF-FES', 'Fume extraction & bag filter', 'B', 'melt', 'MELT'],
  ]],
  ['LRF', 'Ladle refining furnace', [['LRF-1', 'LRF-1 (40 t)', 'A', 'melt', 'MELT', [['LRF-1-AR', 'Argon stirring system'], ['LRF-1-TR', 'LRF transformer 8 MVA']]], ['LDL-PH', 'Ladle preheaters', 'C', 'melt', 'MELT']]],
  ['CCM', 'Continuous casting machine', [
    ['CCM-S1', 'CCM strand 1', 'A', 'melt', 'MELT', [['CCM-S1-MO', 'Mould & oscillator'], ['CCM-S1-WS', 'Withdrawal straightener']]],
    ['CCM-S2', 'CCM strand 2', 'A', 'melt', 'MELT', [['CCM-S2-MO', 'Mould & oscillator'], ['CCM-S2-WS', 'Withdrawal straightener']]],
    ['CCM-S3', 'CCM strand 3', 'A', 'melt', 'MELT', [['CCM-S3-MO', 'Mould & oscillator'], ['CCM-S3-WS', 'Withdrawal straightener']]],
    ['CCM-TC', 'Tundish car & turret', 'B', 'melt', 'MELT'],
  ]],
  ['RHF', 'Reheating furnace', [['RHF-1', 'Reheating furnace (gas, 80 t/h)', 'A', 'mill', 'MILL', [['RHF-1-CB', 'Combustion air blowers'], ['RHF-1-PU', 'Pusher & discharger']]]]],
  ['MILL', 'Rolling mill', [
    ['MILL-DRV', 'Main mill drives (DC/AC)', 'A', 'mill', 'MILL'],
    ...(['R', 'I', 'F'] as const).flatMap((g) => [1, 2, 3, 4, 5, 6].map((i) => [`STD-${g}${i}`, `${g === 'R' ? 'Roughing' : g === 'I' ? 'Intermediate' : 'Finishing'} stand ${g}${i}`, g === 'F' ? 'A' : 'B', 'mill', 'MILL'] as A)),
    ['SHR-CROP', 'Crop & cobble shear', 'B', 'mill', 'MILL'], ['SHR-DIV', 'Dividing flying shear', 'A', 'mill', 'MILL'],
  ]],
  ['QT', 'Quenching, cooling bed & finishing', [['QT-1', 'QT (Tempcore) box & water system', 'A', 'mill', 'MILL'], ['CB-1', 'Cooling bed 96 m', 'A', 'mill', 'MILL'], ['SHR-COLD', 'Cold shear 450 t', 'B', 'mill', 'MILL'], ['BDL-M', 'Bundling & tying machine', 'C', 'mill', 'MILL']]],
  ['CRANE', 'Cranes & lifting', [['CR-MS50', 'EOT crane 50 t — melt shop', 'A', 'melt', 'MELT'], ['CR-BY20', 'EOT crane 20 t — billet yard', 'B', 'mill', 'MILL'], ['CR-FG10', 'EOT crane 10 t — FG yard', 'C', 'none', 'DISPATCH'], ['CR-SY', 'Scrap yard magnet crane', 'B', 'melt', 'YARD']]],
  ['UTIL', 'Utilities', [['AC-1', 'Air compressor 1 (250 kW)', 'B', 'none', 'UTIL'], ['AC-2', 'Air compressor 2 (250 kW)', 'B', 'none', 'UTIL'], ['CT-PMP', 'Cooling tower & pump house', 'A', 'none', 'UTIL'], ['WTP', 'Water treatment plant', 'C', 'none', 'UTIL']]],
  ['SUB', 'Substation', [['SUB-TR', '132/33 kV power transformer 80 MVA', 'A', 'none', 'UTIL'], ['SUB-SWG', '33 kV switchgear', 'A', 'none', 'UTIL'], ['SUB-SVC', 'SVC / capacitor bank', 'B', 'none', 'UTIL']]],
];

const PM_PLANS: [asset: string, task: string, basis: 'time' | 'tonnage', interval: number, meter: string | null, hours: number][] = [
  ['EAF-1-WP', 'Water-cooled panel leak inspection & flow check', 'time', 7, null, 3], ['EAF-1-ER', 'Electrode regulation calibration', 'time', 30, null, 4],
  ['EAF-1-TH', 'Tilting hydraulic oil sampling & filter change', 'time', 30, null, 3], ['EAF-TR', 'Transformer oil BDV & DGA test', 'time', 90, null, 6],
  ['EAF-1', 'EAF shell & bottom refractory gunning inspection', 'tonnage', 2500, 'melt_mt', 8], ['EAF-FES', 'Bag filter differential pressure & bag check', 'time', 14, null, 4],
  ['LRF-1', 'LRF roof & electrode mast inspection', 'time', 14, null, 3], ['CCM-S1-MO', 'Mould tube change', 'tonnage', 3500, 'melt_mt', 5],
  ['CCM-S2-MO', 'Mould tube change', 'tonnage', 3500, 'melt_mt', 5], ['CCM-S3-MO', 'Mould tube change', 'tonnage', 3500, 'melt_mt', 5],
  ['CCM-TC', 'Turret bearing greasing', 'time', 7, null, 1.5], ['RHF-1-CB', 'Blower vibration & bearing check', 'time', 14, null, 2],
  ['RHF-1', 'Skid pipe & refractory inspection', 'tonnage', 6000, 'mill_mt', 8], ['MILL-DRV', 'Drive motor brush & thermography check', 'time', 30, null, 6],
  ['STD-R1', 'Roughing stands bearing lubrication', 'tonnage', 3000, 'mill_mt', 4], ['STD-F1', 'Finishing stands guide & fitting change', 'tonnage', 1500, 'mill_mt', 3],
  ['SHR-DIV', 'Flying shear blade change', 'tonnage', 4000, 'mill_mt', 2], ['CB-1', 'Cooling bed rake & aligning roller check', 'tonnage', 5000, 'mill_mt', 4],
  ['QT-1', 'QT nozzle cleaning & pump check', 'time', 7, null, 2], ['CR-MS50', 'Crane statutory monthly inspection', 'time', 30, null, 3],
  ['CR-BY20', 'Crane monthly inspection', 'time', 30, null, 2], ['AC-1', 'Compressor 500-hour service', 'time', 21, null, 3],
  ['AC-2', 'Compressor 500-hour service', 'time', 21, null, 3], ['CT-PMP', 'Cooling water pump alignment & chemistry', 'time', 14, null, 2],
  ['SUB-TR', 'Substation thermography & relay test', 'time', 90, null, 8], ['SUB-SVC', 'Capacitor bank inspection', 'time', 60, null, 3],
];

const BD_CAUSES: Record<string, [string, string, string, number][]> = {
  // asset prefix → [title, root cause, spare item, spare rate]
  melt_M: [['Electrode arm hydraulic hose burst', 'Hose aged beyond replacement interval; abrasion at clamp', 'Hydraulic hose 1" HP', 4200], ['Roof swing jammed', 'Slag build-up on roof ring', 'Roof seal set', 9800], ['Panel water leak', 'Thermal fatigue crack on panel pipe', 'Cu panel pipe section', 38500], ['Strand oscillator vibration', 'Worn eccentric bearing', 'Oscillator bearing 22320', 26500]],
  melt_E: [['Electrode regulation fault', 'Proportional valve card failure', 'Valve amplifier card', 46000], ['LRF breaker trip', 'Loose CT terminal heating', 'CT terminal kit', 3500], ['Transformer cooling fan failure', 'Fan motor winding burnt', 'Cooling fan motor 2.2 kW', 21000]],
  mill_M: [['Stand bearing failure', 'Lubrication starvation — clogged oil line', 'Roll neck bearing', 68000], ['Guide box broke', 'Guide misalignment after size change', 'Guide roller set', 14500], ['Cooling bed rake jam', 'Bent rake from cobble', 'Rake segment', 18000], ['Flying shear blade chipped', 'Cold bar end entered shear', 'Shear blade pair', 32000], ['Pinch roll gearbox noise', 'Gear tooth pitting', 'Gearbox oil + seals', 7500]],
  mill_E: [['Main drive tripped on over-current', 'Thyristor bridge fuse blown', 'Semiconductor fuse', 12500], ['Shear encoder fault', 'Encoder cable damaged by heat', 'Encoder + cable', 24000], ['HMD (hot metal detector) failure', 'Lens fouled with scale', 'HMD lens unit', 16000]],
};
const MELT_ASSETS = { M: ['EAF-1-ER', 'EAF-1-RS', 'EAF-1-WP', 'CCM-S1-MO', 'CCM-S2-WS', 'EAF-1-TH'], E: ['EAF-1-ER', 'LRF-1-TR', 'EAF-TR-OLTC'] };
const MILL_ASSETS = { M: ['STD-R3', 'STD-I2', 'STD-F4', 'CB-1', 'SHR-DIV', 'STD-F6', 'STD-I5'], E: ['MILL-DRV', 'SHR-DIV', 'SHR-CROP'] };
const TECHS = ['Mech team A (Rafiq)', 'Mech team B (Sohel)', 'Elec team (Anwar)', 'Hydraulics (Delwar)', 'Instrumentation (Tania)'];

export default {
  id: 'maint',
  title: 'Maintenance',
  order: 61,
  roles: { maintenance: 'Maintenance Engineer' },
  access: { maintenance: 'w', melt: 'r', mill: 'r', ppc: 'r' },
  schema: SCHEMA,
  init() {
    defineRegister({
      key: 'maint_lifting', title: 'Crane & lifting equipment certificates', module: 'maint', numbering: 'LFT',
      description: 'Statutory inspection and load-test certificates for cranes, hoists, slings and lifting tackle.',
      statuses: ['valid', 'due', 'expired'],
      fields: [
        { k: 'equipment', label: 'Equipment', type: 'text', required: true },
        { k: 'swl_t', label: 'SWL (t)', type: 'number' },
        { k: 'inspector', label: 'Competent person / agency', type: 'text' },
        { k: 'inspected_on', label: 'Inspected / load-tested', type: 'date' },
        { k: 'valid_to', label: 'Valid until', type: 'date', required: true },
        { k: 'remarks', label: 'Remarks', type: 'textarea' },
      ],
      dueField: 'valid_to',
    });
  },
  routes(api) {
    const r = allow('maint', 'r'), w = allow('maint', 'w');
    // Production in-charges raise breakdown requests too (they have read access to maintenance).
    const req_ = (req: any, _res: any, next: any) => (['melt', 'mill', 'maintenance', 'admin', 'plant_head', 'ppc'].includes(U(req).role) ? next() : next(new AppError('Your role cannot raise breakdown requests', 403)));
    api.get('/maint/kpis', r, (req, res) => res.json(kpis(Math.min(365, Math.max(1, Number(req.query.days) || setting('kpi_days'))))));
    api.get('/maint/assets', r, (_req, res) => res.json(all(`SELECT a.*, p.code parent_code,
      (SELECT COUNT(*) FROM maint_work_orders w WHERE w.asset_id = a.id AND w.status IN ('open','assigned','in_progress')) open_wo FROM maint_assets a LEFT JOIN maint_assets p ON p.id = a.parent_id ORDER BY a.id`)));
    api.post('/maint/assets', w, (req, res) => {
      const d = req.body ?? {};
      if (!d.code?.trim() || !d.name?.trim()) throw new AppError('Code and name are required');
      if (!['area', 'equipment', 'component'].includes(d.level)) throw new AppError('Level must be area, equipment or component');
      const parent = d.parent_id ? one('SELECT * FROM maint_assets WHERE id = ?', d.parent_id) : null;
      if (d.level !== 'area' && !parent) throw new AppError('Select the parent');
      if (one('SELECT id FROM maint_assets WHERE code = ?', d.code.trim())) throw new AppError('Code already exists');
      const id = insert('maint_assets', { code: d.code.trim().toUpperCase(), name: d.name.trim(), level: d.level, parent_id: parent?.id ?? one("SELECT id FROM maint_assets WHERE level = 'plant'")?.id, area: parent?.area ?? d.code.trim().toUpperCase(), line: parent?.line ?? 'none', criticality: d.criticality ?? 'B', make: d.make, model: d.model, cost_center: parent?.cost_center ?? 'UTIL', status: 'running' });
      audit(U(req).username, 'maint_asset', id, 'created', undefined, d);
      res.json(one('SELECT * FROM maint_assets WHERE id = ?', id));
    });
    api.get('/maint/pm', r, (_req, res) => res.json(pmStatus()));
    api.post('/maint/pm', w, (req, res) => {
      const d = req.body ?? {};
      if (!one('SELECT id FROM maint_assets WHERE id = ?', d.asset_id)) throw new AppError('Select the equipment');
      if (!d.task?.trim()) throw new AppError('Describe the task');
      if (d.basis === 'time' && !(+d.interval_days > 0)) throw new AppError('Interval (days) must be positive');
      if (d.basis === 'tonnage' && (!(+d.interval_mt > 0) || !['melt_mt', 'mill_mt'].includes(d.meter))) throw new AppError('Tonnage interval and meter (melt_mt / mill_mt) are required');
      if (!['time', 'tonnage'].includes(d.basis)) throw new AppError('Basis must be time or tonnage');
      const id = insert('maint_pm_plans', { asset_id: d.asset_id, task: d.task.trim(), basis: d.basis, interval_days: d.basis === 'time' ? +d.interval_days : null, interval_mt: d.basis === 'tonnage' ? +d.interval_mt : null, meter: d.basis === 'tonnage' ? d.meter : null, last_done_date: d.last_done_date || today(), last_done_counter: d.basis === 'tonnage' ? r1(counter(d.meter)) : 0, est_hours: +d.est_hours || 2, checklist: d.checklist ?? null, created_by: U(req).username });
      audit(U(req).username, 'maint_pm_plan', id, 'created', undefined, d);
      res.json(one('SELECT * FROM maint_pm_plans WHERE id = ?', id));
    });
    api.post('/maint/pm/generate', w, (req, res) => res.json(generatePmWorkOrders(U(req))));
    api.get('/maint/wo', r, (req, res) => {
      const conds: string[] = [], p: any[] = [];
      if (req.query.status === 'open') conds.push("w.status IN ('open','assigned','in_progress')");
      else if (req.query.status) { conds.push('w.status = ?'); p.push(req.query.status); }
      if (req.query.type) { conds.push('w.type = ?'); p.push(req.query.type); }
      if (req.query.asset_id) { conds.push('w.asset_id = ?'); p.push(+req.query.asset_id); }
      res.json(all(`SELECT w.*, a.code asset_code, a.name asset_name, a.area FROM maint_work_orders w JOIN maint_assets a ON a.id = w.asset_id ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY w.id DESC LIMIT 400`, ...p));
    });
    api.get('/maint/wo/:id', r, (req, res) => res.json({ ...woRow(+req.params.id), spares: all('SELECT * FROM maint_wo_spares WHERE wo_id = ?', +req.params.id), downtime: all('SELECT * FROM maint_downtime WHERE wo_id = ?', +req.params.id) }));
    api.post('/maint/wo', req_, (req, res) => res.json(createWorkOrder(req.body ?? {}, U(req))));
    api.post('/maint/wo/:id/assign', w, (req, res) => res.json(assignWorkOrder(+req.params.id, req.body.assigned_to, U(req))));
    api.post('/maint/wo/:id/start', w, (req, res) => res.json(startWorkOrder(+req.params.id, U(req))));
    api.post('/maint/wo/:id/complete', w, (req, res) => res.json(completeWorkOrder(+req.params.id, req.body ?? {}, U(req))));
    api.post('/maint/wo/:id/close', req_, (req, res) => res.json(closeWorkOrder(+req.params.id, U(req))));
    api.post('/maint/wo/:id/cancel', w, (req, res) => {
      const wo = woRow(+req.params.id);
      if (!['open', 'assigned'].includes(wo.status)) throw new AppError('Only open work orders can be cancelled');
      if (!req.body.reason || String(req.body.reason).trim().length < 3) throw new AppError('Give a reason');
      tx(() => {
        update('maint_work_orders', wo.id, { status: 'cancelled', action_taken: `Cancelled: ${req.body.reason}` });
        if (wo.type === 'BD' && !one("SELECT id FROM maint_work_orders WHERE asset_id = ? AND type = 'BD' AND status IN ('open','assigned','in_progress')", wo.asset_id)) update('maint_assets', wo.asset_id, { status: 'running' });
        audit(U(req).username, 'maint_work_order', wo.id, 'cancelled', { status: wo.status }, { reason: req.body.reason });
      });
      res.json(woRow(wo.id));
    });
    api.get('/maint/downtime', r, (req, res) => res.json(all(`SELECT d.*, a.code asset_code, a.name asset_name, a.area, w.no wo_no FROM maint_downtime d JOIN maint_assets a ON a.id = d.asset_id LEFT JOIN maint_work_orders w ON w.id = d.wo_id
      WHERE d.date BETWEEN ? AND ? ORDER BY d.start_ts DESC`, String(req.query.from || addDays(today(), -30)), String(req.query.to || today())).map((x) => ({ ...x, delay_label: DELAY_CODES[x.delay_code] ?? x.delay_code }))));
    api.post('/maint/downtime', w, (req, res) => {
      const d = req.body ?? {};
      if (!one('SELECT id FROM maint_assets WHERE id = ?', d.asset_id)) throw new AppError('Select the equipment');
      if (!DELAY_CODES[d.delay_code]) throw new AppError('Select a delay code');
      const s = new Date(d.start_ts), e = new Date(d.end_ts);
      if (isNaN(+s) || isNaN(+e) || e <= s) throw new AppError('End must be after start');
      const id = insert('maint_downtime', { asset_id: d.asset_id, date: localDate(s), start_ts: s.toISOString(), end_ts: e.toISOString(), minutes: r0((+e - +s) / 60000), delay_code: d.delay_code, production_loss_mt: +d.production_loss_mt || 0, remarks: d.remarks ?? null, created_by: U(req).username });
      audit(U(req).username, 'maint_downtime', id, 'created', undefined, d);
      res.json(one('SELECT * FROM maint_downtime WHERE id = ?', id));
    });
    api.get('/maint/delay-codes', r, (_req, res) => res.json(DELAY_CODES));
    api.get('/maint/rolls', r, (_req, res) => res.json(all("SELECT *, ROUND((current_dia_mm - scrap_dia_mm) / (new_dia_mm - scrap_dia_mm) * 100, 1) life_left_pct FROM maint_rolls ORDER BY CASE status WHEN 'due_regroove' THEN 0 WHEN 'in_use' THEN 1 WHEN 'spare' THEN 2 ELSE 3 END, stand, serial")));
    api.get('/maint/rolls/:id/events', r, (req, res) => res.json(all('SELECT * FROM maint_roll_events WHERE roll_id = ? ORDER BY id DESC', +req.params.id)));
    api.post('/maint/rolls/sync', w, (req, res) => res.json(syncRollTonnage(U(req))));
    api.post('/maint/rolls/:id/:action', w, (req, res) => res.json(rollAction(+req.params.id, req.params.action as string, req.body ?? {}, U(req))));
    api.post('/maint/rolls', w, (req, res) => {
      const d = req.body ?? {};
      if (!d.serial?.trim()) throw new AppError('Serial number is required');
      if (!['Roughing', 'Intermediate', 'Finishing'].includes(d.stand_group)) throw new AppError('Select the stand group');
      if (!(+d.new_dia_mm > +d.scrap_dia_mm && +d.scrap_dia_mm > 0)) throw new AppError('New diameter must exceed scrap diameter');
      if (one('SELECT id FROM maint_rolls WHERE serial = ?', d.serial.trim())) throw new AppError('Serial already exists');
      const id = insert('maint_rolls', { serial: d.serial.trim(), stand_group: d.stand_group, material: d.material ?? 'SG iron', weight_kg: +d.weight_kg || 0, new_dia_mm: +d.new_dia_mm, scrap_dia_mm: +d.scrap_dia_mm, current_dia_mm: +d.new_dia_mm, regroove_cut_mm: +d.regroove_cut_mm || 4, grooves: +d.grooves || 4, groove_life_mt: +d.groove_life_mt || 2000, status: 'spare', cost: +d.cost || 0, received_on: today() });
      audit(U(req).username, 'maint_roll', id, 'received', undefined, d);
      res.json(one('SELECT * FROM maint_rolls WHERE id = ?', id));
    });
    api.get('/maint/settings', r, (_req, res) => res.json(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, setting(k)]))));
    api.put('/maint/settings', w, (req, res) => {
      for (const [k, v] of Object.entries(req.body ?? {})) {
        if (!(k in DEFAULTS) || !(Number(v) >= 0)) continue;
        audit(U(req).username, 'maint_setting', k, 'updated', { value: setting(k) }, { value: Number(v) });
        run('INSERT OR REPLACE INTO maint_settings (key, value) VALUES (?, ?)', k, Number(v));
      }
      res.json({ ok: true });
    });
  },
  dashboard() {
    const alerts = [];
    const bd = all("SELECT a.code, a.criticality FROM maint_work_orders w JOIN maint_assets a ON a.id = w.asset_id WHERE w.type = 'BD' AND w.status IN ('open','assigned','in_progress')");
    if (bd.length) alerts.push({ level: bd.some((x) => x.criticality === 'A') ? 'danger' : 'warning', text: `Maintenance: ${bd.length} breakdown(s) open — ${bd.map((x) => x.code).join(', ')}`, link: '/maint' });
    const overdue = pmStatus().filter((p) => p.overdue).length;
    if (overdue) alerts.push({ level: 'warning', text: `Maintenance: ${overdue} preventive job(s) overdue`, link: '/maint?tab=pm' });
    const rolls = one("SELECT COUNT(*) n FROM maint_rolls WHERE status = 'due_regroove'")!.n;
    if (rolls) alerts.push({ level: 'info', text: `Roll shop: ${rolls} roll(s) due for regrooving`, link: '/maint?tab=rolls' });
    return { alerts };
  },
  seed() {
    addDemoUser('maint', 'Maintenance Engineer', 'maintenance');
    const u = { username: 'maint', role: 'maintenance' };
    const rnd = prng(1207);
    const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
    const t = realToday();
    const rate = DEFAULTS.labour_rate_per_hour;
    tx(() => {
      for (const [k, v] of Object.entries(DEFAULTS)) run('INSERT OR IGNORE INTO maint_settings (key, value) VALUES (?, ?)', k, v);
      const plant = insert('maint_assets', { code: 'CTG', name: 'Sitakunda Plant', level: 'plant', area: 'PLANT', line: 'none', criticality: 'A', status: 'running', cost_center: 'PLANT' });
      for (const [code, name, eqs] of AREAS) {
        const areaId = insert('maint_assets', { code, name, level: 'area', parent_id: plant, area: code, line: eqs[0][3], criticality: 'A', status: 'running', cost_center: eqs[0][4] });
        for (const [ecode, ename, crit, line, cc, comps] of eqs) {
          const eid = insert('maint_assets', { code: ecode, name: ename, level: 'equipment', parent_id: areaId, area: code, line, criticality: crit, status: 'running', cost_center: cc, install_date: '2019-03-01', make: pick(['Danieli', 'SMS group', 'Concast', 'Siemens', 'ABB', 'Primetals', 'Local fabrication']) });
          for (const [ccode, cname] of comps ?? []) insert('maint_assets', { code: ccode, name: cname, level: 'component', parent_id: eid, area: code, line, criticality: crit, status: 'running', cost_center: cc });
        }
      }
      const aid = (code: string) => one('SELECT id FROM maint_assets WHERE code = ?', code)!.id as number;
      const insWo = db.prepare(`INSERT INTO maint_work_orders (no, asset_id, type, pm_plan_id, title, priority, status, requested_by, requested_at, due_date, assigned_to, started_at, failure_start, failure_end, downtime_min, delay_code, root_cause, action_taken, labour_hours, labour_cost, spares_cost, completed_at, completed_on, completed_by, closed_by, closed_at, source_ref)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const insSp = db.prepare('INSERT INTO maint_wo_spares (wo_id, item, qty, uom, rate, amount) VALUES (?,?,?,?,?,?)');
      const insDt = db.prepare('INSERT INTO maint_downtime (asset_id, wo_id, date, start_ts, end_ts, minutes, delay_code, production_loss_mt, remarks, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)');
      const iso = (date: string, h: number) => new Date(Date.parse(`${date}T00:00:00+06:00`) + h * 3600_000).toISOString();

      // Breakdowns: every mechanical/electrical delay booked in the core heat and rolling logs becomes a closed breakdown WO.
      const delays = [
        ...all("SELECT 'melt' line, heat_no ref, date, tap_time ts, delay_min, delay_code, liquid_kg / 1000.0 mt FROM heats WHERE delay_code IN ('M','E') AND delay_min > 0 AND date < ?", t),
        ...all("SELECT 'mill' line, no ref, date, NULL ts, delay_min, delay_code, shift, fg_kg / 1000.0 mt, rolling_hours FROM rolling_shifts WHERE delay_code IN ('M','E') AND delay_min > 0 AND date < ?", t),
      ].sort((a, b) => (a.date < b.date ? -1 : 1));
      for (const d of delays) {
        const pool = d.line === 'melt' ? MELT_ASSETS[d.delay_code as 'M' | 'E'] : MILL_ASSETS[d.delay_code as 'M' | 'E'];
        const asset = pick(pool);
        const [title, cause, spare, sRate] = pick(BD_CAUSES[`${d.line}_${d.delay_code}`]);
        const start = d.ts ? new Date(Date.parse(d.ts) - (40 + rnd() * 60) * 60_000).toISOString() : iso(d.date, ({ A: 7, B: 15, C: 23 } as any)[d.shift] + rnd() * 5);
        const end = new Date(Date.parse(start) + d.delay_min * 60_000).toISOString();
        const hrs = r1(Math.max(1, (d.delay_min / 60) * (1.5 + rnd() * 1.5)));
        const qty = spare.includes('hose') || spare.includes('kit') ? Math.ceil(rnd() * 3) : 1;
        const sc = qty * sRate;
        const no = nextNo('MWO');
        const lossRate = d.line === 'mill' ? d.mt / (d.rolling_hours || 7.5) : 40 / 1.6; // MT/h
        const id = Number(insWo.run(no, aid(asset), 'BD', null, title, 'High', 'closed', d.line === 'melt' ? 'melt' : 'mill', start, d.date, pick(TECHS), start, start, end, d.delay_min, d.delay_code, cause, `Replaced ${spare.toLowerCase()}; equipment tested and handed over`, hrs, r2(hrs * rate), sc, end, d.date, 'maint', d.line === 'melt' ? 'melt' : 'mill', end, d.ref).lastInsertRowid);
        insSp.run(id, spare, qty, 'pc', sRate, sc);
        insDt.run(aid(asset), id, d.date, start, end, d.delay_min, d.delay_code, r1((d.delay_min / 60) * lossRate), title, 'maint');
      }

      // PM plans with 60 days of history; time-based jobs mostly on time, a few late.
      const meltNow = counter('melt_mt'), millNow = counter('mill_mt');
      for (const [code, task, basis, interval, meter, hours] of PM_PLANS) {
        const assetId = aid(code);
        if (basis === 'time') {
          let due = addDays(t, -60 + Math.floor(rnd() * interval));
          let last = addDays(due, -interval);
          const planId = insert('maint_pm_plans', { asset_id: assetId, task, basis, interval_days: interval, last_done_date: last, est_hours: hours, created_by: 'maint' });
          while (due < addDays(t, -1)) {
            const late = rnd() < 0.15 ? 2 + Math.floor(rnd() * 4) : rnd() < 0.5 ? 0 : -1;
            const done = addDays(due, late);
            if (done >= t) break;
            const h = r1(hours * (0.8 + rnd() * 0.5));
            insWo.run(nextNo('MWO'), assetId, 'PM', planId, task, 'Medium', 'closed', 'maint', iso(addDays(due, -3), 8), due, pick(TECHS), iso(done, 9), null, null, 0, null, null, 'Checklist completed; readings within limits', h, r2(h * rate), r0(rnd() < 0.4 ? 1500 + rnd() * 6000 : 0), iso(done, 9 + hours), done, 'maint', 'planthead', iso(done, 17), null);
            last = done;
            due = addDays(done, interval);
          }
          update('maint_pm_plans', planId, { last_done_date: last });
        } else {
          const now = meter === 'melt_mt' ? meltNow : millNow;
          const used = interval * (0.35 + rnd() * 0.75); // some plans already beyond 90 % → auto WO; a couple overdue
          insert('maint_pm_plans', { asset_id: assetId, task, basis, interval_mt: interval, meter, last_done_date: addDays(t, -20), last_done_counter: r1(now - used), est_hours: hours, created_by: 'maint' });
        }
      }

      // Rolls: two per stand in use, plus spares.
      const groups: [string, string, string, number, number, number, number, number, number, number][] = [
        // group, letter, material, weight kg, new dia, scrap dia, cut, grooves, groove life MT, cost
        ['Roughing', 'R', 'SG iron (pearlitic)', 2600, 550, 470, 6, 4, 2400, 780000], ['Intermediate', 'I', 'Chilled cast iron (ICDP)', 1350, 420, 360, 4, 5, 1400, 520000], ['Finishing', 'F', 'Tungsten-carbide ring on arbor', 420, 350, 300, 3, 6, 900, 640000],
      ];
      let sn = 1001;
      const insRoll = db.prepare('INSERT INTO maint_rolls (serial, stand_group, material, weight_kg, new_dia_mm, scrap_dia_mm, current_dia_mm, regroove_cut_mm, grooves, current_groove, groove_life_mt, groove_mt, total_mt, regrinds, status, stand, cost, received_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
      for (const [g, L, mat, wt, nd, sd, cut, grooves, life, cost] of groups) {
        for (let s = 1; s <= 6; s++) for (let k = 0; k < 2; k++) {
          const regr = Math.floor(rnd() * ((nd - sd) / cut - 1));
          insRoll.run(`${L}-${sn++}`, g, mat, wt, nd, sd, nd - regr * cut, cut, grooves, 1, life, 0, r0(regr * grooves * life * 0.9), regr, 'in_use', `${L}${s}`, cost, '2025-08-15');
        }
        for (let k = 0; k < 4; k++) {
          const regr = Math.floor(rnd() * 4);
          insRoll.run(`${L}-${sn++}`, g, mat, wt, nd, sd, nd - regr * cut, cut, grooves, 1, life, 0, r0(regr * grooves * life * 0.9), regr, 'spare', null, cost, '2026-01-10');
        }
      }
      insRoll.run(`F-${sn++}`, 'Finishing', 'Tungsten-carbide ring on arbor', 420, 350, 300, 302, 3, 6, 1, 900, 0, 21400, 16, 'spare', null, 640000, '2024-11-01');
    });
    // Roll tonnage from the mill log; spares that wore out get regrooved by the roll shop.
    syncRollTonnage(u);
    for (const roll of all("SELECT id FROM maint_rolls WHERE status = 'due_regroove' ORDER BY id LIMIT 3")) {
      rollAction(roll.id, 'unassign', {}, u);
      rollAction(roll.id, 'regroove', { remarks: 'Regrooved on CNC roll lathe' }, u);
      const spare = one("SELECT r.id, r.stand_group FROM maint_rolls r WHERE r.status = 'spare' AND r.stand_group = (SELECT stand_group FROM maint_rolls WHERE id = ?) AND r.id != ? ORDER BY r.current_dia_mm DESC LIMIT 1", roll.id, roll.id);
      const free = one("SELECT e.stand FROM maint_roll_events e WHERE e.roll_id = ? AND e.event = 'unassign' ORDER BY id DESC LIMIT 1", roll.id)?.stand;
      if (spare && free) rollAction(spare.id, 'assign', { stand: free }, u);
    }
    // Auto PM work orders for what is due now, and two live breakdowns for the demo.
    generatePmWorkOrders(u);
    const bd1 = createWorkOrder({ asset_id: one("SELECT id FROM maint_assets WHERE code = 'CB-1'")!.id, title: 'Cooling bed aligning roller motor tripping repeatedly', priority: 'High', failure_start: new Date(Date.now() - 95 * 60_000).toISOString(), delay_code: 'E' }, { username: 'mill', role: 'mill' });
    assignWorkOrder(bd1.id, 'Elec team (Anwar)', u);
    startWorkOrder(bd1.id, u);
    createWorkOrder({ asset_id: one("SELECT id FROM maint_assets WHERE code = 'AC-2'")!.id, title: 'Compressor 2 high discharge temperature alarm', priority: 'Medium', failure_start: new Date(Date.now() - 30 * 60_000).toISOString(), delay_code: 'UT' }, u);
    const lift: [string, number, number, number][] = [['EOT crane 50 t — melt shop', 50, 170, 10], ['EOT crane 20 t — billet yard', 20, 350, -6], ['Scrap yard magnet crane', 15, 90, 95], ['Wire-rope slings set (12)', 5, 300, 25]];
    for (const [equipment, swl, ago, next] of lift)
      regCreate('maint_lifting', { equipment, swl_t: swl, inspector: 'Bangladesh Lift & Crane Inspection Services', inspected_on: addDays(t, -ago), valid_to: addDays(t, next), status: next < 0 ? 'expired' : next < 30 ? 'due' : 'valid' }, u);
  },
} satisfies ModuleDef;
