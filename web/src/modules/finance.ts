import type { WebModule } from '../plugins';
import { ICONS } from '../icons';

export default {
  routes: [
    { path: '/gl/:tab?', component: () => import('../views/finance/Gl.vue'), meta: { mod: 'gl' } },
    { path: '/vat/:tab?', component: () => import('../views/finance/Vat.vue'), meta: { mod: 'vat' } },
    { path: '/print/mushak-6-6/:id', component: () => import('../views/finance/M66Print.vue'), meta: { bare: true, mod: 'vat' } },
    { path: '/fixed-assets', component: () => import('../views/finance/Assets.vue'), meta: { mod: 'assets' } },
    { path: '/costing', component: () => import('../views/finance/Costing.vue'), meta: { mod: 'costing' } },
    { path: '/documents', component: () => import('../views/finance/Docs.vue'), meta: { mod: 'docs' } },
    { path: '/legal', component: () => import('../views/finance/Legal.vue'), meta: { mod: 'legal' } },
    { path: '/internal-audit', component: () => import('../views/finance/AuditPlus.vue'), meta: { mod: 'audit_plus' } },
    { path: '/speak-up', component: () => import('../views/finance/SpeakUp.vue') },
  ],
  nav: [
    { group: 'Finance', items: [{ to: '/costing', label: 'Standard costing', icon: ICONS.chart, mod: 'costing' }] },
    {
      group: 'Accounts & Compliance',
      items: [
        { to: '/gl', label: 'General ledger', icon: ICONS.bank, mod: 'gl' },
        { to: '/vat', label: 'VAT & tax', icon: ICONS.doc, mod: 'vat' },
        { to: '/fixed-assets', label: 'Fixed assets', icon: ICONS.layers, mod: 'assets' },
        { to: '/documents', label: 'Documents & approvals', icon: ICONS.doc, mod: 'docs' },
        { to: '/legal', label: 'Legal & admin', icon: ICONS.scale, mod: 'legal' },
        { to: '/internal-audit', label: 'Internal audit', icon: ICONS.shield, mod: 'audit_plus' },
        { to: '/speak-up', label: 'Speak up', icon: ICONS.phone, mod: 'dashboard' },
      ],
    },
  ],
  i18n: {
    'Accounts & Compliance': 'হিসাব ও কমপ্লায়েন্স', 'General ledger': 'সাধারণ খতিয়ান', 'VAT & tax': 'ভ্যাট ও কর', 'Fixed assets': 'স্থায়ী সম্পদ',
    'Documents & approvals': 'নথি ও অনুমোদন', 'Legal & admin': 'আইন ও প্রশাসন', 'Internal audit': 'অভ্যন্তরীণ নিরীক্ষা', 'Speak up': 'গোপন অভিযোগ',
    'Standard costing': 'মানক খরচ', 'Trial balance': 'রেওয়ামিল', 'Balance sheet': 'স্থিতিপত্র', 'Profit & loss': 'লাভ-ক্ষতি', 'Cash flow': 'নগদ প্রবাহ',
  },
} satisfies WebModule;
