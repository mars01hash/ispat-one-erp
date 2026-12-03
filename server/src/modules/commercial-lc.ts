// Module 03 — Commercial / LC & Import.
// PI → LC opening (with management approval and bank-limit check) → amendments → shipments (B/L, vessel, ETA)
// → document acceptance (at sight / deferred / UPAS / usance) → bill of entry with duties per HS code → C&F, port,
// demurrage, lighterage and transport charges → receipt at plant with B/L-vs-received shortage → landed cost per MT.
// Every money event posts a balanced journal; the maturity of accepted bills feeds the compliance calendar.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister } from '../registers.ts';
import { all, one, insert, update, run, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { requestApproval, approvalEffects, decideApproval, stockMove, setting } from '../services.ts';
import { r2, r3, who, pid, numIn, str, isoDate, oneOf, addDays, daysBetween, must, json, type CUser } from './commercial-common.ts';

export const LC_TYPES = ['at_sight', 'deferred', 'upas', 'usance'] as const;
export const SHIP_FLOW = ['ordered', 'on_water', 'at_port', 'received'] as const;
export const CHARGE_TYPES = ['C&F agent bill', 'Port charges', 'Demurrage', 'Detention', 'Lighterage', 'Transport', 'Marine insurance (top-up)', 'Survey / inspection', 'Other'] as const;
export const REQUIRED_DOCS = ['Commercial invoice', 'Packing list', 'Bill of lading', 'Certificate of origin', 'Pre-shipment inspection / radiation certificate', 'Weight certificate', 'Insurance cover note'];
const COMMERCIAL_ROLE = { commercial: 'Commercial / LC Officer' };

/* ───────────────────────────── Pure calculations (unit-tested) ───────────────────────────── */

export type DutyRates = { cd_pct: number; rd_pct: number; sd_pct: number; vat_pct: number; at_pct: number; ait_pct: number };
/**
 * Bangladesh customs duty cascade on the assessable value (AV = CIF × customs exchange rate):
 * CD and RD on AV; SD on (AV + CD + RD); VAT and AT on (AV + CD + RD + SD); AIT on AV.
 * CD/RD/SD are cost (landed cost); VAT and AT are input-creditable; AIT is advance income tax.
 */
export function computeDuty(av: number, r: DutyRates) {
  const cd = r2((av * r.cd_pct) / 100), rd = r2((av * r.rd_pct) / 100);
  const sdBase = av + cd + rd;
  const sd = r2((sdBase * r.sd_pct) / 100);
  const vatBase = sdBase + sd;
  const vat = r2((vatBase * r.vat_pct) / 100), at = r2((vatBase * r.at_pct) / 100), ait = r2((av * r.ait_pct) / 100);
  const lines = [
    { duty: 'CD', label: 'Customs duty', base: r2(av), rate: r.cd_pct, amount: cd, treatment: 'cost' },
    { duty: 'RD', label: 'Regulatory duty', base: r2(av), rate: r.rd_pct, amount: rd, treatment: 'cost' },
    { duty: 'SD', label: 'Supplementary duty', base: r2(sdBase), rate: r.sd_pct, amount: sd, treatment: 'cost' },
    { duty: 'VAT', label: 'Import VAT', base: r2(vatBase), rate: r.vat_pct, amount: vat, treatment: 'input credit' },
    { duty: 'AT', label: 'Advance tax', base: r2(vatBase), rate: r.at_pct, amount: at, treatment: 'input credit' },
    { duty: 'AIT', label: 'Advance income tax', base: r2(av), rate: r.ait_pct, amount: ait, treatment: 'tax asset' },
  ];
  return { av: r2(av), cd, rd, sd, vat, at, ait, cost: r2(cd + rd + sd), creditable: r2(vat + at), total: r2(cd + rd + sd + vat + at + ait), lines };
}

/** B/L vs received weight. Transit loss up to `allowancePct` is normal and absorbed in landed cost; the rest is claimable. */
export function shortage(blMt: number, receivedMt: number, allowancePct: number) {
  const diff = r3(blMt - receivedMt);
  const pct = blMt ? r3((diff / blMt) * 100) : 0;
  const allowance = r3((blMt * allowancePct) / 100);
  return { bl_mt: blMt, received_mt: receivedMt, shortage_mt: diff, shortage_pct: pct, allowance_mt: allowance, claimable_mt: r3(Math.max(0, diff - allowance)), excess: diff < 0 };
}

/** Allocate an amount across items in proportion to weight; rounding remainder goes to the heaviest item. */
export function allocateByWeight(amount: number, weights: number[]) {
  const total = weights.reduce((s, w) => s + w, 0);
  if (!total) return weights.map(() => 0);
  const out = weights.map((w) => r2((amount * w) / total));
  const diff = r2(amount - out.reduce((s, x) => s + x, 0));
  if (diff) out[weights.indexOf(Math.max(...weights))] = r2(out[weights.indexOf(Math.max(...weights))] + diff);
  return out;
}

/** Interest on a usance/UPAS bill (simple interest, 360-day basis as used for USD). */
export const usanceInterest = (usd: number, ratePct: number, days: number, fx: number) => r2(usd * (ratePct / 100) * (days / 360) * fx);

/* ───────────────────────────── Queries ───────────────────────────── */

const lcRow = (id: number) => must(one(`SELECT l.*, b.name bank, b.upas_rate_pct, p.no pi_no, p.pi_ref, p.qty_mt, p.rate_usd, p.tolerance_pct, p.item, p.port, p.incoterm,
  p.scrap_grade_id, p.hs_code_id, p.vendor_id, v.name vendor FROM lc_lcs l JOIN lc_banks b ON b.id = l.bank_id JOIN lc_pis p ON p.id = l.pi_id
  LEFT JOIN vendors v ON v.id = p.vendor_id WHERE l.id = ?`, id), 'LC');
const shipRow = (id: number) => must(one('SELECT * FROM lc_shipments WHERE id = ?', id), 'Shipment');

/** Undrawn LC balance + accepted-but-unpaid bills, per bank, against the sanctioned LC limit. */
export function bankUtilisation() {
  return all('SELECT * FROM lc_banks WHERE active = 1 ORDER BY name').map((b) => {
    const lcs = all("SELECT id, amount_usd, fx_rate FROM lc_lcs WHERE bank_id = ? AND status = 'opened'", b.id);
    let undrawn = 0;
    for (const l of lcs) {
      const drawn = one('SELECT COALESCE(SUM(invoice_usd),0) u FROM lc_shipments WHERE lc_id = ? AND accepted_on IS NOT NULL', l.id)!.u;
      undrawn += Math.max(0, l.amount_usd - drawn) * l.fx_rate;
    }
    const acceptances = one(`SELECT COALESCE(SUM(s.liability_usd * s.accept_fx),0) v FROM lc_shipments s JOIN lc_lcs l ON l.id = s.lc_id
      WHERE l.bank_id = ? AND s.accepted_on IS NOT NULL AND s.settled_on IS NULL`, b.id)!.v;
    const pending = one("SELECT COALESCE(SUM(amount_usd * fx_rate),0) v FROM lc_lcs WHERE bank_id = ? AND status = 'pending_approval'", b.id)!.v;
    const utilised = r2(undrawn + acceptances);
    return { ...b, open_lcs: lcs.length, undrawn_bdt: r2(undrawn), acceptances_bdt: r2(acceptances), pending_bdt: r2(pending), utilised_bdt: utilised,
      headroom_bdt: r2(b.limit_bdt - utilised), utilisation_pct: b.limit_bdt ? r2((utilised / b.limit_bdt) * 100) : 0 };
  });
}

/** Landed cost sheet for one shipment. LC-level costs (commission, bank charges, insurance, amendments) are allocated by B/L weight. */
export function landedCost(shipmentId: number) {
  const s = shipRow(shipmentId);
  const lc = lcRow(s.lc_id);
  const sibs = all("SELECT id, COALESCE(bl_weight_mt, planned_mt, 0) w FROM lc_shipments WHERE lc_id = ? AND status != 'cancelled'", s.lc_id);
  const totalW = Math.max(lc.qty_mt ?? 0, sibs.reduce((a, x) => a + x.w, 0));
  const myW = s.bl_weight_mt ?? s.planned_mt ?? 0;
  const share = totalW ? myW / totalW : 0;
  const fx = s.accept_fx ?? lc.fx_rate;
  const goods = r2((s.invoice_usd ?? 0) * fx);
  const amendCharges = one('SELECT COALESCE(SUM(charges),0) c FROM lc_amendments WHERE lc_id = ?', lc.id)!.c;
  const lcCosts = { commission: r2(lc.commission_bdt * share), bank_charges: r2((lc.bank_charges + amendCharges) * share), insurance: r2(lc.insurance_premium * share) };
  const boe = one('SELECT * FROM lc_boe WHERE shipment_id = ?', s.id);
  const duty = boe ? { cd: boe.cd, rd: boe.rd, sd: boe.sd } : { cd: 0, rd: 0, sd: 0 };
  const charges = all('SELECT type, SUM(amount) amount, COUNT(*) n FROM lc_charges WHERE shipment_id = ? GROUP BY type ORDER BY type', s.id);
  const chargeTotal = charges.reduce((a, c) => a + c.amount, 0);
  const lines = [
    { k: 'goods', label: `Goods value (USD ${r2(s.invoice_usd ?? 0)} × ${fx}${s.accept_fx ? '' : ' est.'})`, amount: goods },
    { k: 'commission', label: 'LC commission (allocated by weight)', amount: lcCosts.commission },
    { k: 'bank', label: 'Bank & amendment charges (allocated)', amount: lcCosts.bank_charges },
    { k: 'insurance', label: 'Marine insurance (allocated)', amount: lcCosts.insurance },
    { k: 'cd', label: 'Customs duty (CD)', amount: duty.cd }, { k: 'rd', label: 'Regulatory duty (RD)', amount: duty.rd }, { k: 'sd', label: 'Supplementary duty (SD)', amount: duty.sd },
    ...charges.map((c) => ({ k: 'chg', label: c.type, amount: r2(c.amount) })),
  ];
  const total = r2(lines.reduce((a, l) => a + l.amount, 0));
  const allowancePct = setting('lc_shortage_allowance_pct', 0.5);
  const sh = s.received_weight_mt != null && s.bl_weight_mt ? shortage(s.bl_weight_mt, s.received_weight_mt, allowancePct) : null;
  const goodsPerMt = myW ? goods / myW : 0;
  const claim = sh ? r2(sh.claimable_mt * goodsPerMt) : 0;
  const basisMt = s.received_weight_mt ?? myW;
  const netInventory = r2(total - claim);
  return {
    shipment: s, lc: { id: lc.id, no: lc.no, lc_no: lc.lc_no, bank: lc.bank, vendor: lc.vendor, item: lc.item, lc_type: lc.lc_type }, share: r3(share), lines, total,
    claim, inventory_value: netInventory, basis_mt: basisMt, per_mt: basisMt ? r2(netInventory / basisMt) : null,
    per_mt_bl: myW ? r2(total / myW) : null, shortage: sh,
    memo: { creditable_vat_at: boe ? r2(boe.vat + boe.at_tax) : 0, ait: boe?.ait ?? 0, interest: s.interest_bdt ?? 0, exchange_diff: s.exch_diff_bdt ?? 0, demurrage: r2(charges.filter((c) => c.type === 'Demurrage' || c.type === 'Detention').reduce((a, c) => a + c.amount, 0)) },
    charge_total: r2(chargeTotal),
  };
}

/* ───────────────────────────── Services ───────────────────────────── */

export function createPI(d: Row, user: CUser) {
  const vendor = must(one('SELECT * FROM vendors WHERE id = ?', d.vendor_id), 'Supplier');
  if (vendor.blacklisted) throw new AppError(`${vendor.name} is blacklisted`);
  const hs = must(one('SELECT * FROM lc_hs_codes WHERE id = ?', d.hs_code_id), 'HS code');
  const irc = isoDate(d.irc_valid_until, 'IRC valid until');
  if (irc < today()) throw new AppError('Import Registration Certificate (IRC) has expired — renew it before raising an LC');
  const row = {
    no: nextNo('PI'), pi_ref: str(d.pi_ref, 'Supplier PI reference'), date: isoDate(d.date ?? today(), 'PI date'), vendor_id: vendor.id,
    item: str(d.item, 'Item'), scrap_grade_id: d.scrap_grade_id ? Number(d.scrap_grade_id) : null, hs_code_id: hs.id,
    qty_mt: numIn(d.qty_mt, 'Quantity (MT)', { gt: 0 }), rate_usd: numIn(d.rate_usd, 'Rate (USD/MT)', { gt: 0 }),
    incoterm: oneOf(d.incoterm ?? 'CFR', 'Incoterm', ['CFR', 'CIF', 'FOB'] as const), tolerance_pct: numIn(d.tolerance_pct ?? 10, 'Tolerance %', { min: 0, max: 10 }),
    port: str(d.port ?? 'Chattogram', 'Port of discharge'), shipment_by: isoDate(d.shipment_by, 'Latest shipment date'), irc_no: str(d.irc_no, 'IRC no'), irc_valid_until: irc,
    status: 'open', created_by: user.username, created_at: nowIso(),
  };
  const id = insert('lc_pis', row);
  audit(user.username, 'lc_pis', id, 'created', undefined, row);
  return one('SELECT * FROM lc_pis WHERE id = ?', id)!;
}

/** Commercial raises the LC; management approves (requester can never approve). Bank limit is checked on request and again on approval. */
export function requestLC(d: Row, user: CUser) {
  return tx(() => {
    const pi = must(one('SELECT * FROM lc_pis WHERE id = ?', d.pi_id), 'PI');
    if (pi.status !== 'open') throw new AppError(`PI ${pi.no} already has an LC (${pi.status.replace(/_/g, ' ')})`);
    const bank = must(one('SELECT * FROM lc_banks WHERE id = ? AND active = 1', d.bank_id), 'Bank');
    const lc_type = oneOf(d.lc_type, 'LC type', LC_TYPES);
    const tenor = lc_type === 'at_sight' ? 0 : numIn(d.tenor_days, 'Tenor (days)', { min: 30, max: 360 });
    const piValue = pi.qty_mt * pi.rate_usd;
    const amount = numIn(d.amount_usd ?? piValue, 'LC amount (USD)', { gt: 0 });
    if (amount > piValue * (1 + pi.tolerance_pct / 100) + 0.01) throw new AppError(`LC amount exceeds PI value + ${pi.tolerance_pct}% tolerance (max USD ${r2(piValue * (1 + pi.tolerance_pct / 100))})`);
    const fx = numIn(d.fx_rate, 'Exchange rate (BDT/USD)', { min: 80, max: 200 });
    const margin_pct = numIn(d.margin_pct ?? 10, 'Margin %', { min: 0, max: 100 });
    const commission_pct = numIn(d.commission_pct ?? 0.4, 'Commission %', { min: 0, max: 5 });
    const bdt = amount * fx;
    const util = bankUtilisation().find((b) => b.id === bank.id)!;
    if (bdt > util.headroom_bdt - util.pending_bdt) throw new AppError(`${bank.name} LC limit exceeded: headroom ৳${Math.round(util.headroom_bdt - util.pending_bdt).toLocaleString('en-IN')} vs LC ৳${Math.round(bdt).toLocaleString('en-IN')}`);
    const expiry = isoDate(d.expiry_date, 'LC expiry');
    const lastShip = isoDate(d.last_shipment_date ?? pi.shipment_by, 'Last shipment date');
    if (lastShip > expiry) throw new AppError('Last shipment date must be on or before LC expiry');
    const row = {
      no: nextNo('LC'), lc_no: null, pi_id: pi.id, bank_id: bank.id, lc_type, tenor_days: tenor, amount_usd: r2(amount), fx_rate: fx,
      margin_pct, margin_bdt: r2((bdt * margin_pct) / 100), commission_pct, commission_bdt: r2((bdt * commission_pct) / 100),
      bank_charges: numIn(d.bank_charges ?? 5000, 'Bank charges', { min: 0 }), insurance_cover_no: str(d.insurance_cover_no, 'Insurance cover note', false),
      insurance_premium: numIn(d.insurance_premium ?? 0, 'Insurance premium', { min: 0 }), expiry_date: expiry, last_shipment_date: lastShip,
      status: 'pending_approval', created_by: user.username, created_at: nowIso(),
    };
    const id = insert('lc_lcs', row);
    update('lc_pis', pi.id, { status: 'lc_requested' });
    audit(user.username, 'lc_lcs', id, 'requested', undefined, row);
    requestApproval('lc_opening', 'lc_lcs', id, `LC ${row.no}: ${pi.item} USD ${r2(amount).toLocaleString('en-IN')} via ${bank.name}`,
      `${lc_type.replace('_', ' ')}${tenor ? ` ${tenor} days` : ''}, margin ${margin_pct}%`, { amount_usd: amount, bank: bank.name }, user);
    return one('SELECT * FROM lc_lcs WHERE id = ?', id)!;
  });
}

function openLC(lcId: number, approved: boolean, user: CUser) {
  const lc = lcRow(lcId);
  if (lc.status !== 'pending_approval') throw new AppError('LC is not awaiting approval');
  if (!approved) {
    update('lc_lcs', lc.id, { status: 'rejected', approved_by: user.username });
    update('lc_pis', lc.pi_id, { status: 'open' });
    audit(user.username, 'lc_lcs', lc.id, 'rejected');
    return;
  }
  const util = bankUtilisation().find((b) => b.id === lc.bank_id)!;
  if (lc.amount_usd * lc.fx_rate > util.headroom_bdt + 0.01) throw new AppError(`${lc.bank} LC limit no longer has headroom for this LC`);
  const lcNo = `${lc.bank.split(' ')[0].toUpperCase().slice(0, 4)}-${today().replace(/-/g, '').slice(2)}-${String(lc.id).padStart(4, '0')}`;
  update('lc_lcs', lc.id, { status: 'opened', opened_on: today(), approved_by: user.username, lc_no: lcNo });
  update('lc_pis', lc.pi_id, { status: 'lc_opened' });
  const cost = r2(lc.commission_bdt + lc.bank_charges + lc.insurance_premium);
  postJournal({
    date: today(), ref_type: 'LC-OPEN', ref_no: lc.no, user: user.username, narration: `LC ${lcNo} opened with ${lc.bank} — margin, commission, charges, insurance`,
    lines: [
      { account: '1500', debit: lc.margin_bdt, memo: `LC margin ${lc.margin_pct}%` },
      { account: '1340', debit: cost, memo: 'LC commission, bank charges & marine insurance (capitalised to landed cost)' },
      { account: '1120', credit: r2(lc.margin_bdt + cost), memo: lc.bank },
    ],
  });
  audit(user.username, 'lc_lcs', lc.id, 'opened', { status: 'pending_approval' }, { status: 'opened', lc_no: lcNo });
}

const AMENDABLE = ['amount_usd', 'expiry_date', 'last_shipment_date', 'tenor_days', 'port'] as const;
export function amendLC(lcId: number, d: Row, user: CUser) {
  return tx(() => {
    const lc = lcRow(lcId);
    if (lc.status !== 'opened') throw new AppError('Only an open LC can be amended');
    const field = oneOf(d.field, 'Field', AMENDABLE);
    const charges = numIn(d.charges ?? 2000, 'Amendment charges', { min: 0 });
    const reason = str(d.reason, 'Reason')!;
    let newVal: any = d.new_value;
    const patch: Row = {};
    if (field === 'amount_usd') {
      newVal = numIn(newVal, 'New amount (USD)', { gt: 0 });
      const drawn = one('SELECT COALESCE(SUM(invoice_usd),0) u FROM lc_shipments WHERE lc_id = ? AND accepted_on IS NOT NULL', lc.id)!.u;
      if (newVal < drawn) throw new AppError(`Amount cannot go below what is already drawn (USD ${r2(drawn)})`);
      const inc = (newVal - lc.amount_usd) * lc.fx_rate;
      const util = bankUtilisation().find((b) => b.id === lc.bank_id)!;
      if (inc > util.headroom_bdt) throw new AppError(`${lc.bank} LC limit headroom is insufficient for this increase`);
      patch.amount_usd = r2(newVal);
    } else if (field === 'expiry_date' || field === 'last_shipment_date') {
      newVal = isoDate(newVal, 'New date');
      const exp = field === 'expiry_date' ? newVal : lc.expiry_date, ls = field === 'last_shipment_date' ? newVal : lc.last_shipment_date;
      if (ls > exp) throw new AppError('Last shipment date must be on or before LC expiry');
      patch[field] = newVal;
    } else if (field === 'tenor_days') {
      if (lc.lc_type === 'at_sight') throw new AppError('An at-sight LC has no tenor');
      patch.tenor_days = numIn(newVal, 'Tenor', { min: 30, max: 360 });
    } else {
      newVal = str(newVal, 'Port');
      update('lc_pis', lc.pi_id, { port: newVal });
    }
    const old = field === 'port' ? lc.port : lc[field];
    const seq = one('SELECT COUNT(*) n FROM lc_amendments WHERE lc_id = ?', lc.id)!.n + 1;
    if (Object.keys(patch).length) update('lc_lcs', lc.id, patch);
    const id = insert('lc_amendments', { lc_id: lc.id, seq, date: today(), field, old_value: String(old ?? ''), new_value: String(newVal), reason, charges, created_by: user.username });
    if (charges > 0) postJournal({ ref_type: 'LC-AMD', ref_no: `${lc.no}-A${seq}`, user: user.username, narration: `LC ${lc.lc_no} amendment ${seq}: ${field}`, lines: [{ account: '1340', debit: charges }, { account: '1120', credit: charges }] });
    audit(user.username, 'lc_lcs', lc.id, 'amended', { [field]: old }, { [field]: newVal, reason });
    return one('SELECT * FROM lc_amendments WHERE id = ?', id)!;
  });
}

export function createShipment(lcId: number, d: Row, user: CUser) {
  const lc = lcRow(lcId);
  if (lc.status !== 'opened') throw new AppError('Shipments can only be booked against an open LC');
  const planned = numIn(d.planned_mt, 'Planned quantity (MT)', { gt: 0 });
  const booked = one("SELECT COALESCE(SUM(COALESCE(bl_weight_mt, planned_mt)),0) w FROM lc_shipments WHERE lc_id = ? AND status != 'cancelled'", lc.id)!.w;
  const maxMt = lc.qty_mt * (1 + lc.tolerance_pct / 100);
  if (booked + planned > maxMt + 0.001) throw new AppError(`Exceeds LC quantity + tolerance: ${r2(maxMt - booked)} MT left`);
  const row = { no: nextNo('SHP'), lc_id: lc.id, status: 'ordered', planned_mt: planned, mode: oneOf(d.mode ?? 'Bulk', 'Mode', ['Bulk', 'Container', 'Break-bulk'] as const),
    port: lc.port, eta: isoDate(d.eta, 'Expected ETA', false), docs: '{}', created_by: user.username, created_at: nowIso() };
  const id = insert('lc_shipments', row);
  audit(user.username, 'lc_shipments', id, 'created', undefined, row);
  return shipRow(id);
}

/** Move a shipment forward in the pipeline ordered → on_water → at_port → received, with the data each step needs. */
export function advanceShipment(id: number, to: string, d: Row, user: CUser) {
  return tx(() => {
    const s = shipRow(id);
    const lc = lcRow(s.lc_id);
    const next = SHIP_FLOW[SHIP_FLOW.indexOf(s.status) + 1];
    if (to !== next) throw new AppError(`Shipment is ${s.status.replace('_', ' ')}; next step is ${next ? next.replace('_', ' ') : 'none'}`);
    const patch: Row = { status: to };
    if (to === 'on_water') {
      patch.bl_no = str(d.bl_no, 'B/L number');
      patch.bl_date = isoDate(d.bl_date, 'B/L date');
      patch.vessel = str(d.vessel, 'Vessel');
      patch.eta = isoDate(d.eta ?? s.eta, 'ETA');
      patch.bl_weight_mt = numIn(d.bl_weight_mt, 'B/L weight (MT)', { gt: 0 });
      patch.invoice_usd = numIn(d.invoice_usd ?? patch.bl_weight_mt * lc.rate_usd, 'Invoice value (USD)', { gt: 0 });
      patch.containers = d.containers ? numIn(d.containers, 'Containers', { min: 0 }) : null;
      if (patch.bl_date > lc.last_shipment_date) throw new AppError(`Late shipment: B/L date is after the LC's last shipment date (${lc.last_shipment_date}). Amend the LC first.`);
      if (patch.bl_date > lc.expiry_date) throw new AppError('B/L date is after LC expiry');
      const other = one("SELECT COALESCE(SUM(bl_weight_mt),0) w, COALESCE(SUM(invoice_usd),0) u FROM lc_shipments WHERE lc_id = ? AND id != ? AND status != 'cancelled'", lc.id, s.id)!;
      if (other.w + patch.bl_weight_mt > lc.qty_mt * (1 + lc.tolerance_pct / 100) + 0.001) throw new AppError('Cumulative B/L weight exceeds LC quantity + tolerance');
      if (other.u + patch.invoice_usd > lc.amount_usd + 0.01) throw new AppError(`Cumulative invoice exceeds LC amount (USD ${r2(lc.amount_usd - other.u)} available)`);
      if (one('SELECT id FROM lc_shipments WHERE bl_no = ? AND id != ?', patch.bl_no, s.id)) throw new AppError('This B/L number is already recorded on another shipment');
    } else if (to === 'at_port') {
      patch.ata = isoDate(d.ata ?? today(), 'Arrival date');
      if (patch.ata < s.bl_date) throw new AppError('Arrival cannot be before the B/L date');
    } else if (to === 'received') {
      if (!s.accepted_on) throw new AppError('Shipping documents have not been retired/accepted at the bank — customs release is not possible');
      if (!one('SELECT id FROM lc_boe WHERE shipment_id = ?', s.id)) throw new AppError('Lodge the bill of entry and pay duties before receiving at plant');
      patch.received_weight_mt = numIn(d.received_weight_mt, 'Received weight (MT, weighbridge)', { gt: 0 });
      if (patch.received_weight_mt > s.bl_weight_mt * 1.05) throw new AppError('Received weight is more than 5% above B/L weight — check the weighbridge record');
      patch.received_on = isoDate(d.received_on ?? today(), 'Received on');
    }
    update('lc_shipments', s.id, patch);
    audit(user.username, 'lc_shipments', s.id, 'status', { status: s.status }, patch);
    if (to === 'received') postReceipt(s.id, user);
    return shipRow(s.id);
  });
}

function postReceipt(id: number, user: CUser) {
  const sheet = landedCost(id);
  const s = sheet.shipment;
  const lc = lcRow(s.lc_id);
  update('lc_shipments', id, { landed_total: sheet.total, landed_per_mt: sheet.per_mt, claim_bdt: sheet.claim });
  postJournal({
    date: s.received_on, ref_type: 'LC-GRN', ref_no: s.no, user: user.username, narration: `Import receipt ${s.no} (B/L ${s.bl_no}) — landed cost to inventory`,
    lines: [
      { account: '1300', debit: sheet.inventory_value, memo: `${s.received_weight_mt} MT @ ৳${sheet.per_mt}/MT` },
      { account: '1510', debit: sheet.claim, memo: sheet.claim ? `Shortage claim ${sheet.shortage?.claimable_mt} MT (insurer/supplier)` : undefined },
      { account: '1340', credit: sheet.total },
    ],
  });
  if (lc.scrap_grade_id) {
    const g = one('SELECT code FROM scrap_grades WHERE id = ?', lc.scrap_grade_id);
    if (g) stockMove({ kind: 'scrap', ref_key: g.code, location: 'Import yard', in_kg: s.received_weight_mt * 1000, rate: sheet.per_mt ?? undefined, doc_type: 'LC-GRN', doc_no: s.no });
  }
}

/** Retire (at sight) or accept (deferred / UPAS / usance) the shipping documents for a shipment. */
export function acceptDocs(id: number, d: Row, user: CUser) {
  return tx(() => {
    const s = shipRow(id);
    const lc = lcRow(s.lc_id);
    if (!['on_water', 'at_port'].includes(s.status)) throw new AppError('Documents can be accepted once the cargo is shipped (B/L issued)');
    if (s.accepted_on) throw new AppError('Documents already accepted');
    const docs = json(d.docs, {});
    const missing = REQUIRED_DOCS.filter((k) => !docs[k]);
    if (missing.length) throw new AppError(`Document set incomplete: ${missing.join(', ')}`);
    const fx = numIn(d.accept_fx, 'Exchange rate at acceptance', { min: 80, max: 200 });
    const on = isoDate(d.accepted_on ?? today(), 'Acceptance date');
    const invoiceBdt = r2(s.invoice_usd * fx);
    const marginUsed = one('SELECT COALESCE(SUM(margin_applied),0) m FROM lc_shipments WHERE lc_id = ?', lc.id)!.m;
    const marginShare = r2(Math.min(lc.margin_bdt - marginUsed, (lc.margin_bdt * s.invoice_usd) / lc.amount_usd));
    const balance = r2(invoiceBdt - marginShare);
    const atSight = lc.lc_type === 'at_sight';
    const patch: Row = { docs: JSON.stringify(docs), accepted_on: on, accept_fx: fx, margin_applied: marginShare, liability_usd: atSight ? 0 : r2(balance / fx) };
    if (atSight) Object.assign(patch, { settled_on: on, settle_fx: fx, interest_bdt: 0, exch_diff_bdt: 0 });
    else patch.maturity_date = addDays(on, lc.tenor_days);
    update('lc_shipments', s.id, patch);
    postJournal({
      date: on, ref_type: 'LC-ACC', ref_no: s.no, user: user.username,
      narration: `${atSight ? 'Retirement' : 'Acceptance'} of import documents ${s.no} under LC ${lc.lc_no}${atSight ? '' : `, maturity ${patch.maturity_date}`}`,
      lines: [
        { account: '1340', debit: invoiceBdt, memo: `USD ${s.invoice_usd} @ ${fx}` },
        { account: '1500', credit: marginShare, memo: 'LC margin adjusted' },
        { account: atSight ? '1120' : '2300', credit: balance, memo: atSight ? lc.bank : `${lc.lc_type.toUpperCase()} liability to ${lc.bank}` },
      ],
    });
    if (!atSight) {
      const billId = insert('reg_lc_bills', {
        status: 'accepted', bill_ref: `${s.no} · ${lc.vendor}`, lc_no: lc.lc_no, bank: lc.bank, lc_type: lc.lc_type.toUpperCase(), maturity_date: patch.maturity_date,
        amount_usd: patch.liability_usd, amount_bdt: balance, shipment_id: s.id, created_by: user.username, created_at: nowIso(), updated_at: nowIso(),
      });
      audit(user.username, 'reg_lc_bills', billId, 'created', undefined, { shipment: s.no, maturity: patch.maturity_date });
    }
    audit(user.username, 'lc_shipments', s.id, atSight ? 'retired' : 'accepted', undefined, patch);
    return shipRow(s.id);
  });
}

/** Pay a matured deferred/UPAS/usance bill: liability at booking rate, interest to finance cost, FX difference to 4400/5900. */
export function settleBill(id: number, d: Row, user: CUser) {
  return tx(() => {
    const s = shipRow(id);
    const lc = lcRow(s.lc_id);
    if (!s.accepted_on) throw new AppError('Bill has not been accepted');
    if (s.settled_on) throw new AppError('Bill already settled');
    const fx = numIn(d.settle_fx, 'Exchange rate at payment', { min: 80, max: 200 });
    const on = isoDate(d.settled_on ?? today(), 'Payment date');
    const booked = r2(s.liability_usd * s.accept_fx);
    const atFx = r2(s.liability_usd * fx);
    const exch = r2(atFx - booked); // positive = loss
    const rate = d.interest_rate_pct != null && d.interest_rate_pct !== '' ? numIn(d.interest_rate_pct, 'Interest rate', { min: 0, max: 20 }) : lc.lc_type === 'deferred' ? 0 : lc.upas_rate_pct;
    const interest = usanceInterest(s.liability_usd, rate, Math.max(0, daysBetween(s.accepted_on, on)), fx);
    update('lc_shipments', s.id, { settled_on: on, settle_fx: fx, interest_bdt: interest, exch_diff_bdt: exch });
    postJournal({
      date: on, ref_type: 'LC-PAY', ref_no: s.no, user: user.username, narration: `Payment of ${lc.lc_type.toUpperCase()} bill ${s.no} under LC ${lc.lc_no}`,
      lines: [
        { account: '2300', debit: booked, memo: `USD ${s.liability_usd} booked @ ${s.accept_fx}` },
        { account: '5700', debit: interest, memo: interest ? `Interest ${rate}% p.a.` : undefined },
        exch > 0 ? { account: '5900', debit: exch, memo: `Paid @ ${fx}` } : { account: '4400', credit: -exch, memo: `Paid @ ${fx}` },
        { account: '1120', credit: r2(atFx + interest), memo: lc.bank },
      ],
    });
    const bill = one("SELECT * FROM reg_lc_bills WHERE shipment_id = ? AND status = 'accepted'", s.id);
    if (bill) { run("UPDATE reg_lc_bills SET status = 'settled', updated_at = ? WHERE id = ?", nowIso(), bill.id); audit(user.username, 'reg_lc_bills', bill.id, 'status', { status: 'accepted' }, { status: 'settled' }); }
    audit(user.username, 'lc_shipments', s.id, 'settled', undefined, { fx, interest, exch });
    return shipRow(s.id);
  });
}

export function lodgeBoE(id: number, d: Row, user: CUser) {
  return tx(() => {
    const s = shipRow(id);
    const lc = lcRow(s.lc_id);
    if (s.status !== 'at_port') throw new AppError('Bill of entry is lodged after the vessel arrives (status: at port)');
    if (one('SELECT id FROM lc_boe WHERE shipment_id = ?', s.id)) throw new AppError('Bill of entry already lodged for this shipment');
    const hs = must(one('SELECT * FROM lc_hs_codes WHERE id = ?', d.hs_code_id ?? lc.hs_code_id), 'HS code');
    const customsFx = numIn(d.customs_fx, 'Customs exchange rate', { min: 80, max: 200 });
    // CFR value + 1% notional insurance when the invoice is CFR/FOB (customs adds insurance to reach CIF).
    const cif = numIn(d.cif_usd ?? (lc.incoterm === 'CIF' ? s.invoice_usd : s.invoice_usd * 1.01), 'CIF value (USD)', { gt: 0 });
    const duty = computeDuty(cif * customsFx, hs);
    const row = { shipment_id: s.id, boe_no: str(d.boe_no, 'B/E number'), date: isoDate(d.date ?? today(), 'B/E date'), hs_code: hs.hs_code, customs_fx: customsFx, cif_usd: r2(cif),
      assessable_value: duty.av, rates: JSON.stringify({ cd_pct: hs.cd_pct, rd_pct: hs.rd_pct, sd_pct: hs.sd_pct, vat_pct: hs.vat_pct, at_pct: hs.at_pct, ait_pct: hs.ait_pct }), cd: duty.cd, rd: duty.rd, sd: duty.sd, vat: duty.vat, at_tax: duty.at, ait: duty.ait, total: duty.total, created_by: user.username, created_at: nowIso() };
    const bid = insert('lc_boe', row);
    postJournal({
      date: row.date, ref_type: 'LC-BOE', ref_no: `${s.no}/${row.boe_no}`, user: user.username, narration: `Duties on B/E ${row.boe_no} (${hs.hs_code}) for ${s.no}`,
      lines: [
        { account: '1340', debit: duty.cost, memo: 'CD + RD + SD (landed cost)' },
        { account: '1400', debit: duty.creditable, memo: 'Import VAT + AT (input credit)' },
        { account: '1410', debit: duty.ait, memo: 'AIT at import stage' },
        { account: '1120', credit: duty.total, memo: 'Customs (A-challan)' },
      ],
    });
    audit(user.username, 'lc_boe', bid, 'created', undefined, row);
    return { ...row, lines: duty.lines };
  });
}

export function addCharge(id: number, d: Row, user: CUser) {
  return tx(() => {
    const s = shipRow(id);
    if (s.status === 'ordered') throw new AppError('Port/C&F charges arise after shipment');
    const row = { shipment_id: s.id, date: isoDate(d.date ?? today(), 'Date'), type: oneOf(d.type, 'Charge type', CHARGE_TYPES), payee: str(d.payee, 'Payee'), ref: str(d.ref, 'Bill ref', false),
      amount: numIn(d.amount, 'Amount', { gt: 0 }), created_by: user.username, created_at: nowIso() };
    const cid = insert('lc_charges', row);
    // After receipt the GIT has been cleared to inventory, so a late bill goes straight to inventory.
    postJournal({ date: row.date, ref_type: 'LC-CHG', ref_no: String(cid), user: user.username, narration: `${row.type} — ${row.payee} for ${s.no}`,
      lines: [{ account: s.status === 'received' ? '1300' : '1340', debit: row.amount }, { account: '1120', credit: row.amount }] });
    if (s.status === 'received') {
      const sheet = landedCost(s.id);
      update('lc_shipments', s.id, { landed_total: sheet.total, landed_per_mt: sheet.per_mt });
    }
    audit(user.username, 'lc_charges', cid, 'created', undefined, row);
    return row;
  });
}

/* ───────────────────────────── Module ───────────────────────────── */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lc_banks (id INTEGER PRIMARY KEY, name TEXT UNIQUE, branch TEXT, swift TEXT, limit_bdt REAL DEFAULT 0, upas_rate_pct REAL DEFAULT 6.5, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS lc_hs_codes (id INTEGER PRIMARY KEY, hs_code TEXT UNIQUE, description TEXT, cd_pct REAL DEFAULT 0, rd_pct REAL DEFAULT 0, sd_pct REAL DEFAULT 0,
  vat_pct REAL DEFAULT 15, at_pct REAL DEFAULT 0, ait_pct REAL DEFAULT 0, updated_by TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS lc_pis (id INTEGER PRIMARY KEY, no TEXT, pi_ref TEXT, date TEXT, vendor_id INTEGER, item TEXT, scrap_grade_id INTEGER, hs_code_id INTEGER,
  qty_mt REAL, rate_usd REAL, incoterm TEXT, tolerance_pct REAL, port TEXT, shipment_by TEXT, irc_no TEXT, irc_valid_until TEXT, status TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS lc_lcs (id INTEGER PRIMARY KEY, no TEXT, lc_no TEXT, pi_id INTEGER, bank_id INTEGER, lc_type TEXT, tenor_days INTEGER DEFAULT 0, amount_usd REAL, fx_rate REAL,
  margin_pct REAL, margin_bdt REAL, commission_pct REAL, commission_bdt REAL, bank_charges REAL DEFAULT 0, insurance_cover_no TEXT, insurance_premium REAL DEFAULT 0,
  opened_on TEXT, expiry_date TEXT, last_shipment_date TEXT, status TEXT, created_by TEXT, created_at TEXT, approved_by TEXT, closed_on TEXT);
CREATE TABLE IF NOT EXISTS lc_amendments (id INTEGER PRIMARY KEY, lc_id INTEGER, seq INTEGER, date TEXT, field TEXT, old_value TEXT, new_value TEXT, reason TEXT, charges REAL DEFAULT 0, created_by TEXT);
CREATE TABLE IF NOT EXISTS lc_shipments (id INTEGER PRIMARY KEY, no TEXT, lc_id INTEGER, status TEXT, planned_mt REAL, bl_no TEXT, bl_date TEXT, vessel TEXT, mode TEXT, containers INTEGER,
  port TEXT, eta TEXT, ata TEXT, bl_weight_mt REAL, invoice_usd REAL, docs TEXT, accepted_on TEXT, accept_fx REAL, margin_applied REAL DEFAULT 0, liability_usd REAL DEFAULT 0,
  maturity_date TEXT, settled_on TEXT, settle_fx REAL, interest_bdt REAL, exch_diff_bdt REAL, received_on TEXT, received_weight_mt REAL, landed_total REAL, landed_per_mt REAL,
  claim_bdt REAL DEFAULT 0, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS lc_boe (id INTEGER PRIMARY KEY, shipment_id INTEGER UNIQUE, boe_no TEXT, date TEXT, hs_code TEXT, customs_fx REAL, cif_usd REAL, assessable_value REAL, rates TEXT,
  cd REAL, rd REAL, sd REAL, vat REAL, at_tax REAL, ait REAL, total REAL, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS lc_charges (id INTEGER PRIMARY KEY, shipment_id INTEGER, date TEXT, type TEXT, payee TEXT, ref TEXT, amount REAL, created_by TEXT, created_at TEXT);
`;

export default {
  id: 'lc',
  title: 'Commercial / LC & Import',
  order: 60,
  roles: COMMERCIAL_ROLE,
  access: { commercial: 'w', accounts: 'r', procurement: 'r' },
  approvers: { lc_opening: ['admin', 'md'] },
  schema: SCHEMA,
  init() {
    defineRegister({
      key: 'lc_bills', title: 'Import bills — LC maturity', module: 'lc',
      description: 'Accepted deferred / UPAS / usance bills. Created by document acceptance in the LC workbench; settled from there.',
      statuses: ['accepted', 'settled'], transitions: { accepted: [] }, dueField: 'maturity_date', order: 'maturity_date',
      fields: [
        { k: 'bill_ref', label: 'Bill', readonly: true }, { k: 'lc_no', label: 'LC no', readonly: true }, { k: 'bank', label: 'Bank', readonly: true },
        { k: 'lc_type', label: 'Type', readonly: true }, { k: 'maturity_date', label: 'Maturity', type: 'date', readonly: true },
        { k: 'amount_usd', label: 'USD', type: 'number', readonly: true }, { k: 'amount_bdt', label: 'BDT (booked)', type: 'money', readonly: true },
        { k: 'shipment_id', label: 'Shipment id', type: 'number', readonly: true, list: false },
      ],
      hooks: { beforeSave: () => { throw new AppError('Import bills are created by accepting documents in the LC workbench (Commercial → LC & Import)'); } },
    });
    approvalEffects.lc_opening = (a, ok, user) => openLC(a.ref_id, ok, user);
  },
  routes(api) {
    const R = allow('lc', 'r'), W = allow('lc', 'w');
    api.get('/lc/summary', R, (_req, res) => {
      const t = today(), in30 = addDays(t, 30);
      const banks = bankUtilisation();
      const maturing = one(`SELECT COUNT(*) n, COALESCE(SUM(liability_usd * accept_fx),0) v FROM lc_shipments WHERE accepted_on IS NOT NULL AND settled_on IS NULL AND maturity_date <= ?`, in30)!;
      const pipe = all("SELECT status, COUNT(*) n, COALESCE(SUM(COALESCE(bl_weight_mt, planned_mt)),0) mt FROM lc_shipments WHERE status != 'cancelled' GROUP BY status");
      const landed = one(`SELECT SUM(landed_total - COALESCE(claim_bdt,0)) v, SUM(received_weight_mt) mt FROM lc_shipments WHERE status = 'received' AND received_on >= ?`, addDays(t, -120))!;
      const demurrage = one("SELECT COALESCE(SUM(amount),0) a FROM lc_charges WHERE type IN ('Demurrage','Detention') AND date >= ?", addDays(t, -90))!.a;
      res.json({
        open_lcs: one("SELECT COUNT(*) n, COALESCE(SUM(amount_usd),0) usd FROM lc_lcs WHERE status = 'opened'")!,
        pending_approval: one("SELECT COUNT(*) n FROM lc_lcs WHERE status = 'pending_approval'")!.n,
        maturing_30: maturing, pipeline: pipe, landed_per_mt: landed.mt ? r2(landed.v / landed.mt) : null, demurrage_90: demurrage,
        limit: r2(banks.reduce((a, b) => a + b.limit_bdt, 0)), utilised: r2(banks.reduce((a, b) => a + b.utilised_bdt, 0)),
      });
    });
    api.get('/lc/meta', R, (_req, res) => res.json({
      banks: all('SELECT * FROM lc_banks WHERE active = 1 ORDER BY name'), hs: all('SELECT * FROM lc_hs_codes ORDER BY hs_code'), lc_types: LC_TYPES,
      charge_types: CHARGE_TYPES, docs: REQUIRED_DOCS, allowance_pct: setting('lc_shortage_allowance_pct', 0.5),
      open_pis: all("SELECT p.*, v.name vendor FROM lc_pis p JOIN vendors v ON v.id = p.vendor_id WHERE p.status = 'open' ORDER BY p.id DESC"),
    }));
    api.get('/lc/banks', R, (_req, res) => res.json(bankUtilisation()));
    api.post('/lc/banks', W, (req, res) => {
      const d = req.body ?? {};
      const row = { name: str(d.name, 'Bank name'), branch: str(d.branch, 'Branch', false), swift: str(d.swift, 'SWIFT', false), limit_bdt: numIn(d.limit_bdt, 'LC limit', { min: 0 }), upas_rate_pct: numIn(d.upas_rate_pct ?? 6.5, 'UPAS rate', { min: 0, max: 20 }) };
      const existing = d.id ? must(one('SELECT * FROM lc_banks WHERE id = ?', d.id), 'Bank') : null;
      if (existing) { update('lc_banks', existing.id, row); audit(who(req).username, 'lc_banks', existing.id, 'updated', existing, row); }
      else audit(who(req).username, 'lc_banks', insert('lc_banks', row), 'created', undefined, row);
      res.json(bankUtilisation());
    });
    api.get('/lc/hs', R, (_req, res) => res.json(all('SELECT * FROM lc_hs_codes ORDER BY hs_code')));
    api.post('/lc/hs', W, (req, res) => {
      const d = req.body ?? {};
      const row: Row = { hs_code: str(d.hs_code, 'HS code'), description: str(d.description, 'Description') };
      for (const k of ['cd_pct', 'rd_pct', 'sd_pct', 'vat_pct', 'at_pct', 'ait_pct']) row[k] = numIn(d[k] ?? 0, k.replace('_pct', '').toUpperCase() + ' %', { min: 0, max: 500 });
      Object.assign(row, { updated_by: who(req).username, updated_at: nowIso() });
      const existing = d.id ? must(one('SELECT * FROM lc_hs_codes WHERE id = ?', d.id), 'HS code') : null;
      if (existing) { update('lc_hs_codes', existing.id, row); audit(who(req).username, 'lc_hs_codes', existing.id, 'updated', existing, row); }
      else audit(who(req).username, 'lc_hs_codes', insert('lc_hs_codes', row), 'created', undefined, row);
      res.json(all('SELECT * FROM lc_hs_codes ORDER BY hs_code'));
    });
    api.get('/lc/pis', R, (_req, res) => res.json(all(`SELECT p.*, v.name vendor, h.hs_code, ROUND(p.qty_mt * p.rate_usd, 2) value_usd FROM lc_pis p JOIN vendors v ON v.id = p.vendor_id
      LEFT JOIN lc_hs_codes h ON h.id = p.hs_code_id ORDER BY p.id DESC`)));
    api.post('/lc/pis', W, (req, res) => res.json(createPI(req.body ?? {}, who(req))));
    api.get('/lc/lcs', R, (_req, res) => res.json(all(`SELECT l.*, b.name bank, p.item, p.qty_mt, p.rate_usd, p.no pi_no, v.name vendor,
      (SELECT COALESCE(SUM(invoice_usd),0) FROM lc_shipments s WHERE s.lc_id = l.id AND s.status != 'ordered') shipped_usd,
      (SELECT COALESCE(SUM(bl_weight_mt),0) FROM lc_shipments s WHERE s.lc_id = l.id) shipped_mt,
      (SELECT COUNT(*) FROM lc_shipments s WHERE s.lc_id = l.id) shipments,
      (SELECT MIN(maturity_date) FROM lc_shipments s WHERE s.lc_id = l.id AND s.settled_on IS NULL AND s.maturity_date IS NOT NULL) next_maturity
      FROM lc_lcs l JOIN lc_banks b ON b.id = l.bank_id JOIN lc_pis p ON p.id = l.pi_id JOIN vendors v ON v.id = p.vendor_id ORDER BY l.id DESC`)));
    api.get('/lc/lcs/:id', R, (req, res) => {
      const lc = lcRow(pid(req));
      res.json({ ...lc, amendments: all('SELECT * FROM lc_amendments WHERE lc_id = ? ORDER BY seq', lc.id), shipments: all('SELECT * FROM lc_shipments WHERE lc_id = ? ORDER BY id', lc.id),
        approval: one("SELECT * FROM approvals WHERE type = 'lc_opening' AND ref_id = ? ORDER BY id DESC", lc.id),
        journals: all("SELECT * FROM gl_journals WHERE (ref_type = 'LC-OPEN' AND ref_no = ?) OR (ref_type = 'LC-AMD' AND ref_no LIKE ?) ORDER BY id", lc.no, lc.no + '-A%') });
    });
    api.post('/lc/lcs', W, (req, res) => res.json(requestLC(req.body ?? {}, who(req))));
    api.post('/lc/lcs/:id/amend', W, (req, res) => res.json(amendLC(pid(req), req.body ?? {}, who(req))));
    api.post('/lc/lcs/:id/close', W, (req, res) => {
      const lc = lcRow(pid(req));
      if (lc.status !== 'opened') throw new AppError('Only an open LC can be closed');
      const open = one("SELECT COUNT(*) n FROM lc_shipments WHERE lc_id = ? AND (status != 'received' OR settled_on IS NULL) AND status != 'cancelled'", lc.id)!.n;
      if (open) throw new AppError(`${open} shipment(s) are not yet received and paid`);
      update('lc_lcs', lc.id, { status: 'closed', closed_on: today() });
      audit(who(req).username, 'lc_lcs', lc.id, 'closed');
      res.json(lcRow(lc.id));
    });
    api.post('/lc/lcs/:id/shipments', W, (req, res) => res.json(createShipment(pid(req), req.body ?? {}, who(req))));
    api.get('/lc/pipeline', R, (_req, res) => res.json(all(`SELECT s.*, l.lc_no, l.no lc_ref, l.lc_type, b.name bank, p.item, v.name vendor,
      (SELECT boe_no FROM lc_boe e WHERE e.shipment_id = s.id) boe_no FROM lc_shipments s JOIN lc_lcs l ON l.id = s.lc_id JOIN lc_banks b ON b.id = l.bank_id
      JOIN lc_pis p ON p.id = l.pi_id JOIN vendors v ON v.id = p.vendor_id WHERE s.status != 'cancelled' AND (s.status != 'received' OR s.received_on >= ?) ORDER BY COALESCE(s.eta, s.created_at)`, addDays(today(), -45))));
    api.get('/lc/shipments/:id', R, (req, res) => {
      const s = shipRow(pid(req));
      const boe = one('SELECT * FROM lc_boe WHERE shipment_id = ?', s.id);
      res.json({ ...s, docs: json(s.docs), boe: boe ? { ...boe, lines: computeDuty(boe.assessable_value, json(boe.rates, null) ?? rateOf(boe.hs_code)).lines } : null,
        charges: all('SELECT * FROM lc_charges WHERE shipment_id = ? ORDER BY date, id', s.id), sheet: landedCost(s.id) });
    });
    api.post('/lc/shipments/:id/advance', W, (req, res) => res.json(advanceShipment(pid(req), String(req.body?.to), req.body ?? {}, who(req))));
    api.post('/lc/shipments/:id/accept', W, (req, res) => res.json(acceptDocs(pid(req), req.body ?? {}, who(req))));
    api.post('/lc/shipments/:id/settle', W, (req, res) => res.json(settleBill(pid(req), req.body ?? {}, who(req))));
    api.post('/lc/shipments/:id/boe', W, (req, res) => res.json(lodgeBoE(pid(req), req.body ?? {}, who(req))));
    api.post('/lc/shipments/:id/charges', W, (req, res) => res.json(addCharge(pid(req), req.body ?? {}, who(req))));
    api.post('/lc/duty-preview', R, (req, res) => {
      const hs = must(one('SELECT * FROM lc_hs_codes WHERE id = ?', req.body?.hs_code_id), 'HS code');
      res.json(computeDuty(numIn(req.body?.cif_usd, 'CIF USD', { gt: 0 }) * numIn(req.body?.customs_fx, 'Customs rate', { gt: 0 }), hs));
    });
    api.get('/lc/landed', R, (_req, res) => res.json(all("SELECT id FROM lc_shipments WHERE status IN ('at_port','received') ORDER BY id DESC LIMIT 60").map((s) => {
      const sh = landedCost(s.id);
      return { id: s.id, no: sh.shipment.no, status: sh.shipment.status, lc_no: sh.lc.lc_no, vendor: sh.lc.vendor, item: sh.lc.item, bl_mt: sh.shipment.bl_weight_mt, received_mt: sh.shipment.received_weight_mt,
        total: sh.total, per_mt: sh.per_mt, shortage_pct: sh.shortage?.shortage_pct ?? null, claim: sh.claim, demurrage: sh.memo.demurrage };
    })));
    api.get('/lc/maturities', R, (req, res) => {
      const days = Number(req.query.days) || 120;
      res.json(all(`SELECT s.id, s.no, s.maturity_date, s.liability_usd, s.accept_fx, ROUND(s.liability_usd * s.accept_fx, 2) booked_bdt, s.accepted_on, l.lc_no, l.lc_type, b.name bank, b.upas_rate_pct, v.name vendor
        FROM lc_shipments s JOIN lc_lcs l ON l.id = s.lc_id JOIN lc_banks b ON b.id = l.bank_id JOIN lc_pis p ON p.id = l.pi_id JOIN vendors v ON v.id = p.vendor_id
        WHERE s.accepted_on IS NOT NULL AND s.settled_on IS NULL AND s.maturity_date <= ? ORDER BY s.maturity_date`, addDays(today(), days)));
    });
  },
  dashboard() {
    const alerts: { level: string; text: string; link: string }[] = [];
    const t = today();
    const m7 = one('SELECT COUNT(*) n, COALESCE(SUM(liability_usd * accept_fx),0) v FROM lc_shipments WHERE accepted_on IS NOT NULL AND settled_on IS NULL AND maturity_date <= ?', addDays(t, 7))!;
    const m30 = one('SELECT COUNT(*) n, COALESCE(SUM(liability_usd * accept_fx),0) v FROM lc_shipments WHERE accepted_on IS NOT NULL AND settled_on IS NULL AND maturity_date <= ?', addDays(t, 30))!;
    const cr = (v: number) => `৳${(v / 1e7).toFixed(2)} Cr`;
    if (m7.n) alerts.push({ level: 'danger', text: `${m7.n} import bill(s) maturing within 7 days — ${cr(m7.v)} to fund`, link: '/lc' });
    else if (m30.n) alerts.push({ level: 'warning', text: `${m30.n} import bill(s) maturing within 30 days — ${cr(m30.v)}`, link: '/lc' });
    const port = one("SELECT COUNT(*) n FROM lc_shipments WHERE status = 'at_port' AND ata <= ?", addDays(t, -7))!.n;
    if (port) alerts.push({ level: 'warning', text: `${port} import shipment(s) at port for over 7 days — demurrage risk`, link: '/lc' });
    for (const b of bankUtilisation()) if (b.utilisation_pct >= 90) alerts.push({ level: 'warning', text: `${b.name} LC limit ${b.utilisation_pct}% utilised`, link: '/lc' });
    const exp = one(`SELECT COUNT(*) n FROM lc_lcs l WHERE status = 'opened' AND expiry_date <= ? AND amount_usd > (SELECT COALESCE(SUM(invoice_usd),0) FROM lc_shipments s WHERE s.lc_id = l.id AND s.status != 'ordered') + 1`, addDays(t, 15))!.n;
    if (exp) alerts.push({ level: 'info', text: `${exp} LC(s) expire within 15 days with undrawn balance`, link: '/lc' });
    return { alerts };
  },
  seed() {
    addDemoUser('lcofficer', 'Commercial / LC Officer', 'commercial');
    const u = { username: 'lcofficer', role: 'commercial' }, md = { username: 'md', role: 'md' };
    const banks: [string, string, number, number][] = [
      ['Islami Bank Bangladesh PLC', 'Agrabad Corporate Br., Chattogram', 6_000_000_000, 7.0], ['Dutch-Bangla Bank PLC', 'Agrabad Br., Chattogram', 3_000_000_000, 6.8],
      ['BRAC Bank PLC', 'Corporate Br., Gulshan', 1_750_000_000, 6.5], ['Eastern Bank PLC', 'Jubilee Road Br., Chattogram', 2_000_000_000, 6.9],
    ];
    for (const [name, branch, limit_bdt, upas] of banks) insert('lc_banks', { name, branch, limit_bdt, upas_rate_pct: upas, swift: name.slice(0, 4).toUpperCase() + 'BDDH' });
    // Indicative rates only — verify against the current Customs Tariff / Finance Act and SROs before go-live.
    const hs: [string, string, number, number, number, number, number, number][] = [
      ['7204.49.00', 'Ferrous waste & scrap (HMS, shredded)', 5, 0, 0, 15, 3, 5], ['7204.41.00', 'Turnings, shavings, trimmings', 5, 0, 0, 15, 3, 5],
      ['7203.10.00', 'DRI / sponge iron', 5, 0, 0, 15, 3, 5], ['7202.30.00', 'Ferro-silico-manganese', 5, 3, 0, 15, 5, 5],
      ['8545.11.00', 'Graphite electrodes (UHP)', 10, 3, 0, 15, 5, 5], ['6902.10.00', 'Refractory bricks', 10, 3, 0, 15, 5, 5],
    ];
    for (const [hs_code, description, cd_pct, rd_pct, sd_pct, vat_pct, at_pct, ait_pct] of hs) insert('lc_hs_codes', { hs_code, description, cd_pct, rd_pct, sd_pct, vat_pct, at_pct, ait_pct, updated_by: 'admin', updated_at: nowIso() });
    const bank = (n: string) => one('SELECT id FROM lc_banks WHERE name LIKE ?', n + '%')!.id;
    const hsId = (c: string) => one('SELECT id FROM lc_hs_codes WHERE hs_code = ?', c)!.id;
    const grade = (c: string) => one('SELECT id FROM scrap_grades WHERE code = ?', c)?.id ?? null;
    const v1 = one("SELECT id FROM vendors WHERE code = 'V-001'")!.id, v2 = one("SELECT id FROM vendors WHERE code = 'V-002'")!.id;
    const D = (n: number) => new Date(Date.now() + n * 86400_000);
    const day = (n: number) => addDays(today(), n);
    const at = (n: number, fn: () => void) => { setClock(D(n)); try { fn(); } finally { setClock(null); } };
    const irc = { irc_no: 'IRC-260451-CTG', irc_valid_until: day(200) };
    type Plan = { ago: number; vendor: number; item: string; grade: string | null; hs: string; qty: number; rate: number; bank: string; type: typeof LC_TYPES[number]; tenor: number; fx: number;
      ships: { mt: number; stage: 'ordered' | 'on_water' | 'at_port' | 'received'; accept?: boolean; settle?: boolean; boe?: boolean; recv?: number; demurrage?: number }[]; pending?: boolean };
    const plans: Plan[] = [
      { ago: 150, vendor: v1, item: 'HMS 1&2 (80:20) — bulk', grade: 'HMS8020', hs: '7204.49.00', qty: 25000, rate: 362, bank: 'Islami', type: 'upas', tenor: 120, fx: 121.5,
        ships: [{ mt: 12500, stage: 'received', accept: true, boe: true, recv: 12410 }, { mt: 12450, stage: 'received', accept: true, boe: true, recv: 12105, demurrage: 1_850_000 }] },
      { ago: 120, vendor: v2, item: 'Shredded scrap (PNS 211) — containers', grade: 'SHRED', hs: '7204.49.00', qty: 6000, rate: 395, bank: 'Dutch', type: 'deferred', tenor: 60, fx: 122.0,
        ships: [{ mt: 3020, stage: 'received', accept: true, boe: true, recv: 3004 }, { mt: 2960, stage: 'received', accept: true, boe: true, recv: 2948 }] },
      { ago: 95, vendor: v1, item: 'HMS 1 — bulk', grade: 'HMS1', hs: '7204.49.00', qty: 30000, rate: 371, bank: 'Islami', type: 'upas', tenor: 120, fx: 122.2,
        ships: [{ mt: 15100, stage: 'received', accept: true, boe: true, recv: 14990 }, { mt: 14700, stage: 'at_port', accept: true, boe: true }] },
      { ago: 70, vendor: v2, item: 'HMS 1&2 (80:20) — containers', grade: 'HMS8020', hs: '7204.49.00', qty: 8000, rate: 366, bank: 'BRAC', type: 'usance', tenor: 90, fx: 122.4,
        ships: [{ mt: 4050, stage: 'received', accept: true, boe: true, recv: 4021 }, { mt: 3900, stage: 'on_water', accept: true }] },
      { ago: 40, vendor: v1, item: 'Shredded scrap — bulk', grade: 'SHRED', hs: '7204.49.00', qty: 20000, rate: 402, bank: 'Eastern', type: 'upas', tenor: 180, fx: 122.6,
        ships: [{ mt: 19850, stage: 'on_water' }] },
      { ago: 30, vendor: v2, item: 'Ferro-silico-manganese 65/16', grade: null, hs: '7202.30.00', qty: 600, rate: 1040, bank: 'Dutch', type: 'at_sight', tenor: 0, fx: 122.5,
        ships: [{ mt: 600, stage: 'at_port', accept: true, boe: true }] },
      { ago: 18, vendor: v1, item: 'HMS 1 — bulk', grade: 'HMS1', hs: '7204.49.00', qty: 28000, rate: 368, bank: 'BRAC', type: 'upas', tenor: 360, fx: 122.7, ships: [{ mt: 14000, stage: 'ordered' }] },
      { ago: 4, vendor: v2, item: 'UHP graphite electrodes 500 mm', grade: null, hs: '8545.11.00', qty: 180, rate: 4150, bank: 'Eastern', type: 'deferred', tenor: 90, fx: 122.8, ships: [], pending: true },
    ];
    let n = 0;
    for (const p of plans) {
      n++;
      let lcId = 0;
      at(-p.ago, () => {
        const pi = createPI({ pi_ref: `PI-${p.vendor === v1 ? 'PMT' : 'GSF'}-${2600 + n * 7}`, date: today(), vendor_id: p.vendor, item: p.item, scrap_grade_id: p.grade ? grade(p.grade) : null, hs_code_id: hsId(p.hs),
          qty_mt: p.qty, rate_usd: p.rate, incoterm: 'CFR', tolerance_pct: 10, port: 'Chattogram', shipment_by: addDays(today(), 75), ...irc }, u);
        const lc = requestLC({ pi_id: pi.id, bank_id: bank(p.bank), lc_type: p.type, tenor_days: p.tenor, fx_rate: p.fx, margin_pct: p.type === 'at_sight' ? 25 : 10, commission_pct: 0.4,
          bank_charges: 6500, insurance_cover_no: `MIC/${2600 + n}/CTG`, insurance_premium: Math.round(p.qty * p.rate * p.fx * 0.0012), expiry_date: addDays(today(), 100), last_shipment_date: addDays(today(), 80) }, u);
        lcId = lc.id;
        if (!p.pending) decideApproval(one("SELECT id FROM approvals WHERE type = 'lc_opening' AND ref_id = ?", lc.id)!.id, 'approved', 'Within bank limit; supplier performance satisfactory', md);
      });
      if (p.pending) continue;
      let k = 0;
      for (const s of p.ships) {
        k++;
        const t0 = -p.ago + 10 + k * 12; // booking day
        let sid = 0;
        at(t0, () => (sid = createShipment(lcId, { planned_mt: s.mt, mode: p.item.includes('container') ? 'Container' : 'Bulk', eta: addDays(today(), 28) }, u).id));
        if (s.stage === 'ordered') continue;
        const blDay = Math.min(t0 + 8, -1);
        at(blDay, () => advanceShipment(sid, 'on_water', { bl_no: `${p.vendor === v1 ? 'MSCU' : 'MAEU'}${7104400 + n * 37 + k}`, bl_date: today(), vessel: pick(n + k), eta: addDays(today(), p.item.includes('container') ? 24 : 32), bl_weight_mt: s.mt, invoice_usd: r2(s.mt * p.rate) }, u));
        const fxA = r2(p.fx + 0.3 + k * 0.1);
        if (s.accept) at(Math.min(blDay + 6, -1), () => acceptDocs(sid, { accept_fx: fxA, docs: Object.fromEntries(REQUIRED_DOCS.map((x) => [x, true])) }, u));
        if (s.stage === 'on_water') continue;
        const ata = Math.min(blDay + (p.item.includes('container') ? 24 : 30), -1);
        at(ata, () => advanceShipment(sid, 'at_port', { ata: today() }, u));
        if (s.boe) at(Math.min(ata + 2, -1), () => {
          lodgeBoE(sid, { boe_no: `C-${48000 + n * 100 + k}`, customs_fx: r2(fxA + 0.2) }, u);
          if (p.item.includes('bulk')) addCharge(sid, { type: 'Lighterage', payee: 'Karnaphuli Lighter Owners', amount: Math.round(s.mt * 340), ref: `LGT-${n}${k}` }, u);
          addCharge(sid, { type: 'Port charges', payee: 'Chittagong Port Authority', amount: Math.round(s.mt * 95), ref: `CPA-${n}${k}` }, u);
          addCharge(sid, { type: 'C&F agent bill', payee: 'Sea Link C&F Agency', amount: Math.round(s.mt * 120 + 25000), ref: `SL-${n}${k}` }, u);
        });
        if (s.stage === 'at_port') continue;
        at(Math.min(ata + 6, -1), () => {
          if (s.demurrage) addCharge(sid, { type: 'Demurrage', payee: 'Vessel owner (via agent)', amount: s.demurrage, ref: `DEM-${n}${k}` }, u);
          addCharge(sid, { type: 'Transport', payee: 'Meghna Transport', amount: Math.round(s.mt * 450), ref: `TR-${n}${k}` }, u);
          advanceShipment(sid, 'received', { received_weight_mt: s.recv ?? s.mt }, u);
        });
      }
    }
    // Settle the bills that have already matured; leave 2–3 maturing within 30 days.
    for (const s of all('SELECT s.id, s.maturity_date, l.fx_rate FROM lc_shipments s JOIN lc_lcs l ON l.id = s.lc_id WHERE s.accepted_on IS NOT NULL AND s.settled_on IS NULL AND s.maturity_date < ?', today()))
      at(daysBetween(today(), s.maturity_date), () => settleBill(s.id, { settle_fx: r2(s.fx_rate + 0.9) }, u));
    function pick(i: number) { return ['MV Banglar Joy', 'MV Ocean Pride', 'MV Pacific Grace', 'MV Star Aurora', 'MV Akij Globe', 'MV Golden Hawk', 'MV Seaboard Unity'][i % 7]; }
  },
} satisfies ModuleDef;

function rateOf(hsCode: string): DutyRates {
  return one('SELECT * FROM lc_hs_codes WHERE hs_code = ?', hsCode) as DutyRates ?? { cd_pct: 0, rd_pct: 0, sd_pct: 0, vat_pct: 0, at_pct: 0, ait_pct: 0 };
}
