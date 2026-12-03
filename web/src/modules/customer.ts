// Customer group: CRM, portals (dealer / vendor / driver / mobile), flat products, ship-breaking, cut & bend,
// toll conversion and IspatOne Intelligence.
import type { WebModule } from '../plugins';
import { ICONS } from '../icons';
// Portal users are routed to their home by the core router (auth.ts SELF_SERVICE_HOME → user.home).

const view = (n: string) => () => import(`../views/customer/${n}.vue`);

export default [
  {
    routes: [{ path: '/crm', component: view('Crm'), meta: { mod: 'crm' } }],
    nav: [{ group: 'Sales', items: [{ to: '/crm', label: 'CRM & Marketing', icon: ICONS.people, mod: 'crm' }] }],
    i18n: { 'CRM & Marketing': 'সিআরএম ও মার্কেটিং' },
  },
  {
    routes: [
      { path: '/portal/dealer', component: view('DealerPortal'), meta: { mod: 'portal_dealer' } },
      { path: '/portal/dealer/doc/:id', component: view('PortalDoc'), meta: { mod: 'portal_dealer', bare: true } },
      { path: '/portal/vendor', component: view('VendorPortal'), meta: { mod: 'portal_vendor' } },
      { path: '/portal/driver', component: view('DriverApp'), meta: { mod: 'portal_driver' } },
      { path: '/portal/desk', component: view('PortalDesk'), meta: { mod: 'portal' } },
      { path: '/m', component: view('MobileDash'), meta: { mod: 'portal_mobile' } },
    ],
    nav: [{
      group: 'Portals',
      items: [
        { to: '/portal/dealer', label: 'Dealer portal', icon: ICONS.store, mod: 'portal_dealer' },
        { to: '/portal/vendor', label: 'Vendor portal', icon: ICONS.truck, mod: 'portal_vendor' },
        { to: '/portal/driver', label: 'Driver app', icon: ICONS.phone, mod: 'portal_driver' },
        { to: '/portal/desk', label: 'Portal desk', icon: ICONS.doc, mod: 'portal' },
        { to: '/m', label: 'Mobile cockpit', icon: ICONS.phone, mod: 'portal_mobile' },
      ],
    }],
    i18n: { Portals: 'পোর্টাল', 'Dealer portal': 'ডিলার পোর্টাল', 'Vendor portal': 'সরবরাহকারী পোর্টাল', 'Driver app': 'চালক অ্যাপ', 'Portal desk': 'পোর্টাল ডেস্ক', 'Mobile cockpit': 'মোবাইল ড্যাশবোর্ড' },
  },
  {
    routes: [
      { path: '/flat', component: view('Flat'), meta: { mod: 'flat' } },
      { path: '/shipbreak', component: view('ShipBreak'), meta: { mod: 'shipbreak' } },
      { path: '/cutbend', component: view('CutBend'), meta: { mod: 'cutbend' } },
      { path: '/print/cutbend/:id', component: view('CbLabels'), meta: { mod: 'cutbend', bare: true } },
      { path: '/toll', component: view('Toll'), meta: { mod: 'toll' } },
      { path: '/print/toll/:id', component: view('TollChallan'), meta: { mod: 'toll', bare: true } },
    ],
    nav: [{
      group: 'Value-added lines',
      items: [
        { to: '/flat', label: 'Flat products', icon: ICONS.layers, mod: 'flat' },
        { to: '/cutbend', label: 'Cut & Bend', icon: ICONS.cut, mod: 'cutbend' },
        { to: '/toll', label: 'Toll conversion', icon: ICONS.scale, mod: 'toll' },
        { to: '/shipbreak', label: 'Ship-breaking yard', icon: ICONS.ship, mod: 'shipbreak' },
      ],
    }],
    i18n: { 'Value-added lines': 'মূল্য সংযোজিত লাইন', 'Flat products': 'ফ্ল্যাট পণ্য (সিআর/জিপি/সিআই)', 'Cut & Bend': 'কাট অ্যান্ড বেন্ড', 'Toll conversion': 'টোল রূপান্তর', 'Ship-breaking yard': 'জাহাজ ভাঙা ইয়ার্ড' },
  },
  {
    routes: [
      { path: '/ai', component: view('Ai'), meta: { mod: 'ai' } },
      { path: '/ai/live', component: view('LivePlant'), meta: { mod: 'ai' } },
    ],
    nav: [{
      group: 'Intelligence',
      items: [
        { to: '/ai', label: 'Ask IspatOne', icon: ICONS.sparkle, mod: 'ai' },
        { to: '/ai/live', label: 'Live plant', icon: ICONS.bolt, mod: 'ai' },
      ],
    }],
    i18n: { Intelligence: 'বুদ্ধিমত্তা', 'Live plant': 'লাইভ প্ল্যান্ট' },
  },
] satisfies WebModule[];

/** Reads an image/PDF chosen on a phone into a data URL, downscaling photos to ≤1600 px JPEG so they stay under 2 MB. */
export async function fileToDataUrl(file: File, maxBytes = 1.9 * 1024 * 1024): Promise<string> {
  const read = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(b); });
  if (file.type === 'application/pdf') {
    if (file.size > 1.4 * 1024 * 1024) throw new Error('PDF is larger than 1.4 MB — take a photo instead');
    return read(file);
  }
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo or PDF');
  const src = await read(file);
  const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Not a valid image')); i.src = src; });
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  for (const q of [0.82, 0.7, 0.55, 0.4]) { const out = c.toDataURL('image/jpeg', q); if (out.length * 0.75 < maxBytes) return out; }
  throw new Error('Image is too large even after compression');
}
