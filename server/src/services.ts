// Domain services. Every business rule lives here so the API and the demo seeder share it.
import { randomBytes } from 'node:crypto';
import { all, one, run, insert, update, tx, audit, nextNo, nowIso, today, localDate, now, AppError, type Row } from './db.ts';
import { APPROVERS } from './auth.ts';

type User = { username: string; role: string; name?: string };
const r2 = (n: number) => Math.round(n * 100) / 100;
const r0 = (n: number) => Math.round(n);
export const setting = (k: string, d: number) => Number(one('SELECT value FROM settings WHERE key = ?', k)?.value ?? d);

/* ───────────────────────────── Stock ledger ───────────────────────────── */

export type StockKind = 'scrap' | 'billet' | 'fg' | 'return';
export function stockMove(m: { kind: StockKind; ref_key: string; location: string; in_kg?: number; out_kg?: number; rate?: number; doc_type: string; doc_no: string }) {
  insert('stock_ledger', {
    ts: nowIso(), date: today(), kind: m.kind, ref_key: m.ref_key, location: m.location,
    qty_in_kg: r2(m.in_kg ?? 0), qty_out_kg: r2(m.out_kg ?? 0), rate_per_mt: m.rate ?? null, doc_type: m.doc_type, doc_no: m.doc_no,
  });
}
export const stockBalance = (kind: StockKind, ref: string) =>
  one('SELECT COALESCE(SUM(qty_in_kg - qty_out_kg), 0) b FROM stock_ledger WHERE kind = ? AND ref_key = ?', kind, ref)!.b as number;

/** Weighted-average rate of receipts for a stock key (default valuation method). */
export const avgRate = (kind: StockKind, ref: string, fallback = 0) => {
  const r = one('SELECT SUM(qty_in_kg * rate_per_mt) v, SUM(qty_in_kg) q FROM stock_ledger WHERE kind = ? AND ref_key = ? AND qty_in_kg > 0 AND rate_per_mt IS NOT NULL', kind, ref)!;
  return r.q ? r.v / r.q : fallback;
};

/* ───────────────────────────── Approvals ───────────────────────────── */

export function requestApproval(type: string, ref_table: string, ref_id: number, title: string, reason: string, payload: any, user: User) {
  const id = insert('approvals', {
    no: nextNo('APR'), type, ref_table, ref_id, title, reason, payload, requested_by: user.username, requested_at: nowIso(), status: 'pending',
  });
  audit(user.username, 'approval', id, 'requested', undefined, { type, ref_table, ref_id, reason });
  return id;
}

/** Add-on modules register what happens when their approval types are decided. */
export const approvalEffects: Record<string, (a: Row, approved: boolean, user: User) => void> = {};

export function decideApproval(id: number, decision: 'approved' | 'rejected', remarks: string, user: User) {
  return tx(() => {
    const a = one('SELECT * FROM approvals WHERE id = ?', id);
    if (!a) throw new AppError('Approval not found', 404);
    if (a.status !== 'pending') throw new AppError('This request has already been decided');
    if (!APPROVERS[a.type]?.includes(user.role)) throw new AppError('Your role cannot decide this type of request', 403);
    if (a.requested_by === user.username) throw new AppError('Segregation of duties: you cannot approve your own request', 403);
    update('approvals', id, { status: decision, decided_by: user.username, decided_at: nowIso(), remarks });
    audit(user.username, 'approval', id, decision, { status: 'pending' }, { status: decision, remarks });
    const effects: Record<string, (a: Row, ok: boolean) => void> = {
      weight_override: (a, ok) => {
        const w = one('SELECT * FROM weighments WHERE id = ?', a.ref_id)!;
        if (ok) {
          update('weighments', w.id, { status: 'posted', approved_by: user.username });
          afterWeighment(w.gate_entry_id, user);
        } else update('weighments', w.id, { status: 'rejected', approved_by: user.username });
      },
      weight_tolerance: (a, ok) => {
        if (ok) finalizeDispatch(a.ref_id, user);
        else update('dispatches', a.ref_id, { status: 'loading' });
      },
      credit_override: (a, ok) => update('delivery_orders', a.ref_id, ok ? { status: 'approved', credit_override: 1 } : { status: 'rejected' }),
      po_approval: (a, ok) => update('purchase_orders', a.ref_id, { status: ok ? 'approved' : 'rejected', approved_by: user.username }),
    };
    (effects[a.type] ?? ((x: Row, ok: boolean) => approvalEffects[a.type]?.(x, ok, user)))(a, decision === 'approved');
    return one('SELECT * FROM approvals WHERE id = ?', id);
  });
}

/* ───────────────────────────── Procurement ───────────────────────────── */

export function createPO(d: { vendor_id: number; type: string; remarks?: string; lines: { scrap_grade_id: number; qty_mt: number; rate_per_mt: number }[] }, user: User) {
  return tx(() => {
    if (!d.lines?.length) throw new AppError('Add at least one line');
    const v = one('SELECT * FROM vendors WHERE id = ?', d.vendor_id);
    if (!v) throw new AppError('Vendor not found');
    if (v.blacklisted) throw new AppError(`${v.name} is blacklisted`);
    const no = nextNo('PO');
    const id = insert('purchase_orders', { no, date: today(), vendor_id: d.vendor_id, type: d.type, status: 'pending_approval', remarks: d.remarks, created_by: user.username });
    for (const l of d.lines) insert('po_lines', { po_id: id, scrap_grade_id: l.scrap_grade_id, qty_mt: +l.qty_mt, rate_per_mt: +l.rate_per_mt });
    const value = d.lines.reduce((s, l) => s + l.qty_mt * l.rate_per_mt, 0);
    requestApproval('po_approval', 'purchase_orders', id, `${no} · ${v.name}`, `PO value ৳${r0(value).toLocaleString('en-IN')}`, { value }, user);
    audit(user.username, 'purchase_order', id, 'created', undefined, d);
    return one('SELECT * FROM purchase_orders WHERE id = ?', id);
  });
}

/* ───────────────────────────── Gate & weighbridge ───────────────────────────── */

const hashRand = (seed: number, salt: number) => {
  const x = Math.sin(seed * 9301 + salt * 49297) * 233280;
  return x - Math.floor(x);
};

export function gateIn(d: { purpose: 'scrap' | 'dispatch'; vehicle_no: string; driver?: string; driver_phone?: string; vendor_id?: number; po_id?: number; do_id?: number; supplier_weight_kg?: number }, user: User) {
  return tx(() => {
    const vno = d.vehicle_no?.trim().toUpperCase();
    if (!vno) throw new AppError('Vehicle number is required');
    const inside = one("SELECT no FROM gate_entries WHERE vehicle_no = ? AND status != 'out'", vno);
    if (inside) throw new AppError(`${vno} is already inside the premises (${inside.no})`);
    if (d.purpose === 'scrap' && !d.vendor_id) throw new AppError('Select the supplier');
    if (d.po_id) {
      const po = one('SELECT * FROM purchase_orders WHERE id = ?', d.po_id);
      if (!po || po.status !== 'approved') throw new AppError('The PO must be approved before receiving material');
      if (po.vendor_id !== d.vendor_id) throw new AppError('PO belongs to a different supplier');
    }
    const veh = one('SELECT * FROM vehicles WHERE reg_no = ?', vno);
    const id = insert('gate_entries', {
      no: nextNo('GE'), purpose: d.purpose, vehicle_no: vno, driver: d.driver, driver_phone: d.driver_phone,
      vendor_id: d.vendor_id ?? null, po_id: d.po_id ?? null, do_id: d.do_id ?? null, supplier_weight_kg: d.supplier_weight_kg ?? null,
      status: 'in', in_time: nowIso(), created_by: user.username,
    });
    // Hidden "true" weights that drive the weighbridge simulator.
    const tare = r0((veh?.std_tare_kg ?? 11000) + (hashRand(id, 1) - 0.5) * 240);
    const load = d.purpose === 'scrap' ? r0(14000 + hashRand(id, 2) * 14000) : 0;
    update('gate_entries', id, { sim_tare_kg: tare, sim_load_kg: load });
    audit(user.username, 'gate_entry', id, 'gate_in', undefined, { ...d, vehicle_no: vno });
    return one('SELECT * FROM gate_entries WHERE id = ?', id)!;
  });
}

/** Which weighment the vehicle needs next, or null. */
export function nextWeighment(ge: Row): { seq: number; kind: 'gross' | 'tare' } | null {
  const pending = one("SELECT id FROM weighments WHERE gate_entry_id = ? AND status = 'pending_approval'", ge.id);
  if (pending) return null;
  if (ge.purpose === 'scrap') {
    if (ge.status === 'in') return { seq: 1, kind: 'gross' };
    if (ge.status === 'graded') return { seq: 2, kind: 'tare' };
  } else {
    if (ge.status === 'in') return { seq: 1, kind: 'tare' };
    if (ge.status === 'loaded') return { seq: 2, kind: 'gross' };
  }
  return null;
}

const whyNoWeighment = (ge: Row) =>
  one("SELECT id FROM weighments WHERE gate_entry_id = ? AND status = 'pending_approval'", ge.id) ? 'A manual weight for this vehicle is awaiting approval'
  : ge.purpose === 'scrap' && ge.status === 'weighed_in' ? 'Grade the load in the scrap yard before the tare weighment'
  : ge.purpose === 'dispatch' && ge.status === 'loading' ? 'Finish loading before the gross weighment'
  : 'No weighment is due for this vehicle';

/** Simulated weighbridge indicator. The browser only ever reads it; it can never send a weight. */
export function liveReading(geId: number) {
  const ge = one('SELECT * FROM gate_entries WHERE id = ?', geId);
  if (!ge) throw new AppError('Vehicle not found', 404);
  const next = nextWeighment(ge);
  if (!next) return { ready: false, weight: 0, stable: true, message: whyNoWeighment(ge) };
  let target: number;
  if (ge.purpose === 'scrap') target = next.kind === 'gross' ? ge.sim_tare_kg + ge.sim_load_kg : ge.sim_tare_kg;
  else if (next.kind === 'tare') target = ge.sim_tare_kg;
  else {
    const d = one('SELECT id FROM dispatches WHERE gate_entry_id = ?', ge.id)!;
    const bk = one('SELECT COALESCE(SUM(actual_kg),0) k FROM bundles WHERE dispatch_id = ?', d.id)!.k;
    target = ge.sim_tare_kg + bk * (1 + (hashRand(ge.id, 3) - 0.5) * 0.006);
  }
  const stable = target > 0;
  target = Math.round(target / 10) * 10; // 10 kg division
  const settling = Math.random() < 0.25;
  const weight = settling ? target + Math.round((Math.random() - 0.5) * 8) * 10 : target;
  return { ready: true, ...next, weight, stable: stable && !settling, target };
}

export function captureWeighment(geId: number, bridge: string, user: User) {
  return tx(() => {
    const live = liveReading(geId);
    if (!live.ready) throw new AppError(live.message!);
    return recordWeighment(geId, live.target!, 'indicator', user, bridge);
  });
}

export function manualWeighment(geId: number, weight: number, reason: string, bridge: string, user: User) {
  return tx(() => {
    if (!reason || reason.trim().length < 5) throw new AppError('A reason is required for a manual weight');
    if (!(weight > 0)) throw new AppError('Enter a valid weight');
    return recordWeighment(geId, weight, 'manual', user, bridge, reason);
  });
}

function recordWeighment(geId: number, kg: number, source: 'indicator' | 'manual', user: User, bridge = 'WB-1', reason?: string) {
  const ge = one('SELECT * FROM gate_entries WHERE id = ?', geId);
  if (!ge) throw new AppError('Vehicle not found', 404);
  const next = nextWeighment(ge);
  if (!next) throw new AppError(whyNoWeighment(ge));
  const id = insert('weighments', {
    no: nextNo('WB'), gate_entry_id: geId, seq: next.seq, kind: next.kind, weight_kg: kg, source,
    status: source === 'manual' ? 'pending_approval' : 'posted', reason: reason ?? null, bridge, ts: nowIso(), operator: user.username,
  });
  audit(user.username, 'weighment', id, source === 'manual' ? 'manual_override_requested' : 'captured', undefined, { gate_entry: ge.no, kind: next.kind, kg, source });
  if (source === 'manual') {
    requestApproval('weight_override', 'weighments', id, `Manual ${next.kind} weight ${kg.toLocaleString()} kg · ${ge.vehicle_no}`, reason!, { kg }, user);
  } else afterWeighment(geId, user);
  return one('SELECT * FROM weighments WHERE id = ?', id)!;
}

/** Moves the vehicle's workflow forward once a weighment is posted. */
function afterWeighment(geId: number, user: User) {
  const ge = one('SELECT * FROM gate_entries WHERE id = ?', geId)!;
  const ws = all("SELECT * FROM weighments WHERE gate_entry_id = ? AND status = 'posted' ORDER BY seq", geId);
  const last = ws[ws.length - 1];
  if (ge.purpose === 'scrap') {
    if (last.seq === 1) update('gate_entries', geId, { status: 'weighed_in' });
    else {
      update('gate_entries', geId, { status: 'weighed_out' });
      postMRR(geId, user);
    }
  } else {
    const d = one('SELECT * FROM dispatches WHERE gate_entry_id = ?', geId)!;
    if (last.seq === 1) {
      update('gate_entries', geId, { status: 'loading' });
      update('dispatches', d.id, { status: 'loading', tare_kg: last.weight_kg });
    } else {
      update('gate_entries', geId, { status: 'weighed_out' });
      checkDispatchWeight(d.id, last.weight_kg, user);
    }
  }
}

export function gateOut(geId: number, user: User) {
  return tx(() => {
    const ge = one('SELECT * FROM gate_entries WHERE id = ?', geId);
    if (!ge) throw new AppError('Vehicle not found', 404);
    if (ge.status === 'out') throw new AppError('Vehicle has already left');
    if (ge.purpose === 'scrap' && !['weighed_out', 'rejected'].includes(ge.status)) throw new AppError('Gate pass blocked: weighments and MRR are not complete');
    let gp: string | null = null;
    if (ge.purpose === 'dispatch') {
      const d = one('SELECT * FROM dispatches WHERE gate_entry_id = ?', geId)!;
      if (d.status !== 'completed') throw new AppError('Gate pass blocked: DO, challan, Mushak 6.3 and weigh-out must be complete');
      gp = d.gate_pass_no;
    }
    update('gate_entries', geId, { status: 'out', out_time: nowIso() });
    audit(user.username, 'gate_entry', geId, 'gate_out', { status: ge.status }, { status: 'out', gate_pass: gp });
    return one('SELECT * FROM gate_entries WHERE id = ?', geId);
  });
}

/* ───────────────────────────── Scrap yard ───────────────────────────── */

type GradeLine = { scrap_grade_id: number; pct: number; moisture_pct?: number; dust_pct?: number; nonferrous_pct?: number; other_pct?: number };

export function gradeLoad(geId: number, d: { lines: GradeLine[]; radiation_ok: boolean; remarks?: string }, user: User) {
  return tx(() => {
    const ge = one('SELECT * FROM gate_entries WHERE id = ?', geId);
    if (!ge || ge.purpose !== 'scrap') throw new AppError('Scrap vehicle not found', 404);
    if (ge.status !== 'weighed_in') throw new AppError('The vehicle must be weighed in (gross) before grading');
    if (!d.radiation_ok) {
      update('gate_entries', geId, { status: 'rejected' });
      insert('scrap_receipts', { gate_entry_id: geId, vendor_id: ge.vendor_id, status: 'rejected', radiation_ok: 0, graded_by: user.username, graded_at: nowIso(), remarks: d.remarks ?? 'Radiation alarm' });
      audit(user.username, 'scrap_receipt', geId, 'rejected_radiation', undefined, d);
      return { rejected: true };
    }
    const total = d.lines.reduce((s, l) => s + +l.pct, 0);
    if (!d.lines.length || Math.abs(total - 100) > 0.01) throw new AppError(`Grade split must total 100% (now ${total}%)`);
    for (const l of d.lines) {
      const ded = (+l.moisture_pct! || 0) + (+l.dust_pct! || 0) + (+l.nonferrous_pct! || 0) + (+l.other_pct! || 0);
      if (ded < 0 || ded > 40) throw new AppError('Total deduction on a grade must be between 0% and 40%');
    }
    const rid = insert('scrap_receipts', { gate_entry_id: geId, vendor_id: ge.vendor_id, po_id: ge.po_id, status: 'graded', radiation_ok: 1, graded_by: user.username, graded_at: nowIso(), remarks: d.remarks });
    for (const l of d.lines)
      insert('scrap_grading_lines', { receipt_id: rid, scrap_grade_id: l.scrap_grade_id, pct: +l.pct, moisture_pct: +l.moisture_pct! || 0, dust_pct: +l.dust_pct! || 0, nonferrous_pct: +l.nonferrous_pct! || 0, other_pct: +l.other_pct! || 0 });
    update('gate_entries', geId, { status: 'graded' });
    audit(user.username, 'scrap_receipt', rid, 'graded', undefined, d);
    return one('SELECT * FROM scrap_receipts WHERE id = ?', rid);
  });
}

/** MRR: accepted weight = net − deductions, valued at PO rate (or the daily rate board) → stock + vendor bill. */
function postMRR(geId: number, user: User) {
  const ge = one('SELECT * FROM gate_entries WHERE id = ?', geId)!;
  const ws = all("SELECT * FROM weighments WHERE gate_entry_id = ? AND status = 'posted' ORDER BY seq", geId);
  const gross = ws[0].weight_kg, tare = ws[1].weight_kg, net = gross - tare;
  if (net <= 0) throw new AppError('Net weight must be positive');
  const rc = one('SELECT * FROM scrap_receipts WHERE gate_entry_id = ?', geId)!;
  const no = nextNo('MRR');
  let ded = 0, acc = 0, amt = 0;
  for (const l of all('SELECT l.*, g.code, g.rate_per_mt grade_rate FROM scrap_grading_lines l JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE receipt_id = ?', rc.id)) {
    const lnet = (net * l.pct) / 100;
    const ldPct = l.moisture_pct + l.dust_pct + l.nonferrous_pct + l.other_pct;
    const ld = (lnet * ldPct) / 100;
    const la = lnet - ld;
    const poRate = ge.po_id ? one('SELECT rate_per_mt FROM po_lines WHERE po_id = ? AND scrap_grade_id = ?', ge.po_id, l.scrap_grade_id)?.rate_per_mt : undefined;
    const rate = poRate ?? l.grade_rate;
    const la_amt = (la / 1000) * rate;
    update('scrap_grading_lines', l.id, { net_kg: r2(lnet), deduction_kg: r2(ld), accepted_kg: r2(la), rate_per_mt: rate, amount: r2(la_amt) });
    stockMove({ kind: 'scrap', ref_key: l.code, location: `Yard Bay ${l.code}`, in_kg: la, rate, doc_type: 'MRR', doc_no: no });
    if (ge.po_id) run('UPDATE po_lines SET received_mt = received_mt + ? WHERE po_id = ? AND scrap_grade_id = ?', la / 1000, ge.po_id, l.scrap_grade_id);
    ded += ld; acc += la; amt += la_amt;
  }
  update('scrap_receipts', rc.id, { no, gross_kg: gross, tare_kg: tare, net_kg: net, deduction_kg: r2(ded), accepted_kg: r2(acc), amount: r2(amt), status: 'posted' });
  insert('ap_ledger', { date: today(), vendor_id: ge.vendor_id, doc_type: 'Bill', doc_no: no, narration: `Scrap ${r2(acc / 1000)} MT accepted · ${ge.vehicle_no}`, credit: r2(amt) });
  audit(user.username, 'scrap_receipt', rc.id, 'mrr_posted', undefined, { no, gross, tare, net, deduction: r2(ded), accepted: r2(acc), amount: r2(amt) });
}

/* ───────────────────────────── Melt shop & CCM ───────────────────────────── */

export const cev = (c: number, mn: number, cu: number) => Math.round((c + mn / 6 + cu / 15) * 1000) / 1000;

export function checkChemistry(grade: string, ch: { c: number; mn: number; si: number; s: number; p: number; cu: number }) {
  const g = one('SELECT * FROM steel_grades WHERE code = ?', grade);
  if (!g) throw new AppError(`Unknown steel grade ${grade}`);
  const e = cev(ch.c, ch.mn, ch.cu);
  const fails: string[] = [];
  const lim: [string, number, number][] = [['C', ch.c, g.c_max], ['Mn', ch.mn, g.mn_max], ['Si', ch.si, g.si_max], ['S', ch.s, g.s_max], ['P', ch.p, g.p_max], ['Cu', ch.cu, g.cu_max], ['CEV', e, g.cev_max]];
  for (const [el, v, max] of lim) if (max != null && v > max) fails.push(`${el} ${v} > ${max}`);
  return { ok: fails.length === 0, cev: e, fails };
}

const COST = { power_per_kwh: 11.5, electrode_per_kg: 520, oxygen_per_nm3: 28, lime_per_kg: 14, melt_conv_per_mt: 3200, gas_per_nm3: 31, mill_conv_per_mt: 2600, return_scrap_credit_per_mt: 46000 };

export function createHeat(d: any, user: User) {
  return tx(() => {
    const charges: { scrap_grade_id: number; weight_kg: number }[] = (d.charges ?? []).filter((c: any) => +c.weight_kg > 0);
    if (!charges.length) throw new AppError('Enter the charge mix');
    const metallic = charges.reduce((s, c) => s + +c.weight_kg, 0);
    const liquid = +d.liquid_kg, billetKg = +d.billet_kg;
    if (!(liquid > 0) || liquid > metallic) throw new AppError('Tap (liquid steel) weight must be positive and not exceed the metallic charge');
    if (!(billetKg > 0) || billetKg > liquid) throw new AppError('Billet weight must be positive and not exceed liquid steel');
    const chem = { c: +d.chem_c, mn: +d.chem_mn, si: +d.chem_si, s: +d.chem_s, p: +d.chem_p, cu: +d.chem_cu };
    const cc = checkChemistry(d.grade, chem);
    const heatNo = nextNo('HEAT', { furnace: d.furnace === 'EAF-1' ? 'E1' : d.furnace.replace(/[^A-Z0-9]/g, '') });
    let metalCost = 0;
    const lines: any[] = [];
    for (const c of charges) {
      const g = one('SELECT * FROM scrap_grades WHERE id = ?', c.scrap_grade_id);
      if (!g) throw new AppError('Unknown scrap grade');
      const kind: StockKind = g.code === 'RET' ? 'return' : 'scrap';
      const bal = stockBalance(kind, g.code);
      if (bal < +c.weight_kg - 0.5) throw new AppError(`Not enough ${g.code} in the yard: ${r2(bal / 1000)} MT available`);
      const rate = avgRate(kind, g.code, g.rate_per_mt);
      metalCost += (+c.weight_kg / 1000) * rate;
      lines.push({ g, kind, kg: +c.weight_kg, rate });
    }
    const id = insert('heats', {
      heat_no: heatNo, furnace: d.furnace, date: today(), shift: d.shift, crew: d.crew, grade: d.grade, status: 'cast',
      power_on: d.power_on, tap_time: nowIso(), kwh: +d.kwh, lrf_kwh: +d.lrf_kwh || 0, oxygen_nm3: +d.oxygen_nm3 || 0, electrode_kg: +d.electrode_kg || 0,
      lime_kg: +d.lime_kg || 0, tap_temp: +d.tap_temp || null, liquid_kg: liquid, metallic_charge_kg: metallic, yield_pct: r2((liquid / metallic) * 100),
      chem_c: chem.c, chem_mn: chem.mn, chem_si: chem.si, chem_s: chem.s, chem_p: chem.p, chem_cu: chem.cu, chem_cev: cc.cev, chem_ok: cc.ok ? 1 : 0,
      ccm_section: d.ccm_section ?? '150x150', billet_pcs: +d.billet_pcs || null, billet_kg: billetKg, casting_yield_pct: r2((billetKg / liquid) * 100),
      created_by: user.username, delay_min: +d.delay_min || 0, delay_code: d.delay_code || null,
    });
    for (const l of lines) {
      insert('heat_charges', { heat_id: id, scrap_grade_id: l.g.id, weight_kg: l.kg, rate_per_mt: r2(l.rate) });
      stockMove({ kind: l.kind, ref_key: l.g.code, location: `Yard Bay ${l.g.code}`, out_kg: l.kg, rate: l.rate, doc_type: 'HEAT', doc_no: heatNo });
    }
    const conv = (+d.kwh + (+d.lrf_kwh || 0)) * COST.power_per_kwh + (+d.electrode_kg || 0) * COST.electrode_per_kg + (+d.oxygen_nm3 || 0) * COST.oxygen_per_nm3 + (+d.lime_kg || 0) * COST.lime_per_kg + (liquid / 1000) * COST.melt_conv_per_mt;
    const billetRate = (metalCost + conv) / (billetKg / 1000);
    stockMove({ kind: 'billet', ref_key: heatNo, location: 'Billet Yard', in_kg: billetKg, rate: r2(billetRate), doc_type: 'HEAT', doc_no: heatNo });
    const castLoss = liquid - billetKg;
    if (castLoss > 0) stockMove({ kind: 'return', ref_key: 'RET', location: 'Yard Bay RET', in_kg: castLoss * 0.6, rate: COST.return_scrap_credit_per_mt, doc_type: 'HEAT', doc_no: heatNo });
    audit(user.username, 'heat', id, 'created', undefined, { heat_no: heatNo, grade: d.grade, metallic, liquid, billetKg, chem_ok: cc.ok });
    return { ...one('SELECT * FROM heats WHERE id = ?', id)!, chem_fails: cc.fails };
  });
}

/* ───────────────────────────── Rolling mill ───────────────────────────── */

export function createRollingShift(d: any, user: User) {
  return tx(() => {
    const p = one('SELECT * FROM products WHERE id = ?', d.product_id);
    if (!p) throw new AppError('Select the size being rolled');
    const inputs: { heat_id: number; weight_kg: number }[] = (d.inputs ?? []).filter((i: any) => +i.weight_kg > 0);
    if (!inputs.length) throw new AppError('Select billets charged');
    const no = nextNo('RS', { mill: d.mill ?? 'M1' });
    let billetKg = 0, billetCost = 0;
    const heats: { h: Row; kg: number }[] = [];
    for (const i of inputs) {
      const h = one('SELECT * FROM heats WHERE id = ?', i.heat_id);
      if (!h) throw new AppError('Unknown heat');
      if (h.grade !== p.grade) throw new AppError(`Heat ${h.heat_no} is ${h.grade}; this size is ${p.grade}`);
      const bal = stockBalance('billet', h.heat_no);
      if (bal < +i.weight_kg - 0.5) throw new AppError(`Heat ${h.heat_no} has only ${r2(bal / 1000)} MT of billets`);
      billetKg += +i.weight_kg;
      billetCost += (+i.weight_kg / 1000) * avgRate('billet', h.heat_no);
      heats.push({ h, kg: +i.weight_kg });
    }
    const endCut = +d.end_cut_kg || 0, missroll = +d.missroll_kg || 0;
    const scalePct = d.scale_loss_pct != null ? +d.scale_loss_pct : 1.5;
    const fgTarget = billetKg - endCut - missroll - (billetKg * scalePct) / 100;
    if (fgTarget <= 0) throw new AppError('Losses exceed billet input');
    const bdlTheo = p.pcs_per_bundle * p.kg_per_m * p.length_m;
    const nBundles = Math.floor(fgTarget / bdlTheo);
    if (nBundles < 1) throw new AppError('Output is less than one bundle');
    const id = insert('rolling_shifts', {
      no, mill: d.mill ?? 'M1', date: today(), shift: d.shift, crew: d.crew, product_id: p.id, size_mm: p.size_mm, billet_kg: billetKg,
      hot_charge_pct: +d.hot_charge_pct || 0, end_cut_kg: endCut, missroll_kg: missroll, gas_nm3: +d.gas_nm3 || 0, kwh: +d.kwh || 0,
      rolling_hours: +d.rolling_hours || 8, delay_min: +d.delay_min || 0, delay_code: d.delay_code || null, created_by: user.username,
    });
    for (const { h, kg } of heats) {
      insert('rolling_inputs', { rolling_shift_id: id, heat_id: h.id, weight_kg: kg });
      stockMove({ kind: 'billet', ref_key: h.heat_no, location: 'Billet Yard', out_kg: kg, rate: avgRate('billet', h.heat_no), doc_type: 'RS', doc_no: no });
    }
    // Bundles: weighed on the bundle scale (simulated within mill tolerance), each linked to its source heat.
    let fg = 0, hi = 0, heatLeft = heats[0].kg * (fgTarget / billetKg);
    const bias = (d.weight_bias_pct != null ? +d.weight_bias_pct : -1.2) / 100;
    for (let b = 0; b < nBundles; b++) {
      while (heatLeft < bdlTheo * 0.5 && hi < heats.length - 1) { hi++; heatLeft += heats[hi].kg * (fgTarget / billetKg); }
      const actual = r0(bdlTheo * (1 + bias + (Math.random() - 0.5) * 0.012));
      heatLeft -= actual;
      fg += actual;
      insert('bundles', {
        bundle_no: nextNo('BDL', { mill: d.mill ?? 'M1', shift: d.shift }), qr_token: randomBytes(9).toString('base64url'), rolling_shift_id: id, heat_id: heats[hi].h.id,
        product_id: p.id, size_mm: p.size_mm, pcs: p.pcs_per_bundle, theoretical_kg: r2(bdlTheo), actual_kg: actual, location: `FG Bay ${p.size_mm}mm`,
        status: 'qc_hold', produced_at: nowIso(),
      });
    }
    const scaleLoss = billetKg - fg - endCut - missroll;
    const conv = (+d.gas_nm3 || 0) * COST.gas_per_nm3 + (+d.kwh || 0) * COST.power_per_kwh + (fg / 1000) * COST.mill_conv_per_mt;
    const credit = ((endCut + missroll) / 1000) * COST.return_scrap_credit_per_mt;
    const fgRate = (billetCost + conv - credit) / (fg / 1000);
    stockMove({ kind: 'fg', ref_key: p.code, location: `FG Bay ${p.size_mm}mm`, in_kg: fg, rate: r2(fgRate), doc_type: 'RS', doc_no: no });
    if (endCut + missroll > 0) stockMove({ kind: 'return', ref_key: 'RET', location: 'Yard Bay RET', in_kg: endCut + missroll, rate: COST.return_scrap_credit_per_mt, doc_type: 'RS', doc_no: no });
    update('rolling_shifts', id, { fg_kg: fg, scale_loss_kg: r2(scaleLoss), yield_pct: r2((fg / billetKg) * 100) });
    audit(user.username, 'rolling_shift', id, 'created', undefined, { no, size: p.size_mm, billetKg, fg, bundles: nBundles });
    return { ...one('SELECT * FROM rolling_shifts WHERE id = ?', id)!, bundles: nBundles };
  });
}

/* ───────────────────────────── Quality ───────────────────────────── */

export function kgPerMTolerance(size: number) {
  return size <= 10 ? 6 : 4.5; // BDS ISO 6935-2 style mass tolerance, %
}

export function recordQcTest(d: any, user: User) {
  return tx(() => {
    const h = one('SELECT * FROM heats WHERE id = ?', d.heat_id);
    if (!h) throw new AppError('Heat not found');
    const g = one('SELECT * FROM steel_grades WHERE code = ?', h.grade)!;
    const p = one('SELECT * FROM products WHERE grade = ? AND size_mm = ?', h.grade, d.size_mm);
    const ys = +d.ys, uts = +d.uts, el = +d.elongation, agt = +d.agt, kgm = +d.kg_per_m;
    const tsys = Math.round((uts / ys) * 1000) / 1000;
    const fails: string[] = [];
    if (!h.chem_ok) fails.push('Heat chemistry out of spec');
    if (ys < g.ys_min) fails.push(`YS ${ys} < ${g.ys_min}`);
    if (g.ys_max && ys > g.ys_max) fails.push(`YS ${ys} > ${g.ys_max}`);
    if (tsys < g.ts_ys_min) fails.push(`TS/YS ${tsys} < ${g.ts_ys_min}`);
    if (g.elong_min && el < g.elong_min) fails.push(`Elongation ${el}% < ${g.elong_min}%`);
    if (g.agt_min && agt < g.agt_min) fails.push(`Agt ${agt}% < ${g.agt_min}%`);
    if (!d.bend_ok) fails.push('Bend test failed');
    if (!d.rebend_ok) fails.push('Rebend test failed');
    if (p && kgm) {
      const dev = ((kgm - p.kg_per_m) / p.kg_per_m) * 100;
      if (Math.abs(dev) > kgPerMTolerance(d.size_mm)) fails.push(`kg/m deviation ${r2(dev)}% outside ±${kgPerMTolerance(d.size_mm)}%`);
    }
    const result = fails.length ? 'fail' : 'pass';
    const no = nextNo('QC');
    const id = insert('qc_tests', {
      no, heat_id: h.id, size_mm: +d.size_mm, ys, uts, ts_ys: tsys, elongation: el, agt, bend_ok: !!d.bend_ok, rebend_ok: !!d.rebend_ok, kg_per_m: kgm || null,
      result, remarks: fails.join('; ') || d.remarks || null, tested_by: user.username, tested_at: nowIso(),
    });
    const newStatus = result === 'pass' ? 'released' : 'blocked';
    const n = run("UPDATE bundles SET status = ? WHERE heat_id = ? AND size_mm = ? AND status IN ('qc_hold','blocked')", newStatus, h.id, +d.size_mm).changes;
    audit(user.username, 'qc_test', id, result, undefined, { no, heat: h.heat_no, size: d.size_mm, ys, uts, tsys, el, agt, fails, bundles: n });
    return { ...one('SELECT * FROM qc_tests WHERE id = ?', id)!, fails, bundles_affected: n };
  });
}

/* ───────────────────────────── Sales & credit ───────────────────────────── */

export const priceFor = (productId: number, zone: string) =>
  one('SELECT price_per_mt FROM price_list WHERE product_id = ? AND zone IN (?, \'ALL\') AND effective_from <= ? ORDER BY (zone = ?) DESC, effective_from DESC, id DESC LIMIT 1', productId, zone, nowIso(), zone)?.price_per_mt as number | undefined;

export const customerBalance = (cid: number) => one('SELECT COALESCE(SUM(debit - credit),0) b FROM ar_ledger WHERE customer_id = ?', cid)!.b as number;
export const openDoValue = (cid: number, excludeDo?: number) =>
  one("SELECT COALESCE(SUM((l.qty_mt - l.lifted_mt) * l.rate_per_mt),0) v FROM do_lines l JOIN delivery_orders d ON d.id = l.do_id WHERE d.customer_id = ? AND d.status IN ('approved','partially_lifted') AND d.id != ?", cid, excludeDo ?? 0)!.v as number;

export function creditPosition(cid: number) {
  const c = one('SELECT * FROM customers WHERE id = ?', cid)!;
  const balance = customerBalance(cid);
  const openDo = openDoValue(cid);
  const vat = setting('vat_rate_pct', 0) / 100;
  const available = c.credit_limit - balance - openDo * (1 + vat);
  const overdue = one("SELECT COALESCE(SUM(debit),0) d FROM ar_ledger WHERE customer_id = ? AND doc_type = 'Invoice' AND date < date(?, '-' || ? || ' days')", cid, today(), c.credit_days || 0)!.d;
  const credits = one('SELECT COALESCE(SUM(credit),0) c FROM ar_ledger WHERE customer_id = ?', cid)!.c;
  return { credit_limit: c.credit_limit, balance: r2(balance), open_do: r2(openDo * (1 + vat)), available: r2(available), overdue: r2(Math.max(0, overdue - credits)) };
}

export const atp = (size: number) => one("SELECT COALESCE(SUM(actual_kg),0) k FROM bundles WHERE size_mm = ? AND status = 'released'", size)!.k / 1000;

export function createDO(d: { customer_id: number; lines: { product_id: number; qty_mt: number }[]; remarks?: string; credit_reason?: string }, user: User) {
  return tx(() => {
    const c = one('SELECT * FROM customers WHERE id = ?', d.customer_id);
    if (!c) throw new AppError('Customer not found');
    if (c.blocked) throw new AppError(`${c.name} is blocked`);
    const lines = (d.lines ?? []).filter((l) => +l.qty_mt > 0);
    if (!lines.length) throw new AppError('Enter quantities');
    const vat = setting('vat_rate_pct', 0) / 100;
    const priced = lines.map((l) => {
      const p = one('SELECT * FROM products WHERE id = ?', l.product_id)!;
      const rate = priceFor(p.id, c.zone);
      if (!rate) throw new AppError(`No price published for ${p.name} in ${c.zone}`);
      return { p, qty: +l.qty_mt, rate };
    });
    const total = priced.reduce((s, l) => s + l.qty * l.rate, 0);
    const pos = creditPosition(c.id);
    const needOverride = total * (1 + vat) > pos.available + 0.5;
    if (needOverride && !d.credit_reason) {
      throw Object.assign(new AppError(`Credit check failed: DO value ৳${r0(total * (1 + vat)).toLocaleString('en-IN')} exceeds available credit ৳${r0(pos.available).toLocaleString('en-IN')}. Give a reason to request an override.`, 409), { code: 'CREDIT' });
    }
    const no = nextNo('DO', { zone: c.zone });
    const validUntil = localDate(new Date(now().getTime() + 15 * 86400_000));
    const id = insert('delivery_orders', {
      no, date: today(), customer_id: c.id, zone: c.zone, status: needOverride ? 'pending_approval' : 'approved', total_mt: priced.reduce((s, l) => s + l.qty, 0),
      total_amount: r2(total), valid_until: validUntil, remarks: d.remarks, created_by: user.username,
    });
    for (const l of priced) insert('do_lines', { do_id: id, product_id: l.p.id, size_mm: l.p.size_mm, qty_mt: l.qty, rate_per_mt: l.rate });
    if (needOverride) requestApproval('credit_override', 'delivery_orders', id, `${no} · ${c.name}`, d.credit_reason!, { total, available: pos.available }, user);
    audit(user.username, 'delivery_order', id, 'created', undefined, { no, customer: c.code, total, needOverride });
    const warnings = priced.filter((l) => atp(l.p.size_mm) < l.qty).map((l) => `Only ${r2(atp(l.p.size_mm))} MT of ${l.p.size_mm} mm released stock (ATP)`);
    return { ...one('SELECT * FROM delivery_orders WHERE id = ?', id)!, warnings };
  });
}

export function cancelDO(id: number, user: User) {
  return tx(() => {
    const d = one('SELECT * FROM delivery_orders WHERE id = ?', id);
    if (!d) throw new AppError('DO not found', 404);
    if (!['approved', 'pending_approval'].includes(d.status)) throw new AppError('Only unlifted DOs can be cancelled');
    if (one("SELECT id FROM dispatches WHERE do_id = ? AND status != 'cancelled'", id)) throw new AppError('A truck is already allocated to this DO');
    update('delivery_orders', id, { status: 'cancelled' });
    audit(user.username, 'delivery_order', id, 'cancelled', { status: d.status }, { status: 'cancelled' });
  });
}

export function createReceipt(d: { customer_id: number; amount: number; mode: string; bank?: string; reference?: string }, user: User) {
  if (!(+d.amount > 0)) throw new AppError('Enter the amount');
  if (!one('SELECT id FROM customers WHERE id = ?', d.customer_id)) throw new AppError('Customer not found');
  return tx(() => {
    const id = insert('receipts', { no: nextNo('RCPT'), date: today(), customer_id: d.customer_id, amount: +d.amount, mode: d.mode, bank: d.bank, reference: d.reference, status: 'pending', created_by: user.username });
    audit(user.username, 'receipt', id, 'created', undefined, d);
    return one('SELECT * FROM receipts WHERE id = ?', id);
  });
}

export function verifyReceipt(id: number, ok: boolean, user: User) {
  return tx(() => {
    const r = one('SELECT * FROM receipts WHERE id = ?', id);
    if (!r) throw new AppError('Receipt not found', 404);
    if (r.status !== 'pending') throw new AppError('Already processed');
    if (r.created_by === user.username) throw new AppError('Segregation of duties: you cannot verify a payment you entered', 403);
    update('receipts', id, { status: ok ? 'verified' : 'rejected', verified_by: user.username, verified_at: nowIso() });
    if (ok) insert('ar_ledger', { date: today(), customer_id: r.customer_id, doc_type: 'Receipt', doc_no: r.no, narration: `${r.mode}${r.bank ? ' · ' + r.bank : ''}${r.reference ? ' · ' + r.reference : ''}`, credit: r.amount });
    audit(user.username, 'receipt', id, ok ? 'verified' : 'rejected');
    return one('SELECT * FROM receipts WHERE id = ?', id);
  });
}

/* ───────────────────────────── Dispatch ───────────────────────────── */

export function allocateTruck(d: { do_id: number; vehicle_no: string; driver?: string; driver_phone?: string }, user: User) {
  return tx(() => {
    const o = one('SELECT * FROM delivery_orders WHERE id = ?', d.do_id);
    if (!o || !['approved', 'partially_lifted'].includes(o.status)) throw new AppError('DO is not open for lifting');
    if (o.valid_until < today()) throw new AppError(`DO expired on ${o.valid_until}`);
    const ge = gateIn({ purpose: 'dispatch', vehicle_no: d.vehicle_no, driver: d.driver, driver_phone: d.driver_phone, do_id: o.id }, user);
    const id = insert('dispatches', { no: nextNo('DSP'), date: today(), do_id: o.id, gate_entry_id: ge.id, vehicle_no: ge.vehicle_no, driver: d.driver, status: 'awaiting_tare', created_by: user.username });
    audit(user.username, 'dispatch', id, 'allocated', undefined, d);
    return one('SELECT * FROM dispatches WHERE id = ?', id);
  });
}

export function dispatchRemaining(dispatchId: number) {
  const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId)!;
  return all(
    `SELECT l.size_mm, l.product_id, l.qty_mt, l.lifted_mt, l.rate_per_mt,
       COALESCE((SELECT SUM(actual_kg) FROM bundles b WHERE b.dispatch_id = ? AND b.size_mm = l.size_mm),0)/1000.0 AS loading_mt
     FROM do_lines l WHERE l.do_id = ? ORDER BY l.size_mm`, d.id, d.do_id);
}

export function loadBundle(dispatchId: number, code: string, user: User) {
  return tx(() => {
    const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId);
    if (!d) throw new AppError('Dispatch not found', 404);
    if (d.status !== 'loading') throw new AppError(d.status === 'awaiting_tare' ? 'Take the tare weight before loading' : 'Loading is closed for this truck');
    const b = one('SELECT * FROM bundles WHERE bundle_no = ? OR qr_token = ?', code.trim(), code.trim());
    if (!b) throw new AppError(`Bundle ${code} not found`);
    if (b.status !== 'released') throw new AppError(`Bundle ${b.bundle_no} is ${b.status.replace('_', ' ')} and cannot be loaded`);
    const line = dispatchRemaining(dispatchId).find((l) => l.size_mm === b.size_mm);
    if (!line) throw new AppError(`Wrong size: ${b.size_mm} mm is not on this DO`);
    const left = line.qty_mt - line.lifted_mt - line.loading_mt;
    const tol = 1.005; // allow the last bundle to exceed by up to 0.5% of the line
    if (b.actual_kg / 1000 > left + line.qty_mt * (tol - 1) + 1e-9) throw new AppError(`Excess load: only ${r2(Math.max(0, left))} MT of ${b.size_mm} mm left on the DO`);
    update('bundles', b.id, { status: 'loading', dispatch_id: d.id });
    const older = one("SELECT COUNT(*) n FROM bundles WHERE size_mm = ? AND status = 'released' AND produced_at < ?", b.size_mm, b.produced_at)!.n;
    audit(user.username, 'dispatch', d.id, 'bundle_loaded', undefined, { bundle: b.bundle_no });
    return { bundle: one('SELECT * FROM bundles WHERE id = ?', b.id), fifo_warning: older > 0 ? `${older} older ${b.size_mm} mm bundle(s) in stock (FIFO)` : null };
  });
}

export function unloadBundle(dispatchId: number, bundleId: number, user: User) {
  return tx(() => {
    const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId)!;
    if (d.status !== 'loading') throw new AppError('Loading is closed');
    run("UPDATE bundles SET status = 'released', dispatch_id = NULL WHERE id = ? AND dispatch_id = ?", bundleId, dispatchId);
    audit(user.username, 'dispatch', d.id, 'bundle_unloaded', undefined, { bundle: bundleId });
  });
}

export function finishLoading(dispatchId: number, user: User) {
  return tx(() => {
    const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId)!;
    if (d.status !== 'loading') throw new AppError('Not loading');
    const n = one('SELECT COUNT(*) n FROM bundles WHERE dispatch_id = ?', d.id)!.n;
    if (!n) throw new AppError('No bundles loaded');
    update('dispatches', d.id, { status: 'awaiting_gross' });
    update('gate_entries', d.gate_entry_id, { status: 'loaded' });
    audit(user.username, 'dispatch', d.id, 'loading_finished', undefined, { bundles: n });
  });
}

function checkDispatchWeight(dispatchId: number, gross: number, user: User) {
  const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId)!;
  const bk = one('SELECT SUM(actual_kg) k FROM bundles WHERE dispatch_id = ?', d.id)!.k;
  const net = gross - d.tare_kg;
  const variance = r2(((net - bk) / bk) * 100);
  update('dispatches', d.id, { gross_kg: gross, net_kg: net, bundle_kg: bk, variance_pct: variance });
  const tol = setting('dispatch_tolerance_pct', 0.5);
  if (Math.abs(variance) <= tol) finalizeDispatch(d.id, user);
  else {
    update('dispatches', d.id, { status: 'variance_hold' });
    requestApproval('weight_tolerance', 'dispatches', d.id, `${d.no} · ${d.vehicle_no} weighbridge vs bundle weight ${variance}%`, `Net ${net} kg vs bundles ${bk} kg (tolerance ±${tol}%)`, { net, bk, variance }, user);
  }
}

/** Weigh-out complete → invoice, Mushak 6.3, challan, MTC and gate pass are generated together. */
function finalizeDispatch(dispatchId: number, user: User) {
  const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId)!;
  const o = one('SELECT * FROM delivery_orders WHERE id = ?', d.do_id)!;
  const vatPct = setting('vat_rate_pct', 0);
  let amount = 0;
  for (const l of dispatchRemaining(d.id)) {
    if (!l.loading_mt) continue;
    amount += l.loading_mt * l.rate_per_mt;
    run('UPDATE do_lines SET lifted_mt = lifted_mt + ? WHERE do_id = ? AND size_mm = ?', l.loading_mt, d.do_id, l.size_mm);
    const p = one('SELECT code FROM products WHERE id = ?', l.product_id)!;
    stockMove({ kind: 'fg', ref_key: p.code, location: `FG Bay ${l.size_mm}mm`, out_kg: l.loading_mt * 1000, rate: avgRate('fg', p.code), doc_type: 'DSP', doc_no: d.no });
  }
  const vat = r2((amount * vatPct) / 100);
  const docs = { mushak_no: nextNo('M63'), challan_no: nextNo('CH'), gate_pass_no: nextNo('GP'), mtc_no: nextNo('MTC') };
  update('dispatches', d.id, { ...docs, amount: r2(amount), vat_amount: vat, status: 'completed', completed_at: nowIso() });
  run("UPDATE bundles SET status = 'dispatched' WHERE dispatch_id = ?", d.id);
  insert('ar_ledger', { date: today(), customer_id: o.customer_id, doc_type: 'Invoice', doc_no: docs.mushak_no, narration: `${d.no} · ${d.vehicle_no} · DO ${o.no}`, debit: r2(amount + vat) });
  // A line is fully lifted when what remains is less than half a standard bundle (no further bundle can be loaded).
  const open = one(`SELECT COUNT(*) n FROM do_lines l JOIN products p ON p.id = l.product_id
    WHERE l.do_id = ? AND (l.qty_mt - l.lifted_mt) > p.pcs_per_bundle * p.kg_per_m * p.length_m / 2000.0`, o.id)!.n;
  update('delivery_orders', o.id, { status: open ? 'partially_lifted' : 'completed' });
  audit(user.username, 'dispatch', d.id, 'documents_generated', undefined, { ...docs, amount, vat });
}

/* ───────────────────────────── Traceability ───────────────────────────── */

export function bundleTrace(b: Row) {
  const h = one('SELECT * FROM heats WHERE id = ?', b.heat_id)!;
  const p = one('SELECT * FROM products WHERE id = ?', b.product_id)!;
  const rs = one('SELECT * FROM rolling_shifts WHERE id = ?', b.rolling_shift_id);
  const test = one("SELECT * FROM qc_tests WHERE heat_id = ? AND size_mm = ? ORDER BY id DESC LIMIT 1", b.heat_id, b.size_mm);
  const charge = all('SELECT g.code, g.name, c.weight_kg FROM heat_charges c JOIN scrap_grades g ON g.id = c.scrap_grade_id WHERE c.heat_id = ?', h.id);
  const recycled = r2((charge.reduce((s, c) => s + c.weight_kg, 0) / h.metallic_charge_kg) * 100);
  // Indicative CO2: Scope 2 grid power + Scope 1 RHF gas/electrode/lime, per MT of billet → rebar.
  const gridEf = setting('grid_ef_kg_per_kwh', 0.62);
  const meltCo2 = ((h.kwh + h.lrf_kwh) * gridEf + h.electrode_kg * 3.66 + h.lime_kg * 0.785) / (h.billet_kg / 1000);
  const millCo2 = rs ? (rs.gas_nm3 * 1.9 + rs.kwh * gridEf) / (rs.fg_kg / 1000) : 0;
  const dispatch = b.dispatch_id ? one('SELECT d.no, d.date, d.mushak_no, o.no do_no, c.name customer, c.district FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id WHERE d.id = ?', b.dispatch_id) : null;
  return { bundle: b, product: p, heat: h, rolling: rs, test, charge, recycled_pct: recycled, co2_t_per_mt: r2((meltCo2 + millCo2) / 1000 * 100) / 100, dispatch };
}
