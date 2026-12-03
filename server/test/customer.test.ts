// Customer-group modules (CRM, portals, flat, ship-breaking, cut & bend, toll, intelligence) against a fresh
// in-memory database. Only the customer-* module files are loaded so this suite is independent of other modules.
process.env.ISPAT_DB = ':memory:';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import type { AddressInfo } from 'node:net';

const { migrate, one, all, db, verifyAuditChain } = await import('../src/db.ts');
const { seed } = await import('../src/seed.ts');
const M = await import('../src/modules.ts');
const { registerModuleAccess, APPROVERS } = await import('../src/auth.ts');
const S = await import('../src/services.ts');
migrate();
const dir = resolve(import.meta.dirname, '../src/modules');
for (const f of readdirSync(dir).filter((f) => f.startsWith('customer-')).sort()) {
  const m = (await import(pathToFileURL(resolve(dir, f)).href)).default;
  for (const d of Array.isArray(m) ? m : [m]) M.MODULE_DEFS.push(d);
}
M.MODULE_DEFS.sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
for (const m of M.MODULE_DEFS) { registerModuleAccess(m.id, m.access ?? {}, m.roles ?? {}); Object.assign(APPROVERS, m.approvers ?? {}); if (m.schema) db.exec(m.schema); m.init?.(); }
seed();
const t0 = Date.now();
for (const m of M.MODULE_DEFS) m.seed?.();
const seedMs = Date.now() - t0;

const { api } = await import('../src/routes.ts');
const { registerRoutes } = await import('../src/registers.ts');
registerRoutes(api);
M.mountModuleRoutes(api);
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use('/api', api);
app.use((err: any, _req: any, res: any, _next: any) => res.status(err.status ?? 500).json({ error: err.message }));
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
after(() => server.close());

const tokens: Record<string, string> = {};
async function call(user: string, method: string, url: string, body?: any) {
  if (!tokens[user]) {
    const r = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: 'demo123' }) });
    tokens[user] = (await r.json()).token;
  }
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[user]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const get = (u: string, url: string) => call(u, 'GET', url);
const post = (u: string, url: string, b: any = {}) => call(u, 'POST', url, b);

const Portal = await import('../src/modules/customer-portal.ts');
const CB = await import('../src/modules/customer-cutbend.ts');
const AI = await import('../src/modules/customer-ai.ts');
const Toll = await import('../src/modules/customer-toll.ts');
const SB = await import('../src/modules/customer-shipbreak.ts');
const Flat = await import('../src/modules/customer-flat.ts');
const CRM = await import('../src/modules/customer-crm.ts');

const d1 = one("SELECT * FROM users WHERE username = 'dealer1'")!;
const d2 = one("SELECT * FROM users WHERE username = 'dealer2'")!;

test('module seed is fast and creates the demo data', () => {
  assert.ok(seedMs < 3000, `module seed took ${seedMs} ms`);
  assert.ok(one('SELECT COUNT(*) n FROM crm_leads')!.n >= 20);
  assert.ok(one("SELECT COUNT(*) n FROM reg_crm_complaints WHERE status NOT IN ('closed','cancelled') AND sla_due < date('now')")!.n >= 1, 'some complaints overdue');
  assert.ok(one("SELECT COUNT(*) n FROM portal_order_requests WHERE status = 'pending'")!.n >= 1);
  assert.equal(one("SELECT r.status FROM portal_deposit_slips s JOIN receipts r ON r.id = s.receipt_id LIMIT 1")!.status, 'pending');
  assert.equal(one('SELECT COUNT(*) n FROM sb_vessels')!.n, 2);
  assert.ok(one("SELECT COUNT(*) n FROM flat_ci_bundles")!.n > 0);
  assert.ok(one("SELECT COUNT(*) n FROM cb_plans WHERE status = 'released'")!.n > 0);
  assert.ok(d1.customer_id && d2.customer_id && d1.customer_id !== d2.customer_id);
  assert.equal(verifyAuditChain().ok, true);
});

test('portal roles have no company dashboard access and see only their portal', async () => {
  const me = (await get('dealer1', '/auth/me')).body;
  assert.equal(me.access.dashboard, undefined);
  assert.equal(me.access.portal_dealer, 'w');
  assert.equal((await get('dealer1', '/sales/dos')).status, 403);
  assert.equal((await get('dealer1', '/payments')).status, 403);
  assert.equal((await get('dealer1', '/finance/ar')).status, 403);
  assert.equal((await get('dealer1', '/portal/desk/orders')).status, 403);
  assert.equal((await get('dealer1', '/portal/vendor/home')).status, 403);
  assert.equal((await get('vendor1', '/portal/dealer/home')).status, 403);
  assert.equal((await get('driver1', '/portal/dealer/dos')).status, 403);
  assert.equal((await get('dealer1', '/reg/crm_complaints')).status, 403);
});

test('dealer portal data is scoped to the logged-in dealer', async () => {
  // query-string override is ignored for dealers
  const h = await get('dealer1', `/portal/dealer/home?customer_id=${d2.customer_id}`);
  assert.equal(h.status, 200);
  assert.equal(h.body.customer.id, d1.customer_id);
  const st = (await get('dealer1', `/portal/dealer/statement?customer_id=${d2.customer_id}`)).body;
  const own = all('SELECT doc_no FROM ar_ledger WHERE customer_id = ?', d1.customer_id).map((r) => r.doc_no);
  assert.ok(st.rows.every((r: any) => own.includes(r.doc_no)));
  const dos = (await get('dealer1', '/portal/dealer/dos')).body;
  assert.ok(dos.length > 0);
  for (const o of dos) assert.equal(one('SELECT customer_id FROM delivery_orders WHERE id = ?', o.id)!.customer_id, d1.customer_id);
  // another dealer's dispatch documents are not reachable
  const other = one(`SELECT d.id FROM dispatches d JOIN delivery_orders o ON o.id = d.do_id WHERE o.customer_id = ? AND d.status = 'completed' LIMIT 1`, d2.customer_id)!;
  assert.equal((await get('dealer1', `/portal/dealer/dispatch/${other.id}/documents`)).status, 404);
  const mine = dos.flatMap((o: any) => o.dispatches).find((d: any) => d.status === 'completed');
  const docs = await get('dealer1', `/portal/dealer/dispatch/${mine.id}/documents`);
  assert.equal(docs.status, 200);
  assert.equal(docs.body.customer.id, d1.customer_id);
  // other dealer's slip image, order cancel and complaint dispatch are refused
  const slip2 = Portal.uploadDepositSlip(d2 as any, { amount: 50000, bank: 'Sonali Bank', reference: 'T-2', image: Portal.demoPng(60, 40) });
  assert.equal((await get('dealer1', `/portal/dealer/deposits/${slip2.id}/image`)).status, 404);
  const req2 = one("SELECT id FROM portal_order_requests WHERE customer_id = ? AND status = 'pending'", d2.customer_id)!;
  assert.equal((await post('dealer1', `/portal/dealer/orders/${req2.id}/cancel`)).status, 404);
  assert.equal((await post('dealer1', '/portal/dealer/complaints', { category: 'Quality', subject: 'x', description: 'y', dispatch_id: other.id })).status, 404);
  const deps = (await get('dealer1', '/portal/dealer/deposits')).body;
  assert.ok(deps.slips.every((s: any) => s.reference !== 'T-2'));
  // complaints list only own
  const c = await post('dealer1', '/portal/dealer/complaints', { category: 'Delivery', subject: 'Late truck', description: 'Arrived late' });
  assert.equal(c.status, 200);
  assert.ok(c.body.sla_due);
  const list = (await get('dealer1', '/portal/dealer/complaints')).body;
  assert.ok(list.length && list.every((r: any) => r.customer_id === d1.customer_id));
});

test('staff can preview a dealer read-only; vendor and driver portals are scoped', async () => {
  const pv = await get('dodesk', `/portal/dealer/home?customer_id=${d2.customer_id}`);
  assert.equal(pv.status, 200);
  assert.equal(pv.body.customer.id, d2.customer_id);
  assert.equal(pv.body.can_write, false);
  const p12 = one('SELECT id FROM products WHERE size_mm = 12')!.id;
  assert.equal((await post('dodesk', '/portal/dealer/orders', { lines: [{ product_id: p12, qty_mt: 1 }] })).status, 403, 'staff cannot order as a dealer');
  assert.equal((await get('gate', `/portal/dealer/home?customer_id=${d2.customer_id}`)).status, 403);
});

test('vendor portal shows only own POs, MRRs and ledger', async () => {
  const v = one("SELECT * FROM users WHERE username = 'vendor1'")!;
  const h = (await get('vendor1', '/portal/vendor/home?vendor_id=1')).body;
  assert.equal(h.vendor.id, v.vendor_id);
  for (const m of h.mrrs) assert.equal(one('SELECT vendor_id FROM scrap_receipts WHERE id = ?', m.id)!.vendor_id, v.vendor_id);
  for (const p of h.pos) assert.equal(one('SELECT vendor_id FROM purchase_orders WHERE id = ?', p.id)!.vendor_id, v.vendor_id);
  const otherMrr = one('SELECT id FROM scrap_receipts WHERE vendor_id != ? LIMIT 1', v.vendor_id)!;
  assert.equal((await get('vendor1', `/portal/vendor/mrr/${otherMrr.id}`)).status, 404);
});

test('driver captures POD with the dealer OTP; wrong OTP and other drivers refused', async () => {
  const drv = one("SELECT * FROM users WHERE username = 'driver1'")!;
  const trips = (await get('driver1', '/portal/driver/trips?driver=Someone')).body;
  assert.equal(trips.driver, drv.name);
  const trip = one(`SELECT d.id FROM dispatches d LEFT JOIN portal_pods p ON p.dispatch_id = d.id WHERE d.driver = ? AND d.status = 'completed' AND p.id IS NULL LIMIT 1`, drv.name)!;
  const otp = Portal.otpFor(trip.id);
  const wrong = otp === '1234' ? '4321' : '1234';
  assert.equal((await post('driver1', `/portal/driver/trips/${trip.id}/pod`, { method: 'otp', otp: wrong, receiver_name: 'Shop' })).status, 422);
  const ok = await post('driver1', `/portal/driver/trips/${trip.id}/pod`, { method: 'otp', otp: otp.replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[+d]), receiver_name: 'Shop manager' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.otp_verified, 1);
  assert.equal((await post('driver1', `/portal/driver/trips/${trip.id}/pod`, { method: 'name', receiver_name: 'Again' })).status, 400);
  const notMine = one("SELECT id FROM dispatches WHERE driver != ? AND status = 'completed' LIMIT 1", drv.name)!;
  assert.equal((await post('driver1', `/portal/driver/trips/${notMine.id}/pod`, { method: 'name', receiver_name: 'X' })).status, 404);
});

test('dealer order request → DO desk converts via createDO; dealers cannot create DOs', async () => {
  assert.equal((await post('dealer1', '/sales/dos', { customer_id: d1.customer_id, lines: [] })).status, 403);
  const p12 = one('SELECT id FROM products WHERE size_mm = 12')!.id;
  assert.equal((await post('dealer1', '/portal/dealer/orders', { lines: [{ product_id: p12, qty_mt: 0 }] })).status, 400);
  const r = await post('dealer1', '/portal/dealer/orders', { lines: [{ product_id: p12, qty_mt: 1.5 }], delivery_note: 'test' });
  assert.equal(r.status, 200);
  assert.equal(r.body.customer_id, d1.customer_id);
  assert.equal(r.body.status, 'pending');
  assert.equal((await post('dealer1', `/portal/desk/orders/${r.body.id}/convert`)).status, 403);
  // make sure credit is sufficient, then convert as the DO desk
  const pos = S.creditPosition(d1.customer_id);
  if (pos.available < 1.5 * 100000 * 1.15) {
    const rc = S.createReceipt({ customer_id: d1.customer_id, amount: 300000, mode: 'Bank deposit' }, { username: 'dodesk', role: 'sales_admin' })!;
    S.verifyReceipt(rc.id, true, { username: 'accounts', role: 'accounts' });
  }
  const conv = await post('dodesk', `/portal/desk/orders/${r.body.id}/convert`);
  assert.equal(conv.status, 200, JSON.stringify(conv.body));
  const o = one('SELECT * FROM delivery_orders WHERE id = ?', conv.body.do.id)!;
  assert.equal(o.customer_id, d1.customer_id);
  assert.equal(one('SELECT qty_mt FROM do_lines WHERE do_id = ?', o.id)!.qty_mt, 1.5);
  assert.equal(one('SELECT status FROM portal_order_requests WHERE id = ?', r.body.id)!.status, 'converted');
  assert.equal((await post('dodesk', `/portal/desk/orders/${r.body.id}/convert`)).status, 400, 'no double conversion');
  assert.ok(one("SELECT id FROM audit_log WHERE entity = 'portal_order_requests' AND entity_id = ? AND action = 'converted'", String(r.body.id)));
  // the new DO shows in the dealer's portal
  assert.ok((await get('dealer1', '/portal/dealer/dos')).body.some((x: any) => x.id === o.id));
});

test('deposit slip → pending core receipt entered by the dealer; Accounts verifies (SoD)', async () => {
  const before = S.customerBalance(d1.customer_id);
  const img = Portal.demoPng(120, 80, 2);
  assert.equal((await post('dealer1', '/portal/dealer/deposits', { amount: 200000, bank: 'Pubali Bank', reference: 'SL-1', image: 'data:text/plain;base64,aGVsbG8=' })).status, 400);
  const big = 'data:image/png;base64,' + 'A'.repeat(2_900_000);
  assert.equal(Portal.dealerScope(d1 as any), d1.customer_id);
  assert.throws(() => Portal.uploadDepositSlip(d1 as any, { amount: 1, bank: 'B', reference: 'R', image: big }), /larger than 2 MB/);
  const r = await post('dealer1', '/portal/dealer/deposits', { amount: 200000, bank: 'Pubali Bank', reference: 'SL-1', image: img });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rc = one('SELECT * FROM receipts WHERE id = ?', r.body.receipt.id)!;
  assert.equal(rc.status, 'pending');
  assert.equal(rc.created_by, 'dealer1');
  assert.equal(rc.customer_id, d1.customer_id);
  assert.equal(S.customerBalance(d1.customer_id), before, 'no ledger credit until verified');
  assert.equal((await post('dealer1', '/portal/dealer/deposits', { amount: 200000, bank: 'Pubali Bank', reference: 'SL-1', image: img })).status, 400, 'duplicate slip');
  assert.equal((await post('dealer1', `/payments/${rc.id}/verify`, { ok: true })).status, 403);
  S.verifyReceipt(rc.id, true, { username: 'accounts', role: 'accounts' });
  assert.equal(S.customerBalance(d1.customer_id), before - 200000);
  assert.equal((await get('accounts', `/portal/desk/deposits/${r.body.id}/image`)).body.image, img);
});

test('cut-length formulas follow BS 8666 shapes', () => {
  assert.equal(CB.evalFormula('2(A + B + C) - 2.5r - 5d', { A: 400, B: 400, C: 90, r: 20, d: 10 }), 2 * 890 - 50 - 50);
  assert.equal(CB.evalFormula('A + B - 0.5r - d', { A: 3800, B: 600, r: 87.5, d: 25 }), 3800 + 600 - 43.75 - 25);
  assert.throws(() => CB.evalFormula('A + Z', { A: 1 }), /Unknown variable/);
  assert.throws(() => CB.evalFormula('A + (B', { A: 1, B: 2 }), /Missing \)/);
  assert.equal(CB.bendRadius(12), 24);
  assert.equal(CB.bendRadius(25), 87.5);
});

test('cutting optimisation: valid, near the lower bound, beats naive, reuses offcuts', () => {
  const lens = [5150, 3350, 2600, 4200, 1800, 6100, 2950, 1450];
  const pieces = lens.flatMap((l, i) => Array.from({ length: 20 + i * 3 }, () => ({ len: l, ref: `M${i}` })));
  const plan = CB.optimiseCutting(pieces, 12000, [], { minReusable: 1000 });
  // every piece placed exactly once, no bar overfilled
  assert.equal(plan.bars.reduce((s, b) => s + b.cuts.length, 0), pieces.length);
  for (const b of plan.bars) assert.ok(b.cuts.reduce((s, c) => s + c.len, 0) <= b.length);
  const lb = Math.ceil(pieces.reduce((s, p) => s + p.len, 0) / 12000);
  assert.ok(plan.stock_bars <= Math.ceil(lb * 1.04) + 1, `bars ${plan.stock_bars} vs lower bound ${lb}`);
  const naive = lens.reduce((s, l, i) => s + Math.ceil((20 + i * 3) / Math.floor(12000 / l)), 0);
  assert.ok(plan.stock_bars < naive, `optimised ${plan.stock_bars} < naive ${naive}`);
  assert.ok(plan.waste_pct < 4, `waste ${plan.waste_pct}%`);
  // a perfect-fit instance is solved perfectly: 6000+6000, 4000×3, 8000+4000
  const perfect = CB.optimiseCutting([6000, 6000, 4000, 4000, 4000, 8000, 4000].map((len) => ({ len, ref: 'x' })), 12000);
  assert.equal(perfect.stock_bars, 3);
  assert.equal(perfect.waste_mm, 0);
  // offcuts are used before opening new bars
  const oc = CB.optimiseCutting([{ len: 2500, ref: 'a' }, { len: 1500, ref: 'b' }], 12000, [{ id: 7, length: 2600 }, { id: 8, length: 1600 }]);
  assert.equal(oc.stock_bars, 0);
  assert.equal(oc.offcuts_used, 2);
  assert.throws(() => CB.optimiseCutting([{ len: 12500, ref: 'too-long' }], 12000), /does not fit/);
});

test('BBS CSV import validates rows and plans release raises orders', () => {
  const u = { username: 'cutbend', role: 'cutbend' };
  const p = CB.createProject({ name: 'Test slab' }, u);
  assert.throws(() => CB.importBbsCsv(p.id, 'member,bar_mark,shape_code,dia,no_of_bars,cut_length\nS,X1,00,13,10,3000\nS,X2,99,12,5,3000', u), /2 error/);
  const r = CB.importBbsCsv(p.id, 'Member,Bar Mark,Shape,Dia,No of bars,Cut length,A,B,C\nS,X1,00,12,40,5800,,,\nS,X2,51,10,30,,300,500,90\n"Slab, edge",X3,21,12,12,,150,2950,150', u);
  assert.equal(r.added, 3);
  assert.equal(one("SELECT cut_length_mm FROM cb_bbs WHERE project_id = ? AND bar_mark = 'X2'", p.id)!.cut_length_mm, Math.round((2 * 890 - 2.5 * 20 - 50) / 5) * 5);
  const plan = CB.createPlan(p.id, 12, u);
  assert.equal(plan.status, 'draft');
  CB.releasePlan(plan.id, u);
  assert.equal(one('SELECT COUNT(*) n FROM cb_orders WHERE plan_id = ?', plan.id)!.n, 2);
  assert.throws(() => CB.releasePlan(plan.id, u), /already/);
  const q = CB.projectQuote(p.id);
  assert.ok(q.total > q.rebar && q.mt > 0);
});

test('Ask IspatOne parses English and Bangla questions', () => {
  const T = '2026-12-02'; // a Wednesday
  const P = (q: string) => AI.parseQuestion(q, T)!;
  let q = P('What was production yesterday?');
  assert.equal(q.intent, 'production'); assert.equal(q.period!.from, '2026-12-01'); assert.equal(q.lang, 'en');
  q = P('What was EAF-1 kWh per tonne last week vs last month?');
  assert.equal(q.intent, 'kwh_per_mt'); assert.equal(q.furnace, 'EAF-1');
  assert.deepEqual([q.period!.from, q.period!.to], ['2026-11-21', '2026-11-27']); // Sat–Fri week
  assert.deepEqual([q.compare!.from, q.compare!.to], ['2026-11-01', '2026-11-30']);
  q = P('Top 5 dealers by lifting this month'); assert.equal(q.intent, 'dealer_rank'); assert.equal(q.n, 5); assert.equal(q.order, 'top'); assert.equal(q.period!.from, '2026-12-01');
  q = P('Bottom 10 dealers last month'); assert.equal(q.order, 'bottom'); assert.equal(q.n, 10);
  q = P('Dealers in Cumilla with overdue more than 30 days'); assert.equal(q.intent, 'overdue_dealers'); assert.equal(q.days, 30); assert.equal(q.district, 'Cumilla');
  q = P('How much 12 mm stock do we have?'); assert.equal(q.intent, 'stock_by_size'); assert.equal(q.size, 12);
  q = P('Sales between 2026-11-01 and 2026-11-15'); assert.equal(q.intent, 'sales'); assert.deepEqual([q.period!.from, q.period!.to], ['2026-11-01', '2026-11-15']);
  q = P('Open DOs in Dhaka zone'); assert.equal(q.intent, 'open_dos'); assert.equal(q.zone, 'DHK');
  q = P('Scrap stock and days of cover'); assert.equal(q.intent, 'scrap_stock');
  // Bangla (incl. Bangla digits)
  q = P('গতকাল উৎপাদন কত ছিল?'); assert.equal(q.intent, 'production'); assert.equal(q.lang, 'bn'); assert.equal(q.period!.from, '2026-12-01');
  q = P('কুমিল্লা জোনে কোন ডিলারের বকেয়া ৩০ দিনের বেশি?'); assert.equal(q.intent, 'overdue_dealers'); assert.equal(q.days, 30); assert.equal(q.district, 'Cumilla');
  q = P('গত সপ্তাহে EAF-1 এর টন প্রতি বিদ্যুৎ খরচ কত, গত মাসের তুলনায়?'); assert.equal(q.intent, 'kwh_per_mt'); assert.equal(q.period!.label, 'last week'); assert.equal(q.compare!.label, 'last month');
  q = P('এই মাসের শীর্ষ ৫ ডিলার কারা?'); assert.equal(q.intent, 'dealer_rank'); assert.equal(q.n, 5);
  q = P('১২ মিমি রডের মজুদ কত?'); assert.equal(q.intent, 'stock_by_size'); assert.equal(q.size, 12);
  q = P('গত ৭ দিনের বিক্রয়'); assert.equal(q.intent, 'sales'); assert.equal(q.period!.from, '2026-11-26');
  q = P('গত মাসের গড় বিক্রয় মূল্য'); assert.equal(q.intent, 'realisation');
  q = P('খোলা ডিও কয়টি?'); assert.equal(q.intent, 'open_dos');
  assert.equal(AI.parseQuestion('What is the weather like?', T), null);
  assert.ok(AI.SUGGESTIONS.en.length >= 10 && AI.SUGGESTIONS.bn.length >= 10);
});

test('Ask IspatOne answers every suggestion and respects permissions', () => {
  const md = { username: 'md', role: 'md' };
  for (const s of [...AI.SUGGESTIONS.en, ...AI.SUGGESTIONS.bn]) {
    const a = AI.ask(s, md);
    assert.ok(a.ok, `${s} → ${a.text}`);
    assert.ok(a.text.length > 10 && a.link);
  }
  const bn = AI.ask('গতকাল উৎপাদন কত ছিল?', md);
  assert.match(bn.text, /[০-৯]/, 'Bangla answer uses Bangla digits');
  const gate = AI.ask('Top 5 dealers this month', { username: 'gate', role: 'gate' });
  assert.equal(gate.ok, false);
  assert.match(gate.text, /access/);
  const melt = AI.ask('Collection today', { username: 'melt', role: 'melt' });
  assert.equal(melt.ok, false);
  assert.ok(AI.ask('kWh per tonne this month', { username: 'melt', role: 'melt' }).ok);
});

test('forecast, anomalies and live feed', () => {
  const f = AI.forecast({ weeks: 6 });
  assert.equal(f.total.weeks.length, 6);
  assert.ok(f.total.level_per_day > 0 && f.bySize.length > 3);
  assert.ok(f.total.wape_pct != null && f.total.wape_pct < 100);
  const s = AI.robustScore([10, 11, 9, 10, 12, 10, 11, 9, 40]);
  assert.ok(s.z(40) > 5 && 40 > s.hi);
  assert.ok(Array.isArray(AI.anomalies()));
  const live = AI.liveFeed(30);
  assert.equal(live.simulated, true);
  assert.equal(live.series.length, 30);
  assert.equal(live.current.strands.length, 3);
});

test('toll conversion: separate ledger, balances, reconciliation and settlement', () => {
  const u = { username: 'toll', role: 'toll' };
  const cust = one("SELECT id FROM customers WHERE type = 'Project' ORDER BY id DESC LIMIT 1")!;
  const stockRows = one('SELECT COUNT(*) n FROM stock_ledger')!.n;
  const c = Toll.createContract({ customer_id: cust.id, material_in: 'Scrap', product_out: 'TMT rebar', agreed_yield_pct: 85, charge_per_mt: 12000, loss_tolerance_pct: 0.5, settlement_rate_per_mt: 80000 }, u);
  Toll.receiveInward({ contract_id: c.id, qty_kg: 100_000 }, u);
  assert.throws(() => Toll.recordJob({ contract_id: c.id, input_kg: 120_000, output_kg: 100_000 }, u), /available/);
  Toll.recordJob({ contract_id: c.id, input_kg: 80_000, output_kg: 66_000 }, u); // 82.5% vs 85%
  assert.throws(() => Toll.deliverFg({ contract_id: c.id, qty_kg: 70_000, vehicle_no: 'X' }, u), /Only/);
  const arBefore = S.customerBalance(cust.id);
  const d = Toll.deliverFg({ contract_id: c.id, qty_kg: 40_000, vehicle_no: 'DHAKA METRO-TA 11-1111' }, u);
  assert.match(d.mushak64_no, /^M64\//);
  assert.equal(d.amount, 40 * 12000);
  assert.ok(Math.abs(S.customerBalance(cust.id) - arBefore - (d.amount + d.vat)) < 0.01);
  assert.equal(one('SELECT COUNT(*) n FROM stock_ledger')!.n, stockRows, 'customer material never touches company stock');
  const r = Toll.reconcile(c.id);
  assert.equal(r.input_balance_kg, 20_000);
  assert.equal(r.fg_balance_kg, 26_000);
  assert.equal(r.entitlement_kg, 68_000);
  assert.equal(r.process_loss_kg, 14_000);
  assert.equal(r.variance_kg, -2_000);
  assert.equal(r.status, 'short');
  assert.equal(r.settlement_value, 160_000);
  const st = Toll.settle(c.id, u);
  assert.equal(st.direction, 'credit_customer');
  assert.equal(st.after.status, 'within_tolerance');
  assert.equal(st.after.fg_balance_kg, 28_000);
  assert.throws(() => Toll.settle(c.id, u), /nothing to settle/);
});

test('ship-breaking: beaching needs permits; transfers post SBY scrap to the core yard', () => {
  const u = { username: 'shipyard', role: 'shipbreak' };
  const v = SB.createVessel({ name: 'MV Test', ldt: 5000, price_per_ldt_usd: 480, fx_rate: 120 }, u);
  assert.throws(() => SB.beachVessel(v.id, '', u), /Cannot beach/);
  for (const p of all('SELECT id FROM sb_permits WHERE vessel_id = ?', v.id)) SB.setPermit(p.id, { status: 'obtained', ref_no: 'R' + p.id }, u);
  SB.beachVessel(v.id, '', u);
  const lot = SB.recordRecovery({ vessel_id: v.id, category: 'Melting scrap', grade_code: 'SHIP', qty_kg: 100_000 }, u)!;
  const before = S.stockBalance('scrap', 'SHIP');
  const t = SB.transferToYard(lot.id, 60_000, u);
  assert.equal(S.stockBalance('scrap', 'SHIP') - before, 60_000);
  assert.ok(one("SELECT id FROM stock_ledger WHERE doc_type = 'SBY' AND doc_no = ?", t.no));
  assert.throws(() => SB.transferToYard(lot.id, 50_000, u), /left/);
  const mach = SB.recordRecovery({ vessel_id: v.id, category: 'Machinery & generators', qty_kg: 5000, rate_per_mt: 200000 }, u)!;
  assert.throws(() => SB.transferToYard(mach.id, 100, u), /cannot be transferred/);
  const s = SB.vesselSummary(v.id);
  assert.equal(s.recovered_mt, 105);
  assert.equal(s.recovery_pct, 2.1);
});

test('flat products: route validation, genealogy and coil QC', () => {
  const u = { username: 'flat', role: 'flat' };
  const hr = Flat.receiveHrCoil({ supplier: 'Test', supplier_coil_no: 'T-1', thickness_mm: 2, width_mm: 1250, weight_kg: 10000, rate_per_mt: 78000 }, u);
  assert.throws(() => Flat.processCoil({ line: 'GALV', input_coil_id: hr.id, outputs: [{ weight_kg: 9900 }], zinc_kg: 500, coating: 'Z120' }, u), /takes/);
  const pk = Flat.processCoil({ line: 'PICKLING', input_coil_id: hr.id, outputs: [{ weight_kg: 9800 }], acid_l: 200 }, u);
  assert.throws(() => Flat.processCoil({ line: 'PICKLING', input_coil_id: hr.id, outputs: [{ weight_kg: 9800 }], acid_l: 200 }, u), /consumed/);
  const cr = Flat.processCoil({ line: 'CRM', input_coil_id: pk.outputs[0].id, outputs: [{ thickness_mm: 0.4, width_mm: 1219, weight_kg: 9700 }] }, u);
  assert.equal(cr.log!.reduction_pct, 80);
  const gp = Flat.processCoil({ line: 'GALV', input_coil_id: cr.outputs[0].id, outputs: [{ weight_kg: 9950 }], zinc_kg: 400, coating: 'Z120' }, u);
  assert.ok(gp.cost_per_mt > 78000);
  const g = Flat.genealogy(gp.outputs[0].id);
  assert.equal(g.ancestors.length, 3);
  assert.equal(g.tree.id, hr.id);
  const fail = Flat.recordCoilQc({ coil_id: gp.outputs[0].id, thickness_measured: 0.4, coating_mass_gsm: 100, adhesion_ok: true }, u)!;
  assert.equal(fail.result, 'fail');
  assert.equal(one('SELECT status FROM flat_coils WHERE id = ?', gp.outputs[0].id)!.status, 'qc_hold');
});

test('CRM pipeline rules and NPS', () => {
  const u = { username: 'crm', role: 'crm' };
  const l = CRM.createLead({ name: 'Test tower', est_rebar_mt: 500 }, u);
  assert.throws(() => CRM.moveLead(l.id, 'won', {}, u), /Cannot move/);
  assert.throws(() => CRM.moveLead(l.id, 'lost', {}, u), /reason/);
  CRM.moveLead(l.id, 'site_visit', {}, u);
  assert.throws(() => CRM.moveLead(l.id, 'quotation', {}, u), /quoted price/);
  CRM.moveLead(l.id, 'quotation', { quoted_price: 86000 }, u);
  assert.equal(CRM.moveLead(l.id, 'won', {}, u).probability, 100);
  assert.equal(CRM.nps([10, 9, 8, 6, 3]), 0);
  assert.equal(CRM.nps([10, 10, 9, 7]), 75);
});
