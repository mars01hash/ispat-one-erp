import { createRouter, createWebHistory } from 'vue-router';
import { store } from './store';
import { pluginRoutes } from './plugins';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/Login.vue'), meta: { public: true, bare: true } },
    { path: '/verify/:code?', component: () => import('./views/Verify.vue'), meta: { public: true, bare: true } },
    { path: '/print/dispatch/:id', component: () => import('./views/DispatchDocs.vue'), meta: { bare: true } },
    { path: '/print/tags/:shift', component: () => import('./views/BundleTags.vue'), meta: { bare: true } },
    { path: '/print/mrr/:id', component: () => import('./views/MrrPrint.vue'), meta: { bare: true } },
    { path: '/', component: () => import('./views/Dashboard.vue') },
    { path: '/approvals', component: () => import('./views/Approvals.vue') },
    { path: '/gate', component: () => import('./views/Gate.vue'), meta: { mod: 'gate' } },
    { path: '/weighbridge', component: () => import('./views/Weighbridge.vue'), meta: { mod: 'weighbridge' } },
    { path: '/yard', component: () => import('./views/Yard.vue'), meta: { mod: 'yard' } },
    { path: '/procurement', component: () => import('./views/Procurement.vue'), meta: { mod: 'procurement' } },
    { path: '/inventory', component: () => import('./views/Inventory.vue'), meta: { mod: 'inventory' } },
    { path: '/melt', component: () => import('./views/Melt.vue'), meta: { mod: 'melt' } },
    { path: '/rolling', component: () => import('./views/Rolling.vue'), meta: { mod: 'rolling' } },
    { path: '/quality', component: () => import('./views/Quality.vue'), meta: { mod: 'quality' } },
    { path: '/sales', component: () => import('./views/Sales.vue'), meta: { mod: 'sales' } },
    { path: '/dealers/:id?', component: () => import('./views/Dealers.vue'), meta: { mod: 'sales' } },
    { path: '/payments', component: () => import('./views/Payments.vue'), meta: { mod: 'payments' } },
    { path: '/dispatch/:id?', component: () => import('./views/Dispatch.vue'), meta: { mod: 'dispatch' } },
    { path: '/finance', component: () => import('./views/Finance.vue'), meta: { mod: 'finance' } },
    { path: '/audit', component: () => import('./views/Audit.vue'), meta: { mod: 'audit' } },
    { path: '/masters/:entity?', component: () => import('./views/Masters.vue'), meta: { mod: 'masters' } },
    { path: '/r/:key', component: () => import('./views/RegisterPage.vue') },
    { path: '/compliance', component: () => import('./views/Compliance.vue') },
    ...pluginRoutes,
    { path: '/:p(.*)*', redirect: '/' },
  ],
});

const COMPANY_PAGES = ['/', '/approvals', '/compliance'];
router.beforeEach((to) => {
  if (!to.meta.public && !store.token) return { path: '/login', query: { next: to.fullPath } };
  // Portal and self-service users have their own home and never see company-wide pages.
  const home = store.user?.home;
  if (home && home !== '/' && COMPANY_PAGES.includes(to.path)) return home;
});
