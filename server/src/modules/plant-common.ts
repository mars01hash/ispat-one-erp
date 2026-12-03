// Shared helpers for the "plant" module group (PPC, Maintenance, Energy, HR, ESG). Not a module itself.
import type { Request } from 'express';
import type { ModuleDef } from '../modules.ts';
import { one, localDate, today, type Row } from '../db.ts';
import type { AuthedRequest } from '../auth.ts';

export const r0 = (n: number) => Math.round(n);
export const r1 = (n: number) => Math.round(n * 10) / 10;
export const r2 = (n: number) => Math.round(n * 100) / 100;
export const r3 = (n: number) => Math.round(n * 1000) / 1000;
export const sum = (a: Row[], k: string) => a.reduce((s, x) => s + (Number(x[k]) || 0), 0);

export const U = (req: Request) => (req as AuthedRequest).user;

/** Date arithmetic on YYYY-MM-DD strings (calendar days, no timezone drift). */
export const addDays = (d: string, n: number) => {
  const t = new Date(d + 'T00:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) => Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400_000);
export const dayOfWeek = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay(); // 0 = Sunday, 5 = Friday
export const realToday = () => localDate(new Date());

/** First/last day and day-count of a YYYY-MM month. */
export function monthRange(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Month must be YYYY-MM');
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(days).padStart(2, '0')}`, days };
}
export const monthOf = (d: string) => d.slice(0, 7);
export const prevMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** Masks a bank/MFS account number for lists: ••••••4321. */
export const mask = (s: string | null | undefined) => (!s ? '' : s.length <= 4 ? s : '•'.repeat(Math.min(8, s.length - 4)) + s.slice(-4));

/** RFC 4180 CSV. */
export function csv(rows: Row[], cols?: string[]) {
  const c = cols ?? (rows[0] ? Object.keys(rows[0]) : []);
  const esc = (v: any) => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [c.join(','), ...rows.map((r) => c.map((k) => esc(r[k])).join(','))].join('\r\n') + '\r\n';
}

export const tableExists = (t: string) => !!one("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", t);

/** Liquid / billet / rebar tonnage between two dates from the core production tables. */
export function production(from: string, to: string) {
  const h = one('SELECT COUNT(*) heats, COALESCE(SUM(liquid_kg),0) liquid, COALESCE(SUM(billet_kg),0) billet, COALESCE(SUM(metallic_charge_kg),0) charge FROM heats WHERE date BETWEEN ? AND ?', from, to)!;
  const r = one('SELECT COALESCE(SUM(fg_kg),0) fg, COALESCE(SUM(billet_kg),0) billet_in, COALESCE(SUM(rolling_hours),0) hrs FROM rolling_shifts WHERE date BETWEEN ? AND ?', from, to)!;
  return { heats: h.heats as number, liquid_mt: h.liquid / 1000, billet_mt: h.billet / 1000, charge_mt: h.charge / 1000, rebar_mt: r.fg / 1000, billet_rolled_mt: r.billet_in / 1000, rolling_hours: r.hrs as number };
}

/** Core delay codes (see /meta delay_codes) with labels. */
export const DELAY_CODES: Record<string, string> = {
  E: 'Electrical breakdown', M: 'Mechanical breakdown', P: 'Process', PW: 'Power failure / grid', RM: 'Raw material shortage', RC: 'Roll change',
  SC: 'Size change', CB: 'Cobble', BO: 'Billet shortage', QC: 'Quality hold', PL: 'Planned stoppage', MN: 'Planned maintenance', UT: 'Utilities (water/air/gas)',
};

/** Small deterministic PRNG for demo seeds. */
export function prng(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export { today };

// Helper file only — the loader expects a default export, so export an empty module list.
export default [] as ModuleDef[];
