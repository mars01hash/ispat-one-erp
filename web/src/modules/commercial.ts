// Commercial & Logistics: LC & import (03), export sales (34), tenders & BGs (32), transport & fleet (16),
// by-product sales (22) and depot & counter sales (33).
import type { WebModule } from '../plugins';
import { ICONS } from '../icons';

export default {
  routes: [
    { path: '/lc', component: () => import('../views/commercial/Lc.vue'), meta: { mod: 'lc' } },
    { path: '/export', component: () => import('../views/commercial/Export.vue'), meta: { mod: 'export' } },
    { path: '/tenders', component: () => import('../views/commercial/Tenders.vue'), meta: { mod: 'tenders' } },
    { path: '/fleet', component: () => import('../views/commercial/Fleet.vue'), meta: { mod: 'fleet' } },
    { path: '/byproducts', component: () => import('../views/commercial/Byproduct.vue'), meta: { mod: 'byproduct' } },
    { path: '/depot', component: () => import('../views/commercial/Depot.vue'), meta: { mod: 'depot' } },
    { path: '/print/depot-receipt/:id', component: () => import('../views/commercial/DepotReceipt.vue'), meta: { bare: true, mod: 'depot' } },
    { path: '/print/depot-challan/:id', component: () => import('../views/commercial/DepotChallan.vue'), meta: { bare: true, mod: 'depot' } },
  ],
  nav: [
    {
      group: 'Commercial & Logistics',
      items: [
        { to: '/lc', label: 'LC & Import', icon: ICONS.ship, mod: 'lc' },
        { to: '/export', label: 'Export Sales', icon: ICONS.globe, mod: 'export' },
        { to: '/tenders', label: 'Tenders & BGs', icon: ICONS.doc, mod: 'tenders' },
        { to: '/byproducts', label: 'By-product Sales', icon: ICONS.layers, mod: 'byproduct' },
        { to: '/depot', label: 'Depots & POS', icon: ICONS.store, mod: 'depot' },
        { to: '/fleet', label: 'Transport & Fleet', icon: ICONS.truck, mod: 'fleet' },
      ],
    },
  ],
  i18n: {
    'Commercial & Logistics': 'বাণিজ্য ও লজিস্টিকস', 'LC & Import': 'এলসি ও আমদানি', 'Export Sales': 'রপ্তানি বিক্রয়', 'Tenders & BGs': 'দরপত্র ও ব্যাংক গ্যারান্টি',
    'By-product Sales': 'উপজাত বিক্রয়', 'Depots & POS': 'ডিপো ও কাউন্টার বিক্রয়', 'Transport & Fleet': 'পরিবহন ও গাড়িবহর',
  },
} satisfies WebModule;
