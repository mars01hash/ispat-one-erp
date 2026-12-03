// Module 24 — Fixed Assets & Capex projects.
// Asset register (category, location, custodian, cost, life, SL / reducing-balance), monthly depreciation run posting
// Dr 5400 / Cr 1650, disposal with gain or loss, and CWIP capex projects (budget vs spend, capitalisation 1700 → 1600).
import type { ModuleDef } from '../modules.ts';
import { allow } from '../auth.ts';
import { all, one, run, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { postJournal } from '../gl.ts';
import { r2, U, isPeriod, isDate, monthEnd, addMonths, assertOpen, ensureAccount, type FUser } from './finance-lib.ts';

const CATEGORIES: [string, string, number, 'SL' | 'RB' | 'NONE', number, string][] = [
  // code, name, life (years), method, RB rate %, default cost centre
  ['LAND', 'Land & land development', 0, 'NONE', 0, 'ADMIN'], ['BLDG', 'Factory buildings & sheds', 25, 'SL', 0, 'ADMIN'],
  ['PM-MELT', 'Plant & machinery — melt shop & CCM', 20, 'SL', 0, 'MELT'], ['PM-MILL', 'Plant & machinery — rolling mill', 20, 'SL', 0, 'MILL'],
  ['ELEC', 'Electrical installations & substation', 15, 'SL', 0, 'MELT'], ['CRANE', 'Cranes & material handling', 15, 'SL', 0, 'YARD'],
  ['VEH', 'Vehicles', 5, 'RB', 20, 'LOG'], ['IT', 'IT & office equipment', 3, 'SL', 0, 'ADMIN'], ['FURN', 'Furniture & fixtures', 10, 'SL', 0, 'ADMIN'],
];
const LOCATIONS = ['EAF bay', 'LRF / CCM bay', 'Rolling mill', 'Reheating furnace', 'Substation', 'Scrap yard', 'FG yard', 'Head office (Agrabad)', 'Factory admin block', 'Workshop'];

/** Depreciation of one asset for one month (before capping at cost − salvage − accumulated). */
export function monthlyDep(a: Row, accumulated: number) {
  const base = a.cost - (a.salvage ?? 0);
  if (a.method === 'NONE' || !(a.life_months > 0) || base <= 0) return 0;
  const left = base - accumulated;
  if (left <= 0.005) return 0;
  const d = a.method === 'RB' ? ((a.cost - accumulated) * (a.rb_rate_pct ?? 20)) / 100 / 12 : base / a.life_months;
  return r2(Math.min(d, left));
}
export const accumulatedOf = (assetId: number) =>
  r2((one('SELECT opening_accum FROM fa_assets WHERE id = ?', assetId)?.opening_accum ?? 0) + one('SELECT COALESCE(SUM(amount),0) s FROM fa_dep_lines WHERE asset_id = ?', assetId)!.s);

export function createAsset(d: Row, user: FUser, opts: { funding?: string; post?: boolean } = {}) {
  return tx(() => {
    const c = one('SELECT * FROM fa_categories WHERE id = ? OR code = ?', d.category_id ?? 0, d.category ?? '');
    if (!c) throw new AppError('Choose the asset category');
    if (!d.name?.trim()) throw new AppError('Enter the asset name');
    const cost = r2(+d.cost);
    if (!(cost > 0)) throw new AppError('Enter the capitalised cost');
    const date = d.acquired_on || today();
    if (!isDate(date)) throw new AppError('Acquisition date must be YYYY-MM-DD');
    const no = nextNo('FA');
    const id = insert('fa_assets', {
      no, tag: d.tag || no.replace(/\//g, '-'), name: d.name.trim(), category_id: c.id, location: d.location ?? null, custodian: d.custodian ?? null, cost_center: d.cost_center || c.cost_center,
      acquired_on: date, cost, salvage: r2(+d.salvage || 0), life_months: d.life_months != null ? +d.life_months : c.life_years * 12, method: d.method || c.method, rb_rate_pct: d.rb_rate_pct ?? c.rb_rate_pct,
      opening_accum: r2(+d.opening_accum || 0), status: 'active', project_id: d.project_id ?? null, created_by: user.username, created_at: nowIso(),
    });
    if (opts.post !== false) {
      assertOpen(date);
      const funding = opts.funding ?? (d.funding === 'bank' ? '1120' : '2100');
      postJournal({ date, ref_type: 'FA-ADD', ref_no: no, narration: `Asset acquired · ${d.name}`, user: user.username, lines: [{ account: '1600', debit: cost, cost_center: d.cost_center || c.cost_center }, { account: funding, credit: cost }] });
    }
    audit(user.username, 'fa_asset', id, 'created', undefined, { no, name: d.name, cost });
    return one('SELECT * FROM fa_assets WHERE id = ?', id)!;
  });
}

/** Monthly depreciation run: one journal per period (Dr 5400 by cost centre / Cr 1650). Idempotent per period. */
export function runDepreciation(period: string, user: FUser) {
  if (!isPeriod(period)) throw new AppError('Period must be YYYY-MM');
  return tx(() => {
    if (one('SELECT id FROM fa_dep_runs WHERE period = ?', period)) throw new AppError(`Depreciation for ${period} has already been run`);
    const later = one('SELECT period FROM fa_dep_runs WHERE period > ? ORDER BY period LIMIT 1', period);
    if (later) throw new AppError(`A later run (${later.period}) exists; runs must be in date order`);
    const date = monthEnd(period);
    assertOpen(date);
    const lines: Row[] = [];
    for (const a of all("SELECT a.* FROM fa_assets a WHERE a.acquired_on <= ? AND (a.status = 'active' OR (a.status = 'disposed' AND a.disposed_on > ?))", date, date)) {
      if (a.acquired_on.slice(0, 7) === period) continue; // depreciation starts the month after capitalisation
      const amt = monthlyDep(a, accumulatedOf(a.id));
      if (amt > 0) lines.push({ asset: a, amount: amt });
    }
    const total = r2(lines.reduce((s, l) => s + l.amount, 0));
    const byCc = new Map<string, number>();
    for (const l of lines) byCc.set(l.asset.cost_center ?? 'ADMIN', r2((byCc.get(l.asset.cost_center ?? 'ADMIN') ?? 0) + l.amount));
    const j = total > 0 ? postJournal({ date, ref_type: 'FA-DEP', ref_no: period, narration: `Depreciation ${period} · ${lines.length} assets`, user: user.username,
      lines: [...[...byCc].map(([cc, amt]) => ({ account: '5400', debit: amt, cost_center: cc })), { account: '1650', credit: total }] }) : null;
    const id = insert('fa_dep_runs', { period, total, assets: lines.length, journal_id: j?.id ?? null, run_by: user.username, run_at: nowIso() });
    for (const l of lines) insert('fa_dep_lines', { run_id: id, asset_id: l.asset.id, amount: l.amount });
    audit(user.username, 'fa_dep_run', id, 'posted', undefined, { period, total, assets: lines.length });
    return one('SELECT * FROM fa_dep_runs WHERE id = ?', id)!;
  });
}

export function disposeAsset(id: number, d: Row, user: FUser) {
  return tx(() => {
    const a = one('SELECT * FROM fa_assets WHERE id = ?', id);
    if (!a) throw new AppError('Asset not found', 404);
    if (a.status !== 'active') throw new AppError(`Asset is ${a.status}`);
    const date = d.date || today();
    assertOpen(date);
    if (date < a.acquired_on) throw new AppError('Disposal date is before acquisition');
    const proceeds = r2(+d.proceeds || 0);
    if (proceeds < 0) throw new AppError('Proceeds cannot be negative');
    const acc = accumulatedOf(a.id), nbv = r2(a.cost - acc), gain = r2(proceeds - nbv);
    postJournal({ date, ref_type: 'FA-DISP', ref_no: a.no, narration: `Disposal of ${a.name} · ${d.reason ?? ''}`, user: user.username, lines: [
      { account: '1120', debit: proceeds }, { account: '1650', debit: acc }, { account: '1600', credit: a.cost },
      gain >= 0 ? { account: '4510', credit: gain } : { account: '5820', debit: -gain, cost_center: a.cost_center },
    ] });
    update('fa_assets', id, { status: 'disposed', disposed_on: date, proceeds, disposal_reason: d.reason ?? null });
    audit(user.username, 'fa_asset', id, 'disposed', { status: 'active' }, { proceeds, nbv, gain });
    return { ...one('SELECT * FROM fa_assets WHERE id = ?', id)!, nbv, gain };
  });
}

export function addProjectCost(projectId: number, d: Row, user: FUser) {
  return tx(() => {
    const p = one('SELECT * FROM fa_projects WHERE id = ?', projectId);
    if (!p) throw new AppError('Project not found', 404);
    if (p.status !== 'open') throw new AppError('Project is closed');
    const amount = r2(+d.amount);
    if (!(amount > 0) || !d.description?.trim()) throw new AppError('Description and amount are required');
    const date = d.date || today();
    assertOpen(date);
    const ref = `${p.no}/${(one('SELECT COUNT(*) n FROM fa_project_costs WHERE project_id = ?', p.id)!.n as number) + 1}`;
    const j = postJournal({ date, ref_type: 'FA-CWIP', ref_no: ref, narration: `${p.name} · ${d.description}`, user: user.username,
      lines: [{ account: '1700', debit: amount, memo: p.no }, { account: d.funding === 'bank' ? '1120' : '2100', credit: amount }] });
    const id = insert('fa_project_costs', { project_id: p.id, date, description: d.description, vendor: d.vendor ?? null, amount, journal_id: j.id, created_by: user.username });
    audit(user.username, 'fa_project', p.id, 'cost_added', undefined, { amount, description: d.description });
    return one('SELECT * FROM fa_project_costs WHERE id = ?', id)!;
  });
}

export function capitalise(projectId: number, d: Row, user: FUser) {
  return tx(() => {
    const p = one('SELECT * FROM fa_projects WHERE id = ?', projectId);
    if (!p) throw new AppError('Project not found', 404);
    if (p.status !== 'open') throw new AppError('Project is already capitalised');
    const spent = r2(one('SELECT COALESCE(SUM(amount),0) s FROM fa_project_costs WHERE project_id = ?', p.id)!.s);
    if (!(spent > 0)) throw new AppError('No cost has been booked to this project');
    const date = d.date || today();
    assertOpen(date);
    const asset = createAsset({ name: d.name || p.name, category_id: d.category_id ?? p.category_id, location: d.location ?? p.location, custodian: d.custodian, cost: spent, acquired_on: date, project_id: p.id }, user, { post: false });
    postJournal({ date, ref_type: 'FA-CAP', ref_no: p.no, narration: `Capitalisation of ${p.name} → ${asset.no}`, user: user.username, lines: [{ account: '1600', debit: spent, cost_center: asset.cost_center }, { account: '1700', credit: spent, memo: p.no }] });
    update('fa_projects', p.id, { status: 'capitalised', capitalised_on: date, asset_id: asset.id });
    audit(user.username, 'fa_project', p.id, 'capitalised', { status: 'open' }, { asset: asset.no, amount: spent });
    return asset;
  });
}

const W = allow('assets', 'w'), R = allow('assets', 'r');
const assetRows = () => all(`SELECT a.*, c.code category_code, c.name category, (SELECT COALESCE(SUM(amount),0) FROM fa_dep_lines WHERE asset_id = a.id) dep_posted FROM fa_assets a JOIN fa_categories c ON c.id = a.category_id ORDER BY a.status, c.code, a.no`)
  .map((a) => { const acc = r2(a.opening_accum + a.dep_posted); return { ...a, accumulated: acc, nbv: r2(a.status === 'active' ? a.cost - acc : 0), monthly: a.status === 'active' ? monthlyDep(a, acc) : 0 }; });

export default {
  id: 'assets',
  title: 'Fixed Assets & Capex',
  order: 61,
  access: { accounts: 'w', fin_controller: 'w', plant_head: 'r' },
  schema: /* sql */ `
    CREATE TABLE IF NOT EXISTS fa_categories (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, life_years REAL, method TEXT, rb_rate_pct REAL, cost_center TEXT);
    CREATE TABLE IF NOT EXISTS fa_assets (id INTEGER PRIMARY KEY, no TEXT UNIQUE, tag TEXT, name TEXT, category_id INTEGER REFERENCES fa_categories(id), location TEXT, custodian TEXT, cost_center TEXT,
      acquired_on TEXT, cost REAL, salvage REAL DEFAULT 0, life_months INTEGER, method TEXT, rb_rate_pct REAL, opening_accum REAL DEFAULT 0, status TEXT,
      disposed_on TEXT, proceeds REAL, disposal_reason TEXT, project_id INTEGER, created_by TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS fa_dep_runs (id INTEGER PRIMARY KEY, period TEXT UNIQUE, total REAL, assets INTEGER, journal_id INTEGER, run_by TEXT, run_at TEXT);
    CREATE TABLE IF NOT EXISTS fa_dep_lines (id INTEGER PRIMARY KEY, run_id INTEGER REFERENCES fa_dep_runs(id), asset_id INTEGER REFERENCES fa_assets(id), amount REAL);
    CREATE INDEX IF NOT EXISTS ix_fa_dep_lines_asset ON fa_dep_lines(asset_id);
    CREATE TABLE IF NOT EXISTS fa_projects (id INTEGER PRIMARY KEY, no TEXT UNIQUE, name TEXT, category_id INTEGER, location TEXT, budget REAL, start_date TEXT, target_date TEXT,
      status TEXT, capitalised_on TEXT, asset_id INTEGER, owner TEXT, created_by TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS fa_project_costs (id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES fa_projects(id), date TEXT, description TEXT, vendor TEXT, amount REAL, journal_id INTEGER, created_by TEXT);
  `,
  init() {
    for (const [code, name, life, method, rb, cc] of CATEGORIES) run('INSERT OR IGNORE INTO fa_categories (code, name, life_years, method, rb_rate_pct, cost_center) VALUES (?,?,?,?,?,?)', code, name, life, method, rb, cc);
    ensureAccount('4510', 'Gain on disposal of fixed assets', 'income');
    ensureAccount('5820', 'Loss on disposal of fixed assets', 'expense');
  },
  routes(api) {
    api.get('/fa/categories', R, (_req, res) => res.json(all('SELECT * FROM fa_categories ORDER BY code')));
    api.get('/fa/assets', R, (_req, res) => res.json(assetRows()));
    api.get('/fa/summary', R, (_req, res) => {
      const rows = assetRows();
      const act = rows.filter((a) => a.status === 'active');
      const byCat = Object.values(act.reduce((m: Record<string, Row>, a) => {
        const k = a.category;
        m[k] ??= { category: k, n: 0, cost: 0, accumulated: 0, nbv: 0, monthly: 0 };
        m[k].n++; m[k].cost = r2(m[k].cost + a.cost); m[k].accumulated = r2(m[k].accumulated + a.accumulated); m[k].nbv = r2(m[k].nbv + a.nbv); m[k].monthly = r2(m[k].monthly + a.monthly);
        return m;
      }, {}));
      const last = one('SELECT * FROM fa_dep_runs ORDER BY period DESC LIMIT 1');
      res.json({ count: act.length, cost: r2(act.reduce((s, a) => s + a.cost, 0)), nbv: r2(act.reduce((s, a) => s + a.nbv, 0)), monthly: r2(act.reduce((s, a) => s + a.monthly, 0)), by_category: byCat, last_run: last, next_period: last ? addMonths(last.period, 1) : addMonths(today().slice(0, 7), -1),
        cwip: r2(one("SELECT COALESCE(SUM(l.debit - l.credit),0) b FROM gl_lines l WHERE l.account_code = '1700'")!.b) });
    });
    api.post('/fa/assets', W, (req, res) => res.json(createAsset(req.body ?? {}, U(req))));
    api.put('/fa/assets/:id', W, (req, res) => {
      const a = one('SELECT * FROM fa_assets WHERE id = ?', Number(req.params.id));
      if (!a) throw new AppError('Asset not found', 404);
      const patch: Row = {};
      for (const k of ['location', 'custodian', 'tag', 'cost_center']) if (req.body[k] !== undefined) patch[k] = req.body[k];
      if (!Object.keys(patch).length) return res.json(a);
      update('fa_assets', a.id, patch);
      audit(U(req).username, 'fa_asset', a.id, 'updated', Object.fromEntries(Object.keys(patch).map((k) => [k, a[k]])), patch);
      res.json(one('SELECT * FROM fa_assets WHERE id = ?', a.id));
    });
    api.get('/fa/assets/:id', R, (req, res) => {
      const a = assetRows().find((x) => x.id === Number(req.params.id));
      if (!a) throw new AppError('Asset not found', 404);
      res.json({ ...a, history: all('SELECT r.period, l.amount FROM fa_dep_lines l JOIN fa_dep_runs r ON r.id = l.run_id WHERE l.asset_id = ? ORDER BY r.period', a.id) });
    });
    api.post('/fa/assets/:id/dispose', W, (req, res) => res.json(disposeAsset(Number(req.params.id), req.body ?? {}, U(req))));
    api.get('/fa/runs', R, (_req, res) => res.json(all('SELECT r.*, j.no journal_no FROM fa_dep_runs r LEFT JOIN gl_journals j ON j.id = r.journal_id ORDER BY period DESC')));
    api.post('/fa/runs', W, (req, res) => res.json(runDepreciation(String(req.body?.period ?? ''), U(req))));
    api.get('/fa/projects', R, (_req, res) => res.json(all(`SELECT p.*, c.name category, (SELECT COALESCE(SUM(amount),0) FROM fa_project_costs WHERE project_id = p.id) spent, a.no asset_no
      FROM fa_projects p LEFT JOIN fa_categories c ON c.id = p.category_id LEFT JOIN fa_assets a ON a.id = p.asset_id ORDER BY p.status, p.id DESC`)
      .map((p) => ({ ...p, used_pct: p.budget ? r2((p.spent / p.budget) * 100) : null, costs: all('SELECT * FROM fa_project_costs WHERE project_id = ? ORDER BY date', p.id) }))));
    api.post('/fa/projects', W, (req, res) => {
      const d = req.body ?? {};
      if (!d.name?.trim() || !(+d.budget > 0)) throw new AppError('Project name and budget are required');
      const no = nextNo('CAPEX');
      const id = insert('fa_projects', { no, name: d.name.trim(), category_id: d.category_id ?? null, location: d.location ?? null, budget: +d.budget, start_date: d.start_date ?? today(), target_date: d.target_date ?? null, status: 'open', owner: d.owner ?? null, created_by: U(req).username, created_at: nowIso() });
      audit(U(req).username, 'fa_project', id, 'created', undefined, { no, budget: d.budget });
      res.json(one('SELECT * FROM fa_projects WHERE id = ?', id));
    });
    api.post('/fa/projects/:id/costs', W, (req, res) => res.json(addProjectCost(Number(req.params.id), req.body ?? {}, U(req))));
    api.post('/fa/projects/:id/capitalise', W, (req, res) => res.json(capitalise(Number(req.params.id), req.body ?? {}, U(req))));
  },
  dashboard() {
    const prev = addMonths(today().slice(0, 7), -1);
    if (one('SELECT id FROM fa_assets LIMIT 1') && !one('SELECT id FROM fa_dep_runs WHERE period >= ?', prev))
      return { alerts: [{ level: 'warning', text: `Depreciation for ${prev} has not been run`, link: '/fixed-assets' }] };
    const over = all("SELECT p.name FROM fa_projects p WHERE p.status = 'open' AND (SELECT COALESCE(SUM(amount),0) FROM fa_project_costs WHERE project_id = p.id) > p.budget");
    return { alerts: over.map((p) => ({ level: 'warning', text: `Capex project over budget: ${p.name}`, link: '/fixed-assets' })) };
  },
  seed() {
    const cfo = { username: 'cfo', role: 'fin_controller' }, accounts = { username: 'accounts', role: 'accounts' };
    const T = today(), thisP = T.slice(0, 7);
    const cut = one("SELECT MIN(date) d FROM stock_ledger WHERE doc_type = 'OPENING'")?.d ?? T;
    const obDate = monthEnd(addMonths(cut.slice(0, 7), -2)); // opening register two months before cut-over, so two depreciation runs show
    const at = (d: string, h = 12) => setClock(new Date(`${d}T${String(h - 6).padStart(2, '0')}:20:00Z`));
    // name, category, location, custodian, acquired, cost
    const assets: [string, string, string, string, string, number][] = [
      ['Factory land — Baro Kumira (12.5 acres)', 'LAND', 'Factory admin block', 'Company Secretary', '2014-03-10', 38_00_00_000],
      ['Melt shop building & EOT gantry', 'BLDG', 'EAF bay', 'Plant Head', '2016-06-30', 42_00_00_000], ['Rolling mill shed & foundations', 'BLDG', 'Rolling mill', 'Plant Head', '2016-06-30', 28_50_00_000],
      ['Admin & QC laboratory building', 'BLDG', 'Factory admin block', 'Admin Manager', '2017-01-15', 6_80_00_000],
      ['Electric arc furnace EAF-1 (60 t)', 'PM-MELT', 'EAF bay', 'Melt Shop In-charge', '2016-12-01', 96_00_00_000], ['Ladle refining furnace LRF-1', 'PM-MELT', 'LRF / CCM bay', 'Melt Shop In-charge', '2016-12-01', 24_00_00_000],
      ['3-strand billet caster CCM-1', 'PM-MELT', 'LRF / CCM bay', 'Melt Shop In-charge', '2017-02-01', 38_00_00_000], ['Fume extraction & bag house', 'PM-MELT', 'EAF bay', 'HSE Officer', '2019-09-01', 11_50_00_000],
      ['Reheating furnace (walking hearth, 60 tph)', 'PM-MILL', 'Reheating furnace', 'Rolling Mill In-charge', '2017-03-01', 32_00_00_000], ['Roughing & intermediate stands (1–12)', 'PM-MILL', 'Rolling mill', 'Rolling Mill In-charge', '2017-03-01', 44_00_00_000],
      ['Finishing block & QTB system', 'PM-MILL', 'Rolling mill', 'Rolling Mill In-charge', '2018-07-01', 27_00_00_000], ['Cooling bed & bundling line', 'PM-MILL', 'FG yard', 'Rolling Mill In-charge', '2018-07-01', 9_60_00_000],
      ['132/33 kV substation & transformers', 'ELEC', 'Substation', 'Chief Electrical Engineer', '2016-10-01', 36_00_00_000], ['SVC / harmonic filter', 'ELEC', 'Substation', 'Chief Electrical Engineer', '2020-02-01', 7_40_00_000],
      ['Scrap-yard magnet cranes (2)', 'CRANE', 'Scrap yard', 'Yard In-charge', '2019-04-01', 5_20_00_000], ['Billet yard EOT crane 20 t', 'CRANE', 'LRF / CCM bay', 'Melt Shop In-charge', '2021-08-01', 2_90_00_000],
      ['Truck — Tata LPT 2518 (CM-TA 11-2031)', 'VEH', 'FG yard', 'Transport Manager', '2022-11-01', 48_00_000], ['Pickup — Toyota Hilux (CM-GA 15-7788)', 'VEH', 'Head office (Agrabad)', 'GM Sales', '2023-05-01', 62_00_000],
      ['Staff bus — Hino AK1J', 'VEH', 'Factory admin block', 'Admin Manager', '2020-01-10', 72_00_000], ['ERP servers, network & CCTV', 'IT', 'Head office (Agrabad)', 'IT Manager', '2025-01-15', 1_35_00_000],
      ['Spectrometer (OES) — QC lab', 'IT', 'Factory admin block', 'QC Engineer', '2024-04-01', 1_10_00_000], ['Head-office furniture & fit-out', 'FURN', 'Head office (Agrabad)', 'Admin Manager', '2021-03-01', 85_00_000],
    ];
    try {
      at(obDate, 9);
      let cost = 0, acc = 0;
      for (const [name, cat, location, custodian, acquired, c] of assets) {
        const k = one('SELECT * FROM fa_categories WHERE code = ?', cat)!;
        const months = Math.max(0, (Date.parse(obDate) - Date.parse(acquired)) / (30.44 * 86400_000)) | 0;
        let accum = 0;
        const probe = { cost: c, salvage: Math.round(c * (cat === 'LAND' ? 0 : 0.05)), life_months: k.life_years * 12, method: k.method, rb_rate_pct: k.rb_rate_pct };
        if (k.method === 'SL') accum = Math.min(probe.cost - probe.salvage, ((probe.cost - probe.salvage) / probe.life_months) * months);
        else if (k.method === 'RB') accum = c - c * (1 - k.rb_rate_pct / 100) ** (months / 12);
        accum = r2(accum);
        createAsset({ name, category: cat, location, custodian, acquired_on: acquired, cost: c, salvage: probe.salvage, opening_accum: accum }, cfo, { post: false });
        cost += c; acc += accum;
      }
      postJournal({ date: obDate, ref_type: 'FA-OPEN', ref_no: 'FA/OPENING', narration: 'Fixed-asset register brought forward (audited NBV)', source: 'manual', user: 'cfo', lines: [
        { account: '1600', debit: r2(cost) }, { account: '1650', credit: r2(acc) }, { account: '3100', credit: r2((cost - acc) * 0.55) }, { account: '3200', credit: r2((cost - acc) * 0.45) },
      ] });
      // Capex: one project in progress (over half spent), one capitalised during the history window.
      const pm = one("SELECT id FROM fa_categories WHERE code = 'PM-MELT'")!.id, el = one("SELECT id FROM fa_categories WHERE code = 'ELEC'")!.id;
      at(addMonths(cut.slice(0, 7), -1) + '-05', 10);
      const p1 = insert('fa_projects', { no: nextNo('CAPEX'), name: 'Induction furnace IF-2 (25 t) installation', category_id: pm, location: 'EAF bay', budget: 18_00_00_000, start_date: addMonths(cut.slice(0, 7), -1) + '-05', target_date: addMonths(thisP, 4) + '-30', status: 'open', owner: 'Plant Head', created_by: 'cfo', created_at: nowIso() });
      const p2 = insert('fa_projects', { no: nextNo('CAPEX'), name: 'Rooftop solar 1.8 MWp (net-metered)', category_id: el, location: 'Rolling mill', budget: 9_50_00_000, start_date: addMonths(cut.slice(0, 7), -1) + '-10', target_date: cut, status: 'open', owner: 'Chief Electrical Engineer', created_by: 'cfo', created_at: nowIso() });
      const costs: [number, string, string, string, number][] = [
        [p1, addMonths(cut.slice(0, 7), -1) + '-12', 'Furnace body, crucible & power pack (LC advance)', 'Inductotherm (via LC)', 6_40_00_000], [p1, addMonths(cut.slice(0, 7), -1) + '-25', 'Civil foundation & pit', 'Karnaphuli Industrial Services Ltd.', 1_85_00_000],
        [p2, addMonths(cut.slice(0, 7), -1) + '-14', 'PV modules & inverters', 'Rahimafrooz Renewable Energy', 6_10_00_000], [p2, addMonths(cut.slice(0, 7), -1) + '-28', 'Mounting structure & installation', 'Rahimafrooz Renewable Energy', 2_95_00_000],
      ];
      for (const [pid, date, description, vendor, amount] of costs) { at(date, 11); addProjectCost(pid, { date, description, vendor, amount }, accounts); }
      for (let p = addMonths(obDate.slice(0, 7), 1); p < thisP; p = addMonths(p, 1)) {
        at(monthEnd(p), 19);
        runDepreciation(p, accounts);
        if (p === addMonths(cut.slice(0, 7), -1)) capitalise(p2, { date: monthEnd(p), location: 'Rolling mill', custodian: 'Chief Electrical Engineer' }, cfo);
      }
      if (cut < T) {
        const mid = `${cut.slice(0, 7)}-18`;
        at(mid, 12); addProjectCost(p1, { date: mid, description: 'Transformer & bus-duct for IF-2', vendor: 'Energypac Power Generation', amount: 2_60_00_000 }, accounts);
        const bus = one("SELECT id FROM fa_assets WHERE name LIKE 'Staff bus%'")!;
        at(`${cut.slice(0, 7)}-21`, 15); disposeAsset(bus.id, { date: `${cut.slice(0, 7)}-21`, proceeds: 28_00_000, reason: 'Sold by tender — replaced by contract transport' }, cfo);
      }
    } finally {
      setClock(null);
    }
  },
} satisfies ModuleDef;
