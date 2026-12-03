// Shared helpers for the "Commercial & Logistics" modules (LC, export, tenders, fleet, by-products, depots).
// Default-exports an empty array so the module loader treats this file as "no modules".
import type { Request } from 'express';
import { one, AppError, type Row } from '../db.ts';
import type { AuthedRequest } from '../auth.ts';

export type CUser = { username: string; role: string; name?: string };
export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
export const r0 = (n: number) => Math.round(n);
export const who = (req: Request) => (req as AuthedRequest).user;
export const pid = (req: Request, k = 'id') => {
  const n = Number(req.params[k]);
  if (!Number.isInteger(n) || n <= 0) throw new AppError('Invalid id');
  return n;
};

/** Parse a required/optional number with bounds; throws a readable AppError. */
export function numIn(v: any, label: string, o: { min?: number; max?: number; required?: boolean; gt?: number } = {}) {
  if (v === undefined || v === null || v === '') {
    if (o.required ?? true) throw new AppError(`${label} is required`);
    return null as unknown as number;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new AppError(`${label} must be a number`);
  if (o.gt !== undefined && !(n > o.gt)) throw new AppError(`${label} must be greater than ${o.gt}`);
  if (o.min !== undefined && n < o.min) throw new AppError(`${label} cannot be less than ${o.min}`);
  if (o.max !== undefined && n > o.max) throw new AppError(`${label} cannot exceed ${o.max}`);
  return n;
}
export function str(v: any, label: string, required = true) {
  const s = v == null ? '' : String(v).trim();
  if (required && !s) throw new AppError(`${label} is required`);
  return s || null;
}
export function isoDate(v: any, label: string, required = true) {
  if (v == null || v === '') {
    if (required) throw new AppError(`${label} is required`);
    return null as unknown as string;
  }
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new AppError(`${label} must be a date (YYYY-MM-DD)`);
  return s;
}
export function oneOf<T extends string>(v: any, label: string, options: readonly T[]): T {
  if (!options.includes(v)) throw new AppError(`${label} must be one of: ${options.join(', ')}`);
  return v;
}
export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400_000);
export function must<T extends Row>(row: T | undefined, what: string): T {
  if (!row) throw new AppError(`${what} not found`, 404);
  return row;
}
export const exists = (table: string, id: any) => !!one(`SELECT id FROM ${table} WHERE id = ?`, id);
export const json = (s: any, d: any = {}) => {
  if (s == null || s === '') return d;
  if (typeof s !== 'string') return s;
  try { return JSON.parse(s); } catch { return d; }
};

export default [];
