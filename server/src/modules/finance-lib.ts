// Shared helpers for the finance group of modules (GL, VAT, fixed assets, costing, documents, legal, internal audit).
// The module loader imports every file in this folder, so this file default-exports an empty module list.
import type { Request } from 'express';
import { all, one, insert, localDate, AppError } from '../db.ts';
import type { AuthedRequest } from '../auth.ts';

export type FUser = { username: string; role: string; name?: string };
export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const U = (req: Request) => (req as AuthedRequest).user as FUser & AuthedRequest['user'];
export const q = (req: Request, k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : '');
export const isPeriod = (p: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
export const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

/** Last calendar day of a YYYY-MM period. */
export const monthEnd = (p: string) => {
  const [y, m] = p.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
export const monthStart = (p: string) => `${p}-01`;
export const addMonths = (p: string, n: number) => {
  const [y, m] = p.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
export const isoToLocal = (iso: string | null | undefined) => (iso ? (isDate(iso) ? iso : localDate(new Date(iso))) : null);

export const isLocked = (date: string) => !!one('SELECT period FROM gl_period_locks WHERE period = ?', date.slice(0, 7));
export function assertOpen(date: string) {
  if (!isDate(date)) throw new AppError('Enter a valid date (YYYY-MM-DD)');
  if (isLocked(date)) throw new AppError(`Period ${date.slice(0, 7)} is closed`);
}
/** First open date on/after `date` (documents dated in a closed period are posted into the next open one). */
export function openDate(date: string) {
  let d = date;
  for (let i = 0; i < 36 && isLocked(d); i++) d = monthStart(addMonths(d.slice(0, 7), 1));
  return d;
}

/** Make sure extra GL accounts used by the finance modules exist (data, not code: the chart is editable). */
export function ensureAccount(code: string, name: string, type: string) {
  if (!one('SELECT id FROM gl_accounts WHERE code = ?', code)) insert('gl_accounts', { code, name, type, parent: code.slice(0, 1) + '000' });
}

/** Amount thresholds from the approval matrix (Module 25). Throws if the deciding role is not allowed for this amount. */
export function checkApprovalLimit(type: string, amount: number, role: string) {
  let rows: any[] = [];
  try { rows = all('SELECT * FROM doc_approval_matrix WHERE approval_type = ? AND active = 1', type); } catch { return; }
  const band = rows.find((r) => amount >= (r.min_amount ?? 0) && (r.max_amount == null || amount <= r.max_amount));
  if (!band) return;
  const roles = String(band.approver_roles ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (roles.length && !roles.includes(role))
    throw new AppError(`Approval matrix: amounts of ৳${Math.round(amount).toLocaleString('en-IN')} need ${roles.join(' / ')} (band ${band.label ?? ''})`, 403);
}

/** Tables that exist in this database (used to include other modules' data without importing their code). */
export const tableExists = (name: string) => !!one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name);

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') inQ = false;
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}
export const csvCell = (v: any) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default [];
