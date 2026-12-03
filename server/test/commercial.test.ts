// Commercial & Logistics modules: LC/import, export, tenders & BGs, fleet, by-products, depots.
// Runs against a fresh in-memory database with only the commercial-* modules loaded (isolated from other add-ons).
process.env.ISPAT_DB = ':memory:';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { db, migrate, one, all, today, verifyAuditChain } = await import('../src/db.ts');
await import('../src/gl.ts');
const { seed } = await import('../src/seed.ts');
const { registerModuleAccess, APPROVERS, can } = await import('../src/auth.ts');
const { decideApproval } = await import('../src/services.ts');
migrate();
seed();

const dir = resolve(import.meta.dirname, '../src/modules');
const defs: any[] = [];
for (const f of readdirSync(dir).filter((f) => f.startsWith('commercial-')).sort()) {
  const m = (await import(pathToFileURL(resolve(dir, f)).href)).default;
  defs.push(...(Array.isArray(m) ? m : [m]));
}
defs.sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
for (const m of defs) {
  registerModuleAccess(m.id, m.access ?? {}, m.roles ?? {});
  Object.assign(APPROVERS, m.approvers ?? {});
  if (m.schema) db.exec(m.schema);
  m.init?.();
}
const t0 = Date.now();
for (const m of defs) m.seed?.();
const seedMs = Date.now() - t0;

const LC = await import('../src/modules/commercial-lc.ts');
const u = (username: string, role: string) => ({ username, role });
const lco = u('lcofficer', 'commercial'), md = u('md', 'md'), admin = u('admin', 'admin');
const near = (a: number, b: number, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const trialBalanced = () => {
  const r = one('SELECT ROUND(SUM(debit),2) d, ROUND(SUM(credit),2) c FROM gl_lines')!;
  near(r.d, r.c, 0.5);
};

test('seed is fast, balanced and keeps the audit chain intact', () => {
  assert.ok(seedMs < 3000, `commercial seed took ${seedMs} ms`);
  trialBalanced();
  assert.equal(verifyAuditChain().ok, true);
  for (const m of defs) assert.doesNotThrow(() => m.dashboard?.());
});

test('LC: duty cascade on assessable value', () => {
  const d = LC.computeDuty(1_000_000, { cd_pct: 5, rd_pct: 3, sd_pct: 10, vat_pct: 15, at_pct: 5, ait_pct: 5 });
  assert.equal(d.cd, 50_000);
  assert.equal(d.rd, 30_000);
  assert.equal(d.sd, 108_000); // 10% of 1,080,000
  assert.equal(d.vat, 178_200); // 15% of 1,188,000
  assert.equal(d.at, 59_400);
  assert.equal(d.ait, 50_000);
  assert.equal(d.cost, 188_000);
  assert.equal(d.total, 475_600);
});

test('LC: shortage allowance and weight allocation', () => {
  const s = LC.shortage(12450, 12105, 0.5);
  assert.equal(s.shortage_mt, 345);
  near(s.shortage_pct, 2.771, 0.001);
  near(s.claimable_mt, 345 - 62.25, 0.001);
  assert.equal(LC.shortage(1000, 1003, 0.5).claimable_mt, 0);
  const a = LC.allocateByWeight(1000, [1, 1, 1]);
  assert.equal(a.reduce((x, y) => x + y, 0), 1000);
});

test('LC: full import cycle — approval SoD, limit check, acceptance, B/E, receipt, landed cost, settlement', () => {
  const vendor = one("SELECT id FROM vendors WHERE code = 'V-002'")!.id;
  const hs = one("SELECT * FROM lc_hs_codes WHERE hs_code = '7204.49.00'")!;
  const bank = one("SELECT * FROM lc_banks WHERE name LIKE 'Eastern%'")!;
  const grade = one("SELECT id, code FROM scrap_grades WHERE code = 'HMS2'")!;
  const pi = LC.createPI({ pi_ref: 'T-PI-1', vendor_id: vendor, item: 'HMS 2 test', scrap_grade_id: grade.id, hs_code_id: hs.id, qty_mt: 1000, rate_usd: 350, shipment_by: '2099-01-01', irc_no: 'IRC-T', irc_valid_until: '2099-12-31' }, lco);
  assert.throws(() => LC.requestLC({ pi_id: pi.id, bank_id: bank.id, lc_type: 'upas', tenor_days: 180, fx_rate: 122, amount_usd: 400_000, expiry_date: '2099-06-30' }, lco), /tolerance/);
  const huge = LC.createPI({ pi_ref: 'T-PI-2', vendor_id: vendor, item: 'HMS huge', hs_code_id: hs.id, qty_mt: 400000, rate_usd: 350, shipment_by: '2099-01-01', irc_no: 'IRC-T', irc_valid_until: '2099-12-31' }, lco);
  assert.throws(() => LC.requestLC({ pi_id: huge.id, bank_id: bank.id, lc_type: 'upas', tenor_days: 180, fx_rate: 122, expiry_date: '2099-06-30' }, lco), /limit exceeded/);

  const lc = LC.requestLC({ pi_id: pi.id, bank_id: bank.id, lc_type: 'upas', tenor_days: 180, fx_rate: 122, margin_pct: 10, commission_pct: 0.4, bank_charges: 5000, insurance_premium: 50000, expiry_date: '2099-06-30', last_shipment_date: '2099-01-01' }, lco);
  assert.equal(lc.status, 'pending_approval');
  const apr = one("SELECT id FROM approvals WHERE type = 'lc_opening' AND ref_id = ?", lc.id)!.id;
  assert.throws(() => decideApproval(apr, 'approved', '', lco), /cannot decide|own request/);
  decideApproval(apr, 'approved', 'ok', md);
  const opened = one('SELECT * FROM lc_lcs WHERE id = ?', lc.id)!;
  assert.equal(opened.status, 'opened');
  assert.equal(opened.margin_bdt, 350_000 * 122 * 0.1);

  const sh = LC.createShipment(lc.id, { planned_mt: 1000 }, lco);
  assert.throws(() => LC.createShipment(lc.id, { planned_mt: 200 }, lco), /tolerance/);
  assert.throws(() => LC.advanceShipment(sh.id, 'at_port', {}, lco), /next step/);
  LC.advanceShipment(sh.id, 'on_water', { bl_no: 'TESTBL1', bl_date: today(), vessel: 'MV Test', eta: today(), bl_weight_mt: 1000, invoice_usd: 350_000 }, lco);
  LC.advanceShipment(sh.id, 'at_port', { ata: today() }, lco);
  assert.throws(() => LC.acceptDocs(sh.id, { accept_fx: 122.5, docs: { 'Commercial invoice': true } }, lco), /incomplete/);
  LC.acceptDocs(sh.id, { accept_fx: 122.5, docs: Object.fromEntries(LC.REQUIRED_DOCS.map((x: string) => [x, true])) }, lco);
  const accepted = one('SELECT * FROM lc_shipments WHERE id = ?', sh.id)!;
  // GIT at acceptance rate; margin set off; balance is a UPAS liability.
  near(accepted.liability_usd * 122.5, 350_000 * 122.5 - opened.margin_bdt, 1);
  assert.ok(one("SELECT id FROM reg_lc_bills WHERE shipment_id = ? AND status = 'accepted'", sh.id), 'bill feeds the maturity calendar');
  assert.throws(() => LC.advanceShipment(sh.id, 'received', { received_weight_mt: 990 }, lco), /bill of entry/);

  const boe = LC.lodgeBoE(sh.id, { boe_no: 'C-T1', customs_fx: 122.6 }, lco);
  const av = 350_000 * 1.01 * 122.6;
  near(boe.assessable_value, av, 0.01);
  near(boe.cd, av * 0.05, 0.01);
  LC.addCharge(sh.id, { type: 'C&F agent bill', payee: 'Test C&F', amount: 100_000 }, lco);
  LC.addCharge(sh.id, { type: 'Demurrage', payee: 'Owner', amount: 50_000 }, lco);
  const stockBefore = one("SELECT COALESCE(SUM(qty_in_kg - qty_out_kg),0) k FROM stock_ledger WHERE kind = 'scrap' AND ref_key = 'HMS2'")!.k;
  LC.advanceShipment(sh.id, 'received', { received_weight_mt: 990 }, lco);

  const sheet = LC.landedCost(sh.id);
  const expected = 350_000 * 122.5 + opened.commission_bdt + 5000 + 50000 + boe.cd + boe.rd + boe.sd + 150_000;
  near(sheet.total, expected, 1);
  assert.equal(sheet.shortage!.shortage_mt, 10);
  near(sheet.shortage!.claimable_mt, 5, 0.001); // 10 − 0.5% allowance
  near(sheet.claim, 5 * 350 * 122.5, 1);
  near(sheet.per_mt!, (expected - sheet.claim) / 990, 0.05);
  const stockAfter = one("SELECT COALESCE(SUM(qty_in_kg - qty_out_kg),0) k FROM stock_ledger WHERE kind = 'scrap' AND ref_key = 'HMS2'")!.k;
  near(stockAfter - stockBefore, 990_000, 0.5);

  const git = one(`SELECT ROUND(SUM(l.debit - l.credit),2) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id
    WHERE l.account_code = '1340' AND ((j.ref_type IN ('LC-ACC','LC-GRN') AND j.ref_no = ?) OR (j.ref_type = 'LC-BOE' AND j.ref_no LIKE ?))`, sh.no, sh.no + '/%')!.b;
  near(git, -(opened.commission_bdt + 5000 + 50000 + 150_000), 1); // only LC-level costs + charges were capitalised outside these journals

  const s2 = LC.settleBill(sh.id, { settle_fx: 123.0, interest_rate_pct: 6, settled_on: today() }, lco);
  near(s2.exch_diff_bdt, accepted.liability_usd * 0.5, 0.05);
  assert.equal(one("SELECT status FROM reg_lc_bills WHERE shipment_id = ?", sh.id)!.status, 'settled');
  assert.throws(() => LC.settleBill(sh.id, { settle_fx: 123 }, lco), /already settled/);
  trialBalanced();
});

test('LC: late shipment after last shipment date is blocked until amended', () => {
  const lc = one("SELECT l.* FROM lc_lcs l WHERE status = 'opened' ORDER BY id DESC LIMIT 1")!;
  const s = LC.createShipment(lc.id, { planned_mt: 1 }, lco);
  assert.throws(() => LC.advanceShipment(s.id, 'on_water', { bl_no: 'LATE1', bl_date: '2100-01-01', vessel: 'X', eta: '2100-01-10', bl_weight_mt: 1, invoice_usd: 10 }, lco), /Late shipment|expiry/);
  LC.amendLC(lc.id, { field: 'expiry_date', new_value: '2100-03-01', reason: 'Extension', charges: 1500 }, lco);
  LC.amendLC(lc.id, { field: 'last_shipment_date', new_value: '2100-02-01', reason: 'Extension', charges: 1500 }, lco);
  assert.equal(one('SELECT COUNT(*) n FROM lc_amendments WHERE lc_id = ?', lc.id)!.n >= 2, true);
  trialBalanced();
});

test('LC: bank utilisation and maturity alerts from seed', () => {
  const b = LC.bankUtilisation();
  assert.ok(b.length >= 4);
  for (const x of b) near(x.utilised_bdt, x.undrawn_bdt + x.acceptances_bdt, 0.05);
  const due30 = all("SELECT * FROM lc_shipments WHERE accepted_on IS NOT NULL AND settled_on IS NULL AND maturity_date <= date(?, '+30 days')", today());
  assert.ok(due30.length >= 2, 'seed has bills maturing within 30 days');
  assert.ok(can(lco, 'lc', 'w'));
});

const EX = await import('../src/modules/commercial-export.ts');
const TD = await import('../src/modules/commercial-tenders.ts');
const FL = await import('../src/modules/commercial-fleet.ts');
const BY = await import('../src/modules/commercial-byproduct.ts');
const DP = await import('../src/modules/commercial-depot.ts');
const { regCreate, regStatus } = await import('../src/registers.ts');
const { requestApproval } = await import('../src/services.ts');
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);

test('Export: realisation deadline, scrutiny, realisation GL with FX gain and incentive', () => {
  assert.equal(EX.realisationDue('2026-01-01', 30, '2026-01-10'), '2026-02-09');
  assert.equal(EX.realisationDue('2026-01-01', 180, '2026-01-10'), '2026-05-01'); // capped by BB 120 days
  assert.equal(EX.realisationStatus({ due_date: '2026-01-01' }, '2026-01-05'), 'overdue');
  const buyer = one('SELECT id FROM reg_export_buyers LIMIT 1')!.id;
  const o = EX.createOrder({ buyer_id: buyer, product: '12 mm TMT', qty_mt: 100, price_usd: 650, port: 'Benapole land port', tenor_days: 30 }, lco);
  const scr = Object.fromEntries(EX.SCRUTINY.map((k: string) => [k, true]));
  assert.throws(() => EX.receiveLC(o.id, { lc_no: 'X', lc_bank: 'SBI', lc_amount_usd: 65000, last_ship_date: addDays(today(), 30), lc_expiry: addDays(today(), 40), scrutiny: { ...scr, [EX.SCRUTINY[0]]: false } }, lco), /scrutiny/);
  assert.throws(() => EX.receiveLC(o.id, { lc_no: 'X', lc_bank: 'SBI', lc_amount_usd: 65000, last_ship_date: addDays(today(), 30), lc_expiry: addDays(today(), 35), scrutiny: scr }, lco), /15 days/);
  EX.receiveLC(o.id, { lc_no: 'X', lc_bank: 'SBI', lc_amount_usd: 65000, last_ship_date: addDays(today(), 30), lc_expiry: addDays(today(), 50), scrutiny: scr }, lco);
  assert.throws(() => EX.shipExport(o.id, { qty_mt: 120, exp_no: 'E1', bill_of_export: 'B1', fx: 122 }, lco), /Exceeds/);
  const s = EX.shipExport(o.id, { qty_mt: 100, exp_no: 'E-T-1', bill_of_export: 'B1', fx: 122 }, lco);
  assert.throws(() => EX.claimIncentive(s.id, {}, lco), /after export proceeds/);
  EX.negotiate(s.id, 'submit', { docs: Object.fromEntries(EX.EXPORT_DOCS.map((k: string) => [k, true])) }, lco);
  EX.realise(s.id, { realised_usd: 65000, bank_charges_usd: 50, realised_fx: 123 }, lco);
  const j = one("SELECT id FROM gl_journals WHERE ref_type = 'EXP-REAL' AND ref_no = ?", s.no)!;
  near(one("SELECT credit c FROM gl_lines WHERE journal_id = ? AND account_code = '4400'", j.id)!.c, 65000, 0.01); // USD 65,000 × (123 − 122)
  const inc = EX.claimIncentive(s.id, { rate_pct: 4 }, lco);
  near(inc.claim_amount, (65000 - 50) * 123 * 0.04, 0.01);
  trialBalanced();
});

test('Tenders: BG commission, expiry state, renewal, BOQ approval SoD and LD', () => {
  assert.equal(TD.bgQuarters('2026-01-01', '2026-03-31'), 1);
  assert.equal(TD.bgQuarters('2026-01-01', '2026-04-15'), 2);
  assert.equal(TD.bgCommission(1_000_000, 0.5, '2026-01-01', '2026-12-31'), 20_000);
  assert.equal(TD.bgExpiryState(addDays(today(), 10), 'active'), 'critical');
  assert.equal(TD.bgExpiryState(addDays(today(), 25), 'active'), 'expiring');
  assert.equal(TD.bgExpiryState(addDays(today(), -1), 'active'), 'expired_unreleased');
  assert.equal(TD.bgExpiryState(addDays(today(), -1), 'released'), 'released');
  assert.equal(TD.liquidatedDamages(10_000_000, 0.5, 15, 10), 150_000); // 3 weeks
  assert.equal(TD.liquidatedDamages(10_000_000, 0.5, 400, 10), 1_000_000); // capped

  const t = regCreate('tender_tenders', { title: 'Test tender', procuring_entity: 'RHD', channel: 'e-GP (CPTU)', submission_deadline: addDays(today(), 5), qty_mt: 100, our_rate: 90000, bid_security_amt: 100000, bid_security_form: 'Bank guarantee' }, lco);
  assert.equal(t.bid_value, 9_000_000);
  assert.equal(one('SELECT deadline_alert d FROM reg_tender_tenders WHERE id = ?', t.id)!.d, addDays(today(), 5));
  assert.throws(() => regStatus('tender_tenders', t.id, 'submitted', lco), /BOQ/);
  const apr = requestApproval('tender_boq', 'reg_tender_tenders', t.id, 'BOQ', '', {}, lco);
  assert.throws(() => decideApproval(apr, 'approved', '', lco), /cannot decide|own request/);
  decideApproval(apr, 'approved', '', md);
  assert.throws(() => regStatus('tender_tenders', t.id, 'submitted', lco), /Bid security BG/);
  const bg = regCreate('tender_bgs', { bg_no: 'T/BG/1', direction: 'Issued', bg_type: 'Bid security', bank: 'Test Bank', party: 'RHD', amount: 100000, issue_date: today(), expiry_date: addDays(today(), 20), tender_id: t.id, margin_pct: 10, commission_pct_qtr: 0.5 }, lco);
  assert.equal(bg.margin_amt, 10000);
  assert.equal(bg.commission_amt, 500);
  regStatus('tender_tenders', t.id, 'submitted', lco);
  assert.equal(one('SELECT deadline_alert d FROM reg_tender_tenders WHERE id = ?', t.id)!.d, null, 'submitted tender leaves the deadline calendar');
  const r = TD.renewBG(bg.id, { new_expiry: addDays(today(), 200) }, lco);
  assert.equal(one('SELECT status FROM reg_tender_bgs WHERE id = ?', bg.id)!.status, 'renewed');
  assert.equal(r.bg_no, 'T/BG/1-R1');
  assert.equal(r.margin_amt, 10000);
  assert.ok(one("SELECT id FROM gl_journals WHERE ref_type = 'BG-RENEW' AND ref_no = ?", r.no));
  regStatus('tender_bgs', r.id, 'released', lco);
  const margin = one("SELECT ROUND(SUM(l.debit - l.credit),2) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_code = '1500' AND j.ref_no IN (?, ?)", bg.no, r.no)!.b;
  near(margin, 0, 0.01);
  trialBalanced();
});

test('Fleet: km/L theft flags, odometer, grounded vehicle and trip close', () => {
  const v = { type: '10-wheel truck' };
  const ok = FL.analyseFill(v, { odometer: 1000, date: '2026-01-01' }, 100, 1320, '2026-01-02');
  assert.equal(ok.kmpl, 3.2);
  assert.deepEqual(ok.flags, []);
  const bad = FL.analyseFill(v, { odometer: 1000, date: '2026-01-02' }, 150, 1320, '2026-01-02');
  assert.ok(bad.flags.includes('low_kmpl') && bad.flags.includes('repeat_fill_same_day'));
  near(bad.suspected_loss_l, 50, 0.01);
  assert.ok(FL.analyseFill(v, { odometer: 2000, date: '2026-01-01' }, 50, 1500, '2026-01-03').flags.includes('odometer_rollback'));
  assert.ok(FL.analyseFill(v, undefined, 450, 1500, '2026-01-03').flags.includes('over_tank_capacity'));

  const fu = u('fleet', 'fleet');
  const grounded = one("SELECT vehicle_id FROM reg_fleet_documents WHERE status = 'valid' AND expiry_date < ?", today());
  const drv = one("SELECT id FROM reg_fleet_drivers WHERE status = 'active' AND licence_expiry > ? LIMIT 1", today())!.id;
  if (grounded) assert.throws(() => FL.openTrip({ vehicle_id: grounded.vehicle_id, driver_id: drv, route: 'Sitakunda → Feni', odo_out: 999999 }, fu), /cannot leave/);
  const veh = all(`SELECT v.* FROM vehicles v WHERE ownership = 'Own' AND NOT EXISTS (SELECT 1 FROM reg_fleet_documents d WHERE d.vehicle_id = v.id AND d.status = 'valid' AND d.expiry_date < ?)
    AND NOT EXISTS (SELECT 1 FROM fleet_trips t WHERE t.vehicle_id = v.id AND t.status = 'open')`, today())[0];
  const last = FL.lastOdometer(veh.id);
  assert.throws(() => FL.openTrip({ vehicle_id: veh.id, driver_id: drv, route: 'Sitakunda → Feni', odo_out: last - 10 }, fu), /below the last/);
  assert.throws(() => FL.openTrip({ vehicle_id: veh.id, driver_id: drv, route: 'Sitakunda → Feni', odo_out: last, load_mt: 99 }, fu), /Overload/);
  const t = FL.openTrip({ vehicle_id: veh.id, driver_id: drv, route: 'Sitakunda → Feni', odo_out: last, load_mt: 15, fuel_l: 80 }, fu);
  const c = FL.closeTrip(t.id, { odo_in: last + 200, tolls: 300, allowance: 900, other_exp: 100 }, fu);
  assert.equal(c.distance_km, 200);
  assert.ok(c.flags.includes('route_deviation')); // 200 km vs 144 km standard round trip
  assert.ok(one("SELECT id FROM gl_journals WHERE ref_type = 'FLT-TRIP' AND ref_no = ?", t.no));
  const p = FL.vehiclePnl(addDays(today(), -30), today()).find((x: any) => x.id === veh.id)!;
  near(p.cost, p.fuel + p.trip_exp + p.workshop + p.fines, 0.01);
  trialBalanced();
});

test('By-products: norm deviation, auction with EMD, delivery stock/VAT and EMD adjustment', () => {
  assert.equal(BY.normCheck(130, 0.12, 1000, 20).abnormal, false);
  assert.equal(BY.normCheck(160, 0.12, 1000, 20).deviation_pct, 33.33);
  assert.equal(BY.normCheck(160, 0.12, 1000, 20).abnormal, true);
  const item = one("SELECT * FROM byp_items WHERE code = 'SLAG'")!;
  const a = BY.createAuction({ item_id: item.id, qty: 100, reserve_price: 1000, emd_pct: 10, closing_date: addDays(today(), 3) }, lco);
  assert.throws(() => BY.placeBid(a.id, { bidder: 'Low', phone: '0170', rate: 1200, emd_amount: 5000 }, lco), /EMD must be/);
  BY.placeBid(a.id, { bidder: 'A', phone: '0171', rate: 1200 }, lco);
  BY.placeBid(a.id, { bidder: 'B', phone: '0172', rate: 1100 }, lco);
  assert.throws(() => BY.placeBid(a.id, { bidder: 'a', phone: '0173', rate: 1300 }, lco), /already bid/);
  const so = BY.awardAuction(a.id, lco);
  assert.equal(so.buyer, 'A');
  assert.equal(so.emd_held, 12000);
  assert.equal(one("SELECT status FROM byp_bids WHERE auction_id = ? AND bidder = 'B'", a.id)!.status, 'refunded');
  const stock0 = BY.stockOf(item.id);
  assert.throws(() => BY.deliver(so.id, { qty: 106, vehicle_no: 'X' }, lco), /Exceeds/);
  const inv = BY.deliver(so.id, { qty: 100, vehicle_no: 'X' }, lco);
  near(BY.stockOf(item.id), stock0 - 100, 0.001);
  assert.equal(inv.amount, 120000);
  assert.equal(inv.vat, 18000);
  const after = BY.collect(so.id, {}, lco);
  assert.equal(after.collected, 138000);
  assert.equal(after.emd_held, 0);
  assert.equal(after.status, 'paid');
  const d2 = one("SELECT * FROM byp_items WHERE code = 'DRUM'")!;
  assert.throws(() => BY.createSale({ item_id: d2.id, buyer: 'X', qty: 10, rate: 100 }, lco), /auction/);
  trialBalanced();
});

test('Depot: unit conversion, POS stock & payment checks, cash closing variance, replenishment, SoD on transfer', () => {
  const p12 = one('SELECT * FROM products WHERE size_mm = 12')!;
  near(DP.toKg(p12, 'piece', 10), 0.888 * 12 * 10, 0.001);
  near(DP.toKg(p12, 'bundle', 1), 0.888 * 12 * p12.pcs_per_bundle, 0.01);
  assert.deepEqual(DP.cashVariance({ opening: 20000, cash_sales: 50000, cash_expenses: 1000, deposit: 60000, counted: 8500 }), { expected: 9000, variance: -500 });
  assert.equal(DP.replenishQty(1000, 3000, 0, 2000).bundles, 5); // cover 3 d < 6 → (12 × 1000 − 3000) / 2000 → 5 bundles
  assert.equal(DP.replenishQty(100, 3000, 0, 2000).bundles, 0);

  const dhk = one("SELECT * FROM depot_depots WHERE code = 'DHK1'")!, bog = one("SELECT * FROM depot_depots WHERE code = 'BOG1'")!;
  const mgr = u('depot', 'depot');
  assert.throws(() => DP.posSale({ depot_id: bog.id, mode: 'Cash', lines: [{ product_id: p12.id, unit: 'piece', qty: 1 }] }, mgr), /not assigned/);
  assert.throws(() => DP.createTransfer({ depot_id: dhk.id, vehicle_no: 'X', lines: [{ product_id: p12.id, bundles: 1 }] }, mgr), /factory dispatch/);
  const disp = u('dispatch', 'dispatch');
  const tr = DP.createTransfer({ depot_id: dhk.id, vehicle_no: 'TEST-1', lines: [{ product_id: p12.id, bundles: 1 }] }, disp);
  assert.throws(() => DP.receiveTransfer(tr.id, {}, { username: 'dispatch', role: 'sales_head' }), /Segregation/);
  const line = one('SELECT * FROM depot_transfer_lines WHERE transfer_id = ?', tr.id)!;
  const before = DP.depotStock(dhk.id, p12.id);
  const rec = DP.receiveTransfer(tr.id, { received: { [line.id]: line.kg_sent - 20 } }, mgr);
  near(rec.shortage_kg, 20, 0.001);
  near(DP.depotStock(dhk.id, p12.id) - before, line.kg_sent - 20, 0.001);

  assert.throws(() => DP.posSale({ depot_id: dhk.id, mode: 'bKash', lines: [{ product_id: p12.id, unit: 'piece', qty: 2 }] }, mgr), /transaction ID/);
  assert.throws(() => DP.posSale({ depot_id: dhk.id, mode: 'Cash', lines: [{ product_id: p12.id, unit: 'piece', qty: 1.5 }] }, mgr), /whole/);
  assert.throws(() => DP.posSale({ depot_id: dhk.id, mode: 'Cash', lines: [{ product_id: p12.id, unit: 'kg', qty: DP.depotStock(dhk.id, p12.id) + 1 }] }, mgr), /Not enough/);
  const s0 = DP.depotStock(dhk.id, p12.id);
  const sale = DP.posSale({ depot_id: dhk.id, mode: 'Cash', tendered: 100000, lines: [{ product_id: p12.id, unit: 'piece', qty: 10 }] }, mgr);
  near(DP.depotStock(dhk.id, p12.id), s0 - 106.56, 0.001);
  near(sale.subtotal, 106.56 * DP.retailPrice(dhk, p12), 0.01);
  near(sale.total, Math.round(sale.subtotal * 1.15), 0.01);
  assert.equal(sale.change_due, 100000 - sale.total);
  const sale2 = DP.posSale({ depot_id: dhk.id, mode: 'Nagad', pay_ref: 'NG-T-1', lines: [{ product_id: p12.id, unit: 'kg', qty: 50 }] }, mgr);
  assert.throws(() => DP.posSale({ depot_id: dhk.id, mode: 'Nagad', pay_ref: 'NG-T-1', lines: [{ product_id: p12.id, unit: 'kg', qty: 5 }] }, mgr), /already used/);
  DP.voidSale(sale2.id, 'Customer cancelled', mgr);

  const fig = one(`SELECT COALESCE(SUM(CASE WHEN mode='Cash' THEN total END),0) cash FROM depot_sales WHERE depot_id = ? AND date = ? AND status = 'paid'`, dhk.id, today())!;
  const prev = one('SELECT counted_cash - bank_deposit o FROM depot_closings WHERE depot_id = ? AND date < ? ORDER BY date DESC LIMIT 1', dhk.id, today());
  const exp = one("SELECT COALESCE(SUM(amount),0) a FROM depot_expenses WHERE depot_id = ? AND date = ? AND paid_from = 'Cash'", dhk.id, today())!.a;
  const expected = (prev?.o ?? dhk.cash_float) + fig.cash - exp;
  assert.throws(() => DP.closeDay({ depot_id: dhk.id, counted_cash: expected - 1000, bank_deposit: 0 }, mgr), /reason/);
  const c = DP.closeDay({ depot_id: dhk.id, counted_cash: expected - 1000, bank_deposit: 10000, deposit_ref: 'SLIP-1', reason: 'Short — under investigation' }, mgr);
  near(c.variance, -1000, 0.01);
  near(c.expected_cash, expected, 0.01);
  assert.ok(one("SELECT id FROM gl_journals WHERE ref_type = 'DEPOT-DAY' AND ref_no = ?", `DHK1/${today()}`));
  assert.throws(() => DP.posSale({ depot_id: dhk.id, mode: 'Cash', lines: [{ product_id: p12.id, unit: 'piece', qty: 1 }] }, mgr), /already closed/);
  assert.ok(Array.isArray(DP.replenishment()));
  for (const r of DP.depotPnl(addDays(today(), -29), today())) near(r.net_profit, r.gross_margin - r.expenses - r.freight + r.cash_variance, 0.05);
  trialBalanced();
  assert.equal(verifyAuditChain().ok, true);
});
