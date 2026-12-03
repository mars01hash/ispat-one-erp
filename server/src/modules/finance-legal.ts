// Module 35 — Legal, Insurance & Admin services. Paperwork registers with due dates feeding the compliance calendar:
// litigation (hearing calendar), contracts (renewals), land & property, insurance policies & claims,
// company secretarial (board meetings, RJSC filings) and an admin help desk that every user can raise tickets on.
import type { ModuleDef } from '../modules.ts';
import { allow } from '../auth.ts';
import { defineRegister, regCreate, regStatus } from '../registers.ts';
import { all, one, run, today, setClock, AppError } from '../db.ts';
import { U } from './finance-lib.ts';

const COURTS = ['High Court Division, Dhaka', 'District Judge Court, Chattogram', 'Joint District Judge Court, Chattogram', 'Labour Court, Chattogram', 'Customs, Excise & VAT Appellate Tribunal', 'Chief Metropolitan Magistrate Court (NI Act)', 'Land Survey Tribunal'];

export default {
  id: 'legal',
  title: 'Legal, Insurance & Admin',
  order: 66,
  access: { fin_controller: 'w', accounts: 'r' },
  init() {
    defineRegister({
      key: 'legal_cases', title: 'Litigation register', module: 'legal', numbering: 'CASE',
      description: 'Land, labour, customs/VAT, recovery suits and cheque-dishonour (NI Act s.138) cases with the next hearing date.',
      statuses: ['filed', 'hearing', 'judgment_reserved', 'decided', 'appeal', 'closed'],
      fields: [
        { k: 'title', label: 'Case title', type: 'text', required: true },
        { k: 'case_type', label: 'Type', type: 'select', options: ['Land', 'Labour', 'Customs', 'VAT', 'Money recovery', 'Cheque dishonour (NI Act)', 'Contract', 'Writ petition', 'Criminal'], required: true },
        { k: 'court', label: 'Court / forum', type: 'select', options: COURTS },
        { k: 'case_no', label: 'Court case no.', type: 'text' },
        { k: 'our_role', label: 'Company is', type: 'select', options: ['Plaintiff / petitioner', 'Defendant / respondent'] },
        { k: 'counterparty', label: 'Counterparty', type: 'text' },
        { k: 'next_hearing', label: 'Next hearing', type: 'date' },
        { k: 'lawyer', label: 'Panel lawyer', type: 'text', list: false },
        { k: 'claim_amount', label: 'Amount involved', type: 'money' },
        { k: 'fees_paid', label: 'Legal fees paid', type: 'money', list: false },
        { k: 'provision', label: 'Provision booked', type: 'money', list: false },
        { k: 'notes', label: 'Status notes', type: 'textarea' },
      ],
      dueField: 'next_hearing', order: 'next_hearing IS NULL, next_hearing',
    });
    defineRegister({
      key: 'legal_hearings', title: 'Hearing log', module: 'legal',
      fields: [
        { k: 'case_id', label: 'Case', type: 'ref', ref: 'legal_cases', required: true },
        { k: 'hearing_date', label: 'Hearing date', type: 'date', required: true },
        { k: 'purpose', label: 'Purpose', type: 'select', options: ['Filing', 'Hearing', 'Evidence', 'Argument', 'Judgment', 'Adjourned'] },
        { k: 'attended_by', label: 'Attended by', type: 'text' },
        { k: 'outcome', label: 'Outcome', type: 'textarea' },
        { k: 'next_date', label: 'Next date', type: 'date' },
      ],
      hooks: { afterSave: (row) => { if (row.next_date) run('UPDATE reg_legal_cases SET next_hearing = ? WHERE id = ? AND (next_hearing IS NULL OR next_hearing < ?)', row.next_date, row.case_id, row.next_date); } },
    });
    defineRegister({
      key: 'legal_contracts', title: 'Contracts repository', module: 'legal', numbering: 'CTR',
      description: 'Supply, dealer, lease and service agreements with renewal alerts.',
      statuses: ['draft', 'active', 'renewal_due', 'renewed', 'expired', 'terminated'],
      fields: [
        { k: 'title', label: 'Contract', type: 'text', required: true },
        { k: 'contract_type', label: 'Type', type: 'select', options: ['Scrap supply', 'Dealer agreement', 'Lease', 'Service / AMC', 'Transport', 'Power / gas', 'Technology / licence', 'Loan / facility', 'NDA'], required: true },
        { k: 'counterparty', label: 'Counterparty', type: 'text', required: true },
        { k: 'start_date', label: 'Start', type: 'date' },
        { k: 'end_date', label: 'End', type: 'date' },
        { k: 'renewal_date', label: 'Renewal notice by', type: 'date' },
        { k: 'value', label: 'Contract value', type: 'money' },
        { k: 'owner', label: 'Owner', type: 'text', list: false },
        { k: 'terms', label: 'Key terms', type: 'textarea' },
      ],
      dueField: 'renewal_date',
    });
    defineRegister({
      key: 'legal_property', title: 'Land & property', module: 'legal', numbering: 'LND',
      description: 'Deeds, mutation (namjari), khatian, land development tax and leases.',
      statuses: ['owned', 'leased', 'under_dispute', 'disposed'],
      fields: [
        { k: 'description', label: 'Property', type: 'text', required: true },
        { k: 'mouza', label: 'Mouza / location', type: 'text' },
        { k: 'dag_no', label: 'Dag no.', type: 'text' },
        { k: 'khatian', label: 'Khatian (RS/BS)', type: 'text' },
        { k: 'area_decimal', label: 'Area (decimal)', type: 'number' },
        { k: 'deed_no', label: 'Deed no. & date', type: 'text', list: false },
        { k: 'mutation_done', label: 'Mutation done', type: 'bool' },
        { k: 'land_tax_due', label: 'Land tax due', type: 'date' },
        { k: 'book_value', label: 'Book value', type: 'money' },
        { k: 'remarks', label: 'Remarks', type: 'textarea' },
      ],
      dueField: 'land_tax_due',
    });
    defineRegister({
      key: 'legal_insurance', title: 'Insurance policies', module: 'legal', numbering: 'INS',
      description: 'Fire/IAR, marine cargo, motor, group life/health and machinery-breakdown policies with renewals.',
      statuses: ['active', 'renewal_due', 'renewed', 'lapsed'],
      fields: [
        { k: 'policy_no', label: 'Policy no.', type: 'text', required: true },
        { k: 'policy_type', label: 'Cover', type: 'select', options: ['Fire & IAR', 'Marine cargo (open cover)', 'Motor', 'Group life', 'Group health', 'Machinery breakdown', 'Public liability', 'Cash in transit'], required: true },
        { k: 'insurer', label: 'Insurer', type: 'text', required: true },
        { k: 'sum_insured', label: 'Sum insured', type: 'money' },
        { k: 'premium', label: 'Annual premium', type: 'money' },
        { k: 'start_date', label: 'From', type: 'date' },
        { k: 'expiry', label: 'Expiry', type: 'date' },
        { k: 'assets_covered', label: 'Assets / risks covered', type: 'textarea' },
      ],
      dueField: 'expiry',
    });
    defineRegister({
      key: 'legal_claims', title: 'Insurance claims', module: 'legal', numbering: 'CLM',
      statuses: ['intimated', 'surveyed', 'documents_submitted', 'settled', 'repudiated'],
      transitions: { intimated: ['surveyed', 'repudiated'], surveyed: ['documents_submitted', 'repudiated'], documents_submitted: ['settled', 'repudiated'] },
      fields: [
        { k: 'policy_id', label: 'Policy', type: 'ref', ref: 'legal_insurance', required: true },
        { k: 'loss_date', label: 'Date of loss', type: 'date', required: true },
        { k: 'description', label: 'Loss', type: 'text', required: true },
        { k: 'claimed', label: 'Amount claimed', type: 'money' },
        { k: 'surveyor', label: 'Surveyor', type: 'text' },
        { k: 'settled_amount', label: 'Amount settled', type: 'money' },
        { k: 'follow_up', label: 'Follow up by', type: 'date' },
        { k: 'notes', label: 'Notes', type: 'textarea' },
      ],
      dueField: 'follow_up',
    });
    defineRegister({
      key: 'legal_board', title: 'Board & general meetings', module: 'legal', numbering: 'BM',
      statuses: ['scheduled', 'held', 'minutes_signed'],
      fields: [
        { k: 'meeting_type', label: 'Meeting', type: 'select', options: ['Board meeting', 'Audit committee', 'AGM', 'EGM', 'Management committee'], required: true },
        { k: 'meeting_date', label: 'Date', type: 'date', required: true },
        { k: 'agenda', label: 'Agenda', type: 'textarea', required: true },
        { k: 'resolutions', label: 'Resolutions', type: 'textarea' },
        { k: 'minutes_due', label: 'Minutes to be signed by', type: 'date' },
      ],
      dueField: 'minutes_due',
    });
    defineRegister({
      key: 'legal_rjsc', title: 'RJSC & statutory filings', module: 'legal', numbering: 'RJSC',
      statuses: ['pending', 'filed', 'late'],
      fields: [
        { k: 'form', label: 'Form / return', type: 'select', options: ['Schedule X (annual return)', 'Form XII (directors)', 'Form XV (registered office)', 'Form 117 (share transfer)', 'Audited financials', 'Income tax return', 'BSEC disclosure'], required: true },
        { k: 'period', label: 'For period', type: 'text' },
        { k: 'due_date', label: 'Due', type: 'date', required: true },
        { k: 'filed_on', label: 'Filed on', type: 'date' },
        { k: 'reference', label: 'Reference', type: 'text' },
        { k: 'fee', label: 'Fee', type: 'money' },
      ],
      dueField: 'due_date',
    });
    defineRegister({
      key: 'legal_tickets', title: 'Admin help desk', module: 'legal', numbering: 'TKT',
      description: 'IT, guest house, canteen, colony/quarter, pool vehicle and facility requests.',
      statuses: ['open', 'in_progress', 'resolved', 'closed'],
      fields: [
        { k: 'subject', label: 'Subject', type: 'text', required: true },
        { k: 'category', label: 'Category', type: 'select', options: ['IT & ERP', 'Guest house', 'Canteen', 'Colony / quarter', 'Pool vehicle', 'Facility & repairs', 'Stationery'], required: true },
        { k: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Normal', 'High', 'Urgent'], default: 'Normal' },
        { k: 'raised_by', label: 'Raised by', type: 'text', readonly: true },
        { k: 'assigned_to', label: 'Assigned to', type: 'text' },
        { k: 'due', label: 'Target date', type: 'date' },
        { k: 'details', label: 'Details', type: 'textarea' },
        { k: 'resolution', label: 'Resolution', type: 'textarea' },
      ],
      hooks: { beforeSave: (data, user, existing) => { if (!existing) data.raised_by = user.username; } },
    });
  },
  routes(api) {
    api.get('/legal/summary', allow('legal'), (_req, res) => {
      const t = today(), in30 = new Date(Date.parse(t) + 30 * 86400_000).toISOString().slice(0, 10);
      res.json({
        hearings: all("SELECT id, no, title, case_type, court, next_hearing, counterparty, status FROM reg_legal_cases WHERE next_hearing >= ? AND status NOT IN ('closed') ORDER BY next_hearing LIMIT 50", t),
        open_cases: one("SELECT COUNT(*) n, COALESCE(SUM(claim_amount),0) amt, COALESCE(SUM(provision),0) prov FROM reg_legal_cases WHERE status != 'closed'")!,
        renewals: all("SELECT id, no, title, counterparty, renewal_date, end_date FROM reg_legal_contracts WHERE renewal_date <= ? AND status NOT IN ('renewed','expired','terminated') ORDER BY renewal_date", in30),
        policies: one("SELECT COUNT(*) n, COALESCE(SUM(sum_insured),0) si, COALESCE(SUM(premium),0) prem FROM reg_legal_insurance WHERE status IN ('active','renewal_due')")!,
        expiring_policies: all("SELECT id, no, policy_no, policy_type, insurer, expiry FROM reg_legal_insurance WHERE expiry <= ? AND status IN ('active','renewal_due') ORDER BY expiry", in30),
        open_claims: one("SELECT COUNT(*) n, COALESCE(SUM(claimed),0) amt FROM reg_legal_claims WHERE status NOT IN ('settled','repudiated')")!,
        tickets: all("SELECT status, COUNT(*) n FROM reg_legal_tickets GROUP BY status"),
      });
    });
    /** Any signed-in user can raise a help-desk ticket and see their own. */
    api.post('/legal/helpdesk', (req, res) => {
      const u = U(req);
      if (!req.body?.subject?.trim()) throw new AppError('Enter a subject');
      res.json(regCreate('legal_tickets', { subject: req.body.subject, category: req.body.category || 'IT & ERP', priority: req.body.priority || 'Normal', details: req.body.details ?? '' }, u));
    });
    api.get('/legal/helpdesk/mine', (req, res) => res.json(all('SELECT id, no, subject, category, priority, status, assigned_to, resolution, created_at FROM reg_legal_tickets WHERE raised_by = ? ORDER BY id DESC', U(req).username)));
  },
  dashboard() {
    const t = today(), in7 = new Date(Date.parse(t) + 7 * 86400_000).toISOString().slice(0, 10);
    const h = one("SELECT COUNT(*) n FROM reg_legal_cases WHERE next_hearing BETWEEN ? AND ? AND status != 'closed'", t, in7)!.n;
    const p = one("SELECT COUNT(*) n FROM reg_legal_insurance WHERE expiry <= ? AND status IN ('active','renewal_due')", in7)!.n;
    const alerts = [];
    if (h) alerts.push({ level: 'info', text: `${h} court hearing(s) in the next 7 days`, link: '/legal' });
    if (p) alerts.push({ level: 'danger', text: `${p} insurance polic(ies) expire within 7 days`, link: '/legal' });
    return { alerts };
  },
  seed() {
    const u = { username: 'cfo', role: 'fin_controller' };
    const d = (n: number) => new Date(Date.parse(today()) + n * 86400_000).toISOString().slice(0, 10);
    try {
      const cases: [string, string, string, string, string, number, number, string][] = [
        ['Khas land boundary dispute — east yard', 'Land', 'Joint District Judge Court, Chattogram', 'Defendant / respondent', 'Local claimants (Md. Rahman & others)', 4, 2_50_00_000, 'hearing'],
        ['Recovery suit — dealer outstanding (Rangpur)', 'Money recovery', 'District Judge Court, Chattogram', 'Plaintiff / petitioner', 'Former dealer, Rangpur', 11, 86_40_000, 'hearing'],
        ['Cheque dishonour — NI Act s.138', 'Cheque dishonour (NI Act)', 'Chief Metropolitan Magistrate Court (NI Act)', 'Plaintiff / petitioner', 'Dealer, Bogura', 2, 24_00_000, 'hearing'],
        ['VAT demand on billet transfer (FY 2022-23)', 'VAT', 'Customs, Excise & VAT Appellate Tribunal', 'Defendant / respondent', 'Commissioner, Customs Excise & VAT, Chattogram', 25, 3_10_00_000, 'judgment_reserved'],
        ['Wrongful termination claim', 'Labour', 'Labour Court, Chattogram', 'Defendant / respondent', 'Ex-employee (crane operator)', 18, 6_50_000, 'hearing'],
        ['Customs valuation of HMS shipment', 'Customs', 'High Court Division, Dhaka', 'Plaintiff / petitioner', 'NBR / Customs House Chattogram', 46, 1_20_00_000, 'filed'],
      ];
      for (const [title, case_type, court, our_role, counterparty, nh, claim_amount, status] of cases) {
        const c = regCreate('legal_cases', { title, case_type, court, our_role, counterparty, next_hearing: d(nh), claim_amount, case_no: `${case_type.slice(0, 3).toUpperCase()}-${1000 + Math.floor(Math.random() * 8000)}/2025`, lawyer: 'Barrister S. Hossain & Associates', fees_paid: Math.round(claim_amount * 0.01), provision: case_type === 'VAT' ? 1_00_00_000 : 0, status: 'filed' }, u);
        if (status !== 'filed') regStatus('legal_cases', c.id, 'hearing', u);
        if (status === 'judgment_reserved') regStatus('legal_cases', c.id, 'judgment_reserved', u);
        regCreate('legal_hearings', { case_id: c.id, hearing_date: d(nh - 30), purpose: 'Hearing', attended_by: 'Panel lawyer', outcome: 'Adjourned at the request of the other side', next_date: d(nh) }, u);
      }
      const contracts: [string, string, string, number, number, number][] = [
        ['Annual HMS supply — rate contract', 'Scrap supply', 'PHP Ship Breaking & Recycling', -200, 165, 60_00_00_000],
        ['Dealer agreement — Dhaka North', 'Dealer agreement', 'Dealer network (Dhaka North)', -320, 20, 0],
        ['Head-office lease, Agrabad', 'Lease', 'Agrabad Commercial Properties', -700, 28, 1_20_00_000],
        ['Gas supply agreement (RHF)', 'Power / gas', 'Karnaphuli Gas Distribution Co.', -900, 9, 0],
        ['Roll-shop AMC', 'Service / AMC', 'Padma Rolls & Spares Ltd.', -150, 200, 85_00_000],
        ['Contract transport — staff bus', 'Transport', 'Meghna Transport', -30, 330, 54_00_000],
      ];
      for (const [title, contract_type, counterparty, s, e, value] of contracts) {
        const c = regCreate('legal_contracts', { title, contract_type, counterparty, start_date: d(s), end_date: d(e), renewal_date: d(e - 30), value, owner: 'Company Secretary', status: 'draft' }, u);
        regStatus('legal_contracts', c.id, e - 30 < 15 ? 'renewal_due' : 'active', u);
      }
      for (const [description, mouza, dag_no, khatian, area, tax] of [['Main factory land', 'Baro Kumira', '1123-1131', 'BS 412', 1250, 75], ['Scrap-yard extension', 'Baro Kumira', '1140', 'BS 418', 310, 20], ['Staff colony plot', 'Sitakunda', '77', 'RS 21', 95, -10]] as const)
        regCreate('legal_property', { description, mouza, dag_no, khatian, area_decimal: area, mutation_done: description !== 'Scrap-yard extension' ? 1 : 0, land_tax_due: d(tax), book_value: Math.round(area * 3_00_000), status: description === 'Scrap-yard extension' ? 'under_dispute' : 'owned' }, u);
      const policies: [string, string, string, number, number, number][] = [
        ['Fire & IAR', 'Green Delta Insurance PLC', 'GDI/IAR/26/0441', 6_50_00_00_000, 1_95_00_000, 150],
        ['Machinery breakdown', 'Pragati Insurance Ltd.', 'PIL/MB/26/118', 3_20_00_00_000, 88_00_000, 150],
        ['Marine cargo (open cover)', 'Reliance Insurance Ltd.', 'RIL/MC/OC/26/77', 2_00_00_00_000, 42_00_000, 6],
        ['Motor', 'Green Delta Insurance PLC', 'GDI/MTR/26/9031', 2_20_00_000, 6_10_000, 45],
        ['Group health', 'MetLife Bangladesh', 'MLB/GH/26/2210', 25_00_00_000, 38_00_000, 210],
      ];
      const pol: Record<string, number> = {};
      for (const [policy_type, insurer, policy_no, sum_insured, premium, exp] of policies)
        pol[policy_type] = regCreate('legal_insurance', { policy_type, insurer, policy_no, sum_insured, premium, start_date: d(exp - 365), expiry: d(exp), status: exp < 30 ? 'renewal_due' : 'active', assets_covered: policy_type === 'Fire & IAR' ? 'Buildings, plant & machinery, stocks at Baro Kumira' : '' }, u).id;
      const c1 = regCreate('legal_claims', { policy_id: pol['Machinery breakdown'], loss_date: d(-40), description: 'Stand-7 gearbox failure', claimed: 46_00_000, surveyor: 'Hoda Vasi Surveyors', follow_up: d(5) }, u);
      regStatus('legal_claims', c1.id, 'surveyed', u); regStatus('legal_claims', c1.id, 'documents_submitted', u);
      const c2 = regCreate('legal_claims', { policy_id: pol['Marine cargo (open cover)'], loss_date: d(-75), description: 'Short-landed HMS — 38 MT', claimed: 22_80_000, surveyor: 'Bangladesh Surveyors Ltd.', settled_amount: 19_40_000 }, u);
      regStatus('legal_claims', c2.id, 'surveyed', u); regStatus('legal_claims', c2.id, 'documents_submitted', u); regStatus('legal_claims', c2.id, 'settled', u);
      const b1 = regCreate('legal_board', { meeting_type: 'Board meeting', meeting_date: d(-20), agenda: 'Q1 accounts; IF-2 capex; working-capital limits renewal', resolutions: 'Q1 accounts adopted; IF-2 budget ৳18 Cr approved', minutes_due: d(-5) }, u);
      regStatus('legal_board', b1.id, 'held', u);
      regCreate('legal_board', { meeting_type: 'Audit committee', meeting_date: d(12), agenda: 'Internal audit plan progress; whistle-blower cases; fraud radar review', minutes_due: d(27) }, u);
      regCreate('legal_board', { meeting_type: 'AGM', meeting_date: d(26), agenda: 'Adoption of audited financial statements FY 2025-26; dividend; auditors', minutes_due: d(41) }, u);
      for (const [form, period, due, filed] of [['Schedule X (annual return)', 'AGM 2025', -60, -62], ['Audited financials', 'FY 2025-26', 50, null], ['Income tax return', 'AY 2026-27', -2, null], ['Form XII (directors)', 'Director change', 14, null]] as const) {
        const r = regCreate('legal_rjsc', { form, period, due_date: d(due), filed_on: filed != null ? d(filed) : null, fee: 5000 }, u);
        if (filed != null) regStatus('legal_rjsc', r.id, 'filed', u);
        else if (due < 0) regStatus('legal_rjsc', r.id, 'late', u);
      }
      for (const [subject, category, priority, who, st] of [
        ['ERP printer at weighbridge 2 not printing', 'IT & ERP', 'High', 'wb', 'in_progress'], ['Guest house booking — BSTI auditors (2 nights)', 'Guest house', 'Normal', 'qc', 'open'],
        ['Canteen meal count for night shift', 'Canteen', 'Low', 'mill', 'resolved'], ['Colony quarter B-12 water leakage', 'Colony / quarter', 'Normal', 'melt', 'open'],
        ['Pool vehicle for bank visit (Agrabad)', 'Pool vehicle', 'Normal', 'accounts', 'closed'],
      ] as const) {
        const t = regCreate('legal_tickets', { subject, category, priority, assigned_to: category === 'IT & ERP' ? 'IT desk' : 'Admin officer', due: d(3) }, { username: who, role: 'x' });
        if (st !== 'open') regStatus('legal_tickets', t.id, st === 'closed' || st === 'resolved' ? 'in_progress' : st, u);
        if (st === 'resolved' || st === 'closed') regStatus('legal_tickets', t.id, 'resolved', u);
        if (st === 'closed') regStatus('legal_tickets', t.id, 'closed', u);
      }
    } finally {
      setClock(null);
    }
  },
} satisfies ModuleDef;
