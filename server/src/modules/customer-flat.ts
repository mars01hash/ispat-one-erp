// Module 28 — Flat Products: CR, GP, CI & Colour. Coil-level genealogy from HR mother coil through pickling,
// cold rolling, annealing, galvanising, colour coating and corrugation into CI sheet bundles, with line logs,
// consumption KPIs, coil QC and yield / cost per MT by product.
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { all, one, insert, update, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { U, r2, r1, num, str, isDate, daysAgo } from './customer-lib.ts';

/** Coil products along the route. */
export const PRODUCTS = ['HR', 'PICKLED', 'CR_FH', 'CR', 'GP', 'PPGI', 'CI'] as const;
export const LINES: Record<string, { name: string; from: string[]; to: string; rated_mpm: number; conv_per_mt: number }> = {
  PICKLING: { name: 'Pickling line (HCl)', from: ['HR'], to: 'PICKLED', rated_mpm: 120, conv_per_mt: 1800 },
  CRM: { name: 'Cold rolling mill', from: ['PICKLED'], to: 'CR_FH', rated_mpm: 600, conv_per_mt: 3500 },
  ANNEALING: { name: 'Annealing (BAF) + skin pass', from: ['CR_FH'], to: 'CR', rated_mpm: 300, conv_per_mt: 2400 },
  GALV: { name: 'Galvanising line', from: ['CR_FH', 'CR'], to: 'GP', rated_mpm: 90, conv_per_mt: 2600 },
  COLOUR: { name: 'Colour coating line', from: ['GP'], to: 'PPGI', rated_mpm: 70, conv_per_mt: 3000 },
  CORRUGATION: { name: 'Corrugation line', from: ['GP', 'PPGI'], to: 'CI', rated_mpm: 40, conv_per_mt: 900 },
};
/** Consumable prices used for the line cost (BDT). */
export const CONSUMABLE_RATES = { acid_per_l: 32, zinc_per_kg: 330, paint_per_kg: 460, power_per_kwh: 11.5 };
export const COATINGS = ['Z80', 'Z100', 'Z120', 'Z150', 'Z180', 'Z220', 'Z275'];
/** BWG gauge ↔ nominal thickness (mm) used in the CI sheet trade. */
export const GAUGES: [number, number][] = [[0.18, 36], [0.2, 34], [0.25, 32], [0.3, 30], [0.36, 28], [0.42, 26], [0.5, 24], [0.6, 22]];
export const gaugeOf = (t: number) => GAUGES.reduce((b, g) => (Math.abs(g[0] - t) < Math.abs(b[0] - t) ? g : b))[1];
/** Thickness tolerance (± mm) by nominal thickness (indicative, per JIS G3302-style tables). */
export const thkTol = (t: number) => (t < 0.25 ? 0.03 : t < 0.4 ? 0.04 : t < 0.6 ? 0.05 : 0.06);
/** Theoretical CI sheet weight: sheets × length × 0.914 m input width × t × 7.85 + zinc coating. */
export const ciTheoretical = (sheets: number, lengthFt: number, t: number, coatingGsm = 120) =>
  r2(sheets * lengthFt * 0.3048 * 0.914 * (t * 7.85 + coatingGsm / 1000));

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS flat_coils (
  id INTEGER PRIMARY KEY, coil_no TEXT UNIQUE, parent_id INTEGER REFERENCES flat_coils(id), product TEXT, line_log_id INTEGER,
  supplier TEXT, supplier_coil_no TEXT, heat_no TEXT, grade TEXT, thickness_mm REAL, width_mm REAL, weight_kg REAL,
  coating TEXT, colour TEXT, status TEXT DEFAULT 'in_stock', location TEXT, cost_per_mt REAL, received_on TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS flat_line_logs (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, line TEXT, date TEXT, shift TEXT, input_coil_id INTEGER REFERENCES flat_coils(id), input_kg REAL, output_kg REAL,
  scrap_kg REAL, yield_pct REAL, speed_mpm REAL, rated_mpm REAL, run_min REAL, downtime_min REAL DEFAULT 0, downtime_reason TEXT,
  acid_l REAL DEFAULT 0, zinc_kg REAL DEFAULT 0, paint_kg REAL DEFAULT 0, kwh REAL DEFAULT 0, coating_mass_gsm REAL, reduction_pct REAL,
  conversion_cost REAL, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS flat_ci_bundles (
  id INTEGER PRIMARY KEY, bundle_no TEXT UNIQUE, coil_id INTEGER REFERENCES flat_coils(id), line_log_id INTEGER, thickness_mm REAL, gauge INTEGER,
  length_ft REAL, colour TEXT, coating TEXT, sheets INTEGER, weight_kg REAL, theoretical_kg REAL, cost_per_mt REAL, status TEXT DEFAULT 'in_stock', created_at TEXT);
CREATE TABLE IF NOT EXISTS flat_qc (
  id INTEGER PRIMARY KEY, no TEXT, coil_id INTEGER REFERENCES flat_coils(id), thickness_nominal REAL, thickness_measured REAL, coating_spec TEXT,
  coating_mass_gsm REAL, adhesion_ok INTEGER, delta_e REAL, gloss REAL, result TEXT, reasons TEXT, tested_by TEXT, tested_at TEXT);
`;

type User = { username: string; role: string };

export function receiveHrCoil(d: Row, user: User) {
  const thickness = num(d.thickness_mm, 'Thickness (mm)', { min: 1.2, max: 6 });
  const width = num(d.width_mm, 'Width (mm)', { min: 600, max: 1600 });
  const weight = num(d.weight_kg, 'Weight (kg)', { min: 1000, max: 35000 });
  const rate = num(d.rate_per_mt, 'Landed cost / MT', { min: 10000, max: 300000 });
  const supplier = str(d.supplier, 'Supplier');
  const scn = str(d.supplier_coil_no, 'Supplier coil no.');
  if (one('SELECT id FROM flat_coils WHERE supplier = ? AND supplier_coil_no = ?', supplier, scn)) throw new AppError('This supplier coil has already been received');
  return tx(() => {
    const coil_no = nextNo('HRC').replace(/\//g, '-');
    const id = insert('flat_coils', { coil_no, product: 'HR', supplier, supplier_coil_no: scn, heat_no: d.heat_no || null, grade: d.grade || 'SPHC', thickness_mm: thickness, width_mm: width, weight_kg: weight, status: 'in_stock', location: d.location || 'Coil yard', cost_per_mt: rate, received_on: d.received_on && isDate(d.received_on) ? d.received_on : today(), created_by: user.username, created_at: nowIso() });
    audit(user.username, 'flat_coils', id, 'received', undefined, { coil_no, supplier, scn, weight });
    return one('SELECT * FROM flat_coils WHERE id = ?', id)!;
  });
}

/**
 * Runs one input coil through a line. Outputs are child coils (or CI bundles on the corrugation line);
 * the input is consumed and the difference is process loss/scrap. Cost of outputs = input cost + conversion
 * + consumables, spread over the good output weight.
 */
export function processCoil(d: Row, user: User) {
  const line = LINES[d.line];
  if (!line) throw new AppError('Unknown line');
  return tx(() => {
    const c = one('SELECT * FROM flat_coils WHERE id = ?', Number(d.input_coil_id));
    if (!c) throw new AppError('Input coil not found');
    if (c.status !== 'in_stock') throw new AppError(`Coil ${c.coil_no} is ${c.status.replace('_', ' ')}`);
    if (!line.from.includes(c.product)) throw new AppError(`${line.name} takes ${line.from.join(' / ')} coils; ${c.coil_no} is ${c.product}`);
    const outputs: Row[] = Array.isArray(d.outputs) ? d.outputs : [];
    if (!outputs.length) throw new AppError('Enter at least one output');
    const isCI = d.line === 'CORRUGATION';
    const outKg = outputs.reduce((s, o) => s + num(o.weight_kg, 'Output weight', { min: 1 }), 0);
    const speed = num(d.speed_mpm || line.rated_mpm * 0.85, 'Line speed (m/min)', { min: 1, max: line.rated_mpm * 1.2 });
    const downtime = num(d.downtime_min || 0, 'Downtime (min)', { min: 0, max: 720 });
    const acid = num(d.acid_l || 0, 'Acid (L)', { min: 0 }), zinc = num(d.zinc_kg || 0, 'Zinc (kg)', { min: 0 }), paint = num(d.paint_kg || 0, 'Paint (kg)', { min: 0 }), kwh = num(d.kwh || 0, 'Energy (kWh)', { min: 0 });
    // Mass balance: zinc and paint picked up on the strip add to the output weight.
    const inKg = c.weight_kg + zinc + paint;
    if (outKg > inKg + 0.5) throw new AppError(`Output ${r1(outKg)} kg is more than the input coil ${r1(c.weight_kg)} kg${zinc + paint ? ` plus ${r1(zinc + paint)} kg coating` : ''}`);
    const yieldPct = (outKg / inKg) * 100;
    if (yieldPct < 80) throw new AppError(`Yield ${r1(yieldPct)}% is implausibly low — check the weights`);
    if (d.line === 'PICKLING' && !acid) throw new AppError('Record the HCl acid consumption');
    if (d.line === 'GALV' && !zinc) throw new AppError('Record the zinc consumption');
    if (d.line === 'COLOUR' && !paint) throw new AppError('Record the paint consumption');
    let coating: string | null = c.coating, gsm: number | null = null;
    if (d.line === 'GALV') {
      coating = String(d.coating ?? '');
      if (!COATINGS.includes(coating)) throw new AppError(`Coating class must be one of ${COATINGS.join(', ')}`);
      gsm = num(d.coating_mass_gsm || Number(coating.slice(1)), 'Coating mass (g/m²)', { min: 40, max: 400 });
    }
    let reduction: number | null = null;
    if (d.line === 'CRM') {
      const t = num(outputs[0].thickness_mm, 'Output thickness', { min: 0.12, max: c.thickness_mm });
      reduction = r1(((c.thickness_mm - t) / c.thickness_mm) * 100);
      if (reduction > 92) throw new AppError('Reduction above 92% is not possible in one campaign');
    }
    const consumables = acid * CONSUMABLE_RATES.acid_per_l + zinc * CONSUMABLE_RATES.zinc_per_kg + paint * CONSUMABLE_RATES.paint_per_kg + kwh * CONSUMABLE_RATES.power_per_kwh;
    const conversion = (c.weight_kg / 1000) * line.conv_per_mt + consumables;
    const inputValue = (c.weight_kg / 1000) * c.cost_per_mt;
    const costPerMt = Math.round((inputValue + conversion) / (outKg / 1000));
    const lengthM = (c.weight_kg / 1000) / (c.thickness_mm / 1000 * c.width_mm / 1000 * 7.85);
    const runMin = r1(lengthM / speed);
    const no = nextNo('FLL');
    const logId = insert('flat_line_logs', {
      no, line: d.line, date: d.date && isDate(d.date) ? d.date : today(), shift: d.shift || 'A', input_coil_id: c.id, input_kg: r2(inKg), output_kg: r2(outKg),
      scrap_kg: r2(inKg - outKg), yield_pct: r2(yieldPct), speed_mpm: speed, rated_mpm: line.rated_mpm, run_min: runMin, downtime_min: downtime, downtime_reason: d.downtime_reason || null,
      acid_l: acid, zinc_kg: zinc, paint_kg: paint, kwh, coating_mass_gsm: gsm, reduction_pct: reduction, conversion_cost: Math.round(conversion), created_by: user.username, created_at: nowIso(),
    });
    update('flat_coils', c.id, { status: 'consumed' });
    const created: Row[] = [];
    outputs.forEach((o, i) => {
      if (isCI) {
        const t = c.thickness_mm;
        const sheets = num(o.sheets, 'Sheets', { min: 1, int: true });
        const len = num(o.length_ft, 'Length (ft)', { min: 4, max: 20 });
        const theo = ciTheoretical(sheets, len, t, Number(String(c.coating ?? 'Z120').slice(1)) || 120);
        const w = Number(o.weight_kg);
        if (Math.abs(w - theo) / theo > 0.08) throw new AppError(`Bundle ${i + 1}: weight ${w} kg is more than 8% off theoretical ${theo} kg`);
        const bundle_no = `${c.coil_no}-B${i + 1}`;
        const bid = insert('flat_ci_bundles', { bundle_no, coil_id: c.id, line_log_id: logId, thickness_mm: t, gauge: gaugeOf(t), length_ft: len, colour: c.colour ?? 'Plain', coating: c.coating, sheets, weight_kg: w, theoretical_kg: theo, cost_per_mt: costPerMt, status: 'in_stock', created_at: nowIso() });
        created.push({ id: bid, bundle_no });
      } else {
        const t = d.line === 'CRM' ? num(o.thickness_mm, 'Output thickness', { min: 0.12 }) : c.thickness_mm;
        const w = d.line === 'PICKLING' || d.line === 'CRM' ? num(o.width_mm ?? c.width_mm, 'Width', { min: 500, max: c.width_mm }) : c.width_mm;
        const colour = d.line === 'COLOUR' ? str(o.colour ?? d.colour, 'Colour code') : c.colour;
        const coil_no = outputs.length > 1 ? `${c.coil_no}${String.fromCharCode(65 + i)}` : `${c.coil_no}-${d.line.slice(0, 2)}`;
        const id = insert('flat_coils', { coil_no, parent_id: c.id, product: line.to, line_log_id: logId, supplier: c.supplier, supplier_coil_no: c.supplier_coil_no, heat_no: c.heat_no, grade: c.grade, thickness_mm: t, width_mm: w, weight_kg: Number(o.weight_kg), coating, colour, status: 'in_stock', location: `${line.to} store`, cost_per_mt: costPerMt, received_on: today(), created_by: user.username, created_at: nowIso() });
        created.push({ id, coil_no });
      }
    });
    audit(user.username, 'flat_line_logs', logId, 'processed', undefined, { line: d.line, input: c.coil_no, outputs: created.map((x) => x.coil_no ?? x.bundle_no), yield: r2(yieldPct) });
    return { log: one('SELECT * FROM flat_line_logs WHERE id = ?', logId), outputs: created, cost_per_mt: costPerMt };
  });
}

/** Coil QC: thickness within tolerance, coating mass ≥ class minimum, adhesion OK, colour ΔE ≤ 1.0. */
export function recordCoilQc(d: Row, user: User) {
  const c = one('SELECT * FROM flat_coils WHERE id = ?', Number(d.coil_id));
  if (!c) throw new AppError('Coil not found');
  const tm = num(d.thickness_measured, 'Measured thickness', { min: 0.05, max: 10 });
  const reasons: string[] = [];
  const tol = thkTol(c.thickness_mm);
  if (Math.abs(tm - c.thickness_mm) > tol) reasons.push(`Thickness ${tm} mm outside ${c.thickness_mm} ± ${tol}`);
  let gsm: number | null = null;
  if (['GP', 'PPGI'].includes(c.product)) {
    gsm = num(d.coating_mass_gsm, 'Coating mass (g/m²)', { min: 0 });
    const spec = Number(String(c.coating ?? 'Z0').slice(1));
    if (gsm < spec) reasons.push(`Coating mass ${gsm} g/m² below ${c.coating}`);
  }
  const adhesion = d.adhesion_ok === undefined ? null : d.adhesion_ok ? 1 : 0;
  if (['GP', 'PPGI'].includes(c.product) && adhesion === 0) reasons.push('Adhesion / bend test failed');
  let de: number | null = null;
  if (c.product === 'PPGI') {
    de = num(d.delta_e, 'Colour ΔE', { min: 0, max: 20 });
    if (de > 1) reasons.push(`Colour ΔE ${de} above 1.0`);
  }
  const result = reasons.length ? 'fail' : 'pass';
  return tx(() => {
    const id = insert('flat_qc', { no: nextNo('FQC'), coil_id: c.id, thickness_nominal: c.thickness_mm, thickness_measured: tm, coating_spec: c.coating, coating_mass_gsm: gsm, adhesion_ok: adhesion, delta_e: de, gloss: d.gloss ?? null, result, reasons: reasons.join('; ') || null, tested_by: user.username, tested_at: nowIso() });
    if (result === 'fail' && c.status === 'in_stock') update('flat_coils', c.id, { status: 'qc_hold' });
    if (result === 'pass' && c.status === 'qc_hold') update('flat_coils', c.id, { status: 'in_stock' });
    audit(user.username, 'flat_qc', id, result, undefined, { coil: c.coil_no, reasons });
    return one('SELECT * FROM flat_qc WHERE id = ?', id);
  });
}

/** Ancestors (to the HR mother coil) and all descendants of a coil, plus CI bundles made from the family. */
export function genealogy(id: number) {
  const c = one('SELECT * FROM flat_coils WHERE id = ?', id);
  if (!c) throw new AppError('Coil not found', 404);
  const chain: Row[] = [];
  let p: Row | undefined = c;
  while (p?.parent_id) { p = one('SELECT * FROM flat_coils WHERE id = ?', p.parent_id); if (p) chain.unshift(p); }
  const root = chain[0] ?? c;
  const tree = (node: Row): Row => ({
    ...node,
    log: node.line_log_id ? one('SELECT no, line, date, yield_pct, speed_mpm, coating_mass_gsm, reduction_pct FROM flat_line_logs WHERE id = ?', node.line_log_id) : null,
    qc: all('SELECT no, result, reasons, tested_at FROM flat_qc WHERE coil_id = ? ORDER BY id', node.id),
    bundles: all('SELECT bundle_no, gauge, length_ft, colour, sheets, weight_kg, theoretical_kg, status FROM flat_ci_bundles WHERE coil_id = ?', node.id),
    children: all('SELECT * FROM flat_coils WHERE parent_id = ? ORDER BY id', node.id).map(tree),
  });
  return { coil: c, ancestors: chain, tree: tree(root) };
}

export function flatKpis(from = daysAgo(30)) {
  const lines = Object.entries(LINES).map(([code, l]) => {
    const r = one(`SELECT COUNT(*) n, COALESCE(SUM(input_kg),0) inp, COALESCE(SUM(output_kg),0) outp, COALESCE(SUM(acid_l),0) acid, COALESCE(SUM(zinc_kg),0) zinc, COALESCE(SUM(paint_kg),0) paint,
        COALESCE(SUM(kwh),0) kwh, COALESCE(SUM(downtime_min),0) dt, COALESCE(SUM(run_min),0) run, AVG(speed_mpm) speed, COALESCE(SUM(conversion_cost),0) conv FROM flat_line_logs WHERE line = ? AND date >= ?`, code, from)!;
    const mt = r.outp / 1000;
    return {
      line: code, name: l.name, runs: r.n, input_mt: r2(r.inp / 1000), output_mt: r2(mt), yield_pct: r.inp ? r2((r.outp / r.inp) * 100) : null,
      acid_l_per_mt: mt && r.acid ? r2(r.acid / mt) : null, zinc_kg_per_mt: mt && r.zinc ? r2(r.zinc / mt) : null, paint_kg_per_mt: mt && r.paint ? r2(r.paint / mt) : null,
      kwh_per_mt: mt && r.kwh ? r2(r.kwh / mt) : null, speed_vs_rated_pct: r.speed ? r1((r.speed / l.rated_mpm) * 100) : null,
      availability_pct: r.run + r.dt ? r1((r.run / (r.run + r.dt)) * 100) : null, downtime_min: r.dt, conv_per_mt: mt ? Math.round(r.conv / mt) : null,
    };
  });
  const coatingTests = all("SELECT q.result, q.reasons FROM flat_qc q JOIN flat_coils c ON c.id = q.coil_id WHERE c.product IN ('GP','PPGI')");
  const coatingOk = coatingTests.filter((q) => !String(q.reasons ?? '').includes('Coating mass')).length;
  const stock = all("SELECT product, COUNT(*) coils, ROUND(SUM(weight_kg)/1000.0, 2) mt, ROUND(SUM(weight_kg * cost_per_mt)/SUM(weight_kg), 0) cost_per_mt FROM flat_coils WHERE status IN ('in_stock','qc_hold') GROUP BY product");
  const ci = all("SELECT gauge, length_ft, colour, COUNT(*) bundles, SUM(sheets) sheets, ROUND(SUM(weight_kg)/1000.0, 2) mt, ROUND(SUM(weight_kg * cost_per_mt)/SUM(weight_kg), 0) cost_per_mt, ROUND(100.0 * (SUM(weight_kg) - SUM(theoretical_kg)) / SUM(theoretical_kg), 2) wt_var_pct FROM flat_ci_bundles WHERE status = 'in_stock' GROUP BY gauge, length_ft, colour ORDER BY gauge, length_ft");
  const route = one("SELECT COALESCE(SUM(weight_kg),0) hr FROM flat_coils WHERE product = 'HR'")!.hr;
  const ciMade = one('SELECT COALESCE(SUM(weight_kg),0) w FROM flat_ci_bundles')!.w;
  const costByProduct = all(`SELECT product, ROUND(SUM(weight_kg * cost_per_mt) / SUM(weight_kg), 0) cost_per_mt, ROUND(SUM(weight_kg)/1000.0, 2) mt FROM flat_coils WHERE product != 'HR' GROUP BY product`)
    .concat(ciMade ? [{ product: 'CI', cost_per_mt: one('SELECT ROUND(SUM(weight_kg * cost_per_mt)/SUM(weight_kg),0) c FROM flat_ci_bundles')!.c, mt: r2(ciMade / 1000) }] : []);
  return { from, lines, coating_compliance_pct: coatingTests.length ? r1((coatingOk / coatingTests.length) * 100) : null, qc_pass_pct: (() => { const q = one("SELECT COUNT(*) n, SUM(result='pass') p FROM flat_qc")!; return q.n ? r1((q.p / q.n) * 100) : null; })(), stock, ci, hr_received_mt: r2(route / 1000), costByProduct };
}

export default {
  id: 'flat',
  title: 'Flat Products: CR, GP, CI & Colour',
  roles: { flat: 'Flat Products In-charge' },
  access: { flat: 'w', qc: 'w', sales_head: 'r', sales_admin: 'r' },
  schema: SCHEMA,
  routes(api) {
    api.get('/flat/meta', allow('flat'), (_req, res) => res.json({ lines: LINES, coatings: COATINGS, gauges: GAUGES, rates: CONSUMABLE_RATES }));
    api.get('/flat/kpis', allow('flat'), (req, res) => res.json(flatKpis((req.query.from as string) || undefined)));
    api.get('/flat/coils', allow('flat'), (req, res) => {
      const st = (req.query.status as string) || null, product = (req.query.product as string) || null;
      res.json(all(`SELECT c.*, p.coil_no parent_no, (SELECT result FROM flat_qc q WHERE q.coil_id = c.id ORDER BY q.id DESC LIMIT 1) qc FROM flat_coils c LEFT JOIN flat_coils p ON p.id = c.parent_id
        WHERE (? IS NULL OR c.status = ?) AND (? IS NULL OR c.product = ?) ORDER BY c.id DESC LIMIT 400`, st, st, product, product));
    });
    api.get('/flat/coils/:id/genealogy', allow('flat'), (req, res) => res.json(genealogy(Number(req.params.id))));
    api.post('/flat/coils', allow('flat', 'w'), (req, res) => res.json(receiveHrCoil(req.body ?? {}, U(req))));
    api.post('/flat/process', allow('flat', 'w'), (req, res) => res.json(processCoil(req.body ?? {}, U(req))));
    api.get('/flat/logs', allow('flat'), (req, res) => {
      const line = (req.query.line as string) || null;
      res.json(all('SELECT l.*, c.coil_no input_coil FROM flat_line_logs l JOIN flat_coils c ON c.id = l.input_coil_id WHERE (? IS NULL OR l.line = ?) ORDER BY l.id DESC LIMIT 300', line, line));
    });
    api.get('/flat/qc', allow('flat'), (_req, res) => res.json(all('SELECT q.*, c.coil_no, c.product FROM flat_qc q JOIN flat_coils c ON c.id = q.coil_id ORDER BY q.id DESC LIMIT 300')));
    api.post('/flat/qc', allow('flat', 'w'), (req, res) => res.json(recordCoilQc(req.body ?? {}, U(req))));
    api.get('/flat/bundles', allow('flat'), (_req, res) => res.json(all('SELECT b.*, c.coil_no FROM flat_ci_bundles b JOIN flat_coils c ON c.id = b.coil_id ORDER BY b.id DESC LIMIT 400')));
  },
  dashboard() {
    const h = one("SELECT COUNT(*) n FROM flat_coils WHERE status = 'qc_hold'")!.n;
    return { alerts: h ? [{ level: 'warning', text: `${h} flat-product coil(s) on QC hold`, link: '/flat' }] : [] };
  },
  seed() {
    addDemoUser('flat', 'Flat Products In-charge', 'flat');
    const u = { username: 'flat', role: 'flat' };
    const coils: [number, string, string, number, number, number][] = [
      [14, 'Nippon Steel Trading', 'NS-7781203', 2.0, 1250, 18450],
      [12, 'POSCO International', 'PS-4410982', 2.3, 1250, 21300],
      [9, 'Nippon Steel Trading', 'NS-7781377', 2.0, 1219, 17980],
      [4, 'JSW Steel', 'JSW-22H0917', 2.5, 1250, 19760],
    ];
    const ids: number[] = [];
    for (const [ago, supplier, scn, t, w, kg] of coils) {
      setClock(new Date(Date.now() - ago * 86400_000));
      ids.push(receiveHrCoil({ supplier, supplier_coil_no: scn, heat_no: 'H' + scn.slice(-5), grade: 'SPHC', thickness_mm: t, width_mm: w, weight_kg: kg, rate_per_mt: 76500 + Math.round(ago * 120) }, u).id);
    }
    // Coil 1: full chain HR → pickling → CRM (slit into 2) → GP → PPGI → CI; second child stays GP
    const at = (ago: number) => setClock(new Date(Date.now() - ago * 86400_000));
    at(13); const p1 = processCoil({ line: 'PICKLING', input_coil_id: ids[0], outputs: [{ weight_kg: 18080 }], acid_l: 410, kwh: 950, speed_mpm: 105, downtime_min: 20, downtime_reason: 'Acid tank top-up' }, u);
    at(12); const c1 = processCoil({ line: 'CRM', input_coil_id: p1.outputs[0].id, outputs: [{ thickness_mm: 0.36, width_mm: 1219, weight_kg: 8850 }, { thickness_mm: 0.36, width_mm: 1219, weight_kg: 8870 }], kwh: 4200, speed_mpm: 520, downtime_min: 35, downtime_reason: 'Work roll change' }, u);
    at(11); const g1 = processCoil({ line: 'GALV', input_coil_id: c1.outputs[0].id, outputs: [{ weight_kg: 8920 }], zinc_kg: 610, kwh: 1300, coating: 'Z120', coating_mass_gsm: 126, speed_mpm: 82 }, u);
    at(11); const g2 = processCoil({ line: 'GALV', input_coil_id: c1.outputs[1].id, outputs: [{ weight_kg: 8935 }], zinc_kg: 640, kwh: 1320, coating: 'Z120', coating_mass_gsm: 118, speed_mpm: 78, downtime_min: 45, downtime_reason: 'Zinc pot dross removal' }, u);
    at(10); const pp = processCoil({ line: 'COLOUR', input_coil_id: g1.outputs[0].id, outputs: [{ weight_kg: 8990, colour: 'RAL 3011 Brown red' }], paint_kg: 95, kwh: 900, speed_mpm: 60 }, u);
    at(9);
    const ciOut = [];
    // ~1.48 MT bundles: 180 sheets of 10 ft, 150 of 12 ft, 225 of 8 ft
    for (const [sheets, len] of [[180, 10], [180, 10], [150, 12], [150, 12], [225, 8], [225, 8]]) ciOut.push({ sheets, length_ft: len, weight_kg: r2(ciTheoretical(sheets, len, 0.36, 120) * 1.005) });
    processCoil({ line: 'CORRUGATION', input_coil_id: pp.outputs[0].id, outputs: ciOut, kwh: 300, speed_mpm: 34 }, u);
    recordCoilQc({ coil_id: g1.outputs[0].id, thickness_measured: 0.37, coating_mass_gsm: 126, adhesion_ok: true }, u);
    recordCoilQc({ coil_id: g2.outputs[0].id, thickness_measured: 0.355, coating_mass_gsm: 112, adhesion_ok: true }, u); // fails coating → QC hold
    recordCoilQc({ coil_id: pp.outputs[0].id, thickness_measured: 0.365, coating_mass_gsm: 125, adhesion_ok: true, delta_e: 0.6 }, u);
    // Coil 2: pickled and cold rolled, annealed CR for sale
    at(10); const p2 = processCoil({ line: 'PICKLING', input_coil_id: ids[1], outputs: [{ weight_kg: 20910 }], acid_l: 470, kwh: 1050, speed_mpm: 110 }, u);
    at(8); const c2 = processCoil({ line: 'CRM', input_coil_id: p2.outputs[0].id, outputs: [{ thickness_mm: 0.5, width_mm: 1219, weight_kg: 20650 }], kwh: 5100, speed_mpm: 560 }, u);
    at(6); const a2 = processCoil({ line: 'ANNEALING', input_coil_id: c2.outputs[0].id, outputs: [{ weight_kg: 20600 }], kwh: 2600, speed_mpm: 260 }, u);
    recordCoilQc({ coil_id: a2.outputs[0].id, thickness_measured: 0.51 }, u);
    // Coil 3: pickled only (in progress)
    at(3); processCoil({ line: 'PICKLING', input_coil_id: ids[2], outputs: [{ weight_kg: 17640 }], acid_l: 455, kwh: 930, speed_mpm: 98, downtime_min: 60, downtime_reason: 'Coil weld break' }, u);
    setClock(null);
  },
} satisfies ModuleDef;
