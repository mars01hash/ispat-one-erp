import type { WebModule } from '../plugins';
import { ICONS } from '../icons';

export default {
  routes: [{ path: '/hse', component: () => import('../views/hse/Hse.vue'), meta: { mod: 'hse' } }],
  nav: [{ group: 'People & Safety', items: [{ to: '/hse', label: 'HSE', icon: ICONS.shield, mod: 'hse' }] }],
  i18n: { HSE: 'স্বাস্থ্য ও নিরাপত্তা', 'People & Safety': 'জনবল ও নিরাপত্তা' },
} satisfies WebModule;
