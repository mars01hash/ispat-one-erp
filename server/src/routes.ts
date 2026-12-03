// REST API. Thin handlers: validation and rules live in services.ts.
import { Router, type Request } from 'express';
import { db, all, one, insert, update, audit, verifyAuditChain, today, nowIso, AppError, localDate, now } from './db.ts';
import { login, logout, authenticate, allow, can, ROLES, APPROVERS, type AuthedRequest, type Module } from './auth.ts';
import * as S from './services.ts';
import { MODULE_DEFS } from './modules.ts';
import { dueSoon } from './registers.ts';

export const api = Router();
const U = (req: Request) => (req as AuthedRequest).user;
const id = (req: Request, k = 'id') => Number(req.params[k]);
const r2 = (n: number) => Math.round((n ?? 0) * 100) / 100;

/* ───────── Public ───────── */

api.post('/auth/login', (req, res) => res.json(login(req.body.username, req.body.password)));
api.get('/public/demo-users', (_req, res) => res.json(all('SELECT username, name, role FROM users WHERE active = 1 ORDER BY id').map((u) => ({ ...u, roleLabel: ROLES[u.role]?.label }))));

/** Public QR verification: anyone can scan a bundle tag to check authenticity and see its MTC data. */
api.get('/public/verify/:code', (req, res) => {
  const b = one('SELECT * FROM bundles WHERE qr_token = ? OR bundle_no = ?', req.params.code, req.params.code);
  if (!b) return res.json({ authentic: false });
  update('bundles', b.id, { scans: (b.scans ?? 0) + 1 });
  const t = S.bundleTrace(b);
  const company = one("SELECT value FROM settings WHERE key = 'company_name'")?.value;
  res.json({
    authentic: true, company, scans: (b.scans ?? 0) + 1,
    bundle: { no: b.bundle_no, size_mm: b.size_mm, pcs: b.pcs, actual_kg: b.actual_kg, produced_at: b.produced_at, status: b.status },
    product: { name: t.product.name, grade: t.product.grade, brand: t.product.brand, length_m: t.product.length_m },
    heat: { no: t.heat.heat_no, date: t.heat.date, c: t.heat.chem_c, mn: t.heat.chem_mn, si: t.heat.chem_si, s: t.heat.chem_s, p: t.heat.chem_p, cu: t.heat.chem_cu, cev: t.heat.chem_cev },
    test: t.test && { ys: t.test.ys, uts: t.test.uts, ts_ys: t.test.ts_ys, elongation: t.test.elongation, agt: t.test.agt, bend: !!t.test.bend_ok, result: t.test.result, date: t.test.tested_at },
    standard: one('SELECT standard FROM steel_grades WHERE code = ?', t.product.grade)?.standard,
    recycled_pct: t.recycled_pct, co2_t_per_mt: t.co2_t_per_mt,
    sold_to: t.dispatch ? { district: t.dispatch.district, date: t.dispatch.date } : null,
  });
});

/* ───────── Everything below needs a session ───────── */
api.use(authenticate);

api.post('/auth/logout', (req, res) => {
  logout((req.headers.authorization ?? '').replace(/^Bearer /, ''));
  res.json({ ok: true });
});
api.get('/auth/me', (req, res) => res.json(U(req)));

api.get('/meta', (req, res) => {
  const u = U(req);
  const external = !!(u.customer_id || u.vendor_id) || ['dealer', 'vendor', 'driver', 'employee'].includes(u.role);
  res.json({
    scrap_grades: all('SELECT * FROM scrap_grades WHERE active = 1 ORDER BY id'),
    steel_grades: all('SELECT * FROM steel_grades ORDER BY id'),
    products: all('SELECT * FROM products WHERE active = 1 ORDER BY size_mm'),
    zones: all('SELECT * FROM zones ORDER BY id'),
    // Portal and self-service logins only ever see their own party, never the full customer/vendor lists.
    vendors: external ? all('SELECT id, code, name, type, origin, blacklisted FROM vendors WHERE id = ?', u.vendor_id ?? 0) : all('SELECT id, code, name, type, origin, blacklisted FROM vendors ORDER BY name'),
    customers: external ? all('SELECT id, code, name, type, zone, district, credit_limit, blocked FROM customers WHERE id = ?', u.customer_id ?? 0) : all('SELECT id, code, name, type, zone, district, credit_limit, blocked FROM customers WHERE active = 1 ORDER BY name'),
    vehicles: external ? [] : all('SELECT * FROM vehicles ORDER BY reg_no'),
    settings: Object.fromEntries(all('SELECT key, value FROM settings').map((s) => [s.key, s.value])),
    delay_codes: ['E', 'M', 'P', 'PW', 'RM', 'RC', 'SC', 'CB', 'BO', 'QC', 'PL', 'MN', 'UT'],
    today: today(),
  });
});

/* ───────── Masters (generic, whitelisted) ───────── */

const MASTERS: Record<string, { table: string; fields: string[]; order: string; write?: Module }> = {
  scrap_grades: { table: 'scrap_grades', fields: ['code', 'name', 'yield_factor', 'std_deduction_pct', 'rate_per_mt', 'active'], order: 'id' },
  steel_grades: { table: 'steel_grades', fields: ['code', 'standard', 'c_max', 'mn_max', 'si_max', 's_max', 'p_max', 'cu_max', 'cev_max', 'ys_min', 'ys_max', 'ts_ys_min', 'elong_min', 'agt_min'], order: 'id' },
  products: { table: 'products', fields: ['code', 'name', 'line', 'grade', 'size_mm', 'kg_per_m', 'length_m', 'pcs_per_bundle', 'brand', 'active'], order: 'size_mm' },
  vendors: { table: 'vendors', fields: ['code', 'name', 'type', 'origin', 'phone', 'tin', 'bin', 'address', 'rating', 'blacklisted'], order: 'name' },
  customers: { table: 'customers', fields: ['code', 'name', 'type', 'zone', 'district', 'phone', 'credit_limit', 'credit_days', 'security_deposit', 'bin', 'tin', 'sales_officer', 'active', 'blocked'], order: 'name' },
  vehicles: { table: 'vehicles', fields: ['reg_no', 'type', 'ownership', 'transporter', 'std_tare_kg', 'capacity_mt'], order: 'reg_no' },
  zones: { table: 'zones', fields: ['code', 'name', 'name_bn', 'freight_per_mt'], order: 'id' },
};

api.get('/masters/:entity', allow('masters'), (req, res) => {
  const m = MASTERS[req.params.entity as string];
  if (!m) throw new AppError('Unknown master', 404);
  res.json(all(`SELECT * FROM ${m.table} ORDER BY ${m.order}`));
});
api.post('/masters/:entity', allow('masters', 'w'), (req, res) => {
  const m = MASTERS[req.params.entity as string];
  if (!m) throw new AppError('Unknown master', 404);
  const data = Object.fromEntries(m.fields.filter((f) => req.body[f] !== undefined && req.body[f] !== '').map((f) => [f, req.body[f]]));
  if (!data[m.fields[0]]) throw new AppError(`${m.fields[0]} is required`);
  const nid = insert(m.table, data);
  audit(U(req).username, m.table, nid, 'created', undefined, data);
  res.json(one(`SELECT * FROM ${m.table} WHERE id = ?`, nid));
});
api.put('/masters/:entity/:id', allow('masters', 'w'), (req, res) => {
  const m = MASTERS[req.params.entity as string];
  if (!m) throw new AppError('Unknown master', 404);
  const before = one(`SELECT * FROM ${m.table} WHERE id = ?`, id(req));
  if (!before) throw new AppError('Not found', 404);
  const data = Object.fromEntries(m.fields.filter((f) => req.body[f] !== undefined).map((f) => [f, req.body[f] === '' ? null : req.body[f]]));
  update(m.table, id(req), data);
  const changedOld = Object.fromEntries(Object.keys(data).filter((k) => before[k] != data[k]).map((k) => [k, before[k]]));
  const changedNew = Object.fromEntries(Object.keys(changedOld).map((k) => [k, data[k]]));
  if (Object.keys(changedNew).length) audit(U(req).username, m.table, id(req), 'updated', changedOld, changedNew);
  res.json(one(`SELECT * FROM ${m.table} WHERE id = ?`, id(req)));
});

/* ───────── Gate & weighbridge ───────── */

const QUEUE_SQL = `SELECT g.*, v.name vendor_name, o.no do_no, c.name customer_name, d.id dispatch_id, d.status dispatch_status,
  (SELECT COUNT(*) FROM weighments w WHERE w.gate_entry_id = g.id AND w.status = 'pending_approval') pending_override
  FROM gate_entries g LEFT JOIN vendors v ON v.id = g.vendor_id LEFT JOIN delivery_orders o ON o.id = g.do_id
  LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN dispatches d ON d.gate_entry_id = g.id`;

const decorate = (g: any) => {
  const nw = S.nextWeighment(g);
  const ws = all('SELECT * FROM weighments WHERE gate_entry_id = ? ORDER BY id', g.id);
  const { sim_load_kg, sim_tare_kg, ...rest } = g;
  return { ...rest, next_weighment: nw, weighments: ws, tat_min: Math.round(((g.out_time ? new Date(g.out_time) : now()).getTime() - new Date(g.in_time).getTime()) / 60000) };
};

api.get('/gate/queue', allow('gate'), (_req, res) => res.json(all(`${QUEUE_SQL} WHERE g.status != 'out' ORDER BY g.in_time`).map(decorate)));
api.get('/gate/history', allow('gate'), (req, res) => {
  const d = (req.query.date as string) || today();
  res.json(all(`${QUEUE_SQL} WHERE date(g.in_time, '+6 hours') = ? ORDER BY g.in_time DESC`, d).map(decorate));
});
api.post('/gate/in', allow('gate', 'w'), (req, res) => res.json(S.gateIn({ ...req.body, purpose: 'scrap' }, U(req))));
api.post('/gate/:id/out', allow('gate', 'w'), (req, res) => res.json(S.gateOut(id(req), U(req))));

api.get('/weighbridge/queue', allow('weighbridge'), (_req, res) =>
  res.json(all(`${QUEUE_SQL} WHERE g.status != 'out' ORDER BY g.in_time`).map(decorate)));
api.get('/weighbridge/:id/live', allow('weighbridge'), (req, res) => {
  const { target, ...r } = S.liveReading(id(req));
  res.json(r);
});
api.post('/weighbridge/:id/capture', allow('weighbridge', 'w'), (req, res) => res.json(S.captureWeighment(id(req), req.body.bridge ?? 'WB-1', U(req))));
api.post('/weighbridge/:id/manual', allow('weighbridge', 'w'), (req, res) => res.json(S.manualWeighment(id(req), +req.body.weight_kg, req.body.reason, req.body.bridge ?? 'WB-1', U(req))));
api.get('/weighbridge/register', allow('weighbridge'), (req, res) => {
  const d = (req.query.date as string) || today();
  res.json(all(`SELECT w.*, g.no ge_no, g.vehicle_no, g.purpose FROM weighments w JOIN gate_entries g ON g.id = w.gate_entry_id WHERE date(w.ts, '+6 hours') = ? ORDER BY w.id DESC`, d));
});

/* ───────── Scrap yard ───────── */

api.get('/yard/pending', allow('yard'), (_req, res) =>
  res.json(all(`${QUEUE_SQL} WHERE g.purpose = 'scrap' AND g.status IN ('weighed_in','graded') ORDER BY g.in_time`).map(decorate)));
api.post('/yard/:id/grade', allow('yard', 'w'), (req, res) => res.json(S.gradeLoad(id(req), req.body, U(req))));
api.get('/yard/receipts', allow('yard'), (req, res) => {
  const from = (req.query.from as string) || localDate(new Date(now().getTime() - 30 * 86400_000));
  res.json(all(`SELECT r.*, v.name vendor_name, g.vehicle_no, g.no ge_no, g.supplier_weight_kg, po.no po_no,
      ROUND(100.0 * r.deduction_kg / NULLIF(r.net_kg,0), 2) deduction_pct
    FROM scrap_receipts r JOIN gate_entries g ON g.id = r.gate_entry_id LEFT JOIN vendors v ON v.id = r.vendor_id LEFT JOIN purchase_orders po ON po.id = r.po_id
    WHERE date(r.graded_at, '+6 hours') >= ? ORDER BY r.id DESC`, from));
});
api.get('/yard/receipts/:id', allow('yard'), (req, res) => {
  const r = one(`SELECT r.*, v.name vendor_name, v.code vendor_code, g.vehicle_no, g.driver, g.no ge_no, g.supplier_weight_kg, g.in_time, g.out_time, po.no po_no
    FROM scrap_receipts r JOIN gate_entries g ON g.id = r.gate_entry_id LEFT JOIN vendors v ON v.id = r.vendor_id LEFT JOIN purchase_orders po ON po.id = r.po_id WHERE r.id = ?`, id(req));
  if (!r) throw new AppError('Not found', 404);
  res.json({ ...r, lines: all('SELECT l.*, g.code, g.name FROM scrap_grading_lines l JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE receipt_id = ?', r.id), weighments: all('SELECT * FROM weighments WHERE gate_entry_id = ? ORDER BY id', r.gate_entry_id) });
});

/* ───────── Procurement ───────── */

api.get('/procurement/pos', allow('procurement'), (_req, res) =>
  res.json(all(`SELECT p.*, v.name vendor_name, (SELECT SUM(qty_mt) FROM po_lines WHERE po_id = p.id) qty_mt,
    (SELECT SUM(received_mt) FROM po_lines WHERE po_id = p.id) received_mt, (SELECT SUM(qty_mt*rate_per_mt) FROM po_lines WHERE po_id = p.id) value
    FROM purchase_orders p JOIN vendors v ON v.id = p.vendor_id ORDER BY p.id DESC`)));
api.get('/procurement/pos/open', allow('gate'), (_req, res) =>
  res.json(all(`SELECT p.id, p.no, p.vendor_id FROM purchase_orders p WHERE p.status = 'approved' ORDER BY p.id DESC`)));
api.get('/procurement/pos/:id', allow('procurement'), (req, res) => {
  const p = one('SELECT p.*, v.name vendor_name FROM purchase_orders p JOIN vendors v ON v.id = p.vendor_id WHERE p.id = ?', id(req));
  if (!p) throw new AppError('Not found', 404);
  res.json({ ...p, lines: all('SELECT l.*, g.code, g.name FROM po_lines l JOIN scrap_grades g ON g.id = l.scrap_grade_id WHERE po_id = ?', p.id) });
});
api.post('/procurement/pos', allow('procurement', 'w'), (req, res) => res.json(S.createPO(req.body, U(req))));

/* ───────── Inventory ───────── */

api.get('/inventory/summary', allow('inventory'), (_req, res) => {
  const bal = (kind: string) => all(`SELECT ref_key, location, SUM(qty_in_kg - qty_out_kg) kg,
      SUM(CASE WHEN qty_in_kg > 0 THEN qty_in_kg * rate_per_mt END) / NULLIF(SUM(CASE WHEN qty_in_kg > 0 THEN qty_in_kg END),0) rate
    FROM stock_ledger WHERE kind = ? GROUP BY ref_key HAVING ABS(kg) > 0.5 ORDER BY ref_key`, kind);
  const scrap = bal('scrap').map((r) => ({ ...r, name: one('SELECT name FROM scrap_grades WHERE code = ?', r.ref_key)?.name }));
  const fg = all(`SELECT size_mm, status, COUNT(*) bundles, SUM(actual_kg) kg FROM bundles WHERE status IN ('qc_hold','released','loading','blocked') GROUP BY size_mm, status ORDER BY size_mm`);
  const billets = bal('billet').map((r) => ({ ...r, ...one('SELECT grade, date, ccm_section FROM heats WHERE heat_no = ?', r.ref_key) }));
  res.json({ scrap, returns: bal('return'), billets, fg, fg_value: bal('fg') });
});
api.get('/inventory/ledger', allow('inventory'), (req, res) => {
  const kind = (req.query.kind as string) || null, ref = (req.query.ref as string) || null;
  res.json(all('SELECT * FROM stock_ledger WHERE (? IS NULL OR kind = ?) AND (? IS NULL OR ref_key = ?) ORDER BY id DESC LIMIT 500', kind, kind, ref, ref));
});
api.get('/inventory/bundles', allow('inventory'), (req, res) => {
  const st = (req.query.status as string) || null, size = req.query.size ? Number(req.query.size) : null, q = (req.query.q as string) || null;
  res.json(all(`SELECT b.*, h.heat_no, h.grade FROM bundles b JOIN heats h ON h.id = b.heat_id
    WHERE (? IS NULL OR b.status = ?) AND (? IS NULL OR b.size_mm = ?) AND (? IS NULL OR b.bundle_no LIKE '%' || ? || '%' OR h.heat_no LIKE '%' || ? || '%')
    ORDER BY b.produced_at LIMIT 500`, st, st, size, size, q, q, q));
});
api.get('/inventory/trace/:code', allow('inventory'), (req, res) => {
  const b = one('SELECT * FROM bundles WHERE bundle_no = ? OR qr_token = ?', req.params.code, req.params.code);
  if (!b) throw new AppError('Bundle not found', 404);
  const t = S.bundleTrace(b);
  const receipts = all(`SELECT DISTINCT r.no, r.graded_at, v.name vendor FROM heat_charges c JOIN scrap_grading_lines l ON l.scrap_grade_id = c.scrap_grade_id
    JOIN scrap_receipts r ON r.id = l.receipt_id JOIN vendors v ON v.id = r.vendor_id WHERE c.heat_id = ? AND r.status = 'posted' AND r.graded_at <= ? ORDER BY r.graded_at DESC LIMIT 5`, b.heat_id, t.heat.tap_time);
  res.json({ ...t, recent_receipts: receipts });
});

/* ───────── Melt shop ───────── */

api.get('/melt/heats', allow('melt'), (req, res) => {
  const from = (req.query.from as string) || localDate(new Date(now().getTime() - 14 * 86400_000));
  res.json(all(`SELECT h.*, (SELECT COALESCE(SUM(qty_in_kg - qty_out_kg),0) FROM stock_ledger s WHERE s.kind = 'billet' AND s.ref_key = h.heat_no) billet_stock_kg
    FROM heats h WHERE h.date >= ? ORDER BY h.id DESC`, from));
});
api.get('/melt/heats/:id', allow('melt'), (req, res) => {
  const h = one('SELECT * FROM heats WHERE id = ?', id(req));
  if (!h) throw new AppError('Not found', 404);
  res.json({ ...h, charges: all('SELECT c.*, g.code, g.name FROM heat_charges c JOIN scrap_grades g ON g.id = c.scrap_grade_id WHERE heat_id = ?', h.id), tests: all('SELECT * FROM qc_tests WHERE heat_id = ? ORDER BY id', h.id), spec: one('SELECT * FROM steel_grades WHERE code = ?', h.grade) });
});
api.post('/melt/heats', allow('melt', 'w'), (req, res) => res.json(S.createHeat(req.body, U(req))));
api.post('/melt/check-chemistry', allow('melt'), (req, res) => res.json(S.checkChemistry(req.body.grade, req.body)));
api.get('/melt/charge-stock', allow('melt'), (_req, res) =>
  res.json(all(`SELECT g.id, g.code, g.name, g.yield_factor, g.rate_per_mt, COALESCE((SELECT SUM(qty_in_kg - qty_out_kg) FROM stock_ledger s WHERE s.ref_key = g.code AND s.kind IN ('scrap','return')),0) stock_kg FROM scrap_grades g WHERE g.active = 1 ORDER BY g.id`)));
api.get('/melt/billets', allow('rolling'), (_req, res) =>
  res.json(all(`SELECT h.id heat_id, h.heat_no, h.grade, h.date, h.ccm_section, h.chem_ok, SUM(s.qty_in_kg - s.qty_out_kg) kg FROM stock_ledger s JOIN heats h ON h.heat_no = s.ref_key
    WHERE s.kind = 'billet' GROUP BY h.id HAVING kg > 1 ORDER BY h.id`)));

/* ───────── Rolling mill ───────── */

api.get('/rolling/shifts', allow('rolling'), (_req, res) =>
  res.json(all(`SELECT r.*, p.name product_name, (SELECT COUNT(*) FROM bundles b WHERE b.rolling_shift_id = r.id) bundles FROM rolling_shifts r JOIN products p ON p.id = r.product_id ORDER BY r.id DESC LIMIT 200`)));
api.get('/rolling/shifts/:id', allow('rolling'), (req, res) => {
  const r = one('SELECT r.*, p.name product_name, p.grade, p.brand FROM rolling_shifts r JOIN products p ON p.id = r.product_id WHERE r.id = ?', id(req));
  if (!r) throw new AppError('Not found', 404);
  res.json({ ...r, inputs: all('SELECT i.*, h.heat_no FROM rolling_inputs i JOIN heats h ON h.id = i.heat_id WHERE rolling_shift_id = ?', r.id), bundles: all('SELECT b.*, h.heat_no FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE rolling_shift_id = ? ORDER BY b.id', r.id) });
});
api.post('/rolling/shifts', allow('rolling', 'w'), (req, res) => res.json(S.createRollingShift(req.body, U(req))));

/* ───────── Quality ───────── */

api.get('/quality/pending', allow('quality'), (_req, res) =>
  res.json(all(`SELECT b.heat_id, h.heat_no, h.grade, h.chem_ok, b.size_mm, b.status, COUNT(*) bundles, SUM(b.actual_kg) kg, MIN(b.produced_at) since,
      AVG(b.actual_kg / (b.pcs * p.length_m)) avg_kg_per_m, p.kg_per_m std_kg_per_m
    FROM bundles b JOIN heats h ON h.id = b.heat_id JOIN products p ON p.id = b.product_id
    WHERE b.status IN ('qc_hold','blocked') GROUP BY b.heat_id, b.size_mm, b.status ORDER BY since`)));
api.get('/quality/tests', allow('quality'), (_req, res) =>
  res.json(all('SELECT t.*, h.heat_no, h.grade FROM qc_tests t JOIN heats h ON h.id = t.heat_id ORDER BY t.id DESC LIMIT 300')));
api.post('/quality/tests', allow('quality', 'w'), (req, res) => res.json(S.recordQcTest(req.body, U(req))));
api.get('/quality/spc', allow('quality'), (req, res) => {
  const size = Number(req.query.size ?? 12);
  res.json(all("SELECT t.tested_at, t.ys, t.uts, t.ts_ys, t.agt, h.heat_no FROM qc_tests t JOIN heats h ON h.id = t.heat_id WHERE t.size_mm = ? ORDER BY t.id DESC LIMIT 60", size).reverse());
});

/* ───────── Sales ───────── */

api.get('/sales/prices', allow('sales'), (_req, res) => {
  const products = all('SELECT * FROM products WHERE active = 1 ORDER BY size_mm');
  const zones = all('SELECT * FROM zones ORDER BY id');
  res.json({
    products, zones,
    matrix: products.map((p) => ({ product_id: p.id, size_mm: p.size_mm, name: p.name, prices: Object.fromEntries(zones.map((z) => [z.code, S.priceFor(p.id, z.code) ?? null])) })),
    history: all('SELECT l.*, p.name product_name FROM price_list l JOIN products p ON p.id = l.product_id ORDER BY l.id DESC LIMIT 60'),
  });
});
api.post('/sales/prices', allow('sales', 'w'), (req, res) => {
  const u = U(req);
  if (!['admin', 'sales_head', 'md'].includes(u.role)) throw new AppError('Only the Head of Sales or a Director can publish prices', 403);
  const items: { product_id: number; zone: string; price_per_mt: number }[] = req.body.items ?? [];
  if (!items.length) throw new AppError('No prices to publish');
  const eff = nowIso();
  for (const it of items) {
    if (!(+it.price_per_mt > 0)) throw new AppError('Prices must be positive');
    insert('price_list', { product_id: it.product_id, zone: it.zone, price_per_mt: +it.price_per_mt, effective_from: eff, created_by: u.username });
  }
  audit(u.username, 'price_list', null, 'published', undefined, items);
  const dealers = one("SELECT COUNT(*) n FROM customers WHERE type = 'Dealer' AND active = 1")!.n;
  res.json({ ok: true, notified: dealers, effective_from: eff });
});

const DO_SQL = `SELECT o.*, c.name customer_name, c.code customer_code, c.district,
  (SELECT SUM(lifted_mt) FROM do_lines WHERE do_id = o.id) lifted_mt FROM delivery_orders o JOIN customers c ON c.id = o.customer_id`;
api.get('/sales/dos', allow('sales'), (req, res) => {
  const st = (req.query.status as string) || null;
  res.json(all(`${DO_SQL} WHERE (? IS NULL OR o.status = ?) ORDER BY o.id DESC LIMIT 400`, st, st));
});
api.get('/sales/dos/:id', allow('sales'), (req, res) => {
  const o = one(`${DO_SQL} WHERE o.id = ?`, id(req));
  if (!o) throw new AppError('Not found', 404);
  res.json({ ...o, lines: all('SELECT l.*, p.name FROM do_lines l JOIN products p ON p.id = l.product_id WHERE do_id = ? ORDER BY size_mm', o.id), dispatches: all('SELECT * FROM dispatches WHERE do_id = ? ORDER BY id', o.id) });
});
api.post('/sales/dos', allow('sales', 'w'), (req, res) => res.json(S.createDO(req.body, U(req))));
api.post('/sales/dos/:id/cancel', allow('sales', 'w'), (req, res) => res.json(S.cancelDO(id(req), U(req)) ?? { ok: true }));
api.get('/sales/credit/:cid', allow('sales'), (req, res) => res.json(S.creditPosition(id(req, 'cid'))));
api.get('/sales/atp', allow('sales'), (_req, res) =>
  res.json(all(`SELECT p.size_mm, p.name, COALESCE(SUM(CASE WHEN b.status='released' THEN b.actual_kg END),0)/1000.0 released_mt,
      COALESCE(SUM(CASE WHEN b.status='qc_hold' THEN b.actual_kg END),0)/1000.0 qc_hold_mt,
      (SELECT COALESCE(SUM(l.qty_mt - l.lifted_mt),0) FROM do_lines l JOIN delivery_orders o ON o.id = l.do_id WHERE l.size_mm = p.size_mm AND o.status IN ('approved','partially_lifted')) open_do_mt
    FROM products p LEFT JOIN bundles b ON b.product_id = p.id WHERE p.active = 1 GROUP BY p.id ORDER BY p.size_mm`)));

api.get('/sales/customers', allow('sales'), (_req, res) =>
  res.json(all(`SELECT c.*, COALESCE((SELECT SUM(debit-credit) FROM ar_ledger a WHERE a.customer_id = c.id),0) balance,
      (SELECT MAX(d.date) FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE o.customer_id = c.id AND d.status='completed') last_lifting,
      (SELECT COALESCE(SUM(d.net_kg),0)/1000.0 FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE o.customer_id = c.id AND d.status='completed' AND d.date >= ?) mtd_mt
    FROM customers c ORDER BY c.name`, today().slice(0, 8) + '01')));
api.get('/sales/customers/:id', allow('sales'), (req, res) => {
  const c = one('SELECT * FROM customers WHERE id = ?', id(req));
  if (!c) throw new AppError('Not found', 404);
  let bal = 0;
  const ledger = all('SELECT * FROM ar_ledger WHERE customer_id = ? ORDER BY date, id', c.id).map((l) => ({ ...l, balance: r2((bal += l.debit - l.credit)) }));
  res.json({
    customer: c, credit: S.creditPosition(c.id), ledger: ledger.slice(-100).reverse(),
    dos: all(`${DO_SQL} WHERE o.customer_id = ? ORDER BY o.id DESC LIMIT 30`, c.id),
    receipts: all('SELECT * FROM receipts WHERE customer_id = ? ORDER BY id DESC LIMIT 30', c.id),
    monthly: all(`SELECT substr(d.date,1,7) month, ROUND(SUM(d.net_kg)/1000.0,2) mt, ROUND(SUM(d.amount),0) amount FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id
      WHERE o.customer_id = ? AND d.status = 'completed' GROUP BY month ORDER BY month`, c.id),
  });
});

/* ───────── Payments (dealer deposits → verification) ───────── */

api.get('/payments', allow('payments'), (req, res) => {
  const st = (req.query.status as string) || null;
  res.json(all('SELECT r.*, c.name customer_name, c.code customer_code FROM receipts r JOIN customers c ON c.id = r.customer_id WHERE (? IS NULL OR r.status = ?) ORDER BY r.id DESC LIMIT 300', st, st));
});
api.post('/payments', allow('payments', 'w'), (req, res) => res.json(S.createReceipt(req.body, U(req))));
api.post('/payments/:id/verify', allow('payments', 'w'), (req, res) => {
  if (!['accounts', 'admin'].includes(U(req).role)) throw new AppError('Only Accounts can verify payments', 403);
  res.json(S.verifyReceipt(id(req), !!req.body.ok, U(req)));
});

/* ───────── Dispatch ───────── */

api.get('/dispatch/board', allow('dispatch'), (_req, res) => {
  const open = all(`${DO_SQL} WHERE o.status IN ('approved','partially_lifted') ORDER BY o.date, o.id`).map((o) => ({
    ...o, lines: all('SELECT size_mm, qty_mt, lifted_mt FROM do_lines WHERE do_id = ? ORDER BY size_mm', o.id),
    active_dispatch: one("SELECT id, no, status, vehicle_no FROM dispatches WHERE do_id = ? AND status NOT IN ('completed','cancelled')", o.id),
  }));
  const active = all(`SELECT d.*, o.no do_no, c.name customer_name, g.status gate_status, (SELECT COUNT(*) FROM bundles b WHERE b.dispatch_id = d.id) bundles
    FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id JOIN gate_entries g ON g.id = d.gate_entry_id
    WHERE d.status != 'completed' OR g.status != 'out' ORDER BY d.id`);
  const done = all(`SELECT d.*, o.no do_no, c.name customer_name FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN customers c ON c.id = o.customer_id
    WHERE d.status = 'completed' AND d.date = ? ORDER BY d.id DESC`, today());
  res.json({ open, active, done });
});
api.post('/dispatch/allocate', allow('dispatch', 'w'), (req, res) => res.json(S.allocateTruck(req.body, U(req))));
api.get('/dispatch/:id', allow('dispatch'), (req, res) => {
  const d = one(`SELECT d.*, o.no do_no, o.customer_id, c.name customer_name, g.status gate_status, g.no ge_no FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id
    JOIN customers c ON c.id = o.customer_id JOIN gate_entries g ON g.id = d.gate_entry_id WHERE d.id = ?`, id(req));
  if (!d) throw new AppError('Not found', 404);
  const lines = S.dispatchRemaining(d.id);
  const suggestions = lines.map((l) => ({
    size_mm: l.size_mm,
    bundles: all("SELECT b.id, b.bundle_no, b.actual_kg, b.location, b.produced_at, h.heat_no FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE b.size_mm = ? AND b.status = 'released' ORDER BY b.produced_at, b.id LIMIT 8", l.size_mm),
  }));
  res.json({ ...d, lines, loaded: all('SELECT b.*, h.heat_no FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE b.dispatch_id = ? ORDER BY b.id', d.id), suggestions, approval: one("SELECT * FROM approvals WHERE ref_table = 'dispatches' AND ref_id = ? ORDER BY id DESC", d.id) });
});
api.post('/dispatch/:id/load', allow('dispatch', 'w'), (req, res) => res.json(S.loadBundle(id(req), String(req.body.code ?? ''), U(req))));
api.delete('/dispatch/:id/bundles/:bid', allow('dispatch', 'w'), (req, res) => res.json(S.unloadBundle(id(req), id(req, 'bid'), U(req)) ?? { ok: true }));
api.post('/dispatch/:id/finish-loading', allow('dispatch', 'w'), (req, res) => res.json(S.finishLoading(id(req), U(req)) ?? { ok: true }));

/** Documents printed after weigh-out: Mushak 6.3, delivery challan, gate pass and MTC. */
api.get('/dispatch/:id/documents', (req, res) => {
  const u = U(req);
  if (!can(u, 'dispatch', 'r') && !can(u, 'gate', 'r') && !can(u, 'sales', 'r')) throw new AppError('No access', 403);
  const d = one('SELECT * FROM dispatches WHERE id = ?', id(req));
  if (!d || d.status !== 'completed') throw new AppError('Documents are generated after weigh-out', 404);
  const o = one('SELECT * FROM delivery_orders WHERE id = ?', d.do_id)!;
  const c = one('SELECT * FROM customers WHERE id = ?', o.customer_id)!;
  const bundles = all('SELECT b.*, h.heat_no FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE dispatch_id = ? ORDER BY b.size_mm, b.id', d.id);
  const items = all(`SELECT b.size_mm, p.name, p.grade, COUNT(*) bundles, SUM(b.pcs) pcs, SUM(b.actual_kg) kg, l.rate_per_mt
    FROM bundles b JOIN products p ON p.id = b.product_id JOIN do_lines l ON l.do_id = ? AND l.size_mm = b.size_mm WHERE b.dispatch_id = ? GROUP BY b.size_mm ORDER BY b.size_mm`, d.do_id, d.id);
  const heats = all(`SELECT DISTINCT h.*, sg.standard FROM bundles b JOIN heats h ON h.id = b.heat_id JOIN steel_grades sg ON sg.code = h.grade WHERE b.dispatch_id = ?`, d.id).map((h) => ({
    ...h, tests: all("SELECT * FROM qc_tests WHERE heat_id = ? AND result = 'pass' AND size_mm IN (SELECT size_mm FROM bundles WHERE dispatch_id = ? AND heat_id = ?) ORDER BY id DESC", h.id, d.id, h.id),
  }));
  const settings = Object.fromEntries(all('SELECT key, value FROM settings').map((s) => [s.key, s.value]));
  res.json({ dispatch: d, do: o, customer: c, items, bundles, heats, settings, gate_entry: one('SELECT * FROM gate_entries WHERE id = ?', d.gate_entry_id) });
});

/* ───────── Finance ───────── */

api.get('/finance/ar', allow('finance'), (_req, res) =>
  res.json(all(`SELECT c.id, c.code, c.name, c.zone, c.credit_limit, c.credit_days,
      COALESCE(SUM(a.debit - a.credit),0) balance,
      COALESCE(SUM(CASE WHEN a.doc_type='Invoice' AND a.date >= date(?, '-30 days') THEN a.debit END),0) d0_30,
      COALESCE(SUM(CASE WHEN a.doc_type='Invoice' AND a.date < date(?, '-30 days') AND a.date >= date(?, '-60 days') THEN a.debit END),0) d31_60,
      COALESCE(SUM(CASE WHEN a.doc_type='Invoice' AND a.date < date(?, '-60 days') THEN a.debit END),0) d60p
    FROM customers c LEFT JOIN ar_ledger a ON a.customer_id = c.id GROUP BY c.id ORDER BY balance DESC`, today(), today(), today(), today())));
api.get('/finance/ap', allow('finance'), (_req, res) =>
  res.json(all(`SELECT v.id, v.code, v.name, v.type, COALESCE(SUM(a.credit - a.debit),0) payable, COUNT(a.id) bills, MAX(a.date) last_bill
    FROM vendors v LEFT JOIN ap_ledger a ON a.vendor_id = v.id GROUP BY v.id HAVING bills > 0 ORDER BY payable DESC`)));
api.get('/finance/costing', allow('finance'), (_req, res) => {
  const from = today().slice(0, 8) + '01';
  const fg = all(`SELECT p.size_mm, p.code, ROUND(SUM(s.qty_in_kg * s.rate_per_mt)/SUM(s.qty_in_kg),0) cost_per_mt, ROUND(SUM(s.qty_in_kg)/1000.0,1) produced_mt
    FROM stock_ledger s JOIN products p ON p.code = s.ref_key WHERE s.kind='fg' AND s.qty_in_kg > 0 AND s.date >= ? GROUP BY p.id ORDER BY p.size_mm`, from);
  const real = all(`SELECT l.size_mm, ROUND(SUM(b.actual_kg)/1000.0,1) mt, ROUND(SUM(b.actual_kg/1000.0 * l.rate_per_mt)/(SUM(b.actual_kg)/1000.0),0) realisation
    FROM dispatches d JOIN bundles b ON b.dispatch_id = d.id JOIN do_lines l ON l.do_id = d.do_id AND l.size_mm = b.size_mm
    WHERE d.status='completed' AND d.date >= ? GROUP BY l.size_mm`, from);
  const billet = one(`SELECT ROUND(SUM(qty_in_kg * rate_per_mt)/SUM(qty_in_kg),0) r FROM stock_ledger WHERE kind='billet' AND qty_in_kg > 0 AND date >= ?`, from)?.r;
  const scrap = one(`SELECT ROUND(SUM(qty_out_kg * rate_per_mt)/SUM(qty_out_kg),0) r FROM stock_ledger WHERE kind IN ('scrap','return') AND qty_out_kg > 0 AND doc_type='HEAT' AND date >= ?`, from)?.r;
  res.json({ fg, realisation: real, billet_cost_per_mt: billet, charge_cost_per_mt: scrap });
});

/* ───────── Approvals ───────── */

api.get('/approvals', allow('dashboard'), (req, res) => {
  const st = (req.query.status as string) || 'pending';
  const u = U(req);
  const rows = all('SELECT * FROM approvals WHERE (? = \'all\' OR status = ?) ORDER BY id DESC LIMIT 200', st, st);
  res.json(rows.map((a) => ({ ...a, can_decide: a.status === 'pending' && APPROVERS[a.type]?.includes(u.role) && a.requested_by !== u.username })));
});
api.post('/approvals/:id/decide', allow('approvals', 'w'), (req, res) => res.json(S.decideApproval(id(req), req.body.decision === 'approved' ? 'approved' : 'rejected', req.body.remarks ?? '', U(req))));

/* ───────── Audit & fraud controls ───────── */

api.get('/audit/log', allow('audit'), (req, res) => {
  const e = (req.query.entity as string) || null;
  res.json(all('SELECT * FROM audit_log WHERE (? IS NULL OR entity = ?) ORDER BY id DESC LIMIT 300', e, e));
});
api.get('/audit/verify', allow('audit'), (_req, res) => res.json({ ...verifyAuditChain(), entries: one('SELECT COUNT(*) n FROM audit_log')!.n }));
api.get('/audit/exceptions', allow('audit'), (_req, res) => {
  const overrides = all(`SELECT w.*, g.vehicle_no, g.no ge_no FROM weighments w JOIN gate_entries g ON g.id = w.gate_entry_id WHERE w.source = 'manual' ORDER BY w.id DESC LIMIT 50`);
  const dupTare = all(`SELECT g.vehicle_no, w.weight_kg, COUNT(*) times, GROUP_CONCAT(g.no, ', ') entries FROM weighments w JOIN gate_entries g ON g.id = w.gate_entry_id
    WHERE w.kind = 'tare' AND w.status = 'posted' GROUP BY g.vehicle_no, w.weight_kg HAVING times > 1 ORDER BY times DESC LIMIT 50`);
  const overall = one("SELECT 100.0 * SUM(deduction_kg) / SUM(net_kg) p FROM scrap_receipts WHERE status = 'posted'")?.p ?? 0;
  const graders = all(`SELECT graded_by, COUNT(*) loads, ROUND(100.0 * SUM(deduction_kg) / SUM(net_kg), 2) deduction_pct FROM scrap_receipts WHERE status = 'posted' GROUP BY graded_by`).map((g) => ({ ...g, overall: r2(overall), flag: Math.abs(g.deduction_pct - overall) > 1 }));
  const suppliers = all(`SELECT v.name vendor, COUNT(*) loads, ROUND(100.0 * SUM(r.deduction_kg) / SUM(r.net_kg), 2) deduction_pct,
      ROUND(100.0 * SUM(g.supplier_weight_kg - r.net_kg) / SUM(g.supplier_weight_kg), 2) weight_variance_pct
    FROM scrap_receipts r JOIN vendors v ON v.id = r.vendor_id JOIN gate_entries g ON g.id = r.gate_entry_id WHERE r.status = 'posted' AND g.supplier_weight_kg > 0 GROUP BY v.id ORDER BY weight_variance_pct DESC`);
  const credit = all(`SELECT o.no, o.date, c.name customer, o.total_amount, a.requested_by, a.decided_by, a.reason FROM delivery_orders o JOIN customers c ON c.id = o.customer_id
    JOIN approvals a ON a.ref_table = 'delivery_orders' AND a.ref_id = o.id WHERE o.credit_override = 1 ORDER BY o.id DESC LIMIT 50`);
  const variance = all(`SELECT d.no, d.date, d.vehicle_no, d.net_kg, d.bundle_kg, d.variance_pct FROM dispatches d WHERE ABS(d.variance_pct) > 0.5 ORDER BY d.id DESC LIMIT 50`);
  const offHours = all(`SELECT w.no, w.ts, w.weight_kg, g.vehicle_no FROM weighments w JOIN gate_entries g ON g.id = w.gate_entry_id WHERE CAST(strftime('%H', w.ts, '+6 hours') AS INT) NOT BETWEEN 6 AND 22 ORDER BY w.id DESC LIMIT 50`);
  res.json({ overrides, dupTare, graders, suppliers, credit, variance, offHours });
});

/* ───────── Executive dashboard ───────── */

api.get('/dashboard', allow('dashboard'), (_req, res) => {
  const t = today(), m = t.slice(0, 8) + '01';
  const ago = (n: number) => localDate(new Date(now().getTime() - n * 86400_000));
  const sumHeat = (from: string, to = t) => one('SELECT COUNT(*) heats, COALESCE(SUM(liquid_kg),0) liquid, COALESCE(SUM(billet_kg),0) billet, COALESCE(SUM(metallic_charge_kg),0) metallic, COALESCE(SUM(kwh + lrf_kwh),0) kwh, COALESCE(SUM(electrode_kg),0) electrode FROM heats WHERE date BETWEEN ? AND ?', from, to)!;
  const sumRoll = (from: string, to = t) => one('SELECT COALESCE(SUM(fg_kg),0) fg, COALESCE(SUM(billet_kg),0) billet, COALESCE(SUM(gas_nm3),0) gas, COALESCE(SUM(rolling_hours),0) hrs FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!;
  const sumSales = (from: string, to = t) => one("SELECT COALESCE(SUM(net_kg),0) kg, COALESCE(SUM(amount),0) amount, COUNT(*) trucks FROM dispatches WHERE status='completed' AND date BETWEEN ? AND ?", from, to)!;
  const sumColl = (from: string, to = t) => one("SELECT COALESCE(SUM(amount),0) a FROM receipts WHERE status='verified' AND date BETWEEN ? AND ?", from, to)!.a;
  const hT = sumHeat(t), hM = sumHeat(m), rT = sumRoll(t), rM = sumRoll(m), sT = sumSales(t), sM = sumSales(m);
  const y = ago(1), hY = sumHeat(y, y), rY = sumRoll(y, y), sY = sumSales(y, y);

  const scrapStock = one("SELECT COALESCE(SUM(qty_in_kg - qty_out_kg),0) k FROM stock_ledger WHERE kind IN ('scrap','return')")!.k;
  const consumption7 = one("SELECT COALESCE(SUM(qty_out_kg),0) k FROM stock_ledger WHERE kind IN ('scrap','return') AND doc_type = 'HEAT' AND date > ?", ago(7))!.k / 7;
  const billetStock = one("SELECT COALESCE(SUM(qty_in_kg - qty_out_kg),0) k FROM stock_ledger WHERE kind = 'billet'")!.k;
  const fgBySize = all(`SELECT size_mm, ROUND(SUM(CASE WHEN status='released' THEN actual_kg ELSE 0 END)/1000.0,1) released,
      ROUND(SUM(CASE WHEN status='qc_hold' THEN actual_kg ELSE 0 END)/1000.0,1) qc_hold, ROUND(SUM(CASE WHEN status='blocked' THEN actual_kg ELSE 0 END)/1000.0,1) blocked
    FROM bundles WHERE status IN ('released','qc_hold','blocked','loading') GROUP BY size_mm ORDER BY size_mm`);
  const scrapByGrade = all("SELECT ref_key code, ROUND(SUM(qty_in_kg - qty_out_kg)/1000.0,1) mt FROM stock_ledger WHERE kind IN ('scrap','return') GROUP BY ref_key HAVING mt > 0.05 ORDER BY mt DESC");

  const trend = [];
  for (let i = 13; i >= 0; i--) {
    const d = ago(i);
    trend.push({ date: d, rebar: r2(sumRoll(d, d).fg / 1000), sales: r2(sumSales(d, d).kg / 1000), liquid: r2(sumHeat(d, d).liquid / 1000) });
  }
  const zoneSales = all(`SELECT o.zone, z.name, ROUND(SUM(d.net_kg)/1000.0,1) mt, ROUND(SUM(d.amount),0) amount FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id JOIN zones z ON z.code = o.zone
    WHERE d.status='completed' AND d.date >= ? GROUP BY o.zone ORDER BY mt DESC`, m);
  const ar = one('SELECT COALESCE(SUM(debit - credit),0) b FROM ar_ledger')!.b;
  const arPositive = one('SELECT COALESCE(SUM(b),0) s, COUNT(*) n FROM (SELECT SUM(debit-credit) b FROM ar_ledger GROUP BY customer_id HAVING b > 0)')!;
  const ap = one('SELECT COALESCE(SUM(credit - debit),0) b FROM ap_ledger')!.b;
  const costMtd = one("SELECT SUM(qty_in_kg * rate_per_mt)/NULLIF(SUM(qty_in_kg),0) r FROM stock_ledger WHERE kind='fg' AND qty_in_kg > 0 AND date >= ?", m)!.r;

  const alerts: { level: string; text: string; link: string }[] = [];
  const pend = one("SELECT COUNT(*) n FROM approvals WHERE status='pending'")!.n;
  if (pend) alerts.push({ level: 'warning', text: `${pend} approval(s) waiting`, link: '/approvals' });
  const offSpec = all('SELECT heat_no FROM heats WHERE chem_ok = 0 AND date >= ?', ago(7));
  if (offSpec.length) alerts.push({ level: 'danger', text: `${offSpec.length} out-of-spec heat(s) this week: ${offSpec.map((h) => h.heat_no).join(', ')}`, link: '/melt' });
  const longStay = all("SELECT vehicle_no FROM gate_entries WHERE status != 'out' AND in_time < ?", new Date(now().getTime() - 3 * 3600_000).toISOString());
  if (longStay.length) alerts.push({ level: 'warning', text: `${longStay.length} vehicle(s) inside for more than 3 hours`, link: '/gate' });
  const days = consumption7 ? scrapStock / consumption7 : 99;
  if (days < 5) alerts.push({ level: 'danger', text: `Scrap cover only ${r2(days)} days`, link: '/inventory' });
  const qcHold = one("SELECT COUNT(*) n FROM bundles WHERE status='qc_hold'")!.n;
  if (qcHold) alerts.push({ level: 'info', text: `${qcHold} bundles on QC hold`, link: '/quality' });
  const blocked = one("SELECT COUNT(*) n FROM bundles WHERE status='blocked'")!.n;
  if (blocked) alerts.push({ level: 'danger', text: `${blocked} bundles blocked by QC`, link: '/quality' });
  const pendPay = one("SELECT COUNT(*) n, COALESCE(SUM(amount),0) a FROM receipts WHERE status='pending'")!;
  if (pendPay.n) alerts.push({ level: 'info', text: `${pendPay.n} dealer deposit(s) awaiting verification (৳${Math.round(pendPay.a).toLocaleString('en-IN')})`, link: '/payments' });

  for (const mod of MODULE_DEFS) {
    try { alerts.push(...(mod.dashboard?.().alerts ?? [])); } catch (e) { console.error(`dashboard(${mod.id})`, e); }
  }
  const due = dueSoon(15);
  const overdue = due.filter((x) => x.overdue).length;
  if (due.length) alerts.push({ level: overdue ? 'danger' : 'warning', text: `${due.length} licence/contract/document item(s) due within 15 days${overdue ? ` (${overdue} overdue)` : ''}`, link: '/compliance' });

  res.json({
    date: t,
    production: {
      today: { heats: hT.heats, liquid: r2(hT.liquid / 1000), billet: r2(hT.billet / 1000), rebar: r2(rT.fg / 1000) },
      yesterday: { heats: hY.heats, liquid: r2(hY.liquid / 1000), billet: r2(hY.billet / 1000), rebar: r2(rY.fg / 1000) },
      mtd: { heats: hM.heats, liquid: r2(hM.liquid / 1000), billet: r2(hM.billet / 1000), rebar: r2(rM.fg / 1000) },
    },
    sales: {
      today: { mt: r2(sT.kg / 1000), amount: r2(sT.amount), trucks: sT.trucks, collection: r2(sumColl(t)) },
      yesterday: { mt: r2(sY.kg / 1000), amount: r2(sY.amount), trucks: sY.trucks, collection: r2(sumColl(y, y)) },
      mtd: { mt: r2(sM.kg / 1000), amount: r2(sM.amount), trucks: sM.trucks, collection: r2(sumColl(m)) },
    },
    ratios: {
      melt_yield: hM.metallic ? r2((hM.liquid / hM.metallic) * 100) : null,
      casting_yield: hM.liquid ? r2((hM.billet / hM.liquid) * 100) : null,
      rolling_yield: rM.billet ? r2((rM.fg / rM.billet) * 100) : null,
      kwh_per_mt: hM.liquid ? r2(hM.kwh / (hM.liquid / 1000)) : null,
      electrode_kg_per_mt: hM.liquid ? r2(hM.electrode / (hM.liquid / 1000)) : null,
      gas_nm3_per_mt: rM.billet ? r2(rM.gas / (rM.billet / 1000)) : null,
      mill_rate: rM.hrs ? r2(rM.fg / 1000 / rM.hrs) : null,
      cost_per_mt: costMtd ? Math.round(costMtd) : null,
      realisation_per_mt: sM.kg ? Math.round(sM.amount / (sM.kg / 1000)) : null,
    },
    stock: { scrap_mt: r2(scrapStock / 1000), scrap_days: r2(days), billet_mt: r2(billetStock / 1000), fgBySize, scrapByGrade },
    finance: { ar: r2(ar), ar_receivable: r2(arPositive.s), debtors: arPositive.n, ap: r2(ap) },
    gate: { inside: one("SELECT COUNT(*) n FROM gate_entries WHERE status != 'out'")!.n, avg_tat_min: Math.round(one("SELECT AVG((julianday(out_time) - julianday(in_time)) * 1440) m FROM gate_entries WHERE status='out' AND date(in_time,'+6 hours') >= ?", ago(7))!.m ?? 0) },
    trend, zoneSales, alerts,
  });
});

/* ───────── Admin ───────── */

api.get('/admin/users', allow('admin'), (_req, res) => res.json(all('SELECT id, username, name, role, plant, zone, active FROM users ORDER BY id').map((u) => ({ ...u, roleLabel: ROLES[u.role]?.label }))));
api.get('/admin/roles', allow('admin'), (_req, res) => res.json({ roles: ROLES, approvers: APPROVERS }));
api.put('/admin/settings', allow('admin', 'w'), (req, res) => {
  for (const [k, v] of Object.entries(req.body ?? {})) {
    const before = one('SELECT value FROM settings WHERE key = ?', k)?.value;
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
    audit(U(req).username, 'settings', k, 'updated', before, v);
  }
  res.json({ ok: true });
});
