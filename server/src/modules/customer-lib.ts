// Shared helpers for the "customer" module group (CRM, portals, flat products, ship-breaking, cut & bend,
// toll conversion, intelligence). Exports no module of its own.
import type { Request } from 'express';
import { AppError, localDate, now } from '../db.ts';
import type { AuthedRequest } from '../auth.ts';

export const U = (req: Request) => (req as AuthedRequest).user;
export const r2 = (n: number) => Math.round((n ?? 0) * 100) / 100;
export const r1 = (n: number) => Math.round((n ?? 0) * 10) / 10;
export const num = (v: any, label: string, opts: { min?: number; max?: number; int?: boolean; required?: boolean } = {}) => {
  if (v === '' || v == null) {
    if (opts.required === false) return null as unknown as number;
    throw new AppError(`${label} is required`);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new AppError(`${label} must be a number`);
  if (opts.int && !Number.isInteger(n)) throw new AppError(`${label} must be a whole number`);
  if (opts.min != null && n < opts.min) throw new AppError(`${label} must be at least ${opts.min}`);
  if (opts.max != null && n > opts.max) throw new AppError(`${label} must be at most ${opts.max}`);
  return n;
};
export const str = (v: any, label: string, required = true) => {
  const s = v == null ? '' : String(v).trim();
  if (required && !s) throw new AppError(`${label} is required`);
  return s;
};
export const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const daysAgo = (n: number) => localDate(new Date(now().getTime() - n * 86400_000));
/** Real-time (not seed-clock) date n days ago — for demo seeds that backdate the clock. */
export const seedDay = (n: number) => localDate(new Date(Date.now() - n * 86400_000));
export const addDays = (d: string, n: number) => {
  const t = new Date(d + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/** Validates an uploaded image given as a data URL. Returns { mime, bytes }. */
export function checkImage(dataUrl: any, label = 'Image', maxBytes = 2 * 1024 * 1024) {
  if (typeof dataUrl !== 'string') throw new AppError(`${label} is required`);
  const m = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new AppError(`${label} must be a JPEG, PNG, WebP or PDF file`);
  const bytes = Math.floor((m[2].length * 3) / 4) - (m[2].endsWith('==') ? 2 : m[2].endsWith('=') ? 1 : 0);
  if (bytes > maxBytes) throw new AppError(`${label} is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
  if (bytes < 100) throw new AppError(`${label} looks empty`);
  return { mime: m[1], bytes };
}

/** Minimal RFC-4180 CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

/** Simple deterministic pseudo-random generator for demo seeds. */
export function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

export default [];
