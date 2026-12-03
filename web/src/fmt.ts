import { store } from './store';

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
export const bnDigits = (s: string) => (store.lang === 'bn' ? s.replace(/\d/g, (d) => BN_DIGITS[+d]) : s);

/** Lakh/crore grouping (en-IN) as used in Bangladesh. */
export const num = (n: number | null | undefined, d = 0) =>
  n == null || isNaN(n) ? '—' : bnDigits(Number(n).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const mt = (n: number | null | undefined, d = 1) => (n == null ? '—' : `${num(n, d)} MT`);
export const kgToMt = (kg: number | null | undefined, d = 2) => (kg == null ? '—' : num(kg / 1000, d));
export const tk = (n: number | null | undefined, d = 0) => (n == null ? '—' : `৳${num(n, d)}`);

/** Compact BDT: 1.25 Cr / 32.4 L */
export function tkShort(n: number | null | undefined) {
  if (n == null) return '—';
  const a = Math.abs(n);
  if (a >= 1e7) return `৳${num(n / 1e7, 2)} ${store.lang === 'bn' ? 'কোটি' : 'Cr'}`;
  if (a >= 1e5) return `৳${num(n / 1e5, 1)} ${store.lang === 'bn' ? 'লাখ' : 'L'}`;
  return tk(n);
}

/** dd-mm-yyyy (Asia/Dhaka) */
export function date(s: string | null | undefined) {
  if (!s) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return bnDigits(s.split('-').reverse().join('-'));
  const d = new Date(new Date(s).getTime() + 6 * 3600_000).toISOString();
  return bnDigits(`${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`);
}
export function time(s: string | null | undefined) {
  if (!s) return '—';
  return bnDigits(new Date(new Date(s).getTime() + 6 * 3600_000).toISOString().slice(11, 16));
}
export const dateTime = (s: string | null | undefined) => (s ? `${date(s)} ${time(s)}` : '—');
export const pct = (n: number | null | undefined, d = 1) => (n == null ? '—' : `${num(n, d)}%`);
export const minutes = (m: number) => (m < 60 ? `${bnDigits(String(m))}m` : `${bnDigits(String(Math.floor(m / 60)))}h ${bnDigits(String(m % 60))}m`);

/** Status → chip colours */
export function chipClass(status: string) {
  const s = (status ?? '').toLowerCase();
  if (['pass', 'released', 'approved', 'completed', 'verified', 'posted', 'out', 'dispatched', 'ok', 'cast'].includes(s)) return 'bg-ok/10 text-ok';
  if (['fail', 'blocked', 'rejected', 'cancelled', 'variance_hold', 'danger'].includes(s)) return 'bg-bad/10 text-bad';
  if (['pending', 'pending_approval', 'qc_hold', 'partially_lifted', 'warning', 'awaiting_tare', 'awaiting_gross'].includes(s)) return 'bg-warn/15 text-amber-700';
  return 'bg-navy/8 text-navy';
}
export const human = (s: string) => (s ?? '').replace(/_/g, ' ');
