// Generic register engine: declare a list-and-form register once and get a table, numbering, status workflow,
// audit trail, REST endpoints and a ready-made screen (web/src/components/Register.vue).
import { Router, type Request } from 'express';
import { db, all, one, insert, update, audit, nextNo, nowIso, today, localDate, AppError, type Row } from './db.ts';
import { can, type AuthedRequest } from './auth.ts';

export type FieldType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'select' | 'ref' | 'textarea' | 'bool';
export interface FieldDef {
  k: string;
  label: string;
  type?: FieldType;
  options?: string[];
  /** For type 'ref': a core table (customers, vendors, products, scrap_grades, users, vehicles, heats, zones) or another register key. */
  ref?: string;
  required?: boolean;
  /** Show as a column in the list (default true for the first 7 fields). */
  list?: boolean;
  default?: any;
  /** Shown but never edited from the form (set by hooks/services). */
  readonly?: boolean;
  help?: string;
}
type U = { username: string; role: string };
export interface RegisterDef {
  key: string;
  title: string;
  /** Module key used for access control (read to list, write to create/edit). */
  module: string;
  /** Group shown on the generic screen header. */
  description?: string;
  table?: string;
  /** Number series prefix, e.g. 'LC' → LC/2026-27/000001. */
  numbering?: string;
  fields: FieldDef[];
  statuses?: string[];
  /** Allowed status moves; default: any status to any other. */
  transitions?: Record<string, string[]>;
  order?: string;
  /** A date field whose expiry/due date gets highlighted and fed into the expiry calendar. */
  dueField?: string;
  hooks?: {
    beforeSave?: (data: Row, user: U, existing?: Row) => void;
    afterSave?: (row: Row, user: U, created: boolean) => void;
    onStatus?: (row: Row, to: string, user: U) => void;
  };
}

export const REGISTERS: Record<string, RegisterDef> = {};
const sqlType = (t?: FieldType) => (t === 'number' || t === 'money' ? 'REAL' : t === 'ref' || t === 'bool' ? 'INTEGER' : 'TEXT');
const CORE_LABEL: Record<string, string> = {
  customers: "code || ' · ' || name", vendors: 'name', products: 'name', scrap_grades: 'name', users: 'name', vehicles: 'reg_no',
  heats: 'heat_no', zones: 'name', delivery_orders: 'no', dispatches: 'no', bundles: 'bundle_no', purchase_orders: 'no',
};

export function defineRegister(def: RegisterDef) {
  def.table ??= `reg_${def.key}`;
  def.order ??= 'id DESC';
  REGISTERS[def.key] = def;
  const cols = def.fields.map((f) => `${f.k} ${sqlType(f.type)}`);
  db.exec(`CREATE TABLE IF NOT EXISTS ${def.table} (id INTEGER PRIMARY KEY, ${def.numbering ? 'no TEXT,' : ''} ${def.statuses ? 'status TEXT,' : ''}
    ${cols.join(', ')}, created_by TEXT, created_at TEXT, updated_at TEXT)`);
  const have = all(`PRAGMA table_info(${def.table})`).map((c) => c.name);
  for (const f of def.fields) if (!have.includes(f.k)) db.exec(`ALTER TABLE ${def.table} ADD COLUMN ${f.k} ${sqlType(f.type)}`);
  return def;
}

const refInfo = (ref: string) => {
  const r = REGISTERS[ref];
  if (r) return { table: r.table!, label: r.numbering ? `COALESCE(no, '') || ' ' || COALESCE(${r.fields[0].k}, '')` : r.fields[0].k };
  return { table: ref, label: CORE_LABEL[ref] ?? 'name' };
};

function clean(def: RegisterDef, body: Row, existing?: Row) {
  const out: Row = {};
  for (const f of def.fields) {
    if (f.readonly) continue;
    let v = body[f.k];
    if (v === undefined) { if (!existing && f.default !== undefined) out[f.k] = f.default; continue; }
    if (v === '' || v === null) v = null;
    else if (f.type === 'number' || f.type === 'money' || f.type === 'ref') { v = Number(v); if (Number.isNaN(v)) throw new AppError(`${f.label} must be a number`); }
    else if (f.type === 'bool') v = v ? 1 : 0;
    else if (f.type === 'select' && f.options && !f.options.includes(v)) throw new AppError(`${f.label}: invalid option`);
    out[f.k] = v;
  }
  for (const f of def.fields) if (f.required && !f.readonly && (existing ? (out[f.k] ?? existing[f.k]) : out[f.k]) == null) throw new AppError(`${f.label} is required`);
  return out;
}

export function regCreate(key: string, body: Row, user: U) {
  const def = REGISTERS[key];
  const data = clean(def, body);
  def.hooks?.beforeSave?.(data, user);
  if (def.numbering) data.no = nextNo(def.numbering);
  if (def.statuses) data.status = body.status && def.statuses.includes(body.status) ? body.status : def.statuses[0];
  const id = insert(def.table!, { ...data, created_by: user.username, created_at: nowIso(), updated_at: nowIso() });
  const row = one(`SELECT * FROM ${def.table} WHERE id = ?`, id)!;
  audit(user.username, def.table!, id, 'created', undefined, data);
  def.hooks?.afterSave?.(row, user, true);
  return row;
}

export function regUpdate(key: string, id: number, body: Row, user: U) {
  const def = REGISTERS[key];
  const before = one(`SELECT * FROM ${def.table} WHERE id = ?`, id);
  if (!before) throw new AppError('Not found', 404);
  const data = clean(def, body, before);
  def.hooks?.beforeSave?.(data, user, before);
  if (!Object.keys(data).length) return before;
  update(def.table!, id, { ...data, updated_at: nowIso() });
  const changedOld = Object.fromEntries(Object.keys(data).filter((k) => before[k] != data[k]).map((k) => [k, before[k]]));
  if (Object.keys(changedOld).length) audit(user.username, def.table!, id, 'updated', changedOld, Object.fromEntries(Object.keys(changedOld).map((k) => [k, data[k]])));
  const row = one(`SELECT * FROM ${def.table} WHERE id = ?`, id)!;
  def.hooks?.afterSave?.(row, user, false);
  return row;
}

export function regStatus(key: string, id: number, to: string, user: U) {
  const def = REGISTERS[key];
  const row = one(`SELECT * FROM ${def.table} WHERE id = ?`, id);
  if (!row) throw new AppError('Not found', 404);
  if (!def.statuses?.includes(to)) throw new AppError('Invalid status');
  const allowed = def.transitions ? def.transitions[row.status] ?? [] : def.statuses.filter((s) => s !== row.status);
  if (!allowed.includes(to)) throw new AppError(`Cannot move from ${row.status} to ${to}`);
  def.hooks?.onStatus?.(row, to, user);
  update(def.table!, id, { status: to, updated_at: nowIso() });
  audit(user.username, def.table!, id, 'status', { status: row.status }, { status: to });
  return one(`SELECT * FROM ${def.table} WHERE id = ?`, id)!;
}

export function regList(key: string, opts: { status?: string; q?: string; limit?: number; where?: Record<string, any> } = {}) {
  const def = REGISTERS[key];
  const refCols = def.fields.filter((f) => f.type === 'ref' && f.ref).map((f) => {
    const r = refInfo(f.ref!);
    return `(SELECT ${r.label} FROM ${r.table} x WHERE x.id = t.${f.k}) AS ${f.k}__label`;
  });
  const conds: string[] = [];
  const params: any[] = [];
  if (opts.status) { conds.push('t.status = ?'); params.push(opts.status); }
  for (const [k, v] of Object.entries(opts.where ?? {})) {
    if (!def.fields.some((f) => f.k === k)) continue;
    conds.push(`t.${k} = ?`);
    params.push(v);
  }
  if (opts.q) {
    const text = def.fields.filter((f) => !f.type || ['text', 'select', 'textarea'].includes(f.type)).map((f) => `t.${f.k}`);
    if (def.numbering) text.push('t.no');
    if (text.length) { conds.push(`(${text.map((c) => `COALESCE(${c},'') LIKE ?`).join(' OR ')})`); params.push(...text.map(() => `%${opts.q}%`)); }
  }
  return all(`SELECT t.*${refCols.length ? ', ' + refCols.join(', ') : ''} FROM ${def.table} t ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY t.${def.order} LIMIT ?`, ...params, opts.limit ?? 500);
}

/** Records whose due/expiry date falls within `days` (used by the compliance calendar and alerts). */
export function dueSoon(days = 30) {
  const out: Row[] = [];
  const until = localDate(new Date(Date.now() + days * 86400_000)); // Asia/Dhaka, same basis as today()
  for (const def of Object.values(REGISTERS)) {
    if (!def.dueField) continue;
    const label = def.fields[0].k;
    for (const r of all(`SELECT * FROM ${def.table} WHERE ${def.dueField} IS NOT NULL AND ${def.dueField} <= ? ${def.statuses ? "AND COALESCE(status,'') NOT IN ('closed','expired','cancelled','released','renewed','settled','paid','retired')" : ''} ORDER BY ${def.dueField}`, until))
      out.push({ register: def.key, title: def.title, module: def.module, id: r.id, no: r.no, label: r[label], due: r[def.dueField], overdue: r[def.dueField] < today() });
  }
  return out.sort((a, b) => (a.due < b.due ? -1 : 1));
}

/** REST endpoints for every register. */
export function registerRoutes(api: Router) {
  const U = (req: Request) => (req as AuthedRequest).user;
  const get = (req: Request, need: 'r' | 'w') => {
    const def = REGISTERS[req.params.key as string];
    if (!def) throw new AppError('Unknown register', 404);
    if (!can(U(req), def.module, need)) throw new AppError(`No ${need === 'w' ? 'write' : 'view'} access to ${def.title}`, 403);
    return def;
  };
  api.get('/registers', (req, res) =>
    res.json(Object.values(REGISTERS).filter((d) => can(U(req), d.module, 'r')).map(({ hooks, table, ...d }) => ({ ...d, canWrite: can(U(req), d.module, 'w') }))));
  api.get('/reg/:key', (req, res) => {
    get(req, 'r');
    const where = Object.fromEntries(Object.entries(req.query).filter(([k]) => !['status', 'q', 'limit'].includes(k)).map(([k, v]) => [k, v]));
    res.json(regList(req.params.key as string, { status: (req.query.status as string) || undefined, q: (req.query.q as string) || undefined, limit: Number(req.query.limit) || 500, where }));
  });
  api.get('/reg/:key/options', (req, res) => {
    const def = REGISTERS[req.params.key as string];
    const u = U(req);
    // Option lists expose names: require read access to the register's module (or masters/sales read, or write on any register, for core tables).
    if (def ? !can(u, def.module, 'r') : !(can(u, 'masters', 'r') || can(u, 'sales', 'r') || Object.values(REGISTERS).some((d) => can(u, d.module, 'w'))))
      throw new AppError('No access to this list', 403);
    if (def) {
      const r = refInfo(def.key);
      return res.json(all(`SELECT id, ${r.label} AS label FROM ${r.table} ORDER BY id DESC LIMIT 1000`));
    }
    const core = CORE_LABEL[req.params.key as string];
    if (!core) throw new AppError('Unknown reference', 404);
    res.json(all(`SELECT id, ${core} AS label FROM ${req.params.key} ORDER BY label LIMIT 2000`));
  });
  api.get('/reg/:key/:id', (req, res) => {
    get(req, 'r');
    const row = regList(req.params.key as string, { where: {}, limit: 100000 }).find((r) => r.id === Number(req.params.id));
    if (!row) throw new AppError('Not found', 404);
    res.json(row);
  });
  api.post('/reg/:key', (req, res) => { get(req, 'w'); res.json(regCreate(req.params.key as string, req.body ?? {}, U(req))); });
  api.put('/reg/:key/:id', (req, res) => { get(req, 'w'); res.json(regUpdate(req.params.key as string, Number(req.params.id), req.body ?? {}, U(req))); });
  api.post('/reg/:key/:id/status', (req, res) => { get(req, 'w'); res.json(regStatus(req.params.key as string, Number(req.params.id), String(req.body.to), U(req))); });
  api.get('/compliance/due', (req, res) => res.json(dueSoon(Number(req.query.days) || 45).filter((d) => can(U(req), d.module, 'r'))));
}
