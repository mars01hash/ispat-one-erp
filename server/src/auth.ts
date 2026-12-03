// Users, sessions and role-based access (menu/module + action level).
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { one, insert, run, nowIso, AppError } from './db.ts';

export type Access = 'r' | 'w';
export const MODULES = [
  'dashboard', 'gate', 'weighbridge', 'yard', 'procurement', 'inventory', 'melt', 'rolling', 'quality',
  'sales', 'payments', 'dispatch', 'finance', 'masters', 'approvals', 'audit', 'admin',
] as const;
export type Module = (typeof MODULES)[number] | (string & {});

const ALL_R = Object.fromEntries(MODULES.map((m) => [m, 'r'])) as Record<Module, Access>;
const ALL_W = Object.fromEntries(MODULES.map((m) => [m, 'w'])) as Record<Module, Access>;

/** Roles from the spec's permission matrix. Approval rights are separate (APPROVERS). */
export const ROLES: Record<string, { label: string; access: Partial<Record<string, Access>> }> = {
  admin: { label: 'System Administrator', access: ALL_W },
  md: { label: 'Managing Director', access: { ...ALL_R, approvals: 'w' } },
  plant_head: { label: 'Plant Head', access: { ...ALL_R, approvals: 'w', audit: undefined, admin: undefined } },
  sales_head: { label: 'Head of Sales', access: { dashboard: 'r', sales: 'w', payments: 'r', dispatch: 'r', inventory: 'r', approvals: 'w', masters: 'r', finance: 'r' } },
  gate: { label: 'Gate Security', access: { dashboard: 'r', gate: 'w', weighbridge: 'r' } },
  weighbridge: { label: 'Weighbridge Operator', access: { dashboard: 'r', gate: 'r', weighbridge: 'w' } },
  grader: { label: 'Scrap Yard Grader', access: { dashboard: 'r', yard: 'w', gate: 'r', inventory: 'r', procurement: 'r' } },
  procurement: { label: 'Procurement Officer', access: { dashboard: 'r', procurement: 'w', inventory: 'r', yard: 'r', masters: 'r' } },
  melt: { label: 'Melt Shop In-charge', access: { dashboard: 'r', melt: 'w', inventory: 'r', quality: 'r' } },
  mill: { label: 'Rolling Mill In-charge', access: { dashboard: 'r', rolling: 'w', inventory: 'r', quality: 'r', melt: 'r' } },
  qc: { label: 'QC Engineer', access: { dashboard: 'r', quality: 'w', melt: 'r', rolling: 'r', inventory: 'r' } },
  sales_admin: { label: 'DO Desk', access: { dashboard: 'r', sales: 'w', payments: 'w', inventory: 'r', dispatch: 'r', masters: 'r' } },
  accounts: { label: 'Accountant', access: { dashboard: 'r', payments: 'w', finance: 'w', sales: 'r', procurement: 'r', yard: 'r' } },
  dispatch: { label: 'Dispatch Officer', access: { dashboard: 'r', dispatch: 'w', gate: 'r', weighbridge: 'r', inventory: 'r', sales: 'r' } },
  auditor: { label: 'Internal Auditor', access: { ...ALL_R, admin: undefined } },
};

/** Add-on modules call this to add roles and grant access to their module key. admin always gets write;
 *  md, plant_head and auditor get read (md can approve). */
export function registerModuleAccess(mod: string, access: Record<string, Access>, newRoles: Record<string, string> = {}) {
  for (const [role, label] of Object.entries(newRoles)) ROLES[role] ??= { label, access: { dashboard: 'r' } };
  ROLES.admin.access[mod] = 'w';
  for (const r of ['md', 'plant_head', 'auditor']) ROLES[r].access[mod] ??= 'r';
  for (const [role, a] of Object.entries(access)) {
    if (!ROLES[role]) throw new Error(`Unknown role ${role} in module ${mod}`);
    ROLES[role].access[mod] = a;
  }
}

/** Self-service roles land on their own home page and never see company-wide screens (dashboard, approvals). */
export const SELF_SERVICE_HOME: Record<string, string> = { dealer: '/portal/dealer', vendor: '/portal/vendor', driver: '/portal/driver', employee: '/ess' };

/** Who may decide each approval type. The requester can never approve their own request. */
export const APPROVERS: Record<string, string[]> = {
  weight_override: ['admin', 'plant_head', 'md'],
  weight_tolerance: ['admin', 'plant_head', 'md'],
  credit_override: ['admin', 'sales_head', 'md'],
  po_approval: ['admin', 'plant_head', 'md'],
};

export function hashPassword(pw: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pw, salt, 32).toString('hex')}`;
}
export function checkPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = scryptSync(pw, salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function login(username: string, password: string) {
  const u = one('SELECT * FROM users WHERE username = ? AND active = 1', username);
  if (!u || !checkPassword(password, u.password_hash)) throw new AppError('Invalid username or password', 401);
  const token = randomBytes(24).toString('hex');
  insert('sessions', { token, user_id: u.id, created_at: nowIso() });
  return { token, user: publicUser(u) };
}
export const logout = (token: string) => run('DELETE FROM sessions WHERE token = ?', token);

export function publicUser(u: any) {
  return {
    id: u.id, username: u.username, name: u.name, role: u.role, roleLabel: ROLES[u.role]?.label, plant: u.plant, zone: u.zone,
    customer_id: u.customer_id ?? null, vendor_id: u.vendor_id ?? null, employee_id: u.employee_id ?? null, access: ROLES[u.role]?.access ?? {},
    home: SELF_SERVICE_HOME[u.role] ?? '/',
  };
}

export interface AuthedRequest extends Request {
  user: ReturnType<typeof publicUser>;
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const row = token ? one('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.active = 1', token) : undefined;
  if (!row) return next(new AppError('Not signed in', 401));
  (req as AuthedRequest).user = publicUser(row);
  next();
}

export const can = (user: { role: string }, mod: Module, need: Access) => {
  const a = ROLES[user.role]?.access[mod];
  return need === 'r' ? !!a : a === 'w';
};

export const allow = (mod: Module, need: Access = 'r') => (req: Request, _res: Response, next: NextFunction) => {
  const u = (req as AuthedRequest).user;
  if (!can(u, mod, need)) return next(new AppError(`Your role (${u.roleLabel}) has no ${need === 'w' ? 'write' : 'view'} access to ${mod}`, 403));
  next();
};
