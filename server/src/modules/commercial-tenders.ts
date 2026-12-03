// Module 32 — Tenders, e-GP & Bank Guarantees.
// Tender register with submission deadlines (calendar), BOQ pricing approval before submission (segregation of duties),
// bid security, award → contract with LD and retention, bank-guarantee register (issued & received) with margin,
// quarterly commission, expiry alerts, renewal and release, and win/loss analysis.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister, regCreate, regStatus, regUpdate } from '../registers.ts';
import { all, one, run, audit, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { postJournal } from '../gl.ts';
import { requestApproval, approvalEffects, decideApproval } from '../services.ts';
import { r2, who, pid, numIn, isoDate, addDays, daysBetween, must, type CUser } from './commercial-common.ts';

/** Number of commission quarters a BG is charged for (any part-quarter counts as a full quarter). */
export const bgQuarters = (issue: string, expiry: string) => Math.max(1, Math.ceil(daysBetween(issue, expiry) / 91.25 - 1e-9));
export const bgCommission = (amount: number, pctPerQuarter: number, issue: string, expiry: string) => r2(amount * (pctPerQuarter / 100) * bgQuarters(issue, expiry));
/** Expiry bucket for a BG as of a date. */
export function bgExpiryState(expiry: string, status: string, asOf = today()) {
  if (status !== 'active') return status;
  const d = daysBetween(asOf, expiry);
  return d < 0 ? 'expired_unreleased' : d <= 15 ? 'critical' : d <= 30 ? 'expiring' : 'ok';
}
/** Liquidated damages: rate per week of delay on contract value, capped. */
export const liquidatedDamages = (value: number, ratePctPerWeek: number, delayDays: number, capPct: number) =>
  r2(Math.min(value * (capPct / 100), value * (ratePctPerWeek / 100) * Math.ceil(Math.max(0, delayDays) / 7)));

let renewing: { from: Row } | null = null;

function postBgIssue(row: Row, user: CUser) {
  if (row.direction !== 'Issued') return;
  const commission = row.commission_amt ?? 0;
  if (renewing) {
    postJournal({ date: row.issue_date, ref_type: 'BG-RENEW', ref_no: row.no, user: user.username, narration: `BG ${row.bg_no} renewed to ${row.expiry_date} — commission`,
      lines: [{ account: '5700', debit: commission }, { account: '1120', credit: commission, memo: row.bank }] });
    return;
  }
  postJournal({ date: row.issue_date, ref_type: 'BG-ISSUE', ref_no: row.no, user: user.username, narration: `${row.bg_type} BG ${row.bg_no} issued by ${row.bank} favouring ${row.party}`,
    lines: [{ account: '1500', debit: row.margin_amt ?? 0, memo: `Margin ${row.margin_pct}%` }, { account: '5700', debit: commission, memo: 'BG commission' }, { account: '1120', credit: r2((row.margin_amt ?? 0) + commission), memo: row.bank }] });
}

export function renewBG(id: number, d: Row, user: CUser) {
  const bg = must(one('SELECT * FROM reg_tender_bgs WHERE id = ?', id), 'BG');
  if (bg.status !== 'active') throw new AppError('Only an active BG can be renewed');
  const newExpiry = isoDate(d.new_expiry, 'New expiry');
  if (newExpiry <= bg.expiry_date) throw new AppError('New expiry must be after the current expiry');
  renewing = { from: bg };
  try {
    const row = regCreate('tender_bgs', {
      direction: bg.direction, bg_type: bg.bg_type, bg_no: `${bg.bg_no.replace(/-R\d+$/, '')}-R${(bg.renewal_seq ?? 0) + 1}`, bank: bg.bank, party: bg.party, tender_id: bg.tender_id, customer_id: bg.customer_id,
      amount: d.amount ?? bg.amount, margin_pct: bg.margin_pct, commission_pct_qtr: d.commission_pct_qtr ?? bg.commission_pct_qtr, issue_date: bg.expiry_date, expiry_date: newExpiry,
    }, user);
    run('UPDATE reg_tender_bgs SET renewed_from = ?, renewal_seq = ?, margin_amt = ? WHERE id = ?', bg.id, (bg.renewal_seq ?? 0) + 1, bg.margin_amt, row.id);
    run("UPDATE reg_tender_bgs SET status = 'renewed', updated_at = ? WHERE id = ?", nowIso(), bg.id);
    audit(user.username, 'reg_tender_bgs', bg.id, 'status', { status: 'active' }, { status: 'renewed', renewed_by: row.no });
    return one('SELECT * FROM reg_tender_bgs WHERE id = ?', row.id)!;
  } finally {
    renewing = null;
  }
}

/** Award a won tender: creates the contract (NOA) and moves the tender to "contracted". */
export function awardTender(id: number, d: Row, user: CUser) {
  const t = must(one('SELECT * FROM reg_tender_tenders WHERE id = ?', id), 'Tender');
  if (t.status !== 'won') throw new AppError('Only a won tender can be converted to a contract');
  const c = regCreate('tender_contracts', {
    tender_id: t.id, customer_id: t.customer_id, noa_no: d.noa_no, noa_date: d.noa_date ?? today(), contract_value: d.contract_value ?? t.bid_value, qty_mt: t.qty_mt,
    delivery_schedule: d.delivery_schedule ?? 'Monthly as per employer’s call-off', price_adjustment: d.price_adjustment ?? 'None (fixed price)',
    ld_pct_per_week: d.ld_pct_per_week ?? 0.5, ld_cap_pct: d.ld_cap_pct ?? 10, perf_security_pct: d.perf_security_pct ?? 10, retention_pct: d.retention_pct ?? 5, completion_date: d.completion_date,
  }, user);
  regStatus('tender_tenders', t.id, 'contracted', user);
  return c;
}

export function winLoss() {
  const rows = all("SELECT t.*, c.type customer_type FROM reg_tender_tenders t LEFT JOIN customers c ON c.id = t.customer_id WHERE t.status IN ('won','lost','contracted')");
  const group = (key: (r: Row) => string) => {
    const m = new Map<string, { key: string; bids: number; won: number; lost: number; value_won: number; gaps: number[] }>();
    for (const r of rows) {
      const k = key(r) || '—';
      const g = m.get(k) ?? { key: k, bids: 0, won: 0, lost: 0, value_won: 0, gaps: [] };
      g.bids++;
      if (r.status === 'lost') { g.lost++; if (r.price_gap_pct != null) g.gaps.push(r.price_gap_pct); } else { g.won++; g.value_won += r.bid_value ?? 0; }
      m.set(k, g);
    }
    return [...m.values()].map(({ gaps, ...g }) => ({ ...g, win_rate: r2((g.won / g.bids) * 100), avg_gap_pct: gaps.length ? r2(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null }));
  };
  return {
    overall: group(() => 'All'), by_channel: group((r) => r.channel), by_customer_type: group((r) => r.customer_type ?? 'Non-customer'),
    by_competitor: group((r) => (r.status === 'lost' ? r.l1_bidder : 'Won by us')).filter((x) => x.key !== 'Won by us'),
    by_reason: all("SELECT COALESCE(loss_reason,'Not recorded') reason, COUNT(*) n FROM reg_tender_tenders WHERE status = 'lost' GROUP BY reason ORDER BY n DESC"),
  };
}

export default {
  id: 'tenders',
  title: 'Tenders, e-GP & Bank Guarantees',
  order: 62,
  roles: { commercial: 'Commercial / LC Officer' },
  access: { commercial: 'w', sales_head: 'w', accounts: 'r' },
  approvers: { tender_boq: ['admin', 'md', 'sales_head'] },
  init() {
    const syncDeadline = (row: Row) => run('UPDATE reg_tender_tenders SET deadline_alert = ? WHERE id = ?', row.status === 'preparing' ? row.submission_deadline : null, row.id);
    defineRegister({
      key: 'tender_tenders', title: 'Tenders', module: 'tenders', numbering: 'TND',
      description: 'e-GP and private tenders. BOQ pricing must be approved by someone other than the preparer before submission.',
      statuses: ['preparing', 'submitted', 'won', 'lost', 'cancelled', 'contracted'],
      transitions: { preparing: ['submitted', 'cancelled'], submitted: ['won', 'lost', 'cancelled'], won: ['contracted'] },
      dueField: 'deadline_alert', order: 'id DESC',
      fields: [
        { k: 'title', label: 'Tender', required: true }, { k: 'procuring_entity', label: 'Procuring entity', required: true },
        { k: 'channel', label: 'Channel', type: 'select', options: ['e-GP (CPTU)', 'Private / corporate', 'Direct procurement', 'International (ICB)'], required: true },
        { k: 'submission_deadline', label: 'Submission deadline', type: 'date', required: true }, { k: 'qty_mt', label: 'Qty (MT)', type: 'number', required: true },
        { k: 'our_rate', label: 'Our rate / MT', type: 'money', required: true }, { k: 'bid_value', label: 'Bid value', type: 'money', readonly: true },
        { k: 'customer_id', label: 'Customer (if existing)', type: 'ref', ref: 'customers', list: false }, { k: 'egp_ref', label: 'e-GP tender ID', list: false },
        { k: 'published_on', label: 'Published', type: 'date', list: false }, { k: 'prebid_on', label: 'Pre-bid meeting', type: 'date', list: false },
        { k: 'bid_security_amt', label: 'Bid security', type: 'money', list: false }, { k: 'bid_security_form', label: 'Bid security form', type: 'select', options: ['Bank guarantee', 'Pay order', 'Bank draft', 'Not required'], list: false },
        { k: 'documents', label: 'Documents checklist', type: 'textarea', help: 'Trade licence, TIN/BIN, BSTI licence, experience certificates, audited accounts, bank solvency…' },
        { k: 'boq_approved_by', label: 'BOQ approved by', readonly: true, list: false },
        { k: 'l1_bidder', label: 'L1 bidder (if lost)', list: false }, { k: 'l1_rate', label: 'L1 rate / MT', type: 'money', list: false },
        { k: 'loss_reason', label: 'Loss reason', type: 'select', options: ['Price', 'Technical non-responsive', 'Experience criteria', 'Late / incomplete documents', 'Cancelled by entity', 'Other'], list: false },
        { k: 'price_gap_pct', label: 'Gap vs L1 %', type: 'number', readonly: true, list: false },
        { k: 'deadline_alert', label: 'Deadline (open bids)', type: 'date', readonly: true, list: false },
      ],
      hooks: {
        beforeSave: (data, _u, ex) => {
          const m = { ...(ex ?? {}), ...data };
          if (m.qty_mt != null && m.our_rate != null) data.bid_value = r2(m.qty_mt * m.our_rate);
          if (m.l1_rate && m.our_rate) data.price_gap_pct = r2(((m.our_rate - m.l1_rate) / m.l1_rate) * 100);
          if (ex && ex.boq_approved_by && (data.our_rate != null && data.our_rate !== ex.our_rate || data.qty_mt != null && data.qty_mt !== ex.qty_mt)) {
            if (ex.status !== 'preparing') throw new AppError('Price/quantity cannot change after submission');
            data.boq_approved_by = null; // re-pricing voids the approval
          }
        },
        afterSave: (row) => syncDeadline(row),
        onStatus: (row, to) => {
          if (to === 'submitted') {
            if (!row.boq_approved_by) throw new AppError('BOQ pricing is not approved yet — request approval first');
            if (row.submission_deadline < today()) throw new AppError('Submission deadline has passed');
            if ((row.bid_security_amt ?? 0) > 0 && row.bid_security_form === 'Bank guarantee'
              && !one("SELECT id FROM reg_tender_bgs WHERE tender_id = ? AND bg_type = 'Bid security' AND status = 'active' AND amount >= ?", row.id, row.bid_security_amt - 0.01))
              throw new AppError('Bid security BG for the required amount is not on record');
          }
          if (to === 'contracted' && !one('SELECT id FROM reg_tender_contracts WHERE tender_id = ?', row.id)) throw new AppError('Use “Award & create contract” to record the NOA and contract');
          if (to === 'lost' && !row.loss_reason) throw new AppError('Record the loss reason (and L1 bidder/rate) before marking lost');
          syncDeadline({ ...row, status: to });
        },
      },
    });
    defineRegister({
      key: 'tender_contracts', title: 'Tender contracts', module: 'tenders', numbering: 'TCN',
      description: 'Notification of award, contract value, delivery schedule, price adjustment, LD and retention money until release.',
      statuses: ['active', 'completed', 'closed'], transitions: { active: ['completed'], completed: ['closed'] }, dueField: 'retention_release_due',
      fields: [
        { k: 'noa_no', label: 'NOA no', required: true }, { k: 'tender_id', label: 'Tender', type: 'ref', ref: 'tender_tenders' }, { k: 'customer_id', label: 'Customer', type: 'ref', ref: 'customers' },
        { k: 'noa_date', label: 'NOA date', type: 'date', required: true }, { k: 'contract_value', label: 'Contract value', type: 'money', required: true }, { k: 'qty_mt', label: 'Qty (MT)', type: 'number' },
        { k: 'completion_date', label: 'Completion due', type: 'date' }, { k: 'delivery_schedule', label: 'Delivery schedule', type: 'textarea' }, { k: 'price_adjustment', label: 'Price adjustment clause', type: 'textarea' },
        { k: 'ld_pct_per_week', label: 'LD % per week', type: 'number', list: false }, { k: 'ld_cap_pct', label: 'LD cap %', type: 'number', list: false },
        { k: 'perf_security_pct', label: 'Performance security %', type: 'number', list: false }, { k: 'retention_pct', label: 'Retention %', type: 'number', list: false },
        { k: 'retention_amount', label: 'Retention money', type: 'money', readonly: true }, { k: 'retention_release_due', label: 'Retention release due', type: 'date', list: false },
      ],
      hooks: {
        beforeSave: (data, _u, ex) => {
          const m = { ...(ex ?? {}), ...data };
          if (m.contract_value != null) data.retention_amount = r2((m.contract_value * (m.retention_pct ?? 0)) / 100);
          if (m.completion_date && !m.retention_release_due) data.retention_release_due = addDays(m.completion_date, 365); // defects liability period
        },
      },
    });
    defineRegister({
      key: 'tender_bgs', title: 'Bank guarantees', module: 'tenders', numbering: 'BG',
      description: 'BGs issued by the company (bid, performance, advance payment, customs) and received from dealers/customers as security.',
      statuses: ['active', 'renewed', 'released', 'expired', 'closed'], transitions: { active: ['released', 'expired', 'closed'] }, dueField: 'expiry_date', order: 'expiry_date',
      fields: [
        { k: 'bg_no', label: 'BG no', required: true }, { k: 'direction', label: 'Direction', type: 'select', options: ['Issued', 'Received'], required: true },
        { k: 'bg_type', label: 'Type', type: 'select', options: ['Bid security', 'Performance security', 'Advance payment', 'Customs / bond', 'Dealer security', 'Supplier advance'], required: true },
        { k: 'bank', label: 'Bank', required: true }, { k: 'party', label: 'Beneficiary / applicant', required: true }, { k: 'amount', label: 'Amount', type: 'money', required: true },
        { k: 'expiry_date', label: 'Expiry', type: 'date', required: true }, { k: 'issue_date', label: 'Issue date', type: 'date', required: true, list: false },
        { k: 'tender_id', label: 'Tender', type: 'ref', ref: 'tender_tenders', list: false }, { k: 'customer_id', label: 'Dealer / customer', type: 'ref', ref: 'customers', list: false },
        { k: 'margin_pct', label: 'Margin %', type: 'number', default: 10, list: false }, { k: 'commission_pct_qtr', label: 'Commission % per quarter', type: 'number', default: 0.5, list: false },
        { k: 'margin_amt', label: 'Margin', type: 'money', readonly: true, list: false }, { k: 'commission_amt', label: 'Commission', type: 'money', readonly: true, list: false },
        { k: 'claim_amount', label: 'Amount invoked (if closed by claim)', type: 'money', list: false },
        { k: 'renewed_from', label: 'Renewal of', type: 'number', readonly: true, list: false }, { k: 'renewal_seq', label: 'Renewal #', type: 'number', readonly: true, list: false },
      ],
      hooks: {
        beforeSave: (data, _u, ex) => {
          const m = { ...(ex ?? {}), ...data };
          if (ex && ex.status !== 'active' && ['amount', 'expiry_date', 'issue_date'].some((k) => data[k] != null && data[k] !== ex[k])) throw new AppError('A renewed/released BG cannot be changed');
          if (ex && ex.direction === 'Issued' && ['amount', 'expiry_date', 'issue_date', 'margin_pct', 'direction'].some((k) => data[k] != null && data[k] !== ex[k])) throw new AppError('Use “Renew” to change an issued BG (bank amendment)');
          if (m.expiry_date && m.issue_date && m.expiry_date <= m.issue_date) throw new AppError('Expiry must be after issue date');
          if (m.amount != null && m.amount <= 0) throw new AppError('Amount must be positive');
          if (m.direction === 'Issued') {
            data.margin_amt = renewing ? renewing.from.margin_amt : r2((m.amount * (m.margin_pct ?? 0)) / 100);
            data.commission_amt = bgCommission(m.amount, m.commission_pct_qtr ?? 0, m.issue_date, m.expiry_date);
          } else { data.margin_amt = 0; data.commission_amt = 0; }
        },
        afterSave: (row, user, created) => { if (created) postBgIssue(row, user); },
        onStatus: (row, to, user) => {
          if (row.direction !== 'Issued') return;
          if (to === 'released' || to === 'expired') {
            postJournal({ ref_type: 'BG-REL', ref_no: row.no, user: user.username, narration: `BG ${row.bg_no} ${to} — margin refunded`, lines: [{ account: '1120', debit: row.margin_amt }, { account: '1500', credit: row.margin_amt }] });
          } else if (to === 'closed') {
            const claim = Math.min(row.claim_amount ?? row.amount, row.amount);
            if (!claim) throw new AppError('Enter the amount invoked');
            const fromMargin = Math.min(claim, row.margin_amt ?? 0);
            postJournal({ ref_type: 'BG-CLAIM', ref_no: row.no, user: user.username, narration: `BG ${row.bg_no} invoked by ${row.party}`,
              lines: [{ account: '5810', debit: claim, memo: 'BG encashment' }, { account: '1500', credit: fromMargin }, { account: '1120', credit: r2(claim - fromMargin) },
                { account: '1120', debit: r2((row.margin_amt ?? 0) - fromMargin) }, { account: '1500', credit: r2((row.margin_amt ?? 0) - fromMargin) }] });
          }
        },
      },
    });
    approvalEffects.tender_boq = (a, ok, user) => {
      const t = one('SELECT * FROM reg_tender_tenders WHERE id = ?', a.ref_id);
      if (!t || !ok) return;
      run('UPDATE reg_tender_tenders SET boq_approved_by = ?, updated_at = ? WHERE id = ?', user.username, nowIso(), t.id);
      audit(user.username, 'reg_tender_tenders', t.id, 'boq_approved', undefined, { rate: t.our_rate, value: t.bid_value });
    };
  },
  routes(api) {
    const R = allow('tenders', 'r'), W = allow('tenders', 'w');
    api.get('/tenders/summary', R, (_req, res) => {
      const t = today();
      const bgs = all("SELECT * FROM reg_tender_bgs WHERE status = 'active'");
      res.json({
        preparing: one("SELECT COUNT(*) n FROM reg_tender_tenders WHERE status = 'preparing'")!.n,
        due_7: one("SELECT COUNT(*) n FROM reg_tender_tenders WHERE status = 'preparing' AND submission_deadline <= ?", addDays(t, 7))!.n,
        submitted: one("SELECT COUNT(*) n, COALESCE(SUM(bid_value),0) v FROM reg_tender_tenders WHERE status = 'submitted'")!,
        win_rate: winLoss().overall[0]?.win_rate ?? null,
        contracts: one("SELECT COUNT(*) n, COALESCE(SUM(contract_value),0) v, COALESCE(SUM(retention_amount),0) r FROM reg_tender_contracts WHERE status != 'closed'")!,
        bg_issued: r2(bgs.filter((b) => b.direction === 'Issued').reduce((a, b) => a + b.amount, 0)), bg_received: r2(bgs.filter((b) => b.direction === 'Received').reduce((a, b) => a + b.amount, 0)),
        bg_margin: r2(bgs.reduce((a, b) => a + (b.margin_amt ?? 0), 0)),
        bg_expiring_30: bgs.filter((b) => ['critical', 'expiring', 'expired_unreleased'].includes(bgExpiryState(b.expiry_date, b.status))).length,
      });
    });
    api.get('/tenders/bgs', R, (_req, res) => res.json(all("SELECT b.*, t.no tender_no, t.title tender FROM reg_tender_bgs b LEFT JOIN reg_tender_tenders t ON t.id = b.tender_id ORDER BY CASE b.status WHEN 'active' THEN 0 ELSE 1 END, b.expiry_date")
      .map((b) => ({ ...b, state: bgExpiryState(b.expiry_date, b.status), days_left: daysBetween(today(), b.expiry_date) }))));
    api.post('/tenders/bgs/:id/renew', W, (req, res) => res.json(renewBG(pid(req), req.body ?? {}, who(req))));
    api.post('/tenders/:id/request-boq-approval', W, (req, res) => {
      const t = must(one('SELECT * FROM reg_tender_tenders WHERE id = ?', pid(req)), 'Tender');
      if (t.status !== 'preparing') throw new AppError('Only a tender under preparation needs BOQ approval');
      if (t.boq_approved_by) throw new AppError('BOQ already approved');
      if (one("SELECT id FROM approvals WHERE type = 'tender_boq' AND ref_id = ? AND status = 'pending'", t.id)) throw new AppError('Approval already requested');
      const id = requestApproval('tender_boq', 'reg_tender_tenders', t.id, `BOQ pricing ${t.no}: ${t.title}`, `${t.qty_mt} MT @ ৳${t.our_rate}/MT = ৳${Math.round(t.bid_value).toLocaleString('en-IN')}`, { rate: t.our_rate }, who(req));
      res.json({ approval_id: id });
    });
    api.post('/tenders/:id/award', W, (req, res) => res.json(awardTender(pid(req), req.body ?? {}, who(req))));
    api.get('/tenders/analysis', R, (_req, res) => res.json(winLoss()));
    api.get('/tenders/contracts/:id/ld', R, (req, res) => {
      const c = must(one('SELECT * FROM reg_tender_contracts WHERE id = ?', pid(req)), 'Contract');
      const delay = numIn(req.query.delay_days ?? 0, 'Delay days', { min: 0 });
      res.json({ delay_days: delay, ld: liquidatedDamages(c.contract_value, c.ld_pct_per_week ?? 0, delay, c.ld_cap_pct ?? 10), cap: r2((c.contract_value * (c.ld_cap_pct ?? 10)) / 100) });
    });
  },
  dashboard() {
    const alerts: { level: string; text: string; link: string }[] = [];
    const t = today();
    const due = one("SELECT COUNT(*) n FROM reg_tender_tenders WHERE status = 'preparing' AND submission_deadline <= ?", addDays(t, 3))!.n;
    if (due) alerts.push({ level: 'warning', text: `${due} tender submission deadline(s) within 3 days`, link: '/tenders' });
    const bgs = all("SELECT * FROM reg_tender_bgs WHERE status = 'active' AND expiry_date <= ?", addDays(t, 30));
    const issued = bgs.filter((b) => b.direction === 'Issued'), recv = bgs.filter((b) => b.direction === 'Received');
    if (issued.length) alerts.push({ level: issued.some((b) => b.expiry_date <= addDays(t, 15)) ? 'danger' : 'warning', text: `${issued.length} issued bank guarantee(s) expire within 30 days — renew or obtain release`, link: '/tenders' });
    if (recv.length) alerts.push({ level: 'warning', text: `${recv.length} dealer/customer BG(s) held as security expire within 30 days — call for renewal`, link: '/tenders' });
    return { alerts };
  },
  seed() {
    addDemoUser('lcofficer', 'Commercial / LC Officer', 'commercial');
    const u = { username: 'lcofficer', role: 'commercial' }, md = { username: 'md', role: 'md' };
    const at = (ago: number, fn: () => void) => { setClock(new Date(Date.now() - ago * 86400_000)); try { fn(); } finally { setClock(null); } };
    const T = today();
    const day = (n: number) => addDays(T, n);
    const approve = (tid: number) => {
      const t = one('SELECT * FROM reg_tender_tenders WHERE id = ?', tid)!;
      const aid = requestApproval('tender_boq', 'reg_tender_tenders', tid, `BOQ pricing ${t.no}`, `${t.qty_mt} MT`, {}, u);
      decideApproval(aid, 'approved', 'Margin acceptable', md);
    };
    const proj = (code: string) => one('SELECT id FROM customers WHERE code = ?', code)?.id ?? null;
    type T = { ago: number; title: string; entity: string; channel: string; qty: number; rate: number; dl: number; cust?: string | null; bs?: number; end: 'preparing' | 'submitted' | 'won' | 'lost' | 'contracted'; l1?: [string, number, string] };
    const list: T[] = [
      { ago: 150, title: 'Supply of 500W TMT for Dhaka Elevated Expressway ramps', entity: 'Bangladesh Bridge Authority', channel: 'e-GP (CPTU)', qty: 3200, rate: 92500, dl: -125, cust: 'P-0001', bs: 2_500_000, end: 'contracted' },
      { ago: 120, title: 'Rebar for Matarbari township, Lot 2', entity: 'CPGCBL', channel: 'e-GP (CPTU)', qty: 1800, rate: 93800, dl: -100, cust: 'P-0002', bs: 1_500_000, end: 'lost', l1: ['BSRM Steels', 91200, 'Price'] },
      { ago: 100, title: 'Upazila health complex re-bars (12 packages)', entity: 'HEDU, DGHS', channel: 'e-GP (CPTU)', qty: 950, rate: 94500, dl: -80, bs: 800_000, end: 'lost', l1: ['KSRM', 93100, 'Price'] },
      { ago: 80, title: 'Bashundhara Tower 7 structural steel', entity: 'Bashundhara Group', channel: 'Private / corporate', qty: 1200, rate: 91800, dl: -70, cust: 'P-0003', end: 'won' },
      { ago: 60, title: 'Rangpur Medical College extension', entity: 'PWD Rangpur Circle', channel: 'e-GP (CPTU)', qty: 700, rate: 93200, dl: -45, cust: 'P-0004', bs: 600_000, end: 'lost', l1: ['GPH Ispat', 92900, 'Technical non-responsive'] },
      { ago: 25, title: 'Karnaphuli tunnel approach — rebar supply', entity: 'Bangladesh Bridge Authority', channel: 'e-GP (CPTU)', qty: 2500, rate: 92900, dl: -5, bs: 2_000_000, end: 'submitted' },
      { ago: 12, title: 'LGED rural bridges Package-7 (Cumilla)', entity: 'LGED', channel: 'e-GP (CPTU)', qty: 640, rate: 93600, dl: 2, bs: 500_000, end: 'preparing' },
      { ago: 6, title: 'Navana Real Estate — 3 residential towers', entity: 'Navana Real Estate Ltd', channel: 'Private / corporate', qty: 900, rate: 92200, dl: 9, end: 'preparing' },
    ];
    let k = 0;
    for (const x of list) {
      k++;
      let id = 0;
      at(x.ago, () => {
        id = regCreate('tender_tenders', { title: x.title, procuring_entity: x.entity, channel: x.channel, qty_mt: x.qty, our_rate: x.rate, submission_deadline: day(x.dl), customer_id: x.cust ? proj(x.cust) : null,
          egp_ref: x.channel.startsWith('e-GP') ? String(1_030_000 + k * 1373) : null, published_on: today(), bid_security_amt: x.bs ?? 0, bid_security_form: x.bs ? 'Bank guarantee' : 'Not required',
          documents: 'Trade licence ✓, TIN/BIN ✓, BSTI licence ✓, experience (3 similar) ✓, audited accounts FY25 ✓, bank solvency ✓' }, u).id;
        if (x.bs) regCreate('tender_bgs', { bg_no: `IBBL/BG/${2600 + k}`, direction: 'Issued', bg_type: 'Bid security', bank: 'Islami Bank Bangladesh PLC', party: x.entity, amount: x.bs, issue_date: today(),
          expiry_date: x.end === 'preparing' || x.end === 'submitted' ? day(x.end === 'submitted' ? 24 : 110) : addDays(today(), 120), tender_id: id, margin_pct: 10, commission_pct_qtr: 0.5 }, u);
      });
      if (x.end === 'preparing') { if (x.dl > 5) continue; at(1, () => approve(id)); continue; }
      at(x.ago - 5, () => { approve(id); regStatus('tender_tenders', id, 'submitted', u); });
      if (x.end === 'submitted') continue;
      at(x.ago - 30, () => {
        if (x.l1) { regUpdate('tender_tenders', id, { l1_bidder: x.l1[0], l1_rate: x.l1[1], loss_reason: x.l1[2] }, u); regStatus('tender_tenders', id, 'lost', u); }
        else regStatus('tender_tenders', id, 'won', u);
        const bg = one("SELECT id FROM reg_tender_bgs WHERE tender_id = ? AND status = 'active'", id);
        if (bg) regStatus('tender_bgs', bg.id, 'released', u);
      });
      if (x.end === 'contracted') at(x.ago - 35, () => {
        awardTender(id, { noa_no: `BBA/NOA/${today().slice(0, 4)}/117`, contract_value: x.qty * x.rate, completion_date: day(40) }, u);
        regCreate('tender_bgs', { bg_no: 'IBBL/PG/2611', direction: 'Issued', bg_type: 'Performance security', bank: 'Islami Bank Bangladesh PLC', party: x.entity, amount: Math.round(x.qty * x.rate * 0.1),
          issue_date: today(), expiry_date: day(21), tender_id: id, margin_pct: 15, commission_pct_qtr: 0.5 }, u);
      });
    }
    // BGs received from dealers as security (some expiring soon), and a customs bond BG.
    const dealers = all("SELECT id, name FROM customers WHERE type = 'Dealer' AND credit_limit > 0 ORDER BY credit_limit DESC LIMIT 5");
    const banks = ['Sonali Bank PLC', 'Janata Bank PLC', 'Pubali Bank PLC', 'Al-Arafah Islami Bank PLC', 'Mutual Trust Bank PLC'];
    dealers.forEach((d, i) => at(300 - i * 20, () => regCreate('tender_bgs', { bg_no: `${banks[i].split(' ')[0].toUpperCase()}/BG/${7700 + i}`, direction: 'Received', bg_type: 'Dealer security', bank: banks[i],
      party: d.name, customer_id: d.id, amount: [5_000_000, 3_000_000, 2_500_000, 2_000_000, 1_500_000][i], issue_date: today(), expiry_date: addDays(today(), 300 - i * 20 + [12, 26, 75, 160, 240][i]) }, u)));
    at(200, () => {
      const c = regCreate('tender_bgs', { bg_no: 'DBBL/CB/4410', direction: 'Issued', bg_type: 'Customs / bond', bank: 'Dutch-Bangla Bank PLC', party: 'Commissioner of Customs, Chattogram', amount: 10_000_000,
        issue_date: today(), expiry_date: day(-200 + 190), margin_pct: 20, commission_pct_qtr: 0.4 }, u);
      setClock(new Date(Date.now() - 12 * 86400_000));
      renewBG(c.id, { new_expiry: day(-12 + 365) }, u);
    });
  },
} satisfies ModuleDef;
