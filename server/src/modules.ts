// Plug-in loader. Every file in src/modules/ default-exports a ModuleDef (or an array of them).
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Router } from 'express';
import { db, one, insert } from './db.ts';
import { registerModuleAccess, APPROVERS, hashPassword, ROLES, SELF_SERVICE_HOME, type Access } from './auth.ts';
import type { Row } from './db.ts';

export interface ModuleDef {
  /** Module key used in permissions (e.g. 'lc', 'hr'). */
  id: string;
  title: string;
  /** Extra roles this module introduces: { role: 'Label' }. */
  roles?: Record<string, string>;
  /** Role → access for this module key. admin always gets 'w'; md, plant_head, auditor get 'r'. */
  access?: Record<string, Access>;
  /** Approval types this module adds: { type: [roles that may decide] }. Effects go in services.approvalEffects. */
  approvers?: Record<string, string[]>;
  /** CREATE TABLE IF NOT EXISTS … statements. */
  schema?: string;
  /** Called once at startup after the schema exists: define registers, approval effects, etc. */
  init?: () => void;
  /** Mount routes (the router is already behind authentication and mounted at /api). */
  routes?: (api: Router) => void;
  /** Demo data, run once after the core seed (clock is real time; use setClock to backdate). */
  seed?: () => void;
  /** Lower runs first (seed order). Default 50. */
  order?: number;
  /** Optional KPI/alert contributor for the executive dashboard. */
  dashboard?: () => { alerts?: { level: string; text: string; link: string }[]; tiles?: Row[] };
}

export const MODULE_DEFS: ModuleDef[] = [];

export async function loadModules() {
  const dir = resolve(import.meta.dirname, 'modules');
  let files: string[] = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.ts')).sort(); } catch { /* no modules */ }
  for (const f of files) {
    const m = (await import(pathToFileURL(resolve(dir, f)).href)).default as ModuleDef | ModuleDef[];
    for (const def of Array.isArray(m) ? m : [m]) MODULE_DEFS.push(def);
  }
  MODULE_DEFS.sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  for (const m of MODULE_DEFS) {
    registerModuleAccess(m.id, m.access ?? {}, m.roles ?? {});
    Object.assign(APPROVERS, m.approvers ?? {});
    if (m.schema) db.exec(m.schema);
    m.init?.();
  }
  applySelfServiceRules();
  return MODULE_DEFS;
}

export function mountModuleRoutes(api: Router) {
  for (const m of MODULE_DEFS) m.routes?.(api);
  applySelfServiceRules(); // modules may grant access while mounting routes
}

/** Self-service roles: no company dashboard; external parties (dealer/vendor/driver) get no employee self-service. */
function applySelfServiceRules() {
  for (const role of Object.keys(SELF_SERVICE_HOME)) {
    const a = ROLES[role]?.access;
    if (!a) continue;
    delete a.dashboard;
    if (role !== 'employee') delete a.ess;
  }
}

export function seedModules() {
  for (const m of MODULE_DEFS) m.seed?.();
}

/** Demo login for a module persona (password demo123). Optional links to a customer/vendor/employee for portals. */
export function addDemoUser(username: string, name: string, role: string, links: { customer_id?: number; vendor_id?: number; employee_id?: number } = {}) {
  if (one('SELECT id FROM users WHERE username = ?', username)) return;
  insert('users', { username, name, role, password_hash: hashPassword('demo123'), plant: 'CTG', ...links });
}
