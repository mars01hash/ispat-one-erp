import { reactive } from 'vue';

export type User = { id: number; username: string; name: string; role: string; roleLabel: string; access: Record<string, 'r' | 'w'>; customer_id?: number | null; vendor_id?: number | null; employee_id?: number | null; home?: string };
type Toast = { id: number; kind: 'ok' | 'error' | 'info'; text: string };

const saved = (k: string) => {
  try { return localStorage.getItem(k); } catch { return null; }
};
export const persist = (k: string, v: string | null) => {
  try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage unavailable */ }
};

export const store = reactive({
  token: saved('ispat.token') as string | null,
  user: null as User | null,
  lang: (saved('ispat.lang') as 'en' | 'bn') || 'en',
  meta: null as any,
  toasts: [] as Toast[],
  approvalsPending: 0,
  registers: null as any[] | null,
});

let tid = 0;
export function toast(text: string, kind: Toast['kind'] = 'ok') {
  const t = { id: ++tid, kind, text };
  store.toasts.push(t);
  setTimeout(() => (store.toasts = store.toasts.filter((x) => x.id !== t.id)), kind === 'error' ? 7000 : 4000);
}

export const can = (mod: string, need: 'r' | 'w' = 'r') => {
  const a = store.user?.access?.[mod];
  return need === 'r' ? !!a : a === 'w';
};
