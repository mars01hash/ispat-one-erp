// Module 36 — Internal audit extras (the core fraud radar stays at /audit):
// audit universe & annual plan, engagements, findings with management response and action due dates,
// an anonymous whistle-blower channel (no user identity stored) with case management, and a
// segregation-of-duties checker over role permissions and approval rights, plus transaction-level SoD evidence.
import { randomBytes, createHash } from 'node:crypto';
import type { ModuleDef } from '../modules.ts';
import { allow, ROLES, APPROVERS } from '../auth.ts';
import { defineRegister, regCreate, regStatus } from '../registers.ts';
import { all, one, run, insert, update, audit, today, setClock, AppError, type Row } from '../db.ts';
import { U, tableExists, type FUser } from './finance-lib.ts';

const AREAS = ['Procurement & scrap purchase', 'Weighbridge & gate', 'Scrap yard grading', 'Melt shop consumption', 'Inventory & yard survey', 'Sales, pricing & credit', 'Dispatch & delivery', 'Treasury & bank', 'Payroll & HR', 'VAT & tax compliance', 'IT general controls', 'Capex projects'];
const SOD_RULES: [string, string, string, string, string][] = [
  ['PO-MAKE-APPROVE', 'Create purchase orders and approve them', 'w:procurement', 'approve:po_approval', 'High'],
  ['DO-CREDIT', 'Raise DOs and approve credit-limit overrides', 'w:sales', 'approve:credit_override', 'High'],
  ['JV-MAKE-CHECK', 'Prepare journal vouchers and approve them', 'w:gl', 'approve:gl_jv', 'High'],
  ['RCPT-GL', 'Enter dealer receipts and post general-ledger journals', 'w:payments', 'w:gl', 'Medium'],
  ['WB-YARD', 'Weigh trucks and grade scrap (sets both quantity and quality)', 'w:weighbridge', 'w:yard', 'High'],
  ['GATE-WB', 'Gate entry and weighbridge operation', 'w:gate', 'w:weighbridge', 'Medium'],
  ['WB-OVERRIDE', 'Weigh trucks and approve manual weight overrides', 'w:weighbridge', 'approve:weight_override', 'High'],
  ['MASTER-PAY', 'Maintain vendor master and record vendor payments', 'w:masters', 'w:vat', 'High'],
  ['VAT-JV', 'File VAT returns and approve journals', 'w:vat', 'approve:gl_jv', 'Medium'],
  ['DISPATCH-TOL', 'Load trucks and approve weight-tolerance breaches', 'w:dispatch', 'approve:weight_tolerance', 'High'],
];

/* ───────────────────────────── Segregation of duties ───────────────────────────── */

const has = (role: string, spec: string) => {
  const [kind, key] = spec.split(':');
  if (kind === 'approve') return !!APPROVERS[key]?.includes(role);
  const a = ROLES[role]?.access?.[key];
  return kind === 'w' ? a === 'w' : !!a;
};
export function sodCheck() {
  const rules = all('SELECT * FROM ia_sod_rules WHERE active = 1 ORDER BY id');
  const users = all('SELECT username, name, role FROM users WHERE active = 1');
  const conflicts = rules.map((r) => {
    const roles = Object.keys(ROLES).filter((role) => has(role, r.a) && has(role, r.b));
    return { ...r, roles: roles.map((role) => ({ role, label: ROLES[role].label, superuser: role === 'admin', users: users.filter((u) => u.role === role).map((u) => u.username) })) };
  });
  // Transaction evidence: the same person on both sides of a control.
  const ev: Row[] = [];
  const add = (control: string, sql: string) => { try { const rows = all(sql); ev.push({ control, count: rows.length, sample: rows.slice(0, 5) }); } catch { /* table not present */ } };
  add('Approval decided by its requester', 'SELECT no, type, requested_by user FROM approvals WHERE decided_by = requested_by');
  add('Receipt verified by the person who entered it', 'SELECT no, created_by user FROM receipts WHERE verified_by = created_by');
  add('Journal voucher approved by its maker', 'SELECT no, created_by user FROM gl_jv WHERE approved_by = created_by');
  add('Manual weight approved by the operator', "SELECT no, operator user FROM weighments WHERE source = 'manual' AND approved_by = operator");
  if (tableExists('vat_payments')) add('Vendor payment by a user who also created the vendor bill', "SELECT p.no, p.created_by user FROM vat_payments p JOIN vat_purchases b ON b.vendor_id = p.vendor_id AND b.created_by = p.created_by");
  const live = conflicts.reduce((s, c) => s + c.roles.filter((r: Row) => !r.superuser).length, 0);
  return { rules: conflicts, evidence: ev, summary: { rules: rules.length, role_conflicts: live, users_affected: new Set(conflicts.flatMap((c) => c.roles.filter((r: Row) => !r.superuser).flatMap((r: Row) => r.users))).size, evidence_hits: ev.reduce((s, e) => s + e.count, 0) } };
}

/* ───────────────────────────── Whistle-blower ───────────────────────────── */

const pinHash = (code: string, pin: string) => createHash('sha256').update(`${code}:${pin}`).digest('hex');
/** Anonymous intake: no username, session, IP or timestamp finer than the date is stored with the report. */
export function whistleIntake(d: Row) {
  if (!d.description?.trim() || d.description.trim().length < 20) throw new AppError('Describe what happened (at least 20 characters)');
  const code = 'WB-' + randomBytes(4).toString('hex').toUpperCase();
  const pin = String(100000 + (randomBytes(4).readUInt32BE(0) % 900000));
  const id = insert('ia_whistle', {
    case_code: code, pin_hash: pinHash(code, pin), received_on: today(), category: ['Fraud / theft', 'Bribery & kickbacks', 'Weight or grade manipulation', 'Conflict of interest', 'Harassment', 'Safety violation', 'Other'].includes(d.category) ? d.category : 'Other',
    location: d.location ?? null, involved: d.involved ?? null, description: d.description.trim(), status: 'received', severity: null,
  });
  audit('anonymous', 'ia_whistle', id, 'received', undefined, { case_code: code });
  return { case_code: code, pin };
}
function whistleByCode(code: string, pin: string) {
  const w = one('SELECT * FROM ia_whistle WHERE case_code = ?', String(code ?? '').trim().toUpperCase());
  if (!w || w.pin_hash !== pinHash(w.case_code, String(pin ?? '').trim())) throw new AppError('Case code or PIN is not correct', 404);
  return w;
}

const W = allow('audit_plus', 'w'), R = allow('audit_plus', 'r');
export default {
  id: 'audit_plus',
  title: 'Internal audit (plan, findings, whistle-blower, SoD)',
  order: 67,
  access: { auditor: 'w' },
  schema: /* sql */ `
    CREATE TABLE IF NOT EXISTS ia_sod_rules (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, a TEXT, b TEXT, severity TEXT, active INTEGER DEFAULT 1);
    CREATE TABLE IF NOT EXISTS ia_whistle (id INTEGER PRIMARY KEY, case_code TEXT UNIQUE, pin_hash TEXT, received_on TEXT, category TEXT, location TEXT, involved TEXT, description TEXT,
      status TEXT, severity TEXT, assigned_to TEXT, outcome TEXT, closed_on TEXT);
    CREATE TABLE IF NOT EXISTS ia_whistle_notes (id INTEGER PRIMARY KEY, case_id INTEGER REFERENCES ia_whistle(id), on_date TEXT, author TEXT, note TEXT, visible INTEGER DEFAULT 0);
  `,
  init() {
    for (const [code, name, a, b, severity] of SOD_RULES) run('INSERT OR IGNORE INTO ia_sod_rules (code, name, a, b, severity) VALUES (?,?,?,?,?)', code, name, a, b, severity);
    defineRegister({
      key: 'ia_universe', title: 'Audit universe', module: 'audit_plus',
      description: 'Auditable areas with inherent risk, control rating and the last audit date.',
      fields: [
        { k: 'area', label: 'Auditable area', type: 'select', options: AREAS, required: true },
        { k: 'process_owner', label: 'Process owner', type: 'text' },
        { k: 'inherent_risk', label: 'Inherent risk', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
        { k: 'control_rating', label: 'Control rating', type: 'select', options: ['Effective', 'Needs improvement', 'Ineffective', 'Not assessed'] },
        { k: 'frequency', label: 'Audit cycle', type: 'select', options: ['Quarterly', 'Half-yearly', 'Annual', 'Biennial'] },
        { k: 'last_audited', label: 'Last audited', type: 'date' },
        { k: 'key_risks', label: 'Key risks', type: 'textarea' },
      ],
    });
    defineRegister({
      key: 'ia_plan', title: 'Annual audit plan', module: 'audit_plus', numbering: 'IAP',
      statuses: ['planned', 'in_progress', 'completed', 'deferred'],
      fields: [
        { k: 'fiscal_year', label: 'Fiscal year', type: 'select', options: ['2025-26', '2026-27', '2027-28'], required: true },
        { k: 'universe_id', label: 'Area', type: 'ref', ref: 'ia_universe', required: true },
        { k: 'quarter', label: 'Quarter', type: 'select', options: ['Q1 (Jul–Sep)', 'Q2 (Oct–Dec)', 'Q3 (Jan–Mar)', 'Q4 (Apr–Jun)'] },
        { k: 'lead_auditor', label: 'Lead auditor', type: 'text' },
        { k: 'budget_days', label: 'Budget (days)', type: 'number' },
        { k: 'actual_days', label: 'Actual (days)', type: 'number' },
        { k: 'objective', label: 'Objective & scope', type: 'textarea' },
      ],
    });
    defineRegister({
      key: 'ia_engagements', title: 'Audit engagements', module: 'audit_plus', numbering: 'IAE',
      statuses: ['planning', 'fieldwork', 'reporting', 'closed'],
      transitions: { planning: ['fieldwork'], fieldwork: ['reporting'], reporting: ['closed', 'fieldwork'] },
      fields: [
        { k: 'title', label: 'Engagement', type: 'text', required: true },
        { k: 'plan_id', label: 'Plan item', type: 'ref', ref: 'ia_plan' },
        { k: 'start_date', label: 'Start', type: 'date' },
        { k: 'end_date', label: 'End', type: 'date' },
        { k: 'team', label: 'Team', type: 'text' },
        { k: 'opinion', label: 'Overall opinion', type: 'select', options: ['Satisfactory', 'Needs improvement', 'Unsatisfactory'] },
        { k: 'scope', label: 'Scope & approach', type: 'textarea' },
      ],
    });
    defineRegister({
      key: 'ia_findings', title: 'Audit findings & actions', module: 'audit_plus', numbering: 'IAF',
      description: 'Observation, risk rating, recommendation, management response, owner and action due date.',
      statuses: ['open', 'response_received', 'action_in_progress', 'implemented', 'verified_closed'],
      transitions: { open: ['response_received'], response_received: ['action_in_progress', 'implemented'], action_in_progress: ['implemented'], implemented: ['verified_closed', 'action_in_progress'] },
      fields: [
        { k: 'engagement_id', label: 'Engagement', type: 'ref', ref: 'ia_engagements', required: true },
        { k: 'title', label: 'Finding', type: 'text', required: true },
        { k: 'rating', label: 'Risk rating', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'], required: true },
        { k: 'owner', label: 'Action owner', type: 'text' },
        { k: 'action_due', label: 'Action due', type: 'date' },
        { k: 'amount_at_risk', label: 'Amount at risk', type: 'money' },
        { k: 'observation', label: 'Observation', type: 'textarea', required: true },
        { k: 'recommendation', label: 'Recommendation', type: 'textarea' },
        { k: 'management_response', label: 'Management response', type: 'textarea' },
      ],
      dueField: 'action_due',
      hooks: { onStatus: (row, to) => { if (to === 'response_received' && !row.management_response) throw new AppError('Record the management response first'); } },
    });
  },
  routes(api) {
    api.get('/ia/summary', R, (_req, res) => {
      const t = today();
      res.json({
        findings: all('SELECT rating, status, COUNT(*) n FROM reg_ia_findings GROUP BY rating, status'),
        overdue: all("SELECT id, no, title, rating, owner, action_due, status FROM reg_ia_findings WHERE action_due < ? AND status NOT IN ('implemented','verified_closed') ORDER BY action_due", t),
        plan: all('SELECT p.status, COUNT(*) n, COALESCE(SUM(p.budget_days),0) days FROM reg_ia_plan p GROUP BY p.status'),
        whistle: all('SELECT status, COUNT(*) n FROM ia_whistle GROUP BY status'),
        sod: sodCheck().summary,
      });
    });
    api.get('/ia/sod', R, (_req, res) => res.json(sodCheck()));
    api.put('/ia/sod/:id', W, (req, res) => {
      const r = one('SELECT * FROM ia_sod_rules WHERE id = ?', Number(req.params.id));
      if (!r) throw new AppError('Rule not found', 404);
      update('ia_sod_rules', r.id, { active: req.body.active ? 1 : 0 });
      audit(U(req).username, 'ia_sod_rule', r.id, 'updated', { active: r.active }, { active: req.body.active ? 1 : 0 });
      res.json(sodCheck());
    });
    api.post('/ia/sod', W, (req, res) => {
      const { name, a, b, severity } = req.body ?? {};
      const ok = (s: string) => /^(w|r|approve):[a-z_]+$/.test(s ?? '');
      if (!name || !ok(a) || !ok(b)) throw new AppError('Name and two capabilities (w:module, r:module or approve:type) are required');
      const code = 'CUSTOM-' + (one('SELECT COUNT(*) n FROM ia_sod_rules')!.n + 1);
      const id = insert('ia_sod_rules', { code, name, a, b, severity: severity ?? 'Medium', active: 1 });
      audit(U(req).username, 'ia_sod_rule', id, 'created', undefined, { name, a, b });
      res.json(sodCheck());
    });
    // Whistle-blower: intake and follow-up are open to every signed-in user and never record who they are.
    api.post('/ia/whistle', (req, res) => res.json(whistleIntake(req.body ?? {})));
    api.post('/ia/whistle/status', (req, res) => {
      const w = whistleByCode(req.body?.case_code, req.body?.pin);
      if (req.body?.note?.trim()) insert('ia_whistle_notes', { case_id: w.id, on_date: today(), author: 'reporter', note: req.body.note.trim(), visible: 1 });
      res.json({ case_code: w.case_code, received_on: w.received_on, status: w.status, outcome: w.status === 'closed' ? w.outcome : null, notes: all('SELECT on_date, author, note FROM ia_whistle_notes WHERE case_id = ? AND visible = 1 ORDER BY id', w.id).map((n) => ({ ...n, author: n.author === 'reporter' ? 'You' : 'Internal audit' })) });
    });
    api.get('/ia/whistle', R, (_req, res) => res.json(all('SELECT id, case_code, received_on, category, location, involved, description, status, severity, assigned_to, outcome, closed_on FROM ia_whistle ORDER BY id DESC')
      .map((w) => ({ ...w, notes: all('SELECT id, on_date, author, note, visible FROM ia_whistle_notes WHERE case_id = ? ORDER BY id', w.id) }))));
    api.put('/ia/whistle/:id', W, (req, res) => {
      const w = one('SELECT * FROM ia_whistle WHERE id = ?', Number(req.params.id));
      if (!w) throw new AppError('Case not found', 404);
      const st = ['received', 'triage', 'investigating', 'substantiated', 'unsubstantiated', 'closed'];
      const patch: Row = {};
      for (const k of ['status', 'severity', 'assigned_to', 'outcome']) if (req.body[k] !== undefined) patch[k] = req.body[k];
      if (patch.status && !st.includes(patch.status)) throw new AppError('Invalid status');
      if (patch.status === 'closed') { if (!(patch.outcome ?? w.outcome)) throw new AppError('Record the outcome before closing'); patch.closed_on = today(); }
      update('ia_whistle', w.id, patch);
      audit(U(req).username, 'ia_whistle', w.id, 'updated', Object.fromEntries(Object.keys(patch).map((k) => [k, w[k]])), patch);
      res.json(one('SELECT id, case_code, status, severity, assigned_to, outcome FROM ia_whistle WHERE id = ?', w.id));
    });
    api.post('/ia/whistle/:id/notes', W, (req, res) => {
      const w = one('SELECT id FROM ia_whistle WHERE id = ?', Number(req.params.id));
      if (!w || !req.body?.note?.trim()) throw new AppError('Case and note are required');
      const id = insert('ia_whistle_notes', { case_id: w.id, on_date: today(), author: U(req).username, note: req.body.note.trim(), visible: req.body.visible ? 1 : 0 });
      audit(U(req).username, 'ia_whistle', w.id, 'note_added', undefined, { visible: !!req.body.visible });
      res.json({ id });
    });
  },
  dashboard() {
    const n = one("SELECT COUNT(*) n FROM reg_ia_findings WHERE action_due < ? AND status NOT IN ('implemented','verified_closed') AND rating IN ('High','Critical')", today())!.n;
    const w = one("SELECT COUNT(*) n FROM ia_whistle WHERE status = 'received'")!.n;
    const alerts = [];
    if (n) alerts.push({ level: 'danger', text: `${n} high-risk audit action(s) overdue`, link: '/internal-audit' });
    if (w) alerts.push({ level: 'warning', text: `${w} new whistle-blower report(s) to triage`, link: '/internal-audit' });
    return { alerts };
  },
  seed() {
    const ia = { username: 'auditor', role: 'auditor' };
    const d = (n: number) => new Date(Date.parse(today()) + n * 86400_000).toISOString().slice(0, 10);
    try {
      const uni: Record<string, number> = {};
      const risk: Record<string, [string, string, string, number]> = {
        'Procurement & scrap purchase': ['High', 'Needs improvement', 'Half-yearly', -150], 'Weighbridge & gate': ['Critical', 'Needs improvement', 'Quarterly', -70],
        'Scrap yard grading': ['Critical', 'Ineffective', 'Quarterly', -40], 'Melt shop consumption': ['Medium', 'Effective', 'Annual', -300], 'Inventory & yard survey': ['High', 'Needs improvement', 'Half-yearly', -200],
        'Sales, pricing & credit': ['High', 'Effective', 'Half-yearly', -120], 'Dispatch & delivery': ['High', 'Effective', 'Half-yearly', -95], 'Treasury & bank': ['High', 'Effective', 'Annual', -250],
        'Payroll & HR': ['Medium', 'Not assessed', 'Annual', -400], 'VAT & tax compliance': ['High', 'Needs improvement', 'Annual', -330], 'IT general controls': ['Medium', 'Not assessed', 'Annual', -500], 'Capex projects': ['Medium', 'Not assessed', 'Annual', -600],
      };
      for (const area of AREAS) {
        const [inherent_risk, control_rating, frequency, last] = risk[area];
        uni[area] = regCreate('ia_universe', { area, inherent_risk, control_rating, frequency, last_audited: d(last), process_owner: area.split(' ')[0] + ' head' }, ia).id;
      }
      const plan: [string, string, number, string][] = [
        ['Weighbridge & gate', 'Q1 (Jul–Sep)', 15, 'completed'], ['Scrap yard grading', 'Q2 (Oct–Dec)', 20, 'in_progress'], ['Sales, pricing & credit', 'Q2 (Oct–Dec)', 18, 'planned'],
        ['VAT & tax compliance', 'Q3 (Jan–Mar)', 12, 'planned'], ['Treasury & bank', 'Q3 (Jan–Mar)', 10, 'planned'], ['Inventory & yard survey', 'Q4 (Apr–Jun)', 15, 'planned'], ['IT general controls', 'Q4 (Apr–Jun)', 12, 'deferred'],
      ];
      const planIds: Record<string, number> = {};
      for (const [area, quarter, days, st] of plan) {
        const p = regCreate('ia_plan', { fiscal_year: '2026-27', universe_id: uni[area], quarter, lead_auditor: 'Internal Auditor', budget_days: days, actual_days: st === 'completed' ? days + 2 : st === 'in_progress' ? Math.round(days / 2) : 0, objective: `Assess design and operating effectiveness of controls over ${area.toLowerCase()}.` }, ia);
        if (st !== 'planned') regStatus('ia_plan', p.id, st, ia);
        planIds[area] = p.id;
      }
      const e1 = regCreate('ia_engagements', { title: 'Weighbridge & gate controls review', plan_id: planIds['Weighbridge & gate'], start_date: d(-110), end_date: d(-90), team: 'IA team A', opinion: 'Needs improvement', scope: 'Tare reuse, manual overrides, off-shift weighments, CCTV retention.' }, ia);
      for (const s of ['fieldwork', 'reporting', 'closed']) regStatus('ia_engagements', e1.id, s, ia);
      const e2 = regCreate('ia_engagements', { title: 'Scrap grading & deduction review', plan_id: planIds['Scrap yard grading'], start_date: d(-15), end_date: d(10), team: 'IA team A + QC', scope: 'Deduction % by grader and supplier, grade drift, radiation log.' }, ia);
      regStatus('ia_engagements', e2.id, 'fieldwork', ia);
      regCreate('ia_engagements', { title: 'Dealer credit & price overrides', plan_id: planIds['Sales, pricing & credit'], start_date: d(20), end_date: d(40), team: 'IA team B' }, ia);
      const findings: [number, string, string, string, number, number, string, string, string | null][] = [
        [e1.id, 'Standard tare reused for the same vehicle on 9 trips', 'High', 'Plant Head', -20, 4_20_000, 'Several scrap trucks were weighed out using the stored standard tare instead of a live tare.', 'Disable stored tare for scrap receipts; require live tare with CCTV snapshot.', 'Agreed. IT to change configuration by month end.'],
        [e1.id, 'Manual weight overrides approved by the shift supervisor of the same shift', 'Medium', 'Plant Head', -5, 0, 'Override approvals were given by the supervisor of the operator raising them.', 'Route overrides to the plant head or MD only.', 'Approval matrix updated.'],
        [e1.id, 'CCTV retention only 7 days at weighbridge 2', 'Low', 'IT Manager', 30, 0, 'Footage needed for disputes is overwritten after 7 days.', 'Increase retention to 90 days.', 'NVR storage ordered.'],
        [e2.id, 'Deduction % for supplier V-006 consistently below peers', 'High', 'Yard In-charge', 14, 12_50_000, 'Average deduction 1.1 % vs 3.4 % for the same grade from other suppliers.', 'Rotate graders; second-grader check on 1 in 5 loads.', null],
        [e2.id, 'Radiation alarm log not countersigned', 'Medium', 'HSE Officer', -3, 0, 'Two alarm events in the period lack HSE countersignature.', 'Countersign within 24 h; add to daily checklist.', 'Will be implemented from next week.'],
        [e2.id, 'Grade mix drifting toward HMS-1 in afternoon shift', 'Critical', 'Plant Head', 7, 28_00_000, 'Share of HMS-1 graded loads rose from 38 % to 55 % on shift B without a change in suppliers.', 'Blind re-grading sample; analyse yield by declared grade.', null],
      ];
      for (const [eng, title, rating, owner, due, amt, observation, recommendation, response] of findings) {
        const f = regCreate('ia_findings', { engagement_id: eng, title, rating, owner, action_due: d(due), amount_at_risk: amt, observation, recommendation, management_response: response }, ia);
        if (response) regStatus('ia_findings', f.id, 'response_received', ia);
        if (response && due > 0) regStatus('ia_findings', f.id, 'action_in_progress', ia);
        if (title.startsWith('Manual weight')) { regStatus('ia_findings', f.id, 'implemented', ia); }
      }
      const cases: [string, string, string, string, string][] = [
        ['Weight or grade manipulation', 'Scrap yard', 'A grader and a supplier\'s agent', 'Loads from one supplier are always graded HMS-1 even when they visibly contain light scrap and rust; the agent meets the grader after shift.', 'investigating'],
        ['Bribery & kickbacks', 'Dispatch', 'Loading crew', 'Truck drivers are asked for cash to load quickly; trucks that do not pay wait for hours at the FG yard.', 'triage'],
        ['Safety violation', 'Rolling mill', '', 'Guards removed from the cooling-bed transfer to speed up cobble clearing; this happened before the hand injury last month.', 'received'],
      ];
      for (const [category, location, involved, description, status] of cases) {
        const r = whistleIntake({ category, location, involved, description });
        const w = one('SELECT id FROM ia_whistle WHERE case_code = ?', r.case_code)!;
        if (status !== 'received') {
          update('ia_whistle', w.id, { status, severity: category.startsWith('Weight') ? 'High' : 'Medium', assigned_to: 'auditor' });
          insert('ia_whistle_notes', { case_id: w.id, on_date: d(-3), author: 'auditor', note: 'Report received and assigned. We may ask follow-up questions here.', visible: 1 });
          if (status === 'investigating') insert('ia_whistle_notes', { case_id: w.id, on_date: d(-1), author: 'auditor', note: 'Pulled 60 days of grading data; blind re-grade scheduled.', visible: 0 });
        }
      }
    } finally {
      setClock(null);
    }
  },
} satisfies ModuleDef;

export type { FUser };
