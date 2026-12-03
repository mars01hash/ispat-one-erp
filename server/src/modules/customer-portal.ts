// Module 26 — Portals & Apps: dealer portal, vendor portal, driver app and the staff desk that turns
// portal requests into real documents. Every portal endpoint is scoped server-side to the login's own
// party (users.customer_id / vendor_id / name for drivers); staff with the matching core access may preview
// a party read-only with ?customer_id= / ?vendor_id= / ?driver=.
import { randomInt } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import type { Request } from 'express';
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister, regCreate, regList, regStatus } from '../registers.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow, can, ROLES } from '../auth.ts';
import * as S from '../services.ts';
import { U, r2, num, str, isDate, checkImage, daysAgo } from './customer-lib.ts';

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS portal_order_requests (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, customer_id INTEGER NOT NULL REFERENCES customers(id), date TEXT, status TEXT NOT NULL DEFAULT 'pending',
  preferred_date TEXT, delivery_note TEXT, est_value REAL, do_id INTEGER, decided_by TEXT, decided_at TEXT, reject_reason TEXT,
  created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS portal_order_lines (
  id INTEGER PRIMARY KEY, request_id INTEGER REFERENCES portal_order_requests(id), product_id INTEGER, size_mm INTEGER, qty_mt REAL, rate_at_request REAL);
CREATE TABLE IF NOT EXISTS portal_deposit_slips (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, receipt_id INTEGER REFERENCES receipts(id), amount REAL, bank TEXT, reference TEXT,
  deposit_date TEXT, mime TEXT, bytes INTEGER, image TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS portal_otps (dispatch_id INTEGER PRIMARY KEY, otp TEXT NOT NULL, created_at TEXT);
CREATE TABLE IF NOT EXISTS portal_pods (
  id INTEGER PRIMARY KEY, dispatch_id INTEGER UNIQUE NOT NULL REFERENCES dispatches(id), method TEXT, receiver_name TEXT, otp_verified INTEGER DEFAULT 0,
  photo TEXT, photo_bytes INTEGER, lat REAL, lng REAL, remarks TEXT, captured_by TEXT, captured_at TEXT);
CREATE TABLE IF NOT EXISTS portal_redemptions (
  id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, points INTEGER, item TEXT, status TEXT DEFAULT 'pending',
  created_by TEXT, created_at TEXT, decided_by TEXT, decided_at TEXT);
`;

type User = { username: string; role: string; name?: string; customer_id?: number | null; vendor_id?: number | null };

/* ───────── Scoping ───────── */

/** The dealer a request may see. Dealers are pinned to their own account; staff with sales read access may preview. */
export function dealerScope(user: User, q: Row = {}) {
  if (user.customer_id) return Number(user.customer_id);
  if (user.role === 'dealer') throw new AppError('This login is not linked to a dealer account', 403);
  if (can(user, 'sales', 'r') && q.customer_id) {
    const c = one('SELECT id FROM customers WHERE id = ?', Number(q.customer_id));
    if (!c) throw new AppError('Customer not found', 404);
    return c.id as number;
  }
  throw new AppError('The dealer portal is for dealer logins (staff may preview with a customer)', 403);
}
/** Only the dealer themself may write through the portal. */
function dealerWriter(user: User) {
  if (user.role !== 'dealer' || !user.customer_id) throw new AppError('Only a dealer login can do this from the portal', 403);
  return Number(user.customer_id);
}
export function vendorScope(user: User, q: Row = {}) {
  if (user.vendor_id) return Number(user.vendor_id);
  if (user.role === 'vendor') throw new AppError('This login is not linked to a vendor', 403);
  if (can(user, 'procurement', 'r') && q.vendor_id) {
    const v = one('SELECT id FROM vendors WHERE id = ?', Number(q.vendor_id));
    if (!v) throw new AppError('Vendor not found', 404);
    return v.id as number;
  }
  throw new AppError('The vendor portal is for vendor logins (staff may preview with a vendor)', 403);
}
function driverScope(user: User, q: Row = {}) {
  if (user.role === 'driver') return user.name!;
  if (can(user, 'dispatch', 'r') && q.driver) return String(q.driver);
  throw new AppError('The driver app is for driver logins', 403);
}

/* ───────── Dealer services ───────── */

export function dealerPrices(cid: number) {
  const c = one('SELECT zone FROM customers WHERE id = ?', cid)!;
  return all('SELECT id, code, name, size_mm, kg_per_m, pcs_per_bundle, length_m FROM products WHERE active = 1 ORDER BY size_mm').map((p) => {
    const prev = one(`SELECT price_per_mt FROM price_list WHERE product_id = ? AND zone IN (?, 'ALL') AND effective_from <= ? ORDER BY (zone = ?) DESC, effective_from DESC, id DESC LIMIT 1 OFFSET 1`, p.id, c.zone, nowIso(), c.zone);
    const price = S.priceFor(p.id, c.zone) ?? null;
    const since = one(`SELECT MAX(effective_from) f FROM price_list WHERE product_id = ? AND zone IN (?, 'ALL') AND effective_from <= ?`, p.id, c.zone, nowIso())?.f;
    return { product_id: p.id, size_mm: p.size_mm, name: p.name, price, change: price != null && prev ? r2(price - prev.price_per_mt) : 0, since, bundle_mt: r2((p.pcs_per_bundle * p.kg_per_m * p.length_m) / 1000) };
  });
}

export function dealerStatement(cid: number, from?: string, to?: string) {
  const f = from && isDate(from) ? from : daysAgo(60), t = to && isDate(to) ? to : today();
  if (f > t) throw new AppError('From date is after the to date');
  const opening = one('SELECT COALESCE(SUM(debit - credit),0) b FROM ar_ledger WHERE customer_id = ? AND date < ?', cid, f)!.b;
  let bal = opening;
  const rows = all('SELECT date, doc_type, doc_no, narration, debit, credit FROM ar_ledger WHERE customer_id = ? AND date BETWEEN ? AND ? ORDER BY date, id', cid, f, t)
    .map((l) => ({ ...l, balance: r2((bal += l.debit - l.credit)) }));
  return { from: f, to: t, opening: r2(opening), closing: r2(bal), debit: r2(rows.reduce((s, r) => s + r.debit, 0)), credit: r2(rows.reduce((s, r) => s + r.credit, 0)), rows };
}

export function otpFor(dispatchId: number) {
  const o = one('SELECT otp FROM portal_otps WHERE dispatch_id = ?', dispatchId);
  if (o) return o.otp as string;
  const otp = String(randomInt(1000, 10000));
  insert('portal_otps', { dispatch_id: dispatchId, otp, created_at: nowIso() });
  return otp;
}

export function dealerDos(cid: number) {
  return all(`SELECT o.id, o.no, o.date, o.status, o.total_mt, o.total_amount, o.valid_until, (SELECT SUM(lifted_mt) FROM do_lines WHERE do_id = o.id) lifted_mt
    FROM delivery_orders o WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 60`, cid).map((o) => ({
    ...o,
    lines: all('SELECT l.size_mm, l.qty_mt, l.lifted_mt, l.rate_per_mt FROM do_lines l WHERE l.do_id = ? ORDER BY l.size_mm', o.id),
    dispatches: all(`SELECT d.id, d.no, d.date, d.status, d.vehicle_no, d.driver, d.net_kg, d.amount, d.vat_amount, d.mushak_no, d.challan_no, d.completed_at,
        p.method pod_method, p.receiver_name pod_receiver, p.captured_at pod_at
      FROM dispatches d LEFT JOIN portal_pods p ON p.dispatch_id = d.id WHERE d.do_id = ? AND d.status != 'cancelled' ORDER BY d.id`, o.id)
      .map((d) => ({ ...d, stage: d.pod_at ? 'delivered' : d.status === 'completed' ? 'in_transit' : 'at_plant', otp: d.status === 'completed' && !d.pod_at ? otpFor(d.id) : null })),
  }));
}

/** Data for the dealer's own copy of the dispatch documents (challan / Mushak 6.3 / MTC). */
export function dealerDocuments(cid: number, dispatchId: number) {
  const d = one('SELECT d.* FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE d.id = ? AND o.customer_id = ?', dispatchId, cid);
  if (!d) throw new AppError('Dispatch not found', 404);
  if (d.status !== 'completed') throw new AppError('Documents are issued after weigh-out', 404);
  const o = one('SELECT * FROM delivery_orders WHERE id = ?', d.do_id)!;
  const c = one('SELECT id, code, name, district, zone, bin, phone FROM customers WHERE id = ?', cid)!;
  const items = all(`SELECT b.size_mm, p.name, p.grade, COUNT(*) bundles, SUM(b.pcs) pcs, SUM(b.actual_kg) kg, l.rate_per_mt
    FROM bundles b JOIN products p ON p.id = b.product_id JOIN do_lines l ON l.do_id = ? AND l.size_mm = b.size_mm WHERE b.dispatch_id = ? GROUP BY b.size_mm ORDER BY b.size_mm`, d.do_id, d.id);
  const heats = all('SELECT DISTINCT h.id, h.heat_no, h.grade, h.chem_c, h.chem_mn, h.chem_si, h.chem_s, h.chem_p, h.chem_cu, h.chem_cev FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE b.dispatch_id = ?', d.id)
    .map((h) => ({ ...h, tests: all("SELECT size_mm, ys, uts, ts_ys, elongation, agt, bend_ok, tested_at FROM qc_tests WHERE heat_id = ? AND result = 'pass' ORDER BY id DESC LIMIT 3", h.id) }));
  const bundles = all('SELECT b.bundle_no, b.qr_token, b.size_mm, b.pcs, b.actual_kg, h.heat_no FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE b.dispatch_id = ? ORDER BY b.size_mm, b.id', d.id);
  const settings = Object.fromEntries(all("SELECT key, value FROM settings WHERE key IN ('company_name','company_address','company_bin','brand','vat_rate_pct')").map((s) => [s.key, s.value]));
  const pod = one('SELECT method, receiver_name, captured_at FROM portal_pods WHERE dispatch_id = ?', d.id);
  const { created_by, ...dispatch } = d;
  return { dispatch, do: { no: o.no, date: o.date }, customer: c, items, heats, bundles, settings, pod };
}

export function createOrderRequest(user: User, body: Row) {
  const cid = dealerWriter(user);
  const c = one('SELECT * FROM customers WHERE id = ?', cid)!;
  if (c.blocked) throw new AppError('Your account is on hold — please contact your sales officer', 403);
  const lines = (Array.isArray(body.lines) ? body.lines : []).filter((l: Row) => l && Number(l.qty_mt) > 0);
  if (!lines.length) throw new AppError('Enter the quantity for at least one size');
  if (lines.length > 12) throw new AppError('Too many lines');
  if (body.preferred_date && (!isDate(body.preferred_date) || body.preferred_date < today())) throw new AppError('Preferred lifting date must be today or later');
  const seen = new Set<number>();
  const priced = lines.map((l: Row) => {
    const p = one('SELECT * FROM products WHERE id = ? AND active = 1', Number(l.product_id));
    if (!p) throw new AppError('Unknown product');
    if (seen.has(p.id)) throw new AppError(`${p.name} is entered twice`);
    seen.add(p.id);
    const qty = num(l.qty_mt, `${p.size_mm} mm quantity`, { min: 0.1, max: 500 });
    const rate = S.priceFor(p.id, c.zone);
    if (!rate) throw new AppError(`No price published for ${p.name} in your zone`);
    return { p, qty, rate };
  });
  return tx(() => {
    const est = priced.reduce((s: number, l: any) => s + l.qty * l.rate, 0);
    const id = insert('portal_order_requests', { no: nextNo('POR'), customer_id: cid, date: today(), status: 'pending', preferred_date: body.preferred_date || null, delivery_note: body.delivery_note ? String(body.delivery_note).slice(0, 500) : null, est_value: r2(est), created_by: user.username, created_at: nowIso() });
    for (const l of priced) insert('portal_order_lines', { request_id: id, product_id: l.p.id, size_mm: l.p.size_mm, qty_mt: l.qty, rate_at_request: l.rate });
    audit(user.username, 'portal_order_requests', id, 'created', undefined, { customer_id: cid, lines: priced.map((l: any) => ({ size: l.p.size_mm, qty: l.qty })) });
    const pos = S.creditPosition(cid);
    const vat = S.setting('vat_rate_pct', 0) / 100;
    return { ...one('SELECT * FROM portal_order_requests WHERE id = ?', id)!, credit_warning: est * (1 + vat) > pos.available ? `Order value exceeds your available credit by ৳${Math.round(est * (1 + vat) - pos.available).toLocaleString('en-IN')} — deposit funds or the DO desk will need a credit approval.` : null };
  });
}

export function cancelOrderRequest(user: User, id: number) {
  const cid = dealerWriter(user);
  const r = one('SELECT * FROM portal_order_requests WHERE id = ? AND customer_id = ?', id, cid);
  if (!r) throw new AppError('Order request not found', 404);
  if (r.status !== 'pending') throw new AppError(`This request is already ${r.status}`);
  update('portal_order_requests', id, { status: 'cancelled', decided_by: user.username, decided_at: nowIso() });
  audit(user.username, 'portal_order_requests', id, 'cancelled', { status: 'pending' }, { status: 'cancelled' });
  return { ok: true };
}

/** DO desk converts a dealer's order request into a real DO through the core credit-checked createDO. */
export function convertOrderRequest(id: number, body: Row, user: User) {
  return tx(() => {
    const r = one('SELECT * FROM portal_order_requests WHERE id = ?', id);
    if (!r) throw new AppError('Order request not found', 404);
    if (r.status !== 'pending') throw new AppError(`This request is already ${r.status}`);
    let lines = all('SELECT product_id, qty_mt FROM portal_order_lines WHERE request_id = ?', id);
    if (Array.isArray(body.lines) && body.lines.length) {
      const allowed = new Set(lines.map((l) => l.product_id));
      lines = body.lines.map((l: Row) => {
        if (!allowed.has(Number(l.product_id))) throw new AppError('The DO can only contain sizes the dealer asked for');
        return { product_id: Number(l.product_id), qty_mt: num(l.qty_mt, 'Quantity', { min: 0 }) };
      });
    }
    const o = S.createDO({ customer_id: r.customer_id, lines, remarks: `From dealer portal ${r.no}${r.delivery_note ? ' · ' + r.delivery_note : ''}`, credit_reason: body.credit_reason || undefined }, user);
    update('portal_order_requests', id, { status: 'converted', do_id: o.id, decided_by: user.username, decided_at: nowIso() });
    audit(user.username, 'portal_order_requests', id, 'converted', { status: 'pending' }, { status: 'converted', do_no: o.no });
    return { request: one('SELECT * FROM portal_order_requests WHERE id = ?', id), do: o };
  });
}

export function rejectOrderRequest(id: number, reason: string, user: User) {
  const r = one('SELECT * FROM portal_order_requests WHERE id = ?', id);
  if (!r) throw new AppError('Order request not found', 404);
  if (r.status !== 'pending') throw new AppError(`This request is already ${r.status}`);
  const why = str(reason, 'Reason');
  update('portal_order_requests', id, { status: 'rejected', reject_reason: why, decided_by: user.username, decided_at: nowIso() });
  audit(user.username, 'portal_order_requests', id, 'rejected', { status: 'pending' }, { status: 'rejected', reason: why });
  return { ok: true };
}

/** Deposit slip upload → a pending core receipt entered by the dealer (Accounts verifies; SoD still applies). */
export function uploadDepositSlip(user: User, body: Row) {
  const cid = dealerWriter(user);
  const amount = num(body.amount, 'Amount', { min: 1, max: 100_000_000 });
  const bank = str(body.bank, 'Bank & branch');
  const reference = str(body.reference, 'Slip / transaction reference');
  const depositDate = body.deposit_date || today();
  if (!isDate(depositDate) || depositDate > today() || depositDate < daysAgo(30)) throw new AppError('Deposit date must be within the last 30 days');
  const img = checkImage(body.image, 'Deposit slip image');
  if (one('SELECT id FROM portal_deposit_slips WHERE customer_id = ? AND bank = ? AND reference = ?', cid, bank, reference))
    throw new AppError('A slip with this bank and reference has already been uploaded');
  return tx(() => {
    const rc = S.createReceipt({ customer_id: cid, amount, mode: 'Bank deposit', bank, reference: `${reference} (portal, deposited ${depositDate})` }, user)!;
    const id = insert('portal_deposit_slips', { customer_id: cid, receipt_id: rc.id, amount, bank, reference, deposit_date: depositDate, mime: img.mime, bytes: img.bytes, image: body.image, created_by: user.username, created_at: nowIso() });
    audit(user.username, 'portal_deposit_slips', id, 'uploaded', undefined, { receipt: rc.no, amount, bank, reference, bytes: img.bytes });
    return { id, receipt: rc };
  });
}

/** Scheme points earned from completed dispatches within each active scheme window. */
export function dealerPoints(cid: number) {
  const schemes = all("SELECT * FROM reg_portal_schemes WHERE status != 'draft' ORDER BY valid_from DESC");
  const rows = schemes.map((s) => {
    const sizes = String(s.sizes ?? '').split(/[ ,]+/).map(Number).filter(Boolean);
    const lifted = one(`SELECT COALESCE(SUM(b.actual_kg),0)/1000.0 mt FROM bundles b JOIN dispatches d ON d.id = b.dispatch_id JOIN delivery_orders o ON o.id = d.do_id
      WHERE o.customer_id = ? AND d.status = 'completed' AND d.date BETWEEN ? AND ? ${sizes.length ? `AND b.size_mm IN (${sizes.map(() => '?').join(',')})` : ''}`, cid, s.valid_from, s.valid_to, ...sizes)!.mt;
    const slabMet = s.min_mt ? lifted >= s.min_mt : false;
    const points = Math.floor(lifted * (s.points_per_mt ?? 0) + (slabMet ? s.bonus_points ?? 0 : 0));
    return { id: s.id, no: s.no, name: s.name, description: s.description, valid_from: s.valid_from, valid_to: s.valid_to, sizes: sizes.length ? sizes : 'all', points_per_mt: s.points_per_mt, min_mt: s.min_mt, bonus_points: s.bonus_points, status: s.status, lifted_mt: r2(lifted), slab_met: slabMet, to_slab_mt: s.min_mt && !slabMet ? r2(s.min_mt - lifted) : 0, points };
  });
  const earned = rows.reduce((s, r) => s + r.points, 0);
  const redeemed = one("SELECT COALESCE(SUM(points),0) p FROM portal_redemptions WHERE customer_id = ? AND status IN ('pending','approved')", cid)!.p;
  return { schemes: rows, earned, redeemed, available: earned - redeemed, redemptions: all('SELECT * FROM portal_redemptions WHERE customer_id = ? ORDER BY id DESC', cid) };
}

/* ───────── Vendor & driver ───────── */

export function vendorHome(vid: number) {
  const v = one('SELECT id, code, name, type, origin, phone, rating FROM vendors WHERE id = ?', vid)!;
  const pos = all(`SELECT p.id, p.no, p.date, p.type, p.status, p.remarks FROM purchase_orders p WHERE p.vendor_id = ? ORDER BY p.id DESC LIMIT 50`, vid).map((p) => ({
    ...p, lines: all('SELECT l.qty_mt, l.rate_per_mt, l.received_mt, g.code, g.name FROM po_lines l LEFT JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE l.po_id = ?', p.id),
  })).map((p) => ({ ...p, qty_mt: r2(p.lines.reduce((s: number, l: Row) => s + l.qty_mt, 0)), received_mt: r2(p.lines.reduce((s: number, l: Row) => s + (l.received_mt ?? 0), 0)), value: r2(p.lines.reduce((s: number, l: Row) => s + l.qty_mt * l.rate_per_mt, 0)) }));
  const mrrs = all(`SELECT r.id, r.no, r.graded_at, r.status, r.gross_kg, r.tare_kg, r.net_kg, r.deduction_kg, r.accepted_kg, r.amount, g.vehicle_no, g.supplier_weight_kg, po.no po_no,
      ROUND(100.0 * r.deduction_kg / NULLIF(r.net_kg,0), 2) deduction_pct
    FROM scrap_receipts r JOIN gate_entries g ON g.id = r.gate_entry_id LEFT JOIN purchase_orders po ON po.id = r.po_id WHERE r.vendor_id = ? ORDER BY r.id DESC LIMIT 100`, vid);
  let bal = 0;
  const ledger = all('SELECT date, doc_type, doc_no, narration, debit, credit FROM ap_ledger WHERE vendor_id = ? ORDER BY date, id', vid).map((l) => ({ ...l, balance: r2((bal += l.credit - l.debit)) }));
  const rates = all(`SELECT g.code, g.name, g.rate_per_mt, g.std_deduction_pct,
      (SELECT l.rate_per_mt FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE l.scrap_grade_id = g.id AND p.vendor_id = ? ORDER BY p.id DESC LIMIT 1) your_last_po_rate
    FROM scrap_grades g WHERE g.active = 1 AND g.code NOT IN ('RET') ORDER BY g.id`, vid);
  const month = today().slice(0, 8) + '01';
  const stats = one(`SELECT COUNT(*) loads, COALESCE(SUM(accepted_kg),0)/1000.0 mt, ROUND(100.0 * SUM(deduction_kg) / NULLIF(SUM(net_kg),0), 2) ded FROM scrap_receipts WHERE vendor_id = ? AND status = 'posted' AND date(graded_at, '+6 hours') >= ?`, vid, month)!;
  return { vendor: v, pos, mrrs, ledger: ledger.slice(-150).reverse(), payable: r2(bal), rates, mtd: { loads: stats.loads, mt: r2(stats.mt), deduction_pct: stats.ded } };
}

export function driverTrips(driver: string) {
  return all(`SELECT d.id, d.no, d.date, d.status, d.vehicle_no, d.net_kg, d.challan_no, d.mushak_no, d.completed_at, o.no do_no, c.name customer_name, c.district, c.phone customer_phone,
      p.method pod_method, p.receiver_name pod_receiver, p.captured_at pod_at, p.otp_verified
    FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id LEFT JOIN portal_pods p ON p.dispatch_id = d.id
    WHERE d.driver = ? AND d.status = 'completed' AND (d.date = ? OR (p.id IS NULL AND d.date >= ?)) ORDER BY d.completed_at DESC`, driver, today(), daysAgo(3));
}

export function capturePod(user: User, dispatchId: number, body: Row) {
  if (user.role !== 'driver') throw new AppError('Only the driver can capture proof of delivery', 403);
  return tx(() => {
    const d = one('SELECT * FROM dispatches WHERE id = ?', dispatchId);
    if (!d || d.driver !== user.name) throw new AppError('Trip not found', 404);
    if (d.status !== 'completed') throw new AppError('This truck has not left the plant yet');
    if (one('SELECT id FROM portal_pods WHERE dispatch_id = ?', d.id)) throw new AppError('Proof of delivery already captured');
    const method = String(body.method ?? '');
    if (!['otp', 'photo', 'name'].includes(method)) throw new AppError('Choose OTP, photo or name');
    const receiver = str(body.receiver_name, 'Receiver name');
    let otpOk = 0, photo: string | null = null, bytes: number | null = null;
    if (method === 'otp') {
      const given = String(body.otp ?? '').replace(/[০-৯]/g, (c) => String('০১২৩৪৫৬৭৮৯'.indexOf(c))).trim();
      if (!/^\d{4}$/.test(given)) throw new AppError('Enter the 4-digit OTP from the dealer');
      if (given !== otpFor(d.id)) throw new AppError('OTP does not match — ask the receiver to check the dealer portal', 422);
      otpOk = 1;
    }
    if (method === 'photo' || body.photo) {
      const img = checkImage(body.photo, 'POD photo');
      photo = body.photo;
      bytes = img.bytes;
    }
    const lat = body.lat != null && body.lat !== '' ? num(body.lat, 'Latitude', { min: -90, max: 90 }) : null;
    const lng = body.lng != null && body.lng !== '' ? num(body.lng, 'Longitude', { min: -180, max: 180 }) : null;
    const id = insert('portal_pods', { dispatch_id: d.id, method, receiver_name: receiver, otp_verified: otpOk, photo, photo_bytes: bytes, lat, lng, remarks: body.remarks || null, captured_by: user.username, captured_at: nowIso() });
    audit(user.username, 'portal_pods', id, 'captured', undefined, { dispatch: d.no, method, receiver, otp_verified: otpOk });
    return one('SELECT id, dispatch_id, method, receiver_name, otp_verified, captured_at FROM portal_pods WHERE id = ?', id);
  });
}

/* ───────── Demo PNG (deposit slip / POD placeholders) ───────── */

export function demoPng(w: number, h: number, seed = 1) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      const line = y % 14 === 0 && x > 12 && x < w - 12;
      const header = y < 22;
      const v = header ? [15, 42, 68] : line ? [180, 190, 205] : [250 - ((x * seed) % 7), 248, 240];
      raw[o] = v[0]; raw[o + 1] = v[1]; raw[o + 2] = v[2];
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

const PORTAL_ROLES = ['dealer', 'vendor', 'driver'];

export default [
  {
    id: 'portal',
    title: 'Portal desk (dealer requests, slips, POD)',
    roles: { dealer: 'Dealer (portal)', vendor: 'Vendor (portal)', driver: 'Driver (app)' },
    access: { sales_admin: 'w', sales_head: 'w', accounts: 'r', dispatch: 'r', crm: 'r' },
    schema: SCHEMA,
    order: 45,
    init() {
      // Portal logins see only their own portal — never the company-wide dashboard or approvals.
      for (const r of PORTAL_ROLES) delete ROLES[r].access.dashboard;
      defineRegister({
        key: 'portal_schemes', title: 'Dealer schemes', module: 'portal', numbering: 'SCH',
        description: 'Loyalty / sales schemes: points per MT lifted in the window, plus a bonus when the slab is reached.',
        statuses: ['draft', 'active', 'closed'],
        fields: [
          { k: 'name', label: 'Scheme', type: 'text', required: true },
          { k: 'valid_from', label: 'From', type: 'date', required: true },
          { k: 'valid_to', label: 'To', type: 'date', required: true },
          { k: 'sizes', label: 'Sizes (blank = all)', type: 'text', help: 'e.g. 20, 22, 25' },
          { k: 'points_per_mt', label: 'Points / MT', type: 'number', required: true },
          { k: 'min_mt', label: 'Slab (MT)', type: 'number' },
          { k: 'bonus_points', label: 'Slab bonus points', type: 'number' },
          { k: 'description', label: 'Description', type: 'textarea' },
        ],
        hooks: {
          beforeSave: (d, _u, ex) => {
            const f = d.valid_from ?? ex?.valid_from, t = d.valid_to ?? ex?.valid_to;
            if (f && t && f > t) throw new AppError('Scheme ends before it starts');
            if (d.points_per_mt != null && d.points_per_mt < 0) throw new AppError('Points cannot be negative');
            if (d.sizes && !/^[\d ,]*$/.test(d.sizes)) throw new AppError('Sizes must be numbers separated by commas');
          },
        },
      });
    },
    routes(api) {
      const P = (req: Request) => ({ ...req.query } as Row);
      /* Dealer */
      api.get('/portal/dealer/home', allow('portal_dealer'), (req, res) => {
        const cid = dealerScope(U(req), P(req));
        const c = one('SELECT id, code, name, type, zone, district, phone, credit_limit, credit_days, sales_officer, blocked FROM customers WHERE id = ?', cid)!;
        const zone = one('SELECT name, name_bn FROM zones WHERE code = ?', c.zone);
        const month = today().slice(0, 8) + '01';
        const lifted = one(`SELECT COALESCE(SUM(d.net_kg),0)/1000.0 mt FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE o.customer_id = ? AND d.status = 'completed' AND d.date >= ?`, cid, month)!.mt;
        const open = one(`SELECT COUNT(*) n, COALESCE(SUM(l.qty_mt - l.lifted_mt),0) mt FROM delivery_orders o JOIN do_lines l ON l.do_id = o.id WHERE o.customer_id = ? AND o.status IN ('approved','partially_lifted','pending_approval')`, cid)!;
        const pts = dealerPoints(cid);
        res.json({
          customer: { ...c, zone_name: zone?.name, zone_name_bn: zone?.name_bn }, credit: S.creditPosition(cid), prices: dealerPrices(cid),
          mtd_mt: r2(lifted), open_do: { n: open.n, mt: r2(open.mt) },
          pending_requests: one("SELECT COUNT(*) n FROM portal_order_requests WHERE customer_id = ? AND status = 'pending'", cid)!.n,
          pending_deposits: one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) a FROM receipts WHERE customer_id = ? AND status = 'pending'", cid),
          in_transit: dealerDos(cid).flatMap((o) => o.dispatches.filter((d: Row) => d.stage !== 'delivered' && d.date >= daysAgo(3)).map((d: Row) => ({ ...d, do_no: o.no }))),
          points: { earned: pts.earned, available: pts.available },
          open_complaints: one("SELECT COUNT(*) n FROM reg_crm_complaints WHERE customer_id = ? AND status NOT IN ('closed','cancelled')", cid)?.n ?? 0,
          can_write: U(req).role === 'dealer',
        });
      });
      api.get('/portal/dealer/statement', allow('portal_dealer'), (req, res) => res.json(dealerStatement(dealerScope(U(req), P(req)), req.query.from as string, req.query.to as string)));
      api.get('/portal/dealer/dos', allow('portal_dealer'), (req, res) => res.json(dealerDos(dealerScope(U(req), P(req)))));
      api.get('/portal/dealer/dispatch/:id/documents', allow('portal_dealer'), (req, res) => res.json(dealerDocuments(dealerScope(U(req), P(req)), Number(req.params.id))));
      api.get('/portal/dealer/orders', allow('portal_dealer'), (req, res) => {
        const cid = dealerScope(U(req), P(req));
        res.json(all(`SELECT r.*, o.no do_no, o.status do_status FROM portal_order_requests r LEFT JOIN delivery_orders o ON o.id = r.do_id WHERE r.customer_id = ? ORDER BY r.id DESC LIMIT 50`, cid)
          .map((r) => ({ ...r, lines: all('SELECT size_mm, qty_mt, rate_at_request FROM portal_order_lines WHERE request_id = ? ORDER BY size_mm', r.id) })));
      });
      api.post('/portal/dealer/orders', allow('portal_dealer', 'w'), (req, res) => res.json(createOrderRequest(U(req), req.body ?? {})));
      api.post('/portal/dealer/orders/:id/cancel', allow('portal_dealer', 'w'), (req, res) => res.json(cancelOrderRequest(U(req), Number(req.params.id))));
      api.get('/portal/dealer/deposits', allow('portal_dealer'), (req, res) => {
        const cid = dealerScope(U(req), P(req));
        res.json({
          slips: all(`SELECT s.id, s.amount, s.bank, s.reference, s.deposit_date, s.bytes, s.created_at, r.no receipt_no, r.status, r.verified_at FROM portal_deposit_slips s JOIN receipts r ON r.id = s.receipt_id WHERE s.customer_id = ? ORDER BY s.id DESC`, cid),
          receipts: all('SELECT no, date, amount, mode, bank, status, verified_at FROM receipts WHERE customer_id = ? ORDER BY id DESC LIMIT 30', cid),
        });
      });
      api.get('/portal/dealer/deposits/:id/image', allow('portal_dealer'), (req, res) => {
        const s = one('SELECT image FROM portal_deposit_slips WHERE id = ? AND customer_id = ?', Number(req.params.id), dealerScope(U(req), P(req)));
        if (!s) throw new AppError('Slip not found', 404);
        res.json({ image: s.image });
      });
      api.post('/portal/dealer/deposits', allow('portal_dealer', 'w'), (req, res) => res.json(uploadDepositSlip(U(req), req.body ?? {})));
      api.get('/portal/dealer/schemes', allow('portal_dealer'), (req, res) => res.json(dealerPoints(dealerScope(U(req), P(req)))));
      api.post('/portal/dealer/redeem', allow('portal_dealer', 'w'), (req, res) => {
        const cid = dealerWriter(U(req));
        const points = num(req.body?.points, 'Points', { min: 100, int: true });
        const item = str(req.body?.item, 'Gift / item');
        const p = dealerPoints(cid);
        if (points > p.available) throw new AppError(`Only ${p.available} points available`);
        const id = insert('portal_redemptions', { customer_id: cid, points, item, status: 'pending', created_by: U(req).username, created_at: nowIso() });
        audit(U(req).username, 'portal_redemptions', id, 'requested', undefined, { points, item });
        res.json({ id });
      });
      api.get('/portal/dealer/complaints', allow('portal_dealer'), (req, res) => {
        const cid = dealerScope(U(req), P(req));
        res.json(regList('crm_complaints', { where: { customer_id: cid }, limit: 100 }).map(({ investigation, assigned_to, created_by, ...r }) => r));
      });
      api.post('/portal/dealer/complaints', allow('portal_dealer', 'w'), (req, res) => {
        const cid = dealerWriter(U(req));
        const b = req.body ?? {};
        if (b.dispatch_id && !one('SELECT d.id FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE d.id = ? AND o.customer_id = ?', Number(b.dispatch_id), cid)) throw new AppError('Dispatch not found', 404);
        const row = regCreate('crm_complaints', { customer_id: cid, category: b.category, subject: b.subject, description: b.description, dispatch_id: b.dispatch_id || null, bundle_no: b.bundle_no || null, source: 'Dealer portal' }, U(req));
        res.json({ id: row.id, no: row.no, sla_due: row.sla_due });
      });

      /* Staff desk */
      api.get('/portal/desk/orders', allow('portal'), (req, res) => {
        const st = (req.query.status as string) || 'pending';
        res.json(all(`SELECT r.*, c.code customer_code, c.name customer_name, c.zone, o.no do_no, o.status do_status FROM portal_order_requests r JOIN customers c ON c.id = r.customer_id LEFT JOIN delivery_orders o ON o.id = r.do_id
          WHERE (? = 'all' OR r.status = ?) ORDER BY r.id DESC LIMIT 200`, st, st).map((r) => ({
          ...r,
          lines: all('SELECT l.product_id, l.size_mm, l.qty_mt, l.rate_at_request FROM portal_order_lines l WHERE l.request_id = ? ORDER BY l.size_mm', r.id).map((l) => ({ ...l, current_rate: S.priceFor(l.product_id, r.zone) ?? null, atp_mt: r2(S.atp(l.size_mm)) })),
          credit: r.status === 'pending' ? S.creditPosition(r.customer_id) : null,
        })));
      });
      api.post('/portal/desk/orders/:id/convert', allow('sales', 'w'), (req, res) => res.json(convertOrderRequest(Number(req.params.id), req.body ?? {}, U(req))));
      api.post('/portal/desk/orders/:id/reject', allow('sales', 'w'), (req, res) => res.json(rejectOrderRequest(Number(req.params.id), req.body?.reason, U(req))));
      api.get('/portal/desk/deposits', allow('portal'), (_req, res) =>
        res.json(all(`SELECT s.id, s.amount, s.bank, s.reference, s.deposit_date, s.bytes, s.created_by, s.created_at, r.id receipt_id, r.no receipt_no, r.status, r.verified_by, c.code customer_code, c.name customer_name
          FROM portal_deposit_slips s JOIN receipts r ON r.id = s.receipt_id JOIN customers c ON c.id = s.customer_id ORDER BY s.id DESC LIMIT 200`)));
      api.get('/portal/desk/deposits/:id/image', allow('portal'), (req, res) => {
        const s = one('SELECT image FROM portal_deposit_slips WHERE id = ?', Number(req.params.id));
        if (!s) throw new AppError('Slip not found', 404);
        res.json({ image: s.image });
      });
      api.get('/portal/desk/redemptions', allow('portal'), (_req, res) =>
        res.json(all('SELECT r.*, c.name customer_name, c.code customer_code FROM portal_redemptions r JOIN customers c ON c.id = r.customer_id ORDER BY r.id DESC LIMIT 100')));
      api.post('/portal/desk/redemptions/:id/decide', allow('sales', 'w'), (req, res) => {
        const r = one('SELECT * FROM portal_redemptions WHERE id = ?', Number(req.params.id));
        if (!r) throw new AppError('Not found', 404);
        if (r.status !== 'pending') throw new AppError('Already decided');
        const to = req.body?.approve ? 'approved' : 'rejected';
        update('portal_redemptions', r.id, { status: to, decided_by: U(req).username, decided_at: nowIso() });
        audit(U(req).username, 'portal_redemptions', r.id, to, { status: 'pending' }, { status: to });
        res.json({ ok: true });
      });
      api.get('/portal/desk/pods', allow('portal'), (_req, res) =>
        res.json(all(`SELECT p.id, p.dispatch_id, p.method, p.receiver_name, p.otp_verified, p.photo_bytes, p.lat, p.lng, p.captured_by, p.captured_at, d.no, d.vehicle_no, d.driver, c.name customer_name
          FROM portal_pods p JOIN dispatches d ON d.id = p.dispatch_id JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id ORDER BY p.id DESC LIMIT 100`)));
      api.get('/portal/desk/summary', allow('portal'), (_req, res) => res.json({
        pending_orders: one("SELECT COUNT(*) n FROM portal_order_requests WHERE status = 'pending'")!.n,
        pending_slips: one("SELECT COUNT(*) n FROM portal_deposit_slips s JOIN receipts r ON r.id = s.receipt_id WHERE r.status = 'pending'")!.n,
        pending_redemptions: one("SELECT COUNT(*) n FROM portal_redemptions WHERE status = 'pending'")!.n,
        pods_today: one('SELECT COUNT(*) n FROM portal_pods WHERE date(captured_at, \'+6 hours\') = ?', today())!.n,
        portal_users: all("SELECT u.username, u.name, u.role, c.name customer_name, v.name vendor_name FROM users u LEFT JOIN customers c ON c.id = u.customer_id LEFT JOIN vendors v ON v.id = u.vendor_id WHERE u.role IN ('dealer','vendor','driver') ORDER BY u.role, u.username"),
      }));

      /* Vendor */
      api.get('/portal/vendor/home', allow('portal_vendor'), (req, res) => res.json({ ...vendorHome(vendorScope(U(req), P(req))), can_write: U(req).role === 'vendor' }));
      api.get('/portal/vendor/mrr/:id', allow('portal_vendor'), (req, res) => {
        const vid = vendorScope(U(req), P(req));
        const r = one(`SELECT r.*, g.vehicle_no, g.no ge_no, g.supplier_weight_kg, g.in_time, g.out_time, po.no po_no FROM scrap_receipts r JOIN gate_entries g ON g.id = r.gate_entry_id LEFT JOIN purchase_orders po ON po.id = r.po_id WHERE r.id = ? AND r.vendor_id = ?`, Number(req.params.id), vid);
        if (!r) throw new AppError('MRR not found', 404);
        res.json({ ...r, lines: all('SELECT l.pct, l.moisture_pct, l.dust_pct, l.nonferrous_pct, l.other_pct, l.net_kg, l.deduction_kg, l.accepted_kg, l.rate_per_mt, l.amount, g.code, g.name FROM scrap_grading_lines l JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE receipt_id = ?', r.id) });
      });

      /* Driver */
      api.get('/portal/driver/trips', allow('portal_driver'), (req, res) => {
        const name = driverScope(U(req), P(req));
        res.json({ driver: name, date: today(), trips: driverTrips(name) });
      });
      api.post('/portal/driver/trips/:id/pod', allow('portal_driver', 'w'), (req, res) => res.json(capturePod(U(req), Number(req.params.id), req.body ?? {})));
    },
    dashboard() {
      const n = one("SELECT COUNT(*) n FROM portal_order_requests WHERE status = 'pending'")!.n;
      return { alerts: n ? [{ level: 'info', text: `${n} dealer order request(s) from the portal waiting for a DO`, link: '/portal/desk' }] : [] };
    },
    seed() {
      const dodesk = { username: 'dodesk', role: 'sales_admin' };
      const top = all(`SELECT c.id, c.name, c.zone, COUNT(d.id) n FROM customers c JOIN delivery_orders o ON o.customer_id = c.id JOIN dispatches d ON d.do_id = o.id AND d.status = 'completed'
        WHERE c.type = 'Dealer' AND c.blocked = 0 GROUP BY c.id ORDER BY n DESC, c.id LIMIT 10`);
      const d1 = top[0];
      const d2 = top.find((c) => c.zone !== d1?.zone) ?? top[1];
      if (d1) addDemoUser('dealer1', d1.name, 'dealer', { customer_id: d1.id });
      if (d2) addDemoUser('dealer2', d2.name, 'dealer', { customer_id: d2.id });
      const vend = one('SELECT v.id, v.name FROM vendors v JOIN scrap_receipts r ON r.vendor_id = v.id GROUP BY v.id ORDER BY COUNT(*) DESC LIMIT 1');
      if (vend) addDemoUser('vendor1', vend.name, 'vendor', { vendor_id: vend.id });
      const drv = one(`SELECT driver, COUNT(*) n FROM dispatches WHERE status = 'completed' AND driver IS NOT NULL GROUP BY driver ORDER BY SUM(date = '${today()}') DESC, n DESC LIMIT 1`);
      if (drv) addDemoUser('driver1', drv.driver, 'driver');

      const u1 = one("SELECT * FROM users WHERE username = 'dealer1'") as User | undefined;
      const u2 = one("SELECT * FROM users WHERE username = 'dealer2'") as User | undefined;
      const prod = (size: number) => one('SELECT id FROM products WHERE size_mm = ?', size)!.id;
      // Schemes
      const s1 = regCreate('portal_schemes', { name: 'Winter construction season 2026-27', valid_from: daysAgo(30), valid_to: daysAgo(-150), points_per_mt: 50, min_mt: 100, bonus_points: 2500, description: '50 points per MT lifted; 2,500 bonus points at 100 MT.' }, dodesk);
      regStatus('portal_schemes', s1.id, 'active', dodesk);
      const s2 = regCreate('portal_schemes', { name: 'Big-size push (20 mm and above)', valid_from: daysAgo(20), valid_to: daysAgo(-40), sizes: '20, 22, 25, 28, 32', points_per_mt: 30, min_mt: 25, bonus_points: 1000, description: 'Extra points on 20 mm+ for project dealers.' }, dodesk);
      regStatus('portal_schemes', s2.id, 'active', dodesk);
      if (u1) {
        setClock(new Date(Date.now() - 2 * 86400_000));
        const conv = createOrderRequest(u1, { lines: [{ product_id: prod(12), qty_mt: 6 }], delivery_note: 'Deliver to shop godown' });
        try { convertOrderRequest(conv.id, {}, dodesk); } catch { convertOrderRequest(conv.id, { credit_reason: 'Regular dealer; deposit promised this week' }, dodesk); }
        setClock(new Date(Date.now() - 1 * 86400_000));
        const rej = createOrderRequest(u1, { lines: [{ product_id: prod(40), qty_mt: 3 }] });
        rejectOrderRequest(rej.id, '40 mm not rolled this month — please choose 32 mm', dodesk);
        setClock(new Date(Date.now() - 3 * 3600_000));
        createOrderRequest(u1, { lines: [{ product_id: prod(10), qty_mt: 4 }, { product_id: prod(12), qty_mt: 8 }, { product_id: prod(16), qty_mt: 5 }], preferred_date: today(), delivery_note: 'Two trucks if possible' });
        setClock(new Date(Date.now() - 2 * 3600_000));
        uploadDepositSlip(u1, { amount: 1250000, bank: 'Islami Bank, Agrabad', reference: 'SLIP-884512', deposit_date: today(), image: demoPng(320, 180, 3) });
        insert('portal_redemptions', { customer_id: u1.customer_id, points: 500, item: 'Branded safety helmets (10)', status: 'pending', created_by: 'dealer1', created_at: nowIso() });
      }
      if (u2) {
        setClock(new Date(Date.now() - 1 * 3600_000));
        createOrderRequest(u2, { lines: [{ product_id: prod(20), qty_mt: 10 }, { product_id: prod(25), qty_mt: 6 }], preferred_date: daysAgo(-1) });
      }
      // POD on the driver's older trips, OTPs ready for open ones
      if (drv) {
        const trips = all("SELECT id, date FROM dispatches WHERE driver = ? AND status = 'completed' ORDER BY id", drv.driver);
        for (const t of trips.slice(0, Math.max(0, trips.length - 2))) {
          insert('portal_pods', { dispatch_id: t.id, method: 'otp', receiver_name: 'Shop manager', otp_verified: 1, captured_by: 'driver1', captured_at: `${t.date}T12:00:00.000Z` });
          otpFor(t.id);
        }
      }
      setClock(null);
    },
  },
  { id: 'portal_dealer', title: 'Dealer portal', access: { dealer: 'w', sales_admin: 'r', sales_head: 'r', crm: 'r' } },
  { id: 'portal_vendor', title: 'Vendor portal', access: { vendor: 'w', procurement: 'r' } },
  { id: 'portal_driver', title: 'Driver app', access: { driver: 'w', dispatch: 'r' } },
  { id: 'portal_mobile', title: 'Mobile management view', access: { sales_head: 'r' } },
] satisfies ModuleDef[];
