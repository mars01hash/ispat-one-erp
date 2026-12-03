// Module 30 — Cut & Bend: projects, bar bending schedules (entry + CSV import), a BS 8666-style shape library
// with cut-length formulas, 1-D cutting-stock optimisation from 12 m stock bars (best-fit decreasing seeded with
// reusable offcuts, then bin-elimination and swap improvement), production orders with QR labels per bar mark,
// delivery by pour sequence and pricing (rebar + processing + shape surcharge).
import { addDemoUser, type ModuleDef } from '../modules.ts';
import { all, one, insert, update, run, tx, audit, nextNo, nowIso, today, setClock, AppError, type Row } from '../db.ts';
import { allow } from '../auth.ts';
import { priceFor } from '../services.ts';
import { U, r2, r1, num, str, isDate, parseCsv, daysAgo, seedDay } from './customer-lib.ts';

/* ───────── Shape formulas (safe evaluator, no eval) ───────── */

type Tok = { t: 'n'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };
function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) { let j = i; while (j < src.length && /[0-9.]/.test(src[j])) j++; const v = Number(src.slice(i, j)); if (Number.isNaN(v)) throw new AppError(`Bad number in formula: ${src.slice(i, j)}`); out.push({ t: 'n', v }); i = j; continue; }
    if (/[A-Za-z]/.test(c)) { let j = i; while (j < src.length && /[A-Za-z]/.test(src[j])) j++; out.push({ t: 'id', v: src.slice(i, j) }); i = j; continue; }
    if ('+-*/()'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new AppError(`Unexpected “${c}” in formula`);
  }
  return out;
}
/** Evaluates a cut-length formula over A–E (mm), d (bar dia), r (min bend radius), R (radius), pi. */
export function evalFormula(formula: string, vars: Record<string, number>): number {
  const toks = lex(formula);
  let p = 0;
  const peek = () => toks[p];
  const expr = (): number => { let v = term(); while (peek()?.t === 'op' && (peek()!.v === '+' || peek()!.v === '-')) { const o = toks[p++].v; const w = term(); v = o === '+' ? v + w : v - w; } return v; };
  const term = (): number => {
    let v = factor();
    for (;;) {
      const t = peek();
      if (t?.t === 'op' && (t.v === '*' || t.v === '/')) { p++; const w = factor(); v = t.v === '*' ? v * w : v / w; }
      else if (t && (t.t === 'id' || t.t === 'n' || (t.t === 'op' && t.v === '('))) v *= factor(); // implicit multiply: 2A, 2(A+B)
      else return v;
    }
  };
  const factor = (): number => {
    const t = toks[p++];
    if (!t) throw new AppError('Formula ends unexpectedly');
    if (t.t === 'n') return t.v;
    if (t.t === 'id') {
      if (t.v === 'pi') return Math.PI;
      if (!(t.v in vars)) throw new AppError(`Unknown variable ${t.v} in formula`);
      return vars[t.v];
    }
    if (t.v === '-') return -factor();
    if (t.v === '(') { const v = expr(); if (toks[p++]?.v !== ')') throw new AppError('Missing ) in formula'); return v; }
    throw new AppError(`Unexpected ${t.v} in formula`);
  };
  const v = expr();
  if (p !== toks.length) throw new AppError('Formula has trailing characters');
  return v;
}
/** BS 8666 minimum bend radius: 2d up to 16 mm, 3.5d above. */
export const bendRadius = (d: number) => (d <= 16 ? 2 * d : 3.5 * d);
export const kgPerM = (d: number) => r2((d * d) / 162.2);

export const SHAPES: [string, string, string, string, number, number][] = [
  // code, name, formula, params, complexity (1–3), surcharge ৳/MT
  ['00', 'Straight', 'A', 'A', 1, 0],
  ['11', 'L-bar (one 90° bend)', 'A + B - 0.5r - d', 'A,B', 1, 300],
  ['12', 'L-bar with radius', 'A + B - 0.43R - 1.2d', 'A,B,R', 2, 500],
  ['13', 'U-bar with semicircle', 'A + 0.57B + C - 1.6d', 'A,B,C', 2, 500],
  ['21', 'U-bar (two 90° bends)', 'A + B + C - r - 2d', 'A,B,C', 1, 400],
  ['25', 'Cranked bar', 'A + B + E', 'A,B,E', 2, 600],
  ['26', 'Bent-up bar (two cranks)', 'A + B + C', 'A,B,C', 2, 600],
  ['31', 'Three 90° bends', 'A + B + C + D - 1.5r - 3d', 'A,B,C,D', 2, 600],
  ['33', 'Closed U (bobbin)', '2A + 1.7B + 2C - 4d', 'A,B,C', 2, 700],
  ['41', 'Four bends', 'A + B + C + D + E - 2r - 4d', 'A,B,C,D,E', 3, 800],
  ['51', 'Closed link / stirrup', '2(A + B + C) - 2.5r - 5d', 'A,B,C', 3, 900],
  ['63', 'Closed link with hooks', '2A + 3B + 2C - 3r - 6d', 'A,B,C', 3, 900],
  ['77', 'Helix (spiral)', 'C * pi * (A - d)', 'A,C', 3, 1500],
];

export function cutLength(shape: Row, dia: number, dims: Record<string, number | null | undefined>) {
  const vars: Record<string, number> = { d: dia, r: bendRadius(dia), R: dims.R ?? bendRadius(dia) };
  for (const k of ['A', 'B', 'C', 'D', 'E']) vars[k] = Number(dims[k] ?? 0);
  const need = String(shape.params ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const k of need) if (k !== 'R' && !(Number(dims[k]) > 0)) throw new AppError(`Shape ${shape.code} needs dimension ${k}`);
  const v = evalFormula(shape.formula, vars);
  if (!(v > 0)) throw new AppError(`Shape ${shape.code}: cut length is not positive — check dimensions`);
  return Math.round(v / 5) * 5; // BS 8666 rounds cut lengths to 5 mm (25 mm on some schedules)
}

/* ───────── 1-D cutting stock ───────── */

export interface Piece { len: number; ref: string }
export interface Bar { source: 'stock' | 'offcut'; offcut_id?: number; length: number; cuts: Piece[]; used: number }
export interface CutPlan { bars: Bar[]; stock_bars: number; offcuts_used: number; input_mm: number; cut_mm: number; waste_mm: number; offcut_mm: number; new_offcuts: number[]; waste_pct: number; yield_pct: number; lower_bound: number }

/**
 * Best-fit decreasing over 12 m stock bars, using available offcuts first when a piece fits, followed by
 * (1) bin elimination — try to re-home every piece of the emptiest stock bar into the slack of others — and
 * (2) pairwise swaps that concentrate slack (move a longer piece into a bar with room by swapping a shorter one out),
 * repeated until no improvement. Remnants ≥ minReusable go back to offcut stock; shorter remnants are scrap.
 */
export function optimiseCutting(pieces: Piece[], stockLen = 12000, offcuts: { id: number; length: number }[] = [], opts: { minReusable?: number; kerf?: number } = {}): CutPlan {
  const minReuse = opts.minReusable ?? 1000, kerf = opts.kerf ?? 0;
  for (const p of pieces) if (!(p.len > 0) || p.len + kerf > stockLen) throw new AppError(`Cut length ${p.len} mm (${p.ref}) does not fit a ${stockLen / 1000} m bar — splice or order special length`);
  const need = (p: Piece) => p.len + kerf;
  const bars: Bar[] = [];
  const pool: Bar[] = offcuts.map((o) => ({ source: 'offcut' as const, offcut_id: o.id, length: o.length, cuts: [], used: 0 })).sort((a, b) => a.length - b.length);
  const free = (b: Bar) => b.length - b.used;
  const place = (b: Bar, p: Piece) => { b.cuts.push(p); b.used += need(p); };
  const sorted = [...pieces].sort((a, b) => b.len - a.len);
  for (const p of sorted) {
    let best: Bar | null = null;
    for (const b of bars) if (free(b) >= need(p) && (!best || free(b) < free(best))) best = b;
    // an unused offcut that fits tighter than any open bar is preferred (it would otherwise rot in stock)
    const oc = pool.find((o) => o.length >= need(p));
    if (oc && (!best || free(oc) <= free(best))) { pool.splice(pool.indexOf(oc), 1); bars.push(oc); best = oc; }
    if (!best) { best = { source: 'stock', length: stockLen, cuts: [], used: 0 }; bars.push(best); }
    place(best, p);
  }
  // Improvement loop
  for (let iter = 0; iter < 200; iter++) {
    let improved = false;
    // (1) bin elimination: emptiest bars first
    const order = [...bars].sort((a, b) => a.used / a.length - b.used / b.length);
    for (const victim of order) {
      const others = bars.filter((b) => b !== victim);
      const slack = others.map((b) => free(b));
      const moves: number[] = [];
      let ok = true;
      for (const p of [...victim.cuts].sort((a, b) => b.len - a.len)) {
        let bi = -1;
        for (let i = 0; i < others.length; i++) if (slack[i] >= need(p) && (bi < 0 || slack[i] < slack[bi])) bi = i;
        if (bi < 0) { ok = false; break; }
        slack[bi] -= need(p);
        moves.push(bi);
      }
      if (ok) {
        [...victim.cuts].sort((a, b) => b.len - a.len).forEach((p, k) => place(others[moves[k]], p));
        bars.splice(bars.indexOf(victim), 1);
        if (victim.source === 'offcut') { victim.cuts = []; victim.used = 0; pool.push(victim); }
        improved = true;
        break;
      }
    }
    if (improved) continue;
    // (2) swaps: give the fuller bar a longer piece (fills it tighter) and push slack to the emptier bar
    // Each swap strictly increases Σ fill², so the sweep terminates; capped for very large plans.
    if (bars.length > 600 || iter > 60) break;
    for (let i = 0; i < bars.length; i++) for (let j = 0; j < bars.length; j++) {
      if (i === j) continue;
      const A = bars[i], B = bars[j];
      if (A.used / A.length < B.used / B.length || free(A) === 0) continue;
      for (let a = 0; a < A.cuts.length; a++) for (let b = 0; b < B.cuts.length; b++) {
        const pa = A.cuts[a], pb = B.cuts[b];
        const delta = pb.len - pa.len;
        if (delta > 0 && delta <= free(A)) {
          A.cuts[a] = pb; B.cuts[b] = pa; A.used += delta; B.used -= delta;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  const used = bars.filter((b) => b.cuts.length);
  let waste = 0, offcutMm = 0;
  const newOffcuts: number[] = [];
  for (const b of used) {
    const rem = b.length - b.used;
    if (rem >= minReuse) { offcutMm += rem; newOffcuts.push(rem); } else waste += rem;
  }
  const input = used.reduce((s, b) => s + b.length, 0);
  const cut = pieces.reduce((s, p) => s + p.len, 0);
  const consumed = input - offcutMm;
  return {
    bars: used.sort((a, b) => b.used / b.length - a.used / a.length).map((b) => ({ ...b, cuts: [...b.cuts].sort((x, y) => y.len - x.len) })),
    stock_bars: used.filter((b) => b.source === 'stock').length, offcuts_used: used.filter((b) => b.source === 'offcut').length,
    input_mm: input, cut_mm: cut, waste_mm: waste, offcut_mm: offcutMm, new_offcuts: newOffcuts,
    waste_pct: consumed ? r2((waste / consumed) * 100) : 0, yield_pct: consumed ? r2((cut / consumed) * 100) : 0,
    lower_bound: Math.ceil((cut - offcuts.reduce((s, o) => s + o.length, 0)) / stockLen),
  };
}

/* ───────── Schema & services ───────── */

const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS cb_projects (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, name TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id), site TEXT, consultant TEXT, contractor TEXT,
  rebar_rate REAL, processing_rate REAL, wastage_policy_pct REAL DEFAULT 3, status TEXT DEFAULT 'active', created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS cb_shapes (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, formula TEXT, params TEXT, complexity INTEGER, surcharge_per_mt REAL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS cb_bbs (
  id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES cb_projects(id), member TEXT, bar_mark TEXT, shape_code TEXT, dia_mm INTEGER, no_of_bars INTEGER,
  a REAL, b REAL, c REAL, d REAL, e REAL, cut_length_mm REAL, weight_kg REAL, pour_seq INTEGER DEFAULT 1, plan_id INTEGER, created_by TEXT, created_at TEXT,
  UNIQUE(project_id, bar_mark));
CREATE TABLE IF NOT EXISTS cb_plans (
  id INTEGER PRIMARY KEY, no TEXT UNIQUE, project_id INTEGER REFERENCES cb_projects(id), dia_mm INTEGER, stock_length_mm REAL, status TEXT DEFAULT 'draft',
  stock_bars INTEGER, offcuts_used INTEGER, input_mm REAL, cut_mm REAL, waste_mm REAL, offcut_mm REAL, waste_pct REAL, yield_pct REAL, lower_bound INTEGER,
  naive_bars INTEGER, result TEXT, bbs_ids TEXT, created_by TEXT, created_at TEXT, released_at TEXT);
CREATE TABLE IF NOT EXISTS cb_offcuts (
  id INTEGER PRIMARY KEY, dia_mm INTEGER, length_mm REAL, source_plan_id INTEGER, status TEXT DEFAULT 'available', used_plan_id INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS cb_orders (
  id INTEGER PRIMARY KEY, no TEXT, plan_id INTEGER REFERENCES cb_plans(id), project_id INTEGER, bbs_id INTEGER, member TEXT, bar_mark TEXT, shape_code TEXT,
  dia_mm INTEGER, qty INTEGER, cut_length_mm REAL, machine TEXT, heat_no TEXT, status TEXT DEFAULT 'planned', produced_qty INTEGER DEFAULT 0, updated_at TEXT);
CREATE TABLE IF NOT EXISTS cb_deliveries (
  id INTEGER PRIMARY KEY, no TEXT, project_id INTEGER REFERENCES cb_projects(id), pour_seq INTEGER, planned_date TEXT, status TEXT DEFAULT 'planned',
  weight_kg REAL, vehicle_no TEXT, delivered_on TEXT, created_by TEXT, UNIQUE(project_id, pour_seq));
`;

type User = { username: string; role: string };
const project = (id: number) => {
  const p = one('SELECT * FROM cb_projects WHERE id = ?', id);
  if (!p) throw new AppError('Project not found', 404);
  return p;
};

export function createProject(d: Row, user: User) {
  const name = str(d.name, 'Project name');
  const cust = d.customer_id ? one('SELECT * FROM customers WHERE id = ?', Number(d.customer_id)) : null;
  if (d.customer_id && !cust) throw new AppError('Customer not found');
  const p12 = one('SELECT id FROM products WHERE size_mm = 12')?.id;
  const rebar = d.rebar_rate ? num(d.rebar_rate, 'Rebar rate', { min: 1000 }) : (cust && p12 ? priceFor(p12, cust.zone) : null) ?? 85000;
  const id = insert('cb_projects', { no: nextNo('CBP'), name, customer_id: cust?.id ?? null, site: d.site || null, consultant: d.consultant || null, contractor: d.contractor || null, rebar_rate: rebar, processing_rate: num(d.processing_rate || 4500, 'Processing charge', { min: 0 }), wastage_policy_pct: num(d.wastage_policy_pct === '' || d.wastage_policy_pct == null ? 3 : d.wastage_policy_pct, 'Wastage policy %', { min: 0, max: 15 }), status: 'active', created_by: user.username, created_at: nowIso() });
  audit(user.username, 'cb_projects', id, 'created', undefined, { name, customer: cust?.code });
  return one('SELECT * FROM cb_projects WHERE id = ?', id)!;
}

function bbsRow(projectId: number, r: Row, line = '') {
  const at = line ? ` (line ${line})` : '';
  const member = str(r.member, `Member${at}`);
  const mark = str(r.bar_mark, `Bar mark${at}`);
  const code = String(r.shape_code ?? '00').padStart(2, '0');
  const shape = one('SELECT * FROM cb_shapes WHERE code = ? AND active = 1', code);
  if (!shape) throw new AppError(`Unknown shape code ${code}${at}`);
  const dia = num(r.dia_mm ?? r.dia, `Dia${at}`, { int: true });
  if (![8, 10, 12, 16, 20, 22, 25, 28, 32, 40].includes(dia)) throw new AppError(`Dia ${dia} mm is not a standard size${at}`);
  const bars = num(r.no_of_bars, `No. of bars${at}`, { min: 1, max: 100000, int: true });
  const dims: Row = {};
  for (const k of ['a', 'b', 'c', 'd', 'e']) dims[k.toUpperCase()] = r[k] != null && r[k] !== '' ? num(r[k], `${k.toUpperCase()}${at}`, { min: 0 }) : null;
  const hasDims = Object.values(dims).some((v) => v);
  let cl: number;
  if (hasDims) cl = cutLength(shape, dia, dims);
  else if (r.cut_length_mm || r.cut_length) cl = num(r.cut_length_mm ?? r.cut_length, `Cut length${at}`, { min: 100, max: 12000 });
  else throw new AppError(`Give the shape dimensions or the cut length${at}`);
  if (cl > 12000) throw new AppError(`Cut length ${cl} mm exceeds the 12 m stock bar${at}`);
  const pour = r.pour_seq ? num(r.pour_seq, `Pour sequence${at}`, { min: 1, max: 99, int: true }) : 1;
  return { project_id: projectId, member, bar_mark: mark, shape_code: code, dia_mm: dia, no_of_bars: bars, a: dims.A, b: dims.B, c: dims.C, d: dims.D, e: dims.E, cut_length_mm: cl, weight_kg: r2((cl / 1000) * bars * kgPerM(dia)), pour_seq: pour };
}

export function addBbs(projectId: number, rows: Row[], user: User) {
  project(projectId);
  if (!rows.length) throw new AppError('No BBS rows');
  const errors: string[] = [];
  const clean: Row[] = [];
  const marks = new Set(all('SELECT bar_mark FROM cb_bbs WHERE project_id = ?', projectId).map((r) => r.bar_mark));
  rows.forEach((r, i) => {
    try {
      const c = bbsRow(projectId, r, String(r.__line ?? i + 1));
      if (marks.has(c.bar_mark)) throw new AppError(`Bar mark ${c.bar_mark} already exists (line ${r.__line ?? i + 1})`);
      marks.add(c.bar_mark);
      clean.push(c);
    } catch (e: any) { errors.push(e.message); }
  });
  if (errors.length) throw Object.assign(new AppError(`BBS has ${errors.length} error(s): ${errors.slice(0, 5).join('; ')}${errors.length > 5 ? '…' : ''}`), { code: 'BBS', errors });
  return tx(() => {
    for (const c of clean) insert('cb_bbs', { ...c, created_by: user.username, created_at: nowIso() });
    audit(user.username, 'cb_bbs', projectId, 'imported', undefined, { rows: clean.length, weight_kg: r2(clean.reduce((s, c) => s + c.weight_kg, 0)) });
    return { added: clean.length, weight_kg: r2(clean.reduce((s, c) => s + c.weight_kg, 0)) };
  });
}

/** CSV columns: member, bar_mark, shape_code, dia, no_of_bars, cut_length[, A, B, C, D, E, pour_seq]. */
export function importBbsCsv(projectId: number, csv: string, user: User) {
  const rows = parseCsv(String(csv ?? ''));
  if (rows.length < 2) throw new AppError('CSV needs a header row and at least one data row');
  const head = rows[0].map((h) => h.toLowerCase().replace(/[^a-z_]/g, '').replace(/^(no|nos|number|qty|noofbars|no_of_bars|bars)$/, 'no_of_bars').replace(/^(cutlength|cut_length|cut_length_mm|length)$/, 'cut_length').replace(/^(shape|shapecode|shape_code)$/, 'shape_code').replace(/^(barmark|bar_mark|mark)$/, 'bar_mark').replace(/^(dia|dia_mm|diameter|size)$/, 'dia').replace(/^(pour|pour_seq|pourseq)$/, 'pour_seq'));
  for (const req of ['member', 'bar_mark', 'dia', 'no_of_bars']) if (!head.includes(req)) throw new AppError(`CSV is missing the “${req}” column`);
  const objs = rows.slice(1).map((r, i) => ({ ...Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])), __line: i + 2 }));
  return addBbs(projectId, objs, user);
}

/** Optimises all unplanned BBS lines of one diameter in a project; returns a draft plan. */
export function createPlan(projectId: number, dia: number, user: User, stockLen = 12000) {
  project(projectId);
  const lines = all('SELECT * FROM cb_bbs WHERE project_id = ? AND dia_mm = ? AND plan_id IS NULL ORDER BY id', projectId, dia);
  if (!lines.length) throw new AppError(`No unplanned ${dia} mm bars in this project`);
  const pieces: Piece[] = lines.flatMap((l) => Array.from({ length: l.no_of_bars }, () => ({ len: l.cut_length_mm, ref: l.bar_mark })));
  if (pieces.length > 20000) throw new AppError('Too many bars in one plan — split by pour sequence');
  const offcuts = all("SELECT id, length_mm length FROM cb_offcuts WHERE dia_mm = ? AND status = 'available' ORDER BY length_mm", dia);
  const plan = optimiseCutting(pieces, stockLen, offcuts.map((o) => ({ id: o.id, length: o.length })));
  // naive benchmark: each bar mark cut from its own stock bars (pieces per bar = floor(12000 / L))
  const naive = lines.reduce((s, l) => s + Math.ceil(l.no_of_bars / Math.max(1, Math.floor(stockLen / l.cut_length_mm))), 0);
  return tx(() => {
    run("DELETE FROM cb_plans WHERE project_id = ? AND dia_mm = ? AND status = 'draft'", projectId, dia);
    const no = nextNo('CBO');
    const compact = plan.bars.map((b) => ({ s: b.source, o: b.offcut_id ?? null, l: b.length, c: b.cuts.map((c) => [c.ref, c.len]) }));
    const id = insert('cb_plans', { no, project_id: projectId, dia_mm: dia, stock_length_mm: stockLen, status: 'draft', stock_bars: plan.stock_bars, offcuts_used: plan.offcuts_used, input_mm: plan.input_mm, cut_mm: plan.cut_mm, waste_mm: plan.waste_mm, offcut_mm: plan.offcut_mm, waste_pct: plan.waste_pct, yield_pct: plan.yield_pct, lower_bound: plan.lower_bound, naive_bars: naive, result: JSON.stringify({ bars: compact, new_offcuts: plan.new_offcuts }), bbs_ids: JSON.stringify(lines.map((l) => l.id)), created_by: user.username, created_at: nowIso() });
    audit(user.username, 'cb_plans', id, 'optimised', undefined, { dia, stock_bars: plan.stock_bars, waste_pct: plan.waste_pct, offcuts_used: plan.offcuts_used });
    return planView(id);
  });
}

export function planView(id: number) {
  const p = one('SELECT * FROM cb_plans WHERE id = ?', id);
  if (!p) throw new AppError('Plan not found', 404);
  const res = JSON.parse(p.result);
  // group identical patterns for the shop floor
  const groups = new Map<string, Row>();
  for (const b of res.bars) {
    const key = `${b.s}|${b.l}|${b.c.map((c: any) => c.join(':')).join(',')}`;
    const g = groups.get(key) ?? { source: b.s, length: b.l, cuts: b.c.map(([ref, len]: [string, number]) => ({ ref, len })), times: 0, offcut_ids: [] as number[] };
    g.times++;
    if (b.o) g.offcut_ids.push(b.o);
    groups.set(key, g);
  }
  const patterns = [...groups.values()].map((g) => ({ ...g, used: g.cuts.reduce((s: number, c: Row) => s + c.len, 0), remnant: g.length - g.cuts.reduce((s: number, c: Row) => s + c.len, 0) }));
  return { ...p, result: undefined, patterns, new_offcuts: res.new_offcuts, saving_bars: p.naive_bars - p.stock_bars };
}

/** Release: consumes offcuts, books new offcuts, locks the BBS lines and raises production orders per bar mark. */
export function releasePlan(id: number, user: User) {
  return tx(() => {
    const p = one('SELECT * FROM cb_plans WHERE id = ?', id);
    if (!p) throw new AppError('Plan not found', 404);
    if (p.status !== 'draft') throw new AppError(`Plan is already ${p.status}`);
    const res = JSON.parse(p.result);
    const used: number[] = res.bars.filter((b: any) => b.o).map((b: any) => b.o);
    for (const o of used) if (!one("SELECT id FROM cb_offcuts WHERE id = ? AND status = 'available'", o)) throw new AppError('An offcut in this plan has been used elsewhere — re-optimise');
    const ids: number[] = JSON.parse(p.bbs_ids);
    for (const b of ids) if (one('SELECT plan_id FROM cb_bbs WHERE id = ?', b)?.plan_id) throw new AppError('Some bars are already planned — re-optimise');
    for (const o of used) update('cb_offcuts', o, { status: 'used', used_plan_id: id });
    for (const len of res.new_offcuts) insert('cb_offcuts', { dia_mm: p.dia_mm, length_mm: len, source_plan_id: id, status: 'available', created_at: nowIso() });
    const heat = one("SELECT h.heat_no FROM bundles b JOIN heats h ON h.id = b.heat_id WHERE b.size_mm = ? AND b.status = 'released' ORDER BY b.produced_at LIMIT 1", p.dia_mm)?.heat_no ?? null;
    for (const b of ids) {
      update('cb_bbs', b, { plan_id: id });
      const l = one('SELECT * FROM cb_bbs WHERE id = ?', b)!;
      insert('cb_orders', { no: `${p.no}/${l.bar_mark}`, plan_id: id, project_id: p.project_id, bbs_id: l.id, member: l.member, bar_mark: l.bar_mark, shape_code: l.shape_code, dia_mm: l.dia_mm, qty: l.no_of_bars, cut_length_mm: l.cut_length_mm, machine: l.shape_code === '00' ? 'CNC shear' : 'CNC shear → bender', heat_no: heat, status: 'planned', updated_at: nowIso() });
    }
    update('cb_plans', id, { status: 'released', released_at: nowIso() });
    audit(user.username, 'cb_plans', id, 'released', { status: 'draft' }, { status: 'released', orders: ids.length, heat });
    return planView(id);
  });
}

export function reportProduction(orderId: number, qty: number, user: User) {
  const o = one('SELECT * FROM cb_orders WHERE id = ?', orderId);
  if (!o) throw new AppError('Production order not found', 404);
  const q = num(qty, 'Quantity produced', { min: 1, int: true });
  if (o.produced_qty + q > o.qty) throw new AppError(`Only ${o.qty - o.produced_qty} bars left on this order`);
  const produced = o.produced_qty + q;
  update('cb_orders', o.id, { produced_qty: produced, status: produced >= o.qty ? 'done' : 'in_progress', updated_at: nowIso() });
  audit(user.username, 'cb_orders', o.id, 'produced', { produced_qty: o.produced_qty }, { produced_qty: produced });
  return one('SELECT * FROM cb_orders WHERE id = ?', o.id);
}

/** Price = weight × (rebar rate + processing charge + shape surcharge) + wastage up to the agreed policy. */
export function projectQuote(id: number) {
  const p = project(id);
  const lines = all('SELECT b.*, s.surcharge_per_mt, s.name shape_name FROM cb_bbs b LEFT JOIN cb_shapes s ON s.code = b.shape_code WHERE b.project_id = ?', id);
  const mt = lines.reduce((s, l) => s + l.weight_kg, 0) / 1000;
  const rebar = mt * p.rebar_rate, processing = mt * p.processing_rate;
  const surcharge = lines.reduce((s, l) => s + (l.weight_kg / 1000) * (l.surcharge_per_mt ?? 0), 0);
  const plans = all("SELECT * FROM cb_plans WHERE project_id = ? AND status != 'draft'", id);
  const wasteMt = plans.reduce((s, pl) => s + (pl.waste_mm / 1000) * kgPerM(pl.dia_mm), 0) / 1000;
  const chargeableWaste = Math.min(wasteMt, (mt * p.wastage_policy_pct) / 100);
  const wastage = chargeableWaste * p.rebar_rate;
  const byShape = all(`SELECT b.shape_code, s.name, COUNT(*) marks, SUM(b.no_of_bars) bars, ROUND(SUM(b.weight_kg)/1000.0, 3) mt FROM cb_bbs b LEFT JOIN cb_shapes s ON s.code = b.shape_code WHERE b.project_id = ? GROUP BY b.shape_code ORDER BY b.shape_code`, id);
  const byDia = all('SELECT dia_mm, SUM(no_of_bars) bars, ROUND(SUM(weight_kg)/1000.0, 3) mt FROM cb_bbs WHERE project_id = ? GROUP BY dia_mm ORDER BY dia_mm', id);
  const total = rebar + processing + surcharge + wastage;
  return { mt: r2(mt), rebar: Math.round(rebar), processing: Math.round(processing), surcharge: Math.round(surcharge), waste_mt: r2(wasteMt), chargeable_waste_mt: r2(chargeableWaste), wastage: Math.round(wastage), total: Math.round(total), per_mt: mt ? Math.round(total / mt) : null, byShape, byDia };
}

export function scheduleDeliveries(id: number, dates: Record<string, string>, user: User) {
  project(id);
  const pours = all('SELECT pour_seq, SUM(weight_kg) kg FROM cb_bbs WHERE project_id = ? GROUP BY pour_seq ORDER BY pour_seq', id);
  if (!pours.length) throw new AppError('No BBS lines to deliver');
  let prev = '';
  return tx(() => {
    for (const p of pours) {
      const d = dates[String(p.pour_seq)];
      if (!d) continue;
      if (!isDate(d)) throw new AppError(`Pour ${p.pour_seq}: invalid date`);
      if (prev && d < prev) throw new AppError(`Pour ${p.pour_seq} is scheduled before an earlier pour`);
      prev = d;
      const ex = one('SELECT * FROM cb_deliveries WHERE project_id = ? AND pour_seq = ?', id, p.pour_seq);
      if (ex) { if (ex.status === 'planned') update('cb_deliveries', ex.id, { planned_date: d, weight_kg: r2(p.kg) }); }
      else insert('cb_deliveries', { no: nextNo('CBD'), project_id: id, pour_seq: p.pour_seq, planned_date: d, status: 'planned', weight_kg: r2(p.kg), created_by: user.username });
    }
    audit(user.username, 'cb_deliveries', id, 'scheduled', undefined, dates);
    return all('SELECT * FROM cb_deliveries WHERE project_id = ? ORDER BY pour_seq', id);
  });
}

export function deliverPour(deliveryId: number, vehicle: string, user: User) {
  const d = one('SELECT * FROM cb_deliveries WHERE id = ?', deliveryId);
  if (!d) throw new AppError('Delivery not found', 404);
  if (d.status !== 'planned') throw new AppError('Already delivered');
  const open = one(`SELECT COUNT(*) n FROM cb_orders o JOIN cb_bbs b ON b.id = o.bbs_id WHERE b.project_id = ? AND b.pour_seq = ? AND o.status != 'done'`, d.project_id, d.pour_seq)!.n;
  const unplanned = one('SELECT COUNT(*) n FROM cb_bbs WHERE project_id = ? AND pour_seq = ? AND plan_id IS NULL', d.project_id, d.pour_seq)!.n;
  if (open || unplanned) throw new AppError(`Pour ${d.pour_seq} is not ready: ${unplanned} bar mark(s) not yet planned, ${open} production order(s) open`);
  update('cb_deliveries', d.id, { status: 'delivered', delivered_on: today(), vehicle_no: str(vehicle, 'Vehicle no.') });
  audit(user.username, 'cb_deliveries', d.id, 'delivered', undefined, { vehicle });
  return one('SELECT * FROM cb_deliveries WHERE id = ?', d.id);
}

export default {
  id: 'cutbend',
  title: 'Cut & Bend',
  roles: { cutbend: 'Cut & Bend Supervisor' },
  access: { cutbend: 'w', sales_head: 'r', sales_admin: 'r', mill: 'r' },
  schema: SCHEMA,
  init() {
    for (const [code, name, formula, params, complexity, surcharge] of SHAPES)
      if (!one('SELECT id FROM cb_shapes WHERE code = ?', code)) insert('cb_shapes', { code, name, formula, params, complexity, surcharge_per_mt: surcharge, active: 1 });
  },
  routes(api) {
    api.get('/cutbend/shapes', allow('cutbend'), (_req, res) => res.json(all('SELECT * FROM cb_shapes ORDER BY code')));
    api.put('/cutbend/shapes/:id', allow('cutbend', 'w'), (req, res) => {
      const s = one('SELECT * FROM cb_shapes WHERE id = ?', Number(req.params.id));
      if (!s) throw new AppError('Shape not found', 404);
      const formula = str(req.body?.formula ?? s.formula, 'Formula');
      evalFormula(formula, { A: 1000, B: 500, C: 300, D: 200, E: 100, d: 12, r: 24, R: 24 }); // validates syntax & variables
      const data = { formula, name: req.body?.name ?? s.name, surcharge_per_mt: num(req.body?.surcharge_per_mt ?? s.surcharge_per_mt, 'Surcharge', { min: 0 }), params: req.body?.params ?? s.params };
      update('cb_shapes', s.id, data);
      audit(U(req).username, 'cb_shapes', s.id, 'updated', { formula: s.formula, surcharge_per_mt: s.surcharge_per_mt }, data);
      res.json(one('SELECT * FROM cb_shapes WHERE id = ?', s.id));
    });
    api.post('/cutbend/calc', allow('cutbend'), (req, res) => {
      const s = one('SELECT * FROM cb_shapes WHERE code = ?', String(req.body?.shape_code ?? '00'));
      if (!s) throw new AppError('Unknown shape');
      const dia = num(req.body?.dia_mm, 'Dia', { min: 6, max: 50 });
      res.json({ cut_length_mm: cutLength(s, dia, req.body ?? {}), kg_per_m: kgPerM(dia), bend_radius: bendRadius(dia) });
    });
    api.get('/cutbend/projects', allow('cutbend'), (_req, res) =>
      res.json(all(`SELECT p.*, c.name customer_name, (SELECT COUNT(*) FROM cb_bbs b WHERE b.project_id = p.id) marks, (SELECT ROUND(SUM(weight_kg)/1000.0, 2) FROM cb_bbs b WHERE b.project_id = p.id) mt,
        (SELECT COUNT(*) FROM cb_bbs b WHERE b.project_id = p.id AND b.plan_id IS NULL) unplanned FROM cb_projects p LEFT JOIN customers c ON c.id = p.customer_id ORDER BY p.id DESC`)));
    api.post('/cutbend/projects', allow('cutbend', 'w'), (req, res) => res.json(createProject(req.body ?? {}, U(req))));
    api.get('/cutbend/projects/:id', allow('cutbend'), (req, res) => {
      const p = one('SELECT p.*, c.name customer_name FROM cb_projects p LEFT JOIN customers c ON c.id = p.customer_id WHERE p.id = ?', Number(req.params.id));
      if (!p) throw new AppError('Project not found', 404);
      res.json({
        project: p, bbs: all('SELECT b.*, pl.no plan_no FROM cb_bbs b LEFT JOIN cb_plans pl ON pl.id = b.plan_id WHERE b.project_id = ? ORDER BY b.pour_seq, b.member, b.bar_mark', p.id),
        plans: all('SELECT id, no, dia_mm, status, stock_bars, offcuts_used, waste_pct, yield_pct, lower_bound, naive_bars, created_at, released_at FROM cb_plans WHERE project_id = ? ORDER BY id DESC', p.id),
        orders: all('SELECT * FROM cb_orders WHERE project_id = ? ORDER BY id', p.id),
        deliveries: all('SELECT * FROM cb_deliveries WHERE project_id = ? ORDER BY pour_seq', p.id),
        pours: all('SELECT pour_seq, COUNT(*) marks, ROUND(SUM(weight_kg)/1000.0, 3) mt FROM cb_bbs WHERE project_id = ? GROUP BY pour_seq ORDER BY pour_seq', p.id),
        quote: projectQuote(p.id),
      });
    });
    api.post('/cutbend/projects/:id/bbs', allow('cutbend', 'w'), (req, res) => res.json(addBbs(Number(req.params.id), Array.isArray(req.body?.rows) ? req.body.rows : [req.body ?? {}], U(req))));
    api.post('/cutbend/projects/:id/bbs/import', allow('cutbend', 'w'), (req, res) => res.json(importBbsCsv(Number(req.params.id), req.body?.csv, U(req))));
    api.delete('/cutbend/bbs/:id', allow('cutbend', 'w'), (req, res) => {
      const b = one('SELECT * FROM cb_bbs WHERE id = ?', Number(req.params.id));
      if (!b) throw new AppError('Not found', 404);
      if (b.plan_id) throw new AppError('This bar mark is in a released plan');
      run('DELETE FROM cb_bbs WHERE id = ?', b.id);
      run("DELETE FROM cb_plans WHERE project_id = ? AND dia_mm = ? AND status = 'draft'", b.project_id, b.dia_mm);
      audit(U(req).username, 'cb_bbs', b.id, 'deleted', b);
      res.json({ ok: true });
    });
    api.post('/cutbend/projects/:id/optimise', allow('cutbend', 'w'), (req, res) => res.json(createPlan(Number(req.params.id), num(req.body?.dia_mm, 'Dia', { int: true }), U(req), req.body?.stock_length_mm ? num(req.body.stock_length_mm, 'Stock length', { min: 6000, max: 18000 }) : 12000)));
    api.get('/cutbend/plans/:id', allow('cutbend'), (req, res) => res.json(planView(Number(req.params.id))));
    api.post('/cutbend/plans/:id/release', allow('cutbend', 'w'), (req, res) => res.json(releasePlan(Number(req.params.id), U(req))));
    api.post('/cutbend/orders/:id/produce', allow('cutbend', 'w'), (req, res) => res.json(reportProduction(Number(req.params.id), req.body?.qty, U(req))));
    api.get('/cutbend/projects/:id/labels', allow('cutbend'), (req, res) => {
      const p = project(Number(req.params.id));
      res.json({ project: p, labels: all('SELECT o.*, b.pour_seq, b.weight_kg FROM cb_orders o JOIN cb_bbs b ON b.id = o.bbs_id WHERE o.project_id = ? ORDER BY b.pour_seq, o.member, o.bar_mark', p.id) });
    });
    api.post('/cutbend/projects/:id/deliveries', allow('cutbend', 'w'), (req, res) => res.json(scheduleDeliveries(Number(req.params.id), req.body?.dates ?? {}, U(req))));
    api.post('/cutbend/deliveries/:id/deliver', allow('cutbend', 'w'), (req, res) => res.json(deliverPour(Number(req.params.id), req.body?.vehicle_no, U(req))));
    api.get('/cutbend/offcuts', allow('cutbend'), (_req, res) => res.json(all("SELECT dia_mm, COUNT(*) pcs, SUM(length_mm) total_mm, MIN(length_mm) min_mm, MAX(length_mm) max_mm FROM cb_offcuts WHERE status = 'available' GROUP BY dia_mm ORDER BY dia_mm")));
  },
  dashboard() {
    const late = one("SELECT COUNT(*) n FROM cb_deliveries WHERE status = 'planned' AND planned_date < ?", today())!.n;
    return { alerts: late ? [{ level: 'warning', text: `${late} cut & bend pour delivery(ies) overdue`, link: '/cutbend' }] : [] };
  },
  seed() {
    addDemoUser('cutbend', 'Cut & Bend Supervisor', 'cutbend');
    const u = { username: 'cutbend', role: 'cutbend' };
    setClock(new Date(Date.now() - 10 * 86400_000));
    const cust = one("SELECT id FROM customers WHERE code = 'P-0003'") ?? one("SELECT id FROM customers WHERE type = 'Project' LIMIT 1");
    const p = createProject({ name: 'Bashundhara Residential Tower 7 — podium & L1–L3', customer_id: cust?.id, site: 'Block-K, Bashundhara R/A, Dhaka', consultant: 'DDC Ltd.', contractor: 'Max Infrastructure', processing_rate: 4500, wastage_policy_pct: 3 }, u);
    const csv = [
      'member,bar_mark,shape_code,dia,no_of_bars,cut_length,A,B,C,D,E,pour_seq',
      'Raft F1,F1-01,00,25,64,11500,,,,,,1', 'Raft F1,F1-02,00,25,48,7400,,,,,,1', 'Raft F1,F1-03,11,25,36,,3800,600,,,,1',
      'Raft F1,F1-04,00,20,96,5150,,,,,,1', 'Raft F1,F1-05,21,20,40,,450,2600,450,,,1', 'Raft F1,F1-06,00,16,120,3350,,,,,,1',
      'Column C1-C8,C-01,00,25,64,4200,,,,,,2', 'Column C1-C8,C-02,51,10,480,,400,400,90,,,2', 'Column C1-C8,C-03,00,20,48,3900,,,,,,2',
      'Beam B1-B12,B-01,00,20,72,8650,,,,,,3', 'Beam B1-B12,B-02,13,20,24,,2600,300,2600,,,3', 'Beam B1-B12,B-03,51,10,620,,250,500,90,,,3',
      'Beam B1-B12,B-04,00,16,96,6100,,,,,,3', 'Slab S1,S-01,00,12,210,5800,,,,,,3', 'Slab S1,S-02,00,12,180,4300,,,,,,3', 'Slab S1,S-03,21,12,90,,150,2950,150,,,3',
    ].join('\n');
    importBbsCsv(p.id, csv, u);
    // a few offcuts left over from an earlier job
    for (const [dia, len] of [[25, 3200], [25, 1800], [20, 4100], [12, 2600], [12, 1500]]) insert('cb_offcuts', { dia_mm: dia, length_mm: len, source_plan_id: null, status: 'available', created_at: nowIso() });
    setClock(new Date(Date.now() - 8 * 86400_000));
    for (const dia of [25, 20, 16]) releasePlan(createPlan(p.id, dia, u).id, u);
    createPlan(p.id, 12, u); // draft for review
    createPlan(p.id, 10, u);
    setClock(new Date(Date.now() - 5 * 86400_000));
    for (const o of all("SELECT * FROM cb_orders WHERE project_id = ? AND bar_mark LIKE 'F1-%'", p.id)) reportProduction(o.id, o.qty, u);
    scheduleDeliveries(p.id, { 1: seedDay(3), 2: seedDay(-4), 3: seedDay(-12) }, u);
    const pour1 = one('SELECT id FROM cb_deliveries WHERE project_id = ? AND pour_seq = 1', p.id);
    setClock(new Date(Date.now() - 3 * 86400_000));
    if (pour1) deliverPour(pour1.id, 'DHAKA METRO-TA 14-2231', u);
    setClock(null);
  },
} satisfies ModuleDef;
