// Frontend plug-in registry. Every file in src/modules/*.ts default-exports a WebModule;
// its routes are added to the router and its nav items merged into the sidebar.
import type { RouteRecordRaw } from 'vue-router';

export interface NavItem { to: string; label: string; icon: string; mod: string; badge?: boolean }
export interface NavGroup { group: string; items: NavItem[] }
export interface WebModule { routes?: RouteRecordRaw[]; nav?: NavGroup[]; i18n?: Record<string, string> }

const found = import.meta.glob<{ default: WebModule | WebModule[] }>('./modules/*.ts', { eager: true });
export const WEB_MODULES: WebModule[] = Object.keys(found).sort().flatMap((k) => {
  const d = found[k].default;
  return Array.isArray(d) ? d : [d];
});
export const pluginRoutes = WEB_MODULES.flatMap((m) => m.routes ?? []);
export const pluginNav = WEB_MODULES.flatMap((m) => m.nav ?? []);
export const pluginI18n = Object.assign({}, ...WEB_MODULES.map((m) => m.i18n ?? {})) as Record<string, string>;

