import { store, toast, persist } from './store';
import { router } from './router';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(m: string, status: number, code?: string) {
    super(m);
    this.status = status;
    this.code = code;
  }
}

async function req<T = any>(method: string, url: string, body?: unknown, opts: { quiet?: boolean } = {}): Promise<T> {
  const res = await fetch('/api' + url, {
    method,
    headers: { 'content-type': 'application/json', ...(store.token ? { authorization: `Bearer ${store.token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && store.token) {
      store.token = null;
      store.user = null;
      persist('ispat.token', null);
      router.push('/login');
    }
    if (!opts.quiet) toast(data.error ?? `Request failed (${res.status})`, 'error');
    throw new ApiError(data.error ?? 'Request failed', res.status, data.code);
  }
  return data as T;
}

export const api = {
  get: <T = any>(u: string, o?: { quiet?: boolean }) => req<T>('GET', u, undefined, o),
  post: <T = any>(u: string, b?: unknown, o?: { quiet?: boolean }) => req<T>('POST', u, b ?? {}, o),
  put: <T = any>(u: string, b?: unknown) => req<T>('PUT', u, b ?? {}),
  del: <T = any>(u: string) => req<T>('DELETE', u),
};

export async function loadMeta() {
  store.meta = await api.get('/meta');
}
