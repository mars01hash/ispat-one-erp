// Finance group (GL, VAT, fixed assets, costing, documents, legal, internal audit) against a fresh in-memory database.
process.env.ISPAT_DB = ':memory:';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { migrate, one, all, run, verifyAuditChain } = await import('../src/db.ts');
await import('../src/gl.ts');
const { seed } = await import('../src/seed.ts');
const { seedModules } = await import('../src/modules.ts');
// Load only the finance plug-ins (same steps as modules.loadModules) so other teams' work-in-progress modules cannot break this suite.
async function loadFinanceModules() {
  const { readdirSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { MODULE_DEFS } = await import('../src/modules.ts');
  const { registerModuleAccess, APPROVERS } = await import('../src/auth.ts');
  const { db } = await import('../src/db.ts');
  const dir = resolve(import.meta.dirname, '../src/modules');
  for (const f of readdirSync(dir).filter((f) => /^finance-.*\.ts$/.test(f) || (process.env.FIN_ALL_MODULES && f.endsWith('.ts'))).sort()) {
    const m = (await import(pathToFileURL(resolve(dir, f)).href)).default;
    for (const d of Array.isArray(m) ? m : [m]) MODULE_DEFS.push(d);
  }
  MODULE_DEFS.sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  for (const m of MODULE_DEFS) { registerModuleAccess(m.id, m.access ?? {}, m.roles ?? {}); Object.assign(APPROVERS, m.approvers ?? {}); if (m.schema) db.exec(m.schema); m.init?.(); }
}

const S = await import('../src/services.ts');
migrate();
await loadFinanceModules();
seed();
const t0 = Date.now();
seedModules();
const seedMs = Date.now() - t0;
const GL = await import('../src/modules/finance-gl.ts');

const u = (username: string, role: string) => ({ username, role });
const accounts = u('accounts', 'accounts'), cfo = u('cfo', 'fin_controller'), md = u('md', 'md');
const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;
const today = one("SELECT date('now', '+6 hours') d")!.d as string;

test('module seed is fast', () => {
  assert.ok(seedMs < 8000, `module seeds took ${seedMs} ms`);
});

test('GL auto-posting covers core documents and is idempotent', () => {
  const n = one('SELECT COUNT(*) n FROM gl_journals')!.n;
  const mrr = one("SELECT COUNT(*) n FROM scrap_receipts WHERE status = 'posted' AND amount > 0")!.n;
  assert.equal(one("SELECT COUNT(*) n FROM gl_journals WHERE ref_type = 'MRR'")!.n, mrr, 'one journal per MRR');
  assert.equal(one("SELECT COUNT(*) n FROM gl_journals WHERE ref_type = 'DISPATCH'")!.n, one("SELECT COUNT(*) n FROM dispatches WHERE status = 'completed' AND amount > 0")!.n);
  assert.equal(one("SELECT COUNT(*) n FROM gl_journals WHERE ref_type = 'RECEIPT'")!.n, one("SELECT COUNT(*) n FROM receipts WHERE status = 'verified'")!.n);
  assert.equal(one("SELECT COUNT(*) n FROM gl_journals WHERE ref_type = 'HEAT'")!.n, one('SELECT COUNT(*) n FROM heats')!.n);
  const r = GL.syncGl();
  assert.deepEqual(r.posted, {}, 'second sync posts nothing');
  assert.equal(r.errors.length, 0, r.errors.join('; '));
  assert.equal(one('SELECT COUNT(*) n FROM gl_journals')!.n, n);
  // every journal balances
  const bad = all('SELECT journal_id, ROUND(SUM(debit) - SUM(credit), 2) d FROM gl_lines GROUP BY journal_id HAVING ABS(d) > 0.05');
  assert.equal(bad.length, 0);
});

test('dispatch journal: AR = sales + VAT, COGS at stock-ledger cost', () => {
  const d = one("SELECT * FROM dispatches WHERE status = 'completed' ORDER BY id DESC LIMIT 1")!;
  const j = one("SELECT * FROM gl_journals WHERE ref_type = 'DISPATCH' AND ref_no = ?", d.no)!;
  const l = (acc: string) => one('SELECT COALESCE(SUM(debit),0) dr, COALESCE(SUM(credit),0) cr FROM gl_lines WHERE journal_id = ? AND account_code = ?', j.id, acc)!;
  assert.ok(near(l('1200').dr, d.amount + d.vat_amount));
  assert.ok(near(l('4100').cr, d.amount));
  assert.ok(near(l('2200').cr, d.vat_amount));
  const cogs = one("SELECT SUM(qty_out_kg * rate_per_mt) / 1000.0 v FROM stock_ledger WHERE doc_type = 'DSP' AND doc_no = ?", d.no)!.v;
  assert.ok(near(l('5100').dr, cogs) && near(l('1320').cr, cogs));
});

test('GL receivables agree with the AR sub-ledger for invoices and receipts', () => {
  // Only core dispatch invoices and verified receipts (other modules may add their own AR documents and journals).
  const sub = one(`SELECT SUM(debit) - SUM(credit) b FROM ar_ledger WHERE (doc_type = 'Invoice' AND doc_no IN (SELECT mushak_no FROM dispatches WHERE status = 'completed'))
    OR (doc_type = 'Receipt' AND doc_no IN (SELECT no FROM receipts WHERE status = 'verified'))`)!.b;
  const gl = one("SELECT SUM(l.debit - l.credit) b FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_code = '1200' AND j.ref_type IN ('DISPATCH','RECEIPT')")!.b;
  assert.ok(near(sub, gl, 5), `AR sub-ledger ${sub} vs GL ${gl}`);
});

test('trial balance balances and balance sheet balances (assets = liabilities + equity incl. profit)', () => {
  const tb = GL.trialBalanceReport('2000-01-01', '9999-12-31');
  assert.ok(tb.balanced, JSON.stringify(tb.totals));
  for (const asof of [today, one('SELECT MIN(date) d FROM gl_journals')!.d]) {
    const bs = GL.balanceSheet(asof);
    assert.ok(bs.balanced, `BS ${asof} difference ${bs.difference}`);
    assert.ok(near(bs.totals.assets, bs.totals.liabilities + bs.totals.equity));
  }
  const pl = GL.profitAndLoss('2000-01-01', today);
  assert.ok(pl.totals.revenue > 0 && pl.totals.cogs > 0);
  const cf = GL.cashFlow(`${today.slice(0, 7)}-01`, today);
  assert.ok(cf.reconciles, 'cash flow reconciles to the movement in cash');
});

test('manual JV: maker cannot approve, approver posts, reversal, period lock', () => {
  const jv = GL.createJv({ date: today, narration: 'Test accrual', lines: [{ account_code: '5810', debit: 1000, cost_center: 'ADMIN' }, { account_code: '2500', credit: 1000 }] }, accounts);
  assert.equal(jv.status, 'pending');
  assert.throws(() => GL.createJv({ date: today, narration: 'x', lines: [{ account_code: '5810', debit: 10 }, { account_code: '2500', credit: 9 }] }, accounts), /not balanced/);
  assert.throws(() => GL.decideJv(jv.id, 'approved', '', accounts), /role|own/i);
  assert.throws(() => GL.decideJv(jv.id, 'approved', '', u('accounts', 'fin_controller')), /own request|maker/i);
  GL.decideJv(jv.id, 'approved', 'ok', cfo);
  const posted = one('SELECT * FROM gl_jv WHERE id = ?', jv.id)!;
  assert.equal(posted.status, 'posted');
  const j = one("SELECT * FROM gl_journals WHERE ref_type = 'MJV' AND ref_no = ?", posted.no)!;
  const rev = GL.reverseJournal(j.id, { reason: 'posted to wrong account' }, accounts);
  assert.equal(one('SELECT reversed_by FROM gl_journals WHERE id = ?', j.id)!.reversed_by, rev.id);
  assert.throws(() => GL.reverseJournal(j.id, { reason: 'again' }, accounts), /already reversed/);
  const heat = one("SELECT id FROM gl_journals WHERE ref_type = 'HEAT' LIMIT 1")!;
  assert.throws(() => GL.reverseJournal(heat.id, { reason: 'x' }, accounts), /source document/);
  // Period lock: an older period is locked by the seed; posting into it fails.
  const locked = one('SELECT period FROM gl_period_locks ORDER BY period LIMIT 1');
  if (locked) assert.throws(() => GL.createJv({ date: `${locked.period}-15`, narration: 'late', lines: [{ account_code: '5810', debit: 5 }, { account_code: '1110', credit: 5 }] }, accounts), /closed/);
  const p = '2020-01';
  GL.lockPeriod(p, cfo);
  assert.throws(() => GL.createJv({ date: '2020-01-10', narration: 'x', lines: [{ account_code: '5810', debit: 5 }, { account_code: '1110', credit: 5 }] }, accounts), /closed/);
  assert.throws(() => GL.unlockPeriod(p, 'fix', accounts), /controller/);
  GL.unlockPeriod(p, 'test cleanup', cfo);
});

test('bank reconciliation: imported statement mostly auto-matches', () => {
  const st = one('SELECT * FROM gl_bank_statements ORDER BY id LIMIT 1')!;
  const rec = GL.reconciliation(st.id);
  assert.ok(rec.summary.matched >= rec.summary.lines - 3, JSON.stringify(rec.summary));
  assert.ok(rec.summary.unmatched_bank >= 2, 'bank charges and unidentified deposit stay open');
  const csv = `Date,Description,Reference,Amount\n${today},TEST,REF-X,123.45`;
  const r = GL.importStatement({ bank: 'Test', csv }, accounts);
  assert.equal(r.lines, 1);
  assert.equal(r.matched, 0);
});

const VAT = await import('../src/modules/finance-vat.ts');
const FA = await import('../src/modules/finance-assets.ts');
const CO = await import('../src/modules/finance-costing.ts');
const DOC = await import('../src/modules/finance-docs.ts');
const IA = await import('../src/modules/finance-audit.ts');
const { regCreate } = await import('../src/registers.ts');
const vatU = u('vat', 'vat_officer');
const lastP = (() => { const [y, m] = today.slice(0, 7).split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); })();

test('VAT: registers from transactions, 9.1 filed for last month and locked, draft this month', () => {
  const s = VAT.salesRegister(`${lastP}-01`, `${lastP}-31`);
  assert.ok(s.totals.count > 0 && s.totals.vat > 0);
  const p = VAT.purchaseRegister(`${lastP}-01`, `${lastP}-31`);
  assert.ok(p.rows.some((r: any) => r.source === 'MRR') && p.rows.some((r: any) => r.source === 'Purchase invoice'));
  const filed = one('SELECT * FROM vat_returns WHERE period = ?', lastP)!;
  assert.equal(filed.status, 'submitted');
  assert.ok(near(filed.output_vat, s.totals.vat));
  assert.ok(one("SELECT id FROM gl_journals WHERE ref_type = 'VAT-91' AND ref_no = ?", lastP));
  assert.throws(() => VAT.build91(lastP, vatU), /locked/);
  assert.throws(() => VAT.createNote({ type: 'credit', date: `${lastP}-28`, party_id: 1, value: 100, reason: 'late' }, vatU), /submitted|closed/);
  assert.equal(one('SELECT status FROM vat_returns WHERE period = ?', today.slice(0, 7))!.status, 'draft');
  const csv = VAT.export91(lastP, 'csv');
  assert.match(csv.body, /S-STD/);
  assert.equal(JSON.parse(VAT.export91(lastP, 'json').body).layout, 'ISPATONE-MUSHAK-9.1/v1');
});

test('VAT: vendor payment deducts VDS/TDS at configured rates and issues 6.6', () => {
  const v = one('SELECT v.id FROM ap_ledger a JOIN vendors v ON v.id = a.vendor_id GROUP BY v.id HAVING SUM(credit - debit) > 200000 LIMIT 1')!;
  run("UPDATE vat_rules SET rate_pct = 4 WHERE code = 'VDS_SUPPLY'");
  const pay = VAT.createPayment({ date: today, vendor_id: v.id, gross: 100000, vds_rule: 'VDS_SUPPLY', tds_rule: 'TDS_GOODS' }, accounts);
  assert.equal(pay.vds_amount, 4000);
  assert.equal(pay.tds_amount, (100000 * one("SELECT rate_pct FROM vat_rules WHERE code = 'TDS_GOODS'")!.rate_pct) / 100);
  assert.ok(pay.cert_no);
  assert.equal(pay.net_paid, 100000 - pay.vds_amount - pay.tds_amount);
  assert.throws(() => VAT.createPayment({ date: today, vendor_id: v.id, gross: 1e12 }, accounts), /payable/);
});

test('fixed assets: depreciation runs posted, guarded, disposal books gain/loss', () => {
  const runs = all('SELECT * FROM fa_dep_runs ORDER BY period');
  assert.ok(runs.length >= 2);
  const n = one('SELECT COUNT(*) n FROM fa_assets')!.n;
  assert.ok(n >= 15 && n <= 25, `${n} assets`);
  assert.throws(() => FA.runDepreciation(runs[0].period, accounts), /already|later|closed/);
  const last = runs[runs.length - 1];
  const j = one("SELECT * FROM gl_journals WHERE ref_type = 'FA-DEP' AND ref_no = ?", last.period)!;
  assert.ok(near(one("SELECT SUM(credit) c FROM gl_lines WHERE journal_id = ? AND account_code = '1650'", j.id)!.c, last.total));
  const a = FA.createAsset({ name: 'Test laptop', category: 'IT', cost: 120000, acquired_on: today }, accounts);
  const d = FA.disposeAsset(a.id, { date: today, proceeds: 100000, reason: 'test' }, accounts);
  assert.equal(d.gain, -20000);
  assert.ok(one("SELECT l.id FROM gl_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE j.ref_type = 'FA-DISP' AND j.ref_no = ? AND l.account_code = '5820'", a.no));
  assert.ok(one("SELECT id FROM fa_projects WHERE status = 'capitalised'") && one("SELECT id FROM fa_projects WHERE status = 'open'"));
});

test('costing: variance decomposes (price + quantity = total) and simulator responds to inputs', () => {
  const v = CO.variance(lastP);
  assert.ok(v.melt.lines.length && v.mill.lines.length);
  for (const st of [v.melt, v.mill]) for (const l of st.lines) assert.ok(near(l.price_var + l.qty_var, l.total_var, 2), l.element);
  const base = CO.simulate({});
  const dear = CO.simulate({ scrap_price_local: base.inputs.scrap_price_local + 5000 });
  assert.ok(dear.rebar_cost_per_mt > base.rebar_cost_per_mt && dear.margin_per_mt < base.margin_per_mt);
  assert.ok(CO.simulate({ melt_yield_pct: base.inputs.melt_yield_pct + 2 }).billet_cost_per_mt < base.billet_cost_per_mt);
});

test('documents: type and size checks, versioning; approval matrix enforces JV bands', () => {
  const ok = Buffer.from('a,b\n1,2\n').toString('base64');
  const f1 = DOC.attach({ entity: 'fa_assets', entity_id: 1, title: 'Invoice', filename: 'inv.csv', mime: 'text/csv', data: ok }, accounts);
  const f2 = DOC.attach({ entity: 'fa_assets', entity_id: 1, title: 'Invoice', filename: 'inv.csv', mime: 'text/csv', data: ok }, accounts);
  assert.equal(f2.version, f1.version + 1);
  assert.throws(() => DOC.attach({ entity: 'fa_assets', entity_id: 1, filename: 'x.exe', data: ok }, accounts), /not allowed/);
  assert.throws(() => DOC.attach({ entity: 'fa_assets', entity_id: 1, filename: 'x.pdf', mime: 'application/pdf', data: ok }, accounts), /not a valid/);
  assert.throws(() => DOC.attach({ entity: 'fa_assets', entity_id: 1, filename: 'x.txt', data: Buffer.alloc(DOC.MAX_BYTES + 1, 65).toString('base64') }, accounts), /limit/);
  const big = GL.createJv({ date: today, narration: 'Large accrual', lines: [{ account_code: '5810', debit: 60_00_000 }, { account_code: '2500', credit: 60_00_000 }] }, accounts);
  assert.throws(() => GL.decideJv(big.id, 'approved', '', cfo), /matrix/i);
  GL.decideJv(big.id, 'approved', 'ok', md);
  assert.equal(one('SELECT status FROM gl_jv WHERE id = ?', big.id)!.status, 'posted');
});

test('legal & audit: registers seeded; whistle-blower stores no identity; SoD finds conflicts', () => {
  assert.ok(one('SELECT COUNT(*) n FROM reg_legal_cases')!.n >= 5);
  assert.ok(one('SELECT COUNT(*) n FROM reg_legal_insurance')!.n >= 4);
  assert.ok(one('SELECT COUNT(*) n FROM reg_ia_findings WHERE action_due IS NOT NULL')!.n >= 5);
  const r = IA.whistleIntake({ category: 'Fraud / theft', description: 'Diesel is siphoned from pool vehicles every Friday night.' });
  const row = one('SELECT * FROM ia_whistle WHERE case_code = ?', r.case_code)!;
  assert.ok(!Object.values(row).some((v) => typeof v === 'string' && /accounts|auditor|admin/.test(v)), 'no username stored');
  assert.notEqual(row.pin_hash, r.pin);
  const sod = IA.sodCheck();
  const jv = sod.rules.find((x: any) => x.code === 'JV-MAKE-CHECK')!;
  assert.ok(jv.roles.some((x: any) => x.role === 'fin_controller'));
  assert.equal(sod.evidence.find((e: any) => e.control.startsWith('Journal voucher'))!.count, 0);
  assert.throws(() => regCreate('ia_findings', { title: 'x' }, u('auditor', 'auditor')), /required/);
});

test('balance sheet still balances after all postings; audit chain intact', () => {
  GL.syncGl();
  assert.ok(GL.balanceSheet('9999-12-31').balanced);
  assert.ok(GL.trialBalanceReport('2000-01-01', '9999-12-31').balanced);
  assert.ok(verifyAuditChain().ok);
  assert.ok(typeof S.stockBalance === 'function');
});
