// End-to-end business flows against a fresh in-memory database, exercising the services the API uses.
process.env.ISPAT_DB = ':memory:';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { migrate, one, all, verifyAuditChain } = await import('../src/db.ts');
const { seed } = await import('../src/seed.ts');
const S = await import('../src/services.ts');
migrate();
seed();

const u = (username: string, role: string) => ({ username, role });
const gate = u('gate', 'gate'), wb = u('wb', 'weighbridge'), grader = u('grader', 'grader'), planthead = u('planthead', 'plant_head');
const qc = u('qc', 'qc'), dodesk = u('dodesk', 'sales_admin'), accounts = u('accounts', 'accounts'), dispatch = u('dispatch', 'dispatch');

test('local scrap: gate → gross → grading → tare → MRR, stock and supplier bill', () => {
  const v = one("SELECT * FROM vendors WHERE code = 'V-006'")!;
  const before = S.stockBalance('scrap', 'LOCAL');
  const ge = S.gateIn({ purpose: 'scrap', vehicle_no: 'TEST-TA 11-0001', vendor_id: v.id, supplier_weight_kg: 20000 }, gate);
  assert.throws(() => S.gradeLoad(ge.id, { lines: [], radiation_ok: true }, grader), /weighed in/);
  S.captureWeighment(ge.id, 'WB-1', wb);
  assert.throws(() => S.captureWeighment(ge.id, 'WB-1', wb), /Grade the load/);
  assert.throws(() => S.gateOut(ge.id, gate), /blocked/);
  const local = one("SELECT id FROM scrap_grades WHERE code = 'LOCAL'")!.id;
  S.gradeLoad(ge.id, { radiation_ok: true, lines: [{ scrap_grade_id: local, pct: 100, moisture_pct: 2, dust_pct: 1 }] }, grader);
  S.captureWeighment(ge.id, 'WB-1', wb);
  const rc = one('SELECT * FROM scrap_receipts WHERE gate_entry_id = ?', ge.id)!;
  assert.equal(rc.status, 'posted');
  assert.ok(Math.abs(rc.accepted_kg - rc.net_kg * 0.97) < 1, 'accepted = net − 3%');
  assert.ok(Math.abs(S.stockBalance('scrap', 'LOCAL') - before - rc.accepted_kg) < 1);
  assert.equal(one('SELECT credit FROM ap_ledger WHERE doc_no = ?', rc.no)!.credit, rc.amount);
  S.gateOut(ge.id, gate);
});

test('manual weight needs approval by someone else', () => {
  const v = one("SELECT * FROM vendors WHERE code = 'V-005'")!;
  const ge = S.gateIn({ purpose: 'scrap', vehicle_no: 'TEST-TA 11-0002', vendor_id: v.id }, gate);
  const w = S.manualWeighment(ge.id, 30000, 'Indicator fault', 'WB-1', wb);
  assert.equal(w.status, 'pending_approval');
  assert.equal(S.liveReading(ge.id).ready, false, 'no further weighing while pending');
  const a = one("SELECT * FROM approvals WHERE ref_table = 'weighments' AND ref_id = ?", w.id)!;
  assert.throws(() => S.decideApproval(a.id, 'approved', '', u('wb', 'plant_head')), /own request/);
  assert.throws(() => S.decideApproval(a.id, 'approved', '', dispatch), /cannot decide/);
  S.decideApproval(a.id, 'approved', 'ok', planthead);
  assert.equal(one('SELECT status FROM gate_entries WHERE id = ?', ge.id)!.status, 'weighed_in');
});

test('radiation alarm rejects the load without stock', () => {
  const v = one("SELECT * FROM vendors WHERE code = 'V-001'")!;
  const ge = S.gateIn({ purpose: 'scrap', vehicle_no: 'TEST-TA 11-0003', vendor_id: v.id }, gate);
  S.captureWeighment(ge.id, 'WB-1', wb);
  const r = S.gradeLoad(ge.id, { radiation_ok: false, lines: [] }, grader);
  assert.deepEqual(r, { rejected: true });
  S.gateOut(ge.id, gate);
});

test('QC fail blocks bundles; re-test pass releases them', () => {
  const p = one('SELECT b.heat_id, b.size_mm FROM bundles b WHERE status = ? LIMIT 1', 'qc_hold')!;
  const r1 = S.recordQcTest({ heat_id: p.heat_id, size_mm: p.size_mm, ys: 480, uts: 620, elongation: 18, agt: 10, bend_ok: true, rebend_ok: true }, qc);
  assert.equal(r1.result, 'fail');
  assert.equal(one("SELECT COUNT(*) n FROM bundles WHERE heat_id = ? AND size_mm = ? AND status = 'qc_hold'", p.heat_id, p.size_mm)!.n, 0);
  const r2 = S.recordQcTest({ heat_id: p.heat_id, size_mm: p.size_mm, ys: 545, uts: 700, elongation: 18, agt: 10, bend_ok: true, rebend_ok: true }, qc);
  assert.equal(r2.result, 'pass');
  assert.equal(one("SELECT COUNT(*) n FROM bundles WHERE heat_id = ? AND size_mm = ? AND status = 'blocked'", p.heat_id, p.size_mm)!.n, 0);
});

test('dealer order-to-cash: deposit → verify (SoD) → DO → dispatch → Mushak 6.3 → gate out', () => {
  const c = one("SELECT * FROM customers WHERE type = 'Dealer' AND credit_limit = 0 LIMIT 1")!;
  const size = one("SELECT size_mm, COUNT(*) n FROM bundles WHERE status = 'released' GROUP BY size_mm ORDER BY n DESC LIMIT 1")!.size_mm;
  const p = one('SELECT * FROM products WHERE size_mm = ?', size)!;
  const bdl = (p.pcs_per_bundle * p.kg_per_m * 12) / 1000;
  const qty = Math.ceil(bdl * 2 * 10) / 10;
  const value = qty * S.priceFor(p.id, c.zone)! * 1.15;
  const bal = S.creditPosition(c.id);
  if (bal.available < value) {
    const rc = S.createReceipt({ customer_id: c.id, amount: Math.ceil(value - bal.available) + 1000, mode: 'Bank deposit' }, dodesk)!;
    assert.throws(() => S.verifyReceipt(rc.id, true, u('dodesk', 'accounts')), /cannot verify/);
    S.verifyReceipt(rc.id, true, accounts);
  }
  const o = S.createDO({ customer_id: c.id, lines: [{ product_id: p.id, qty_mt: qty }] }, dodesk);
  assert.equal(o.status, 'approved');
  const d = S.allocateTruck({ do_id: o.id, vehicle_no: 'TEST-DA 12-0004' }, dispatch)!;
  assert.throws(() => S.loadBundle(d.id, 'x', dispatch), /tare/);
  S.captureWeighment(d.gate_entry_id, 'WB-2', wb);
  const wrong = one("SELECT bundle_no FROM bundles WHERE status = 'released' AND size_mm != ? LIMIT 1", size);
  if (wrong) assert.throws(() => S.loadBundle(d.id, wrong.bundle_no, dispatch), /Wrong size/);
  const picks = all("SELECT bundle_no FROM bundles WHERE status = 'released' AND size_mm = ? ORDER BY produced_at LIMIT 3", size);
  S.loadBundle(d.id, picks[0].bundle_no, dispatch);
  S.loadBundle(d.id, picks[1].bundle_no, dispatch);
  assert.throws(() => S.loadBundle(d.id, picks[2].bundle_no, dispatch), /Excess load/);
  S.finishLoading(d.id, dispatch);
  const ge = one('SELECT * FROM gate_entries WHERE id = ?', d.gate_entry_id)!;
  assert.throws(() => S.gateOut(ge.id, gate), /blocked/);
  S.captureWeighment(d.gate_entry_id, 'WB-2', wb);
  const done = one('SELECT * FROM dispatches WHERE id = ?', d.id)!;
  assert.equal(done.status, 'completed');
  assert.match(done.mushak_no, /^M63\/CTG\/\d{4}-\d{2}\//);
  assert.ok(Math.abs(done.vat_amount - done.amount * 0.15) < 0.02);
  assert.equal(one('SELECT status FROM delivery_orders WHERE id = ?', o.id)!.status, 'completed');
  assert.equal(one('SELECT debit FROM ar_ledger WHERE doc_no = ?', done.mushak_no)!.debit, Math.round((done.amount + done.vat_amount) * 100) / 100);
  S.gateOut(ge.id, gate);
});

test('credit check blocks DO without reason and routes override to Head of Sales', () => {
  const c = one("SELECT * FROM customers WHERE type = 'Dealer' AND credit_limit > 0 ORDER BY credit_limit LIMIT 1")!;
  const p = one('SELECT id FROM products WHERE size_mm = 12')!;
  const qty = Math.ceil((S.creditPosition(c.id).available + 5e6) / 80000);
  assert.throws(() => S.createDO({ customer_id: c.id, lines: [{ product_id: p.id, qty_mt: qty }] }, dodesk), /Credit check failed/);
  const o = S.createDO({ customer_id: c.id, lines: [{ product_id: p.id, qty_mt: qty }], credit_reason: 'Festival stock' }, dodesk);
  assert.equal(o.status, 'pending_approval');
  const a = one("SELECT * FROM approvals WHERE ref_table = 'delivery_orders' AND ref_id = ?", o.id)!;
  S.decideApproval(a.id, 'approved', 'ok', u('saleshead', 'sales_head'));
  assert.equal(one('SELECT credit_override FROM delivery_orders WHERE id = ?', o.id)!.credit_override, 1);
});

test('stock never negative and audit chain intact', () => {
  assert.equal(one('SELECT COUNT(*) n FROM (SELECT SUM(qty_in_kg - qty_out_kg) b FROM stock_ledger GROUP BY kind, ref_key HAVING b < -1)')!.n, 0);
  assert.deepEqual(verifyAuditChain(), { ok: true });
});
