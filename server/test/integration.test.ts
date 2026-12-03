// Whole-system test: core + every plug-in module seeded together, served over real HTTP.
process.env.ISPAT_DB = ':memory:';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';

const { migrate, one } = await import('../src/db.ts');
await import('../src/gl.ts');
const { api } = await import('../src/routes.ts');
const { loadModules, mountModuleRoutes, seedModules, MODULE_DEFS } = await import('../src/modules.ts');
const { registerRoutes } = await import('../src/registers.ts');
const { seed } = await import('../src/seed.ts');
const { trialBalance } = await import('../src/gl.ts');

migrate();
await loadModules();
seed();
seedModules();
registerRoutes(api);
mountModuleRoutes(api);

let base = '';
let server: ReturnType<express.Express['listen']>;
before(async () => {
  const app = express();
  app.use(express.json({ limit: '3mb' }));
  app.use('/api', api);
  app.use((err: any, _req: any, res: any, _next: any) => res.status(err.status ?? 500).json({ error: err.message }));
  await new Promise<void>((r) => (server = app.listen(0, () => r())));
  base = `http://localhost:${(server.address() as AddressInfo).port}/api`;
});
after(() => server.close());

const tokens: Record<string, string> = {};
async function as(user: string, path: string, init: RequestInit = {}) {
  tokens[user] ??= (await (await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: 'demo123' }) })).json()).token;
  const r = await fetch(base + path, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[user]}`, ...(init.headers ?? {}) } });
  return { status: r.status, body: await r.json().catch(() => null) };
}

test('all modules load', async () => {
  assert.ok(MODULE_DEFS.length >= 25, `only ${MODULE_DEFS.length} modules`);
  const { readdirSync } = await import('node:fs');
  const { MODULE_FILES } = await import('../src/moduleRegistry.ts');
  const onDisk = readdirSync(new URL('../src/modules/', import.meta.url)).filter((f) => f.endsWith('.ts')).sort();
  assert.deepEqual(Object.keys(MODULE_FILES).sort(), onDisk, 'src/moduleRegistry.ts must list every file in src/modules');
});

test('books balance with every module posting', () => {
  const tb = trialBalance();
  assert.ok(Math.abs(tb.reduce((s, r) => s + r.debit - r.credit, 0)) < 1, 'trial balance does not balance');
});

test('portal and self-service logins never see company-wide data', async () => {
  for (const u of ['dealer1', 'vendor1', 'driver1', 'emp']) {
    assert.equal((await as(u, '/dashboard')).status, 403, `${u} can read the executive dashboard`);
    const me = (await as(u, '/auth/me')).body;
    assert.notEqual(me.home, '/', `${u} has no portal home`);
    if (u !== 'emp') assert.equal(me.access.ess, undefined, `${u} (external party) has employee self-service access`);
    const meta = (await as(u, '/meta')).body;
    assert.ok(meta.customers.length <= 1 && meta.vendors.length <= 1, `${u} receives the full customer/vendor lists`);
    assert.equal((await as(u, '/reg/customers/options')).status, 403, `${u} can list customer names`);
  }
  const dealer = (await as('dealer1', '/auth/me')).body;
  const meta = (await as('dealer1', '/meta')).body;
  assert.equal(meta.customers[0]?.id, dealer.customer_id);
});

test('no parameter-free GET endpoint crashes (admin)', async () => {
  const paths = new Set<string>();
  for (const layer of (api as any).stack) {
    const r = layer.route;
    if (r?.methods?.get && typeof r.path === 'string' && !r.path.includes(':') && !r.path.startsWith('/public') && !r.path.includes('*')) paths.add(r.path);
  }
  assert.ok(paths.size > 80, `only ${paths.size} GET routes discovered`);
  const failures: string[] = [];
  for (const p of paths) {
    const r = await as('admin', p);
    // 4xx is a legitimate answer for endpoints that need a query parameter or a linked party (portals, ESS); 5xx never is.
    if (r.status >= 500) failures.push(`${p} → ${r.status} ${JSON.stringify(r.body)?.slice(0, 120)}`);
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});

test('executive dashboard aggregates module alerts', async () => {
  const d = (await as('md', '/dashboard')).body;
  assert.ok(d.alerts.length >= 5, 'expected alerts from several modules');
  assert.ok(one('SELECT COUNT(*) n FROM gl_journals')!.n > 500);
});
