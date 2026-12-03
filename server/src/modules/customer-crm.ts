// Module 23 — CRM, Marketing & After-Sales: project lead pipeline (Kanban), campaigns with ROI, complaint
// management with SLA, NPS surveys and a market price survey of competitor brands.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { defineRegister, regCreate, regStatus, regUpdate } from '../registers.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { priceFor } from '../services.ts';
import { U, r1, r2, num, str, isDate, addDays, daysAgo, seedDay, rng } from './customer-lib.ts';

export const STAGES = ['lead', 'site_visit', 'quotation', 'negotiation', 'won', 'lost'] as const;
/** Default win probability by stage, for the weighted pipeline. */
const PROB: Record<string, number> = { lead: 10, site_visit: 25, quotation: 45, negotiation: 70, won: 100, lost: 0 };
const NEXT: Record<string, string[]> = {
  lead: ['site_visit', 'quotation', 'lost'], site_visit: ['quotation', 'lost'], quotation: ['negotiation', 'won', 'lost'],
  negotiation: ['quotation', 'won', 'lost'], won: [], lost: ['lead'],
};
export const COMPLAINT_CATEGORIES = ['Quality', 'Weight', 'Delivery', 'Behaviour'];
/** SLA in days by complaint category. */
export const SLA_DAYS: Record<string, number> = { Quality: 7, Weight: 3, Delivery: 2, Behaviour: 5 };
const BRANDS = ['MEGHNA 500W', 'BSRM', 'AKS', 'KSRM', 'GPH', 'Rahim Steel', 'SS Steel', 'Anwar Ispat'];

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS crm_leads (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, name TEXT NOT NULL, developer TEXT, segment TEXT, location TEXT, zone TEXT, district TEXT,
  stage TEXT NOT NULL DEFAULT 'lead', est_rebar_mt REAL DEFAULT 0, consultant TEXT, contractor TEXT, competitor TEXT, competitor_price REAL,
  quoted_price REAL, probability REAL, expected_close TEXT, owner TEXT, campaign_id INTEGER, customer_id INTEGER, lost_reason TEXT,
  notes TEXT, stage_changed_at TEXT, created_by TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS crm_lead_activities (
  id INTEGER PRIMARY KEY, lead_id INTEGER REFERENCES crm_leads(id), ts TEXT, kind TEXT, text TEXT, by TEXT);
CREATE INDEX IF NOT EXISTS ix_crm_leads_stage ON crm_leads(stage);
`;

type User = { username: string; role: string };

export function createLead(d: Row, user: User) {
  const name = str(d.name, 'Project name');
  const est = num(d.est_rebar_mt ?? 0, 'Estimated rebar (MT)', { min: 0 });
  if (d.zone && !one('SELECT id FROM zones WHERE code = ?', d.zone)) throw new AppError('Unknown zone');
  if (d.expected_close && !isDate(d.expected_close)) throw new AppError('Expected close must be a date');
  if (d.campaign_id && !one('SELECT id FROM reg_crm_campaigns WHERE id = ?', d.campaign_id)) throw new AppError('Unknown campaign');
  return tx(() => {
    const row = {
      no: nextNo('LEAD'), name, developer: d.developer || null, segment: d.segment || null, location: d.location || null, zone: d.zone || null, district: d.district || null,
      stage: 'lead', est_rebar_mt: est, consultant: d.consultant || null, contractor: d.contractor || null, competitor: d.competitor || null,
      competitor_price: d.competitor_price ? num(d.competitor_price, 'Competitor price', { min: 0 }) : null, quoted_price: null, probability: PROB.lead,
      expected_close: d.expected_close || null, owner: d.owner || user.username, campaign_id: d.campaign_id || null, notes: d.notes || null,
      stage_changed_at: nowIso(), created_by: user.username, created_at: nowIso(), updated_at: nowIso(),
    };
    const id = insert('crm_leads', row);
    insert('crm_lead_activities', { lead_id: id, ts: nowIso(), kind: 'created', text: `Lead created (${est} MT)`, by: user.username });
    audit(user.username, 'crm_leads', id, 'created', undefined, row);
    return one('SELECT * FROM crm_leads WHERE id = ?', id)!;
  });
}

const EDITABLE = ['name', 'developer', 'segment', 'location', 'zone', 'district', 'est_rebar_mt', 'consultant', 'contractor', 'competitor', 'competitor_price', 'quoted_price', 'expected_close', 'owner', 'campaign_id', 'notes', 'probability'];
export function updateLead(id: number, d: Row, user: User) {
  const before = one('SELECT * FROM crm_leads WHERE id = ?', id);
  if (!before) throw new AppError('Lead not found', 404);
  const data: Row = {};
  for (const k of EDITABLE) if (d[k] !== undefined) data[k] = d[k] === '' ? null : d[k];
  if ('name' in data) data.name = str(data.name, 'Project name');
  for (const k of ['est_rebar_mt', 'competitor_price', 'quoted_price', 'probability']) if (data[k] != null) data[k] = num(data[k], k.replace(/_/g, ' '), { min: 0, max: k === 'probability' ? 100 : undefined });
  if (data.expected_close && !isDate(data.expected_close)) throw new AppError('Expected close must be a date');
  if (!Object.keys(data).length) return before;
  update('crm_leads', id, { ...data, updated_at: nowIso() });
  const changed = Object.fromEntries(Object.keys(data).filter((k) => before[k] != data[k]).map((k) => [k, before[k]]));
  if (Object.keys(changed).length) audit(user.username, 'crm_leads', id, 'updated', changed, Object.fromEntries(Object.keys(changed).map((k) => [k, data[k]])));
  return one('SELECT * FROM crm_leads WHERE id = ?', id)!;
}

/** Moves a lead along the pipeline. Lost needs a reason; won may link (or require) a customer account. */
export function moveLead(id: number, to: string, d: { reason?: string; customer_id?: number; quoted_price?: number }, user: User) {
  return tx(() => {
    const l = one('SELECT * FROM crm_leads WHERE id = ?', id);
    if (!l) throw new AppError('Lead not found', 404);
    if (!STAGES.includes(to as any)) throw new AppError('Unknown stage');
    if (l.stage === to) return l;
    if (!NEXT[l.stage].includes(to)) throw new AppError(`Cannot move a lead from ${l.stage.replace('_', ' ')} to ${to.replace('_', ' ')}`);
    const data: Row = { stage: to, probability: PROB[to], stage_changed_at: nowIso(), updated_at: nowIso() };
    if (to === 'lost') {
      if (!d.reason?.trim()) throw new AppError('Give the reason the lead was lost (price, competitor, project shelved…)');
      data.lost_reason = d.reason.trim();
    }
    if (to === 'quotation' || to === 'negotiation') {
      if (d.quoted_price != null && d.quoted_price !== ('' as any)) data.quoted_price = num(d.quoted_price, 'Quoted price', { min: 1 });
      if (to === 'quotation' && !l.quoted_price && data.quoted_price == null) throw new AppError('Enter the quoted price per MT');
    }
    if (to === 'won') {
      if (d.customer_id) {
        if (!one('SELECT id FROM customers WHERE id = ?', d.customer_id)) throw new AppError('Customer not found');
        data.customer_id = d.customer_id;
      }
    }
    update('crm_leads', id, data);
    insert('crm_lead_activities', { lead_id: id, ts: nowIso(), kind: 'stage', text: `${l.stage} → ${to}${data.lost_reason ? ` (${data.lost_reason})` : ''}`, by: user.username });
    audit(user.username, 'crm_leads', id, 'stage', { stage: l.stage }, { stage: to, reason: data.lost_reason });
    return one('SELECT * FROM crm_leads WHERE id = ?', id)!;
  });
}

/** NPS = % promoters (9–10) − % detractors (0–6). */
export function nps(scores: number[]) {
  if (!scores.length) return null;
  const p = scores.filter((s) => s >= 9).length, d = scores.filter((s) => s <= 6).length;
  return Math.round(((p - d) / scores.length) * 100);
}

export function crmKpis() {
  const t = today();
  const pipeline = STAGES.map((s) => {
    const r = one('SELECT COUNT(*) n, COALESCE(SUM(est_rebar_mt),0) mt, COALESCE(SUM(est_rebar_mt * probability / 100.0),0) wmt FROM crm_leads WHERE stage = ?', s)!;
    return { stage: s, n: r.n, mt: r1(r.mt), weighted_mt: r1(r.wmt) };
  });
  const closed = one("SELECT SUM(stage='won') won, SUM(stage='lost') lost FROM crm_leads WHERE stage IN ('won','lost')")!;
  const complaints = one(`SELECT COUNT(*) n, SUM(status NOT IN ('closed','cancelled')) open, SUM(status NOT IN ('closed','cancelled') AND sla_due < ?) overdue FROM reg_crm_complaints`, t)!;
  const resolved = all("SELECT created_at, updated_at, sla_due FROM reg_crm_complaints WHERE status = 'closed'");
  const avgDays = resolved.length ? resolved.reduce((s, r) => s + (Date.parse(r.updated_at) - Date.parse(r.created_at)) / 86400_000, 0) / resolved.length : null;
  const withinSla = resolved.length ? (resolved.filter((r) => !r.sla_due || r.updated_at.slice(0, 10) <= r.sla_due).length / resolved.length) * 100 : null;
  const byCategory = all("SELECT category, COUNT(*) n, SUM(status NOT IN ('closed','cancelled')) open FROM reg_crm_complaints GROUP BY category ORDER BY n DESC");
  const surveys = all('SELECT date, score FROM reg_crm_nps ORDER BY date');
  const months = [...new Set(surveys.map((s) => s.date.slice(0, 7)))].sort();
  const npsTrend = months.map((m) => {
    const sc = surveys.filter((s) => s.date.startsWith(m)).map((s) => s.score);
    return { month: m, nps: nps(sc), responses: sc.length };
  });
  const campaigns = all(`SELECT c.id, c.no, c.name, c.type, c.date, c.cost, c.attendees,
      (SELECT COUNT(*) FROM crm_leads l WHERE l.campaign_id = c.id) leads,
      (SELECT COALESCE(SUM(est_rebar_mt),0) FROM crm_leads l WHERE l.campaign_id = c.id AND l.stage = 'won') won_mt,
      (SELECT COALESCE(SUM(est_rebar_mt * probability / 100.0),0) FROM crm_leads l WHERE l.campaign_id = c.id) weighted_mt
    FROM reg_crm_campaigns c ORDER BY c.date DESC`).map((c) => ({ ...c, cost_per_lead: c.leads ? r2(c.cost / c.leads) : null, won_mt: r1(c.won_mt), weighted_mt: r1(c.weighted_mt) }));
  return {
    pipeline,
    open_mt: r1(pipeline.filter((p) => !['won', 'lost'].includes(p.stage)).reduce((s, p) => s + p.mt, 0)),
    weighted_mt: r1(pipeline.filter((p) => !['won', 'lost'].includes(p.stage)).reduce((s, p) => s + p.weighted_mt, 0)),
    win_rate: closed.won + closed.lost ? r1((closed.won / (closed.won + closed.lost)) * 100) : null,
    complaints: { total: complaints.n, open: complaints.open ?? 0, overdue: complaints.overdue ?? 0, avg_resolution_days: avgDays == null ? null : r1(avgDays), within_sla_pct: withinSla == null ? null : r1(withinSla), byCategory },
    nps: nps(surveys.map((s) => s.score)), responses: surveys.length, npsTrend, campaigns,
  };
}

/** Latest competitor price per brand × market, with our published price for the same zone and size. */
export function priceBoard() {
  const rows = all(`SELECT s.* FROM reg_crm_price_survey s WHERE s.id IN (SELECT MAX(id) FROM reg_crm_price_survey GROUP BY market, brand, size_mm) ORDER BY market, size_mm, price_per_mt`);
  const markets = [...new Set(rows.map((r) => `${r.market}|${r.size_mm}`))].map((k) => {
    const [market, size] = k.split('|');
    const list = rows.filter((r) => r.market === market && String(r.size_mm) === size);
    const ours = list.find((r) => r.our_price)?.our_price ?? null;
    const comp = list.filter((r) => r.brand !== BRANDS[0]);
    const avg = comp.length ? comp.reduce((s, r) => s + r.price_per_mt, 0) / comp.length : null;
    return { market, zone: list[0].zone, size_mm: Number(size), date: list.map((r) => r.date).sort().pop(), ours, competitor_avg: avg && Math.round(avg), gap: ours && avg ? Math.round(ours - avg) : null, brands: list.map((r) => ({ brand: r.brand, price: r.price_per_mt, date: r.date })) };
  });
  return { markets, history: all('SELECT date, brand, AVG(price_per_mt) price FROM reg_crm_price_survey WHERE size_mm = 12 GROUP BY date, brand ORDER BY date') };
}

export default {
  id: 'crm',
  title: 'CRM, Marketing & After-Sales',
  roles: { crm: 'CRM / Marketing' },
  order: 40,
  access: { crm: 'w', sales_head: 'w', sales_admin: 'r', qc: 'r', dispatch: 'r' },
  schema: SCHEMA,
  init() {
    // The CRM officer also needs to look up customers and DOs when logging complaints.
    defineRegister({
      key: 'crm_campaigns', title: 'Campaigns', module: 'crm', numbering: 'CMP',
      description: 'Engineer and mason meets, trade fairs, digital campaigns — cost vs leads generated.',
      statuses: ['planned', 'done', 'cancelled'],
      fields: [
        { k: 'name', label: 'Campaign', type: 'text', required: true },
        { k: 'type', label: 'Type', type: 'select', options: ['Engineer meet', 'Mason meet', 'Trade fair', 'Dealer meet', 'Digital', 'Site demo'], required: true },
        { k: 'date', label: 'Date', type: 'date', required: true },
        { k: 'location', label: 'Location', type: 'text' },
        { k: 'zone', label: 'Zone', type: 'select', options: ['DHK', 'CTG', 'SYL', 'RAJ', 'KHL', 'BAR', 'RNG', 'MYM'] },
        { k: 'cost', label: 'Cost (৳)', type: 'money', default: 0 },
        { k: 'attendees', label: 'Attendees', type: 'number', default: 0 },
        { k: 'notes', label: 'Notes', type: 'textarea' },
      ],
      hooks: { beforeSave: (d) => { if (d.cost != null && d.cost < 0) throw new AppError('Cost cannot be negative'); } },
    });
    defineRegister({
      key: 'crm_complaints', title: 'Customer complaints', module: 'crm', numbering: 'CMPL',
      description: 'Quality, weight, delivery or behaviour complaints — assignment, SLA, investigation, resolution and feedback.',
      statuses: ['open', 'assigned', 'investigating', 'closed', 'cancelled'],
      transitions: { open: ['assigned', 'cancelled'], assigned: ['investigating', 'closed'], investigating: ['closed'], closed: [], cancelled: [] },
      fields: [
        { k: 'customer_id', label: 'Customer', type: 'ref', ref: 'customers', required: true },
        { k: 'category', label: 'Category', type: 'select', options: COMPLAINT_CATEGORIES, required: true },
        { k: 'subject', label: 'Subject', type: 'text', required: true },
        { k: 'sla_due', label: 'SLA due', type: 'date', help: 'Defaults by category: quality 7, weight 3, delivery 2, behaviour 5 days' },
        { k: 'assigned_to', label: 'Assigned to', type: 'select', options: ['QC Engineer', 'Dispatch Officer', 'Sales Officer', 'Head of Sales', 'Plant Head'] },
        { k: 'source', label: 'Source', type: 'select', options: ['Call centre', 'Dealer portal', 'Sales officer', 'Email', 'Walk-in'], default: 'Call centre' },
        { k: 'bundle_no', label: 'Bundle no. (optional)', type: 'text', list: false },
        { k: 'dispatch_id', label: 'Dispatch (optional)', type: 'ref', ref: 'dispatches', list: false },
        { k: 'description', label: 'Details', type: 'textarea', required: true },
        { k: 'investigation', label: 'Investigation / root cause', type: 'textarea' },
        { k: 'resolution', label: 'Resolution', type: 'textarea' },
        { k: 'feedback_score', label: 'Customer feedback (1–5)', type: 'number', list: false },
        { k: 'feedback', label: 'Customer feedback', type: 'text', list: false },
      ],
      dueField: 'sla_due',
      hooks: {
        beforeSave: (d, _u, existing) => {
          const cat = d.category ?? existing?.category;
          if (!existing && !d.sla_due && cat) d.sla_due = addDays(today(), SLA_DAYS[cat] ?? 5);
          if (d.bundle_no) {
            const b = one('SELECT b.id, o.customer_id FROM bundles b LEFT JOIN dispatches s ON s.id = b.dispatch_id LEFT JOIN delivery_orders o ON o.id = s.do_id WHERE b.bundle_no = ? OR b.qr_token = ?', d.bundle_no, d.bundle_no);
            if (!b) throw new AppError(`Bundle ${d.bundle_no} not found`);
          }
          const cid = d.customer_id ?? existing?.customer_id;
          if (d.dispatch_id) {
            const s = one('SELECT o.customer_id FROM dispatches s JOIN delivery_orders o ON o.id = s.do_id WHERE s.id = ?', d.dispatch_id);
            if (!s) throw new AppError('Dispatch not found');
            if (cid && s.customer_id !== cid) throw new AppError('That dispatch belongs to a different customer');
          }
          if (d.feedback_score != null && (d.feedback_score < 1 || d.feedback_score > 5 || !Number.isInteger(d.feedback_score))) throw new AppError('Feedback score must be 1 to 5');
        },
        onStatus: (row, to) => {
          if (to === 'assigned' && !row.assigned_to) throw new AppError('Choose who the complaint is assigned to first');
          if (to === 'closed' && !row.resolution) throw new AppError('Record the resolution before closing');
        },
      },
    });
    defineRegister({
      key: 'crm_nps', title: 'NPS surveys', module: 'crm', numbering: 'NPS',
      description: 'How likely are you to recommend us (0–10)? Promoters 9–10, detractors 0–6.',
      fields: [
        { k: 'date', label: 'Date', type: 'date', required: true },
        { k: 'customer_id', label: 'Customer', type: 'ref', ref: 'customers', required: true },
        { k: 'score', label: 'Score (0–10)', type: 'number', required: true },
        { k: 'channel', label: 'Channel', type: 'select', options: ['Phone', 'SMS', 'Dealer portal', 'Visit'] },
        { k: 'comment', label: 'Comment', type: 'textarea' },
      ],
      hooks: { beforeSave: (d) => { if (d.score != null && (!Number.isInteger(d.score) || d.score < 0 || d.score > 10)) throw new AppError('Score must be a whole number from 0 to 10'); } },
    });
    defineRegister({
      key: 'crm_price_survey', title: 'Market price survey', module: 'crm', numbering: 'MPS',
      description: 'Competitor brand retail prices by market; our published price is filled in automatically.',
      order: 'date DESC, id DESC',
      fields: [
        { k: 'date', label: 'Date', type: 'date', required: true },
        { k: 'market', label: 'Market', type: 'text', required: true },
        { k: 'zone', label: 'Zone', type: 'select', options: ['DHK', 'CTG', 'SYL', 'RAJ', 'KHL', 'BAR', 'RNG', 'MYM'], required: true },
        { k: 'brand', label: 'Brand', type: 'select', options: BRANDS, required: true },
        { k: 'size_mm', label: 'Size (mm)', type: 'number', required: true },
        { k: 'price_per_mt', label: 'Price / MT (৳)', type: 'money', required: true },
        { k: 'our_price', label: 'Our price / MT (৳)', type: 'money', readonly: true },
        { k: 'surveyed_by', label: 'Surveyed by', type: 'text' },
      ],
      hooks: {
        beforeSave: (d, _u, existing) => {
          if (d.price_per_mt != null && !(d.price_per_mt > 10000 && d.price_per_mt < 300000)) throw new AppError('Price per MT looks wrong (৳10,000–৳300,000)');
          const size = d.size_mm ?? existing?.size_mm, zone = d.zone ?? existing?.zone;
          const p = one('SELECT id FROM products WHERE size_mm = ?', size);
          if (!p) throw new AppError(`No product of ${size} mm`);
          d.our_price = priceFor(p.id, zone) ?? null;
        },
      },
    });
  },
  routes(api) {
    api.get('/crm/kpis', allow('crm'), (_req, res) => res.json(crmKpis()));
    api.get('/crm/leads', allow('crm'), (req, res) => {
      const q = (req.query.q as string) || null;
      res.json(all(`SELECT l.*, c.name customer_name, k.name campaign_name FROM crm_leads l LEFT JOIN customers c ON c.id = l.customer_id LEFT JOIN reg_crm_campaigns k ON k.id = l.campaign_id
        WHERE (? IS NULL OR l.name LIKE '%'||?||'%' OR l.contractor LIKE '%'||?||'%' OR l.no LIKE '%'||?||'%') ORDER BY l.updated_at DESC`, q, q, q, q));
    });
    api.get('/crm/leads/:id', allow('crm'), (req, res) => {
      const l = one('SELECT l.*, c.name customer_name FROM crm_leads l LEFT JOIN customers c ON c.id = l.customer_id WHERE l.id = ?', Number(req.params.id));
      if (!l) throw new AppError('Lead not found', 404);
      res.json({ ...l, activities: all('SELECT * FROM crm_lead_activities WHERE lead_id = ? ORDER BY id DESC', l.id), next: NEXT[l.stage] });
    });
    api.post('/crm/leads', allow('crm', 'w'), (req, res) => res.json(createLead(req.body ?? {}, U(req))));
    api.put('/crm/leads/:id', allow('crm', 'w'), (req, res) => res.json(updateLead(Number(req.params.id), req.body ?? {}, U(req))));
    api.post('/crm/leads/:id/stage', allow('crm', 'w'), (req, res) => res.json(moveLead(Number(req.params.id), String(req.body?.to), req.body ?? {}, U(req))));
    api.post('/crm/leads/:id/note', allow('crm', 'w'), (req, res) => {
      const l = one('SELECT id FROM crm_leads WHERE id = ?', Number(req.params.id));
      if (!l) throw new AppError('Lead not found', 404);
      const text = str(req.body?.text, 'Note');
      const kind = ['call', 'visit', 'note', 'meeting'].includes(req.body?.kind) ? req.body.kind : 'note';
      const aid = insert('crm_lead_activities', { lead_id: l.id, ts: nowIso(), kind, text, by: U(req).username });
      update('crm_leads', l.id, { updated_at: nowIso() });
      audit(U(req).username, 'crm_lead_activities', aid, 'created', undefined, { lead_id: l.id, kind, text });
      res.json({ ok: true });
    });
    api.get('/crm/price-board', allow('crm'), (_req, res) => res.json(priceBoard()));
  },
  dashboard() {
    const o = one(`SELECT COUNT(*) n FROM reg_crm_complaints WHERE status NOT IN ('closed','cancelled') AND sla_due < ?`, today())!.n;
    return { alerts: o ? [{ level: 'warning', text: `${o} customer complaint(s) past SLA`, link: '/crm?tab=complaints' }] : [] };
  },
  seed() {
    addDemoUser('crm', 'CRM & Marketing Officer', 'crm');
    const u = { username: 'crm', role: 'crm' };
    const rand = rng(23023);
    const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
    // Campaigns
    const camps: [string, string, number, string, string, number, number][] = [
      ['Engineers’ meet — Agrabad', 'Engineer meet', 75, 'Agrabad, Chattogram', 'CTG', 420000, 140],
      ['Mason training — Savar', 'Mason meet', 52, 'Savar, Dhaka', 'DHK', 180000, 220],
      ['REHAB Housing Fair', 'Trade fair', 38, 'ICCB, Dhaka', 'DHK', 1250000, 0],
      ['Facebook “Strong Home” campaign', 'Digital', 25, 'Online', 'DHK', 300000, 0],
      ['Engineers’ meet — Sylhet', 'Engineer meet', 12, 'Sylhet', 'SYL', 260000, 85],
      ['Mason meet — Cumilla', 'Mason meet', -10, 'Cumilla', 'CTG', 150000, 0],
    ];
    const campIds: number[] = [];
    for (const [name, type, ago, location, zone, cost, attendees] of camps) {
      setClock(new Date(Date.now() - Math.max(ago, 1) * 86400_000));
      const c = regCreate('crm_campaigns', { name, type, date: seedDay(ago), location, zone, cost, attendees }, u);
      if (ago > 0) regStatus('crm_campaigns', c.id, 'done', u);
      campIds.push(c.id);
    }
    // Project leads (pipeline)
    const projects: [string, string, string, string, number][] = [
      ['Bashundhara R/A Block-K Apartments', 'Bashundhara Group', 'Dhaka', 'DHK', 1800], ['Agrabad Commercial Tower', 'Sanmar Properties', 'Chattogram', 'CTG', 950],
      ['Purbachal Sector 9 Housing', 'RAJUK', 'Dhaka', 'DHK', 4200], ['Sylhet Osmani Medical Extension', 'PWD', 'Sylhet', 'SYL', 1300],
      ['Cumilla EPZ Factory Shed', 'Ananta Apparels', 'Cumilla', 'CTG', 700], ['Rajshahi Silk City Mall', 'Navana Real Estate', 'Rajshahi', 'RAJ', 820],
      ['Khulna Rupsha Bridge Approach', 'RHD', 'Khulna', 'KHL', 2600], ['Cox’s Bazar Hotel “Sea Pearl 2”', 'Sea Pearl Group', "Cox's Bazar", 'CTG', 1100],
      ['Gazipur Garments Complex', 'DBL Group', 'Gazipur', 'DHK', 1600], ['Narayanganj Power Plant Civil Works', 'Summit Power', 'Narayanganj', 'DHK', 3100],
      ['Barishal University Hall', 'EED', 'Barishal', 'BAR', 640], ['Rangpur Divisional Stadium', 'NSC', 'Rangpur', 'RNG', 900],
      ['Mymensingh Ring Road Flyover', 'LGED', 'Mymensingh', 'MYM', 1450], ['Feni Economic Zone Warehouses', 'BEZA', 'Feni', 'CTG', 1200],
      ['Uttara 3rd Phase Apartments', 'Concord Real Estate', 'Dhaka', 'DHK', 1350], ['Bogura Cold Storage', 'Private', 'Bogura', 'RAJ', 260],
      ['Jashore Medical College Hostel', 'HED', 'Jashore', 'KHL', 480], ['Chattogram Port Bay Terminal Yard', 'CPA', 'Chattogram', 'CTG', 5200],
      ['Sylhet Tea Estate Factory', 'Duncan Brothers', 'Moulvibazar', 'SYL', 220], ['Mirpur DOHS Residential', 'Building Technology & Ideas', 'Dhaka', 'DHK', 980],
      ['Tangail Bridge Approach Road', 'RHD', 'Tangail', 'DHK', 760], ['Patuakhali Payra Port Housing', 'PPA', 'Patuakhali', 'BAR', 1500],
      ['Dinajpur Rice Mill Silos', 'Private', 'Dinajpur', 'RNG', 340], ['Savar Textile Village', 'Beximco', 'Savar', 'DHK', 2100],
      ['Kushtia Sugar Mill Rehab', 'BSFIC', 'Kushtia', 'KHL', 410], ['Halishahar Housing Phase 2', 'NHA', 'Chattogram', 'CTG', 1700],
    ];
    const consultants = ['DDC Ltd.', 'Vitti Sthapati Brindo', 'BUET BRTC', 'Shatotto', 'Design Planning & Management', 'ACE Consultants'];
    const contractors = ['Max Infrastructure', 'Abdul Monem Ltd.', 'Toma Construction', 'Mir Akhter Hossain', 'NDE', 'Spectra Engineers', 'Hasan Techno'];
    const competitors = ['BSRM', 'AKS', 'KSRM', 'GPH', null];
    const stagePlan = ['lead', 'lead', 'lead', 'lead', 'lead', 'site_visit', 'site_visit', 'site_visit', 'site_visit', 'quotation', 'quotation', 'quotation', 'quotation', 'quotation', 'negotiation', 'negotiation', 'negotiation', 'negotiation', 'won', 'won', 'won', 'won', 'lost', 'lost', 'lost', 'site_visit'];
    const projCustomers = all("SELECT id FROM customers WHERE type = 'Project' ORDER BY id");
    projects.forEach(([name, developer, district, zone, mt], i) => {
      const ago = 60 - i * 2;
      setClock(new Date(Date.now() - ago * 86400_000));
      const comp = pick(competitors);
      const l = createLead({ name, developer, district, zone, location: district, est_rebar_mt: mt, consultant: pick(consultants), contractor: pick(contractors), competitor: comp, competitor_price: comp ? 84000 + Math.round(rand() * 4000) : null, expected_close: seedDay(-(20 + Math.round(rand() * 90))), owner: 'crm', campaign_id: i % 3 === 0 ? campIds[i % 5] : null, segment: /RHD|LGED|PWD|EED|HED|CPA|NHA|BEZA|NSC|PPA|RAJUK|BSFIC/.test(developer) ? 'Government' : 'Private' }, u);
      const target = stagePlan[i];
      const path: Record<string, string[]> = { lead: [], site_visit: ['site_visit'], quotation: ['site_visit', 'quotation'], negotiation: ['site_visit', 'quotation', 'negotiation'], won: ['site_visit', 'quotation', 'negotiation', 'won'], lost: ['site_visit', 'quotation', 'lost'] };
      for (const st of path[target]) {
        setClock(new Date(Date.now() - Math.max(0, ago - path[target].indexOf(st) * 4 - 3) * 86400_000));
        moveLead(l.id, st, { quoted_price: 85500 + Math.round(rand() * 2500), reason: st === 'lost' ? pick(['Competitor quoted ৳1,200/MT lower', 'Project postponed', 'Consultant specified another brand']) : undefined, customer_id: st === 'won' && projCustomers.length ? projCustomers[i % projCustomers.length].id : undefined }, u);
      }
    });
    // Complaints — some within SLA, some overdue, some closed
    const dealers = all(`SELECT c.id, (SELECT s.id FROM dispatches s JOIN delivery_orders o ON o.id = s.do_id WHERE o.customer_id = c.id AND s.status = 'completed' ORDER BY s.id DESC LIMIT 1) dsp
      FROM customers c WHERE c.type = 'Dealer' AND EXISTS (SELECT 1 FROM delivery_orders o WHERE o.customer_id = c.id) ORDER BY c.id LIMIT 12`);
    const cmpl: [number, string, string, string, string | null][] = [
      [18, 'Quality', 'Rust on 12 mm bundles', 'Surface rust on two bundles received last week; site engineer concerned.', 'closed'],
      [12, 'Weight', 'Short weight on truck', 'Site weighbridge shows 180 kg less than the challan.', 'closed'],
      [9, 'Delivery', 'Truck arrived a day late', 'Truck promised for Tuesday arrived Wednesday evening.', 'investigating'],
      [8, 'Quality', 'Bend test crack at site', 'Two bars cracked in the site bend test; sample kept.', 'investigating'],
      [6, 'Behaviour', 'Driver demanded unloading tips', 'Driver asked for ৳500 before unloading.', 'assigned'],
      [5, 'Weight', 'Bundle tag weight mismatch', 'Tag says 2,050 kg, dealer scale 2,010 kg.', 'open'],
      [3, 'Delivery', 'Wrong size delivered', 'Ordered 16 mm, received one bundle of 20 mm.', 'assigned'],
      [1, 'Quality', 'Uneven rib pattern', 'Customer reports ribs worn on a few bars.', 'open'],
    ];
    cmpl.forEach(([ago, category, subject, description, status], i) => {
      const d = dealers[i % Math.max(1, dealers.length)];
      if (!d) return;
      setClock(new Date(Date.now() - ago * 86400_000));
      const c = regCreate('crm_complaints', { customer_id: d.id, category, subject, description, dispatch_id: d.dsp ?? null, source: i % 3 === 0 ? 'Dealer portal' : 'Call centre' }, u);
      if (status === 'open') return;
      regUpdate('crm_complaints', c.id, { assigned_to: category === 'Quality' ? 'QC Engineer' : category === 'Behaviour' ? 'Dispatch Officer' : 'Sales Officer' }, u);
      regStatus('crm_complaints', c.id, 'assigned', u);
      if (status === 'assigned') return;
      regStatus('crm_complaints', c.id, 'investigating', u);
      if (status === 'investigating') return;
      setClock(new Date(Date.now() - (ago - 2) * 86400_000));
      regUpdate('crm_complaints', c.id, { investigation: 'Checked dispatch weighbridge record and bundle tags.', resolution: category === 'Weight' ? 'Credit note for 180 kg issued.' : 'Bundles replaced; storage advice given to dealer.', feedback_score: 4, feedback: 'Satisfied with the response' }, u);
      regStatus('crm_complaints', c.id, 'closed', u);
    });
    // NPS — four months of responses with an improving trend
    const custs = all("SELECT id FROM customers WHERE type = 'Dealer' ORDER BY id LIMIT 60");
    for (let m = 3; m >= 0; m--) {
      for (let k = 0; k < 14; k++) {
        const ago = m * 30 + Math.floor(rand() * 28) + 1;
        const base = 6.6 + (3 - m) * 0.45 + rand() * 3.4;
        const score = Math.max(0, Math.min(10, Math.round(base)));
        setClock(new Date(Date.now() - ago * 86400_000));
        regCreate('crm_nps', { date: seedDay(ago), customer_id: pick(custs).id, score, channel: pick(['Phone', 'SMS', 'Dealer portal']), comment: score >= 9 ? 'Good quality and timely delivery' : score <= 6 ? 'Delivery delays in peak season' : '' }, u);
      }
    }
    // Market price survey — competitor brands in five markets
    const markets: [string, string, number][] = [['Dhaka (Nawabpur)', 'DHK', 0], ['Chattogram (Khatunganj)', 'CTG', -600], ['Sylhet (Bandarbazar)', 'SYL', 400], ['Rajshahi (Shaheb Bazar)', 'RAJ', 900], ['Khulna (Boro Bazar)', 'KHL', 700]];
    const brandAdj: Record<string, number> = { BSRM: 1800, AKS: 600, KSRM: 300, GPH: -300, 'Rahim Steel': -2200, 'SS Steel': -1500, 'Anwar Ispat': -900 };
    for (const ago of [21, 7, 1]) {
      setClock(new Date(Date.now() - ago * 86400_000));
      for (const [market, zone, adj] of markets)
        for (const size of [12, 16, 20])
          for (const brand of ['BSRM', 'AKS', 'KSRM', 'GPH', 'Rahim Steel']) {
            if (rand() < 0.25) continue;
            const base = 84500 + (size === 12 ? 600 : 0) + adj + brandAdj[brand] + (ago === 1 ? 700 : ago === 7 ? 300 : 0) + Math.round(rand() * 600);
            regCreate('crm_price_survey', { date: seedDay(ago), market, zone, brand, size_mm: size, price_per_mt: Math.round(base / 100) * 100, surveyed_by: 'SO-' + zone }, u);
          }
    }
    setClock(null);
  },
} satisfies ModuleDef;
