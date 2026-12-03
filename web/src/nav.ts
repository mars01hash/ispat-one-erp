// Sidebar structure. Sections follow the spec's business-process families (P2P, S2B/B2R, O2C, R2R, H2R…);
// every screen — core or plug-in — is placed by its route, so modules can't scatter items into ad-hoc groups.
import { pluginNav, type NavItem } from './plugins';
import { ICONS } from './icons';

export interface NavSection { key: string; label: string; icon: string; routes: string[] }

export const SECTIONS: NavSection[] = [
  { key: 'overview', label: 'Overview', icon: 'M3 12l9-9 9 9M5 10v10h14V10', routes: ['/', '/approvals', '/ai', '/ai/live', '/compliance', '/m'] },
  { key: 'buy', label: 'Buy & receive', icon: ICONS.truck, routes: ['/procurement', '/lc', '/gate', '/weighbridge', '/yard', '/shipbreak'] },
  { key: 'make', label: 'Plan & produce', icon: ICONS.flame, routes: ['/ppc', '/melt', '/rolling', '/quality', '/inventory'] },
  { key: 'valueadd', label: 'Value-added lines', icon: ICONS.layers, routes: ['/flat', '/cutbend', '/toll'] },
  { key: 'maintain', label: 'Upkeep & energy', icon: ICONS.wrench, routes: ['/maint', '/energy'] },
  { key: 'sell', label: 'Sell & deliver', icon: ICONS.store, routes: ['/sales', '/dealers', '/payments', '/dispatch', '/crm', '/depot', '/export', '/tenders', '/byproducts', '/fleet'] },
  { key: 'finance', label: 'Finance & tax', icon: ICONS.bank, routes: ['/gl', '/vat', '/finance', '/costing', '/fixed-assets'] },
  { key: 'people', label: 'People & ESG', icon: ICONS.people, routes: ['/hr', '/ess', '/hse', '/esg'] },
  { key: 'govern', label: 'Governance', icon: ICONS.shield, routes: ['/audit', '/internal-audit', '/documents', '/legal', '/speak-up', '/masters'] },
  { key: 'portals', label: 'Portals', icon: ICONS.phone, routes: ['/portal/dealer', '/portal/vendor', '/portal/driver', '/portal/desk'] },
];

/** Core screens (plug-in screens come from web/src/modules/*.ts). */
const CORE_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: 'M3 12l9-9 9 9M5 10v10h14V10', mod: 'dashboard' },
  { to: '/approvals', label: 'Approvals', icon: 'M9 12l2 2 4-4M12 3a9 9 0 100 18 9 9 0 000-18z', mod: 'dashboard', badge: true },
  { to: '/compliance', label: 'Compliance calendar', icon: ICONS.calendar, mod: 'dashboard' },
  { to: '/procurement', label: 'Procurement', icon: 'M6 6h15l-2 8H8L6 3H3M9 20a1 1 0 100-2 1 1 0 000 2zm9 0a1 1 0 100-2 1 1 0 000 2z', mod: 'procurement' },
  { to: '/gate', label: 'Gate', icon: 'M4 21V5l8-3 8 3v16M9 21v-6h6v6', mod: 'gate' },
  { to: '/weighbridge', label: 'Weighbridge', icon: 'M3 17h18M6 17V9h12v8M12 9V5', mod: 'weighbridge' },
  { to: '/yard', label: 'Scrap Yard', icon: 'M3 20l5-9 4 6 3-4 6 7z', mod: 'yard' },
  { to: '/melt', label: 'Melt Shop', icon: 'M12 3c3 4 5 6 5 9a5 5 0 01-10 0c0-3 2-5 5-9z', mod: 'melt' },
  { to: '/rolling', label: 'Rolling Mill', icon: 'M4 8h16M4 16h16M8 4v16M16 4v16', mod: 'rolling' },
  { to: '/quality', label: 'Quality', icon: 'M9 3v6L4 19a1 1 0 001 2h14a1 1 0 001-2L15 9V3M8 3h8', mod: 'quality' },
  { to: '/inventory', label: 'Inventory', icon: 'M3 7l9-4 9 4-9 4-9-4zm0 5l9 4 9-4M3 17l9 4 9-4', mod: 'inventory' },
  { to: '/sales', label: 'DO Desk', icon: 'M7 3h10l4 4v14H3V3h4zM8 12h8M8 16h5', mod: 'sales' },
  { to: '/dealers', label: 'Dealers', icon: 'M17 20v-2a4 4 0 00-4-4H7a4 4 0 00-4 4v2M10 10a4 4 0 100-8 4 4 0 000 8zM21 20v-2a4 4 0 00-3-3.9', mod: 'sales' },
  { to: '/payments', label: 'Payments', icon: 'M3 7h18v10H3zM3 11h18M7 15h3', mod: 'payments' },
  { to: '/dispatch', label: 'Dispatch', icon: 'M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a2 2 0 100-4 2 2 0 000 4zm10 0a2 2 0 100-4 2 2 0 000 4z', mod: 'dispatch' },
  { to: '/finance', label: 'Finance & Costing', icon: ICONS.chart, mod: 'finance' },
  { to: '/audit', label: 'Audit & Fraud', icon: ICONS.shield, mod: 'audit' },
  { to: '/masters', label: 'Masters', icon: 'M4 6h16M4 12h16M4 18h10', mod: 'masters' },
];

/** All menu entries, grouped into sections. Unmapped plug-in items fall back to their declared group, placed before Governance. */
export function buildSections(): (NavSection & { items: NavItem[] })[] {
  const items: (NavItem & { group?: string })[] = [...CORE_ITEMS, ...pluginNav.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group })))];
  const out = SECTIONS.map((s) => ({ ...s, items: s.routes.map((r) => items.find((i) => i.to === r)).filter(Boolean) as NavItem[] }));
  const placed = new Set(SECTIONS.flatMap((s) => s.routes));
  for (const i of items.filter((x) => !placed.has(x.to))) {
    let s = out.find((x) => x.key === `extra:${i.group}`);
    if (!s) {
      s = { key: `extra:${i.group}`, label: i.group ?? 'Other', icon: ICONS.doc, routes: [], items: [] };
      out.splice(out.findIndex((x) => x.key === 'govern'), 0, s);
    }
    s.items.push(i);
  }
  return out;
}

/** Longest matching menu route for a path (so /ai/live highlights "Live plant", not "Ask IspatOne"). */
export function activeRoute(path: string, routes: string[]) {
  let best = '';
  for (const r of routes) if ((r === '/' ? path === '/' : path === r || path.startsWith(r + '/')) && r.length > best.length) best = r;
  return best;
}
