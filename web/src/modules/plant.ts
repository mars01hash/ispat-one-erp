// Plant group: PPC (07), Maintenance (12), Energy & Utilities (13), HR & Payroll + ESS (20), ESG (37).
import type { WebModule } from '../plugins';
import { ICONS } from '../icons';

export default [
  {
    routes: [
      { path: '/ppc', component: () => import('../views/plant/Ppc.vue'), meta: { mod: 'ppc' } },
      { path: '/maint', component: () => import('../views/plant/Maint.vue'), meta: { mod: 'maint' } },
      { path: '/energy', component: () => import('../views/plant/Energy.vue'), meta: { mod: 'energy' } },
      { path: '/hr', component: () => import('../views/plant/Hr.vue'), meta: { mod: 'hr' } },
      { path: '/ess', component: () => import('../views/plant/Ess.vue'), meta: { mod: 'ess' } },
      { path: '/esg', component: () => import('../views/plant/Esg.vue'), meta: { mod: 'esg' } },
      { path: '/print/payslip/:id', component: () => import('../views/plant/Payslip.vue'), meta: { bare: true } },
      { path: '/print/esg/dispatch/:id', component: () => import('../views/plant/EsgDispatch.vue'), meta: { bare: true } },
    ],
    nav: [
      { group: 'Planning & Maintenance', items: [
        { to: '/ppc', label: 'Production planning', icon: ICONS.calendar, mod: 'ppc' },
        { to: '/maint', label: 'Maintenance', icon: ICONS.wrench, mod: 'maint' },
        { to: '/energy', label: 'Energy & utilities', icon: ICONS.bolt, mod: 'energy' },
      ] },
      { group: 'People & Safety', items: [
        { to: '/hr', label: 'HR & payroll', icon: ICONS.people, mod: 'hr' },
        { to: '/ess', label: 'My HR (self-service)', icon: ICONS.doc, mod: 'ess' },
      ] },
      { group: 'Sustainability', items: [{ to: '/esg', label: 'ESG & carbon', icon: ICONS.leaf, mod: 'esg' }] },
    ],
    i18n: {
      'Planning & Maintenance': 'পরিকল্পনা ও রক্ষণাবেক্ষণ', 'Production planning': 'উৎপাদন পরিকল্পনা', Maintenance: 'রক্ষণাবেক্ষণ', 'Energy & utilities': 'জ্বালানি ও ইউটিলিটি',
      'HR & payroll': 'মানবসম্পদ ও বেতন', 'My HR (self-service)': 'আমার এইচআর (স্ব-সেবা)', Sustainability: 'টেকসই উন্নয়ন', 'ESG & carbon': 'ইএসজি ও কার্বন',
      'People & Safety': 'জনবল ও নিরাপত্তা',
    },
  },
] satisfies WebModule[];
