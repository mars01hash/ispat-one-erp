<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { store, toast } from '../../store';
import { num, tk, tkShort, date, dateTime, human } from '../../fmt';
import Chip from '../../components/Chip.vue';
import { fileToDataUrl } from '../../modules/customer';

type Tab = 'home' | 'order' | 'dos' | 'ledger' | 'pay' | 'points' | 'help';
const tab = ref<Tab>('home');
const isDealer = computed(() => store.user?.role === 'dealer');
const preview = ref<number | ''>('');
const qs = computed(() => (!isDealer.value && preview.value ? `customer_id=${preview.value}` : ''));
const url = (u: string, extra = '') => `${u}${qs.value || extra ? '?' : ''}${[qs.value, extra].filter(Boolean).join('&')}`;
const bn = computed(() => store.lang === 'bn');
const L = (en: string, b: string) => (bn.value ? b : en);

const home = ref<any>(null);
const dos = ref<any[]>([]);
const orders = ref<any[]>([]);
const stmt = ref<any>(null);
const deps = ref<any>(null);
const pts = ref<any>(null);
const complaints = ref<any[]>([]);
const range = ref({ from: '', to: '' });

async function load() {
  if (!isDealer.value && !preview.value) return;
  home.value = await api.get(url('/portal/dealer/home'));
  await loadTab(tab.value);
}
async function loadTab(x: Tab) {
  tab.value = x;
  if (!home.value) return;
  if (x === 'dos') dos.value = await api.get(url('/portal/dealer/dos'));
  if (x === 'order') orders.value = await api.get(url('/portal/dealer/orders'));
  if (x === 'ledger') stmt.value = await api.get(url('/portal/dealer/statement', new URLSearchParams(Object.entries(range.value).filter(([, v]) => v)).toString()));
  if (x === 'pay') deps.value = await api.get(url('/portal/dealer/deposits'));
  if (x === 'points') pts.value = await api.get(url('/portal/dealer/schemes'));
  if (x === 'help') complaints.value = await api.get(url('/portal/dealer/complaints'));
}
onMounted(load);
const printPage = () => window.print();

/* Order */
const qty = ref<Record<number, any>>({});
const orderNote = ref('');
const prefDate = ref('');
const orderValue = computed(() => (home.value?.prices ?? []).reduce((s: number, p: any) => s + (+qty.value[p.product_id] || 0) * (p.price || 0), 0));
async function placeOrder() {
  const lines = Object.entries(qty.value).filter(([, v]) => +v > 0).map(([k, v]) => ({ product_id: +k, qty_mt: +v }));
  const r = await api.post('/portal/dealer/orders', { lines, delivery_note: orderNote.value, preferred_date: prefDate.value || undefined });
  toast(L(`Order request ${r.no} sent to the DO desk`, `অর্ডার ${r.no} ডিও ডেস্কে পাঠানো হয়েছে`));
  if (r.credit_warning) toast(r.credit_warning, 'info');
  qty.value = {}; orderNote.value = ''; prefDate.value = '';
  await loadTab('order');
}
async function cancelOrder(o: any) { await api.post(`/portal/dealer/orders/${o.id}/cancel`); toast('Cancelled'); await loadTab('order'); }

/* Deposit slip */
const slip = ref({ amount: '', bank: '', reference: '', deposit_date: '', image: '' as string, name: '' });
const busy = ref(false);
async function pick(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try { slip.value.image = await fileToDataUrl(f); slip.value.name = f.name; } catch (err: any) { toast(err.message, 'error'); }
}
async function upload() {
  busy.value = true;
  try {
    const r = await api.post('/portal/dealer/deposits', slip.value);
    toast(L(`Slip received — receipt ${r.receipt.no} is pending verification by Accounts`, `জমার স্লিপ পাওয়া গেছে — রসিদ ${r.receipt.no} হিসাব বিভাগের যাচাইয়ের অপেক্ষায়`));
    slip.value = { amount: '', bank: '', reference: '', deposit_date: '', image: '', name: '' };
    await loadTab('pay'); home.value = await api.get(url('/portal/dealer/home'));
  } finally { busy.value = false; }
}
const viewImg = ref('');
async function showSlip(s: any) { viewImg.value = (await api.get(url(`/portal/dealer/deposits/${s.id}/image`))).image; }

/* Points */
const redeem = ref({ points: '', item: '' });
async function doRedeem() { await api.post('/portal/dealer/redeem', redeem.value); toast('Redemption requested'); redeem.value = { points: '', item: '' }; await loadTab('points'); }

/* Complaint */
const cmp = ref({ category: 'Quality', subject: '', description: '', dispatch_id: '' as any, bundle_no: '' });
async function sendComplaint() {
  const r = await api.post('/portal/dealer/complaints', cmp.value);
  toast(L(`Complaint ${r.no} logged — we will respond by ${date(r.sla_due)}`, `অভিযোগ ${r.no} গ্রহণ করা হয়েছে — ${date(r.sla_due)} এর মধ্যে সমাধান`));
  cmp.value = { category: 'Quality', subject: '', description: '', dispatch_id: '', bundle_no: '' };
  await loadTab('help');
}
const myDispatches = computed(() => dos.value.flatMap((o) => o.dispatches.filter((d: any) => d.status === 'completed').map((d: any) => ({ ...d, do_no: o.no }))));
async function openHelp() { if (!dos.value.length) dos.value = await api.get(url('/portal/dealer/dos')); loadTab('help'); }

const TABS: [Tab, string, string][] = [['home', 'Home', 'হোম'], ['order', 'Order', 'অর্ডার'], ['dos', 'DOs & trucks', 'ডিও ও ট্রাক'], ['ledger', 'Statement', 'হিসাব'], ['pay', 'Deposit', 'জমা'], ['points', 'Points', 'পয়েন্ট'], ['help', 'Complaints', 'অভিযোগ']];
const stageLabel = (s: string) => ({ at_plant: L('At plant', 'কারখানায়'), in_transit: L('On the way', 'পথে'), delivered: L('Delivered', 'পৌঁছেছে') } as any)[s] ?? s;
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <div v-if="!isDealer" class="card mb-4 flex flex-wrap items-center gap-2 p-3 text-sm">
      <span class="text-slate-500">Staff preview (read-only) — dealer:</span>
      <select v-model="preview" class="input w-auto flex-1" @change="load"><option value="">Choose a dealer…</option><option v-for="c in store.meta?.customers" :key="c.id" :value="c.id">{{ c.code }} · {{ c.name }}</option></select>
    </div>
    <div v-if="!home" class="card p-10 text-center text-slate-400">{{ isDealer ? 'Loading…' : 'Choose a dealer to preview their portal.' }}</div>
    <template v-else>
      <div class="mb-3 rounded-xl bg-navy p-4 text-white">
        <div class="text-xs text-slate-300">{{ home.customer.code }} · {{ bn ? home.customer.zone_name_bn : home.customer.zone_name }}</div>
        <div class="text-lg font-semibold">{{ home.customer.name }}</div>
        <div class="mt-3 grid grid-cols-3 gap-2 text-center">
          <div><div class="text-[11px] text-slate-300">{{ L('Available credit', 'প্রাপ্য ক্রেডিট') }}</div><div class="font-semibold tabular-nums">{{ tkShort(home.credit.available) }}</div></div>
          <div><div class="text-[11px] text-slate-300">{{ L('Balance due', 'বকেয়া') }}</div><div class="font-semibold tabular-nums">{{ tkShort(home.credit.balance) }}</div></div>
          <div><div class="text-[11px] text-slate-300">{{ L('This month', 'এই মাস') }}</div><div class="font-semibold tabular-nums">{{ num(home.mtd_mt, 1) }} {{ L('MT', 'টন') }}</div></div>
        </div>
        <div v-if="home.credit.overdue > 0" class="mt-2 rounded bg-bad/30 px-2 py-1 text-xs">{{ L('Overdue', 'মেয়াদোত্তীর্ণ') }}: {{ tk(home.credit.overdue) }}</div>
      </div>
      <div class="sticky top-[49px] z-[5] -mx-4 mb-4 flex gap-1 overflow-x-auto bg-surface px-4 py-1 md:mx-0 md:px-0">
        <button v-for="[k, en, b] in TABS" :key="k" :class="['shrink-0 rounded-full px-3.5 py-1.5 text-sm', tab === k ? 'bg-molten text-white' : 'bg-white text-slate-600 border border-slate-200']" @click="k === 'help' ? openHelp() : loadTab(k)">{{ L(en, b) }}</button>
      </div>

      <!-- Home: today's prices -->
      <div v-if="tab === 'home'" class="space-y-4">
        <div v-if="home.in_transit.length" class="card p-3">
          <div class="mb-2 text-sm font-semibold text-navy">{{ L('Trucks for you', 'আপনার ট্রাক') }}</div>
          <div v-for="d in home.in_transit" :key="d.id" class="flex items-center justify-between border-t border-slate-100 py-2 text-sm first:border-0">
            <div><div class="font-medium">{{ d.vehicle_no }}</div><div class="text-xs text-slate-500">{{ d.do_no }} · {{ num(d.net_kg / 1000, 2) }} MT</div></div>
            <div class="text-right"><Chip :s="d.stage === 'in_transit' ? 'pending' : 'info'" :label="stageLabel(d.stage)" /><div v-if="d.otp" class="mt-1 text-xs">OTP <b class="tracking-widest">{{ d.otp }}</b></div></div>
          </div>
        </div>
        <div class="card overflow-hidden">
          <div class="card-h">{{ L("Today's prices", 'আজকের দাম') }} <span class="text-xs font-normal text-slate-400">৳ / MT {{ L('ex-VAT', 'ভ্যাট ছাড়া') }}</span></div>
          <div v-for="p in home.prices" :key="p.product_id" class="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 last:border-0">
            <div><div class="font-medium">{{ num(p.size_mm) }} {{ L('mm', 'মিমি') }}</div><div class="text-xs text-slate-400">{{ L('bundle', 'বান্ডেল') }} ≈ {{ num(p.bundle_mt, 2) }} {{ L('MT', 'টন') }}</div></div>
            <div class="text-right"><div class="text-lg font-semibold tabular-nums">{{ p.price ? tk(p.price) : '—' }}</div>
              <div v-if="p.change" :class="['text-xs', p.change > 0 ? 'text-bad' : 'text-ok']">{{ p.change > 0 ? '▲' : '▼' }} {{ tk(Math.abs(p.change)) }}</div></div>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3 text-sm">
          <div class="card p-3"><div class="text-xs text-slate-500">{{ L('Open DOs', 'খোলা ডিও') }}</div><div class="text-xl font-semibold">{{ num(home.open_do.n) }}</div><div class="text-xs text-slate-400">{{ num(home.open_do.mt, 1) }} MT</div></div>
          <div class="card p-3"><div class="text-xs text-slate-500">{{ L('Pending deposits', 'অপেক্ষমাণ জমা') }}</div><div class="text-xl font-semibold">{{ num(home.pending_deposits.n) }}</div><div class="text-xs text-slate-400">{{ tk(home.pending_deposits.a) }}</div></div>
          <div class="card p-3"><div class="text-xs text-slate-500">{{ L('Order requests', 'অর্ডার অনুরোধ') }}</div><div class="text-xl font-semibold">{{ num(home.pending_requests) }}</div></div>
          <div class="card p-3"><div class="text-xs text-slate-500">{{ L('Points', 'পয়েন্ট') }}</div><div class="text-xl font-semibold text-molten">{{ num(home.points.available) }}</div></div>
        </div>
      </div>

      <!-- Order -->
      <div v-else-if="tab === 'order'" class="space-y-4">
        <div v-if="home.can_write" class="card p-4">
          <div class="mb-3 text-sm font-semibold text-navy">{{ L('Place an order', 'অর্ডার দিন') }}</div>
          <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <label v-for="p in home.prices.filter((x: any) => x.price)" :key="p.product_id" class="rounded-lg border border-slate-200 p-2">
              <div class="text-xs text-slate-500">{{ p.size_mm }} mm · {{ tk(p.price) }}</div>
              <input v-model="qty[p.product_id]" type="number" min="0" step="0.5" inputmode="decimal" class="input mt-1" :placeholder="L('MT', 'টন')" />
            </label>
          </div>
          <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div><label class="label">{{ L('Preferred lifting date', 'উত্তোলনের তারিখ') }}</label><input v-model="prefDate" type="date" class="input" /></div>
            <div><label class="label">{{ L('Note to DO desk', 'ডিও ডেস্কের জন্য নোট') }}</label><input v-model="orderNote" class="input" /></div>
          </div>
          <div class="mt-3 flex items-center justify-between"><div class="text-sm">{{ L('Estimated value', 'আনুমানিক মূল্য') }}: <b>{{ tk(orderValue) }}</b> <span class="text-xs text-slate-400">+ VAT</span></div>
            <button class="btn-primary" :disabled="!orderValue" @click="placeOrder">{{ L('Send order', 'অর্ডার পাঠান') }}</button></div>
          <p class="mt-2 text-xs text-slate-400">{{ L('The DO desk checks credit and stock, then issues your DO.', 'ডিও ডেস্ক ক্রেডিট ও মজুদ যাচাই করে ডিও ইস্যু করবে।') }}</p>
        </div>
        <div class="card overflow-hidden">
          <div class="card-h">{{ L('My order requests', 'আমার অর্ডার') }}</div>
          <div v-for="o in orders" :key="o.id" class="border-b border-slate-100 px-4 py-3 text-sm last:border-0">
            <div class="flex items-center justify-between"><span class="font-medium">{{ o.no }}</span><Chip :s="o.status === 'converted' ? 'approved' : o.status" /></div>
            <div class="text-xs text-slate-500">{{ date(o.date) }} · {{ o.lines.map((l: any) => `${l.size_mm}mm × ${l.qty_mt}`).join(', ') }} · {{ tk(o.est_value) }}</div>
            <div v-if="o.do_no" class="text-xs text-ok">DO {{ o.do_no }} ({{ human(o.do_status) }})</div>
            <div v-if="o.reject_reason" class="text-xs text-bad">{{ o.reject_reason }}</div>
            <button v-if="o.status === 'pending' && home.can_write" class="btn-ghost btn-sm mt-1" @click="cancelOrder(o)">{{ L('Cancel', 'বাতিল') }}</button>
          </div>
          <div v-if="!orders.length" class="p-6 text-center text-sm text-slate-400">{{ L('No orders yet.', 'এখনও কোনো অর্ডার নেই।') }}</div>
        </div>
      </div>

      <!-- DOs & trucks -->
      <div v-else-if="tab === 'dos'" class="space-y-3">
        <div v-for="o in dos" :key="o.id" class="card p-3 text-sm">
          <div class="flex items-center justify-between"><span class="font-semibold text-navy">{{ o.no }}</span><Chip :s="o.status" /></div>
          <div class="text-xs text-slate-500">{{ date(o.date) }} · {{ L('valid until', 'মেয়াদ') }} {{ date(o.valid_until) }} · {{ tk(o.total_amount) }}</div>
          <div class="mt-2 flex flex-wrap gap-1.5"><span v-for="l in o.lines" :key="l.size_mm" class="chip bg-slate-100 text-slate-600">{{ l.size_mm }}mm {{ num(l.lifted_mt, 1) }}/{{ num(l.qty_mt, 1) }} MT</span></div>
          <div v-for="d in o.dispatches" :key="d.id" class="mt-2 rounded-lg bg-slate-50 p-2">
            <div class="flex items-center justify-between"><span>🚚 {{ d.vehicle_no }} <span class="text-xs text-slate-400">{{ d.driver }}</span></span><Chip :s="d.stage === 'delivered' ? 'completed' : d.stage === 'in_transit' ? 'pending' : 'info'" :label="stageLabel(d.stage)" /></div>
            <div class="text-xs text-slate-500">{{ d.no }}<template v-if="d.net_kg"> · {{ num(d.net_kg / 1000, 2) }} MT · {{ tk(d.amount + d.vat_amount) }}</template><template v-if="d.pod_at"> · {{ L('received by', 'গ্রহণকারী') }} {{ d.pod_receiver }} {{ dateTime(d.pod_at) }}</template></div>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              <RouterLink v-if="d.status === 'completed'" :to="`/portal/dealer/doc/${d.id}${qs ? '?' + qs : ''}`" class="btn-ghost btn-sm">{{ L('Challan · Mushak 6.3 · MTC', 'চালান · মূসক ৬.৩ · এমটিসি') }}</RouterLink>
              <span v-if="d.otp" class="text-xs">{{ L('Delivery OTP', 'ডেলিভারি OTP') }}: <b class="tracking-widest">{{ d.otp }}</b></span>
            </div>
          </div>
        </div>
        <div v-if="!dos.length" class="card p-8 text-center text-slate-400">{{ L('No delivery orders.', 'কোনো ডিও নেই।') }}</div>
      </div>

      <!-- Statement -->
      <div v-else-if="tab === 'ledger' && stmt" class="space-y-3">
        <div class="card flex flex-wrap items-end gap-2 p-3">
          <div><label class="label">{{ L('From', 'থেকে') }}</label><input v-model="range.from" type="date" class="input" /></div>
          <div><label class="label">{{ L('To', 'পর্যন্ত') }}</label><input v-model="range.to" type="date" class="input" /></div>
          <button class="btn-navy" @click="loadTab('ledger')">{{ L('Show', 'দেখুন') }}</button>
          <button class="btn-ghost no-print" @click="printPage">{{ L('Print', 'প্রিন্ট') }}</button>
        </div>
        <div class="card overflow-x-auto">
          <div class="card-h">{{ date(stmt.from) }} – {{ date(stmt.to) }} <span class="text-xs font-normal">{{ L('Opening', 'প্রারম্ভিক') }} {{ tk(stmt.opening) }} · {{ L('Closing', 'সমাপনী') }} <b>{{ tk(stmt.closing) }}</b></span></div>
          <table class="tbl"><thead><tr><th>{{ L('Date', 'তারিখ') }}</th><th>{{ L('Document', 'দলিল') }}</th><th class="num">{{ L('Debit', 'ডেবিট') }}</th><th class="num">{{ L('Credit', 'ক্রেডিট') }}</th><th class="num">{{ L('Balance', 'স্থিতি') }}</th></tr></thead>
            <tbody><tr v-for="(r, i) in stmt.rows" :key="i"><td class="whitespace-nowrap">{{ date(r.date) }}</td><td><div>{{ r.doc_type }} {{ r.doc_no }}</div><div class="text-xs text-slate-400">{{ r.narration }}</div></td><td class="num">{{ r.debit ? tk(r.debit) : '' }}</td><td class="num">{{ r.credit ? tk(r.credit) : '' }}</td><td class="num">{{ tk(r.balance) }}</td></tr>
              <tr v-if="!stmt.rows.length"><td colspan="5" class="py-6 text-center text-slate-400">{{ L('No entries in this period.', 'এই সময়ে কোনো লেনদেন নেই।') }}</td></tr></tbody>
          </table>
        </div>
      </div>

      <!-- Deposit -->
      <div v-else-if="tab === 'pay' && deps" class="space-y-4">
        <div v-if="home.can_write" class="card p-4">
          <div class="mb-3 text-sm font-semibold text-navy">{{ L('Upload a bank deposit slip', 'ব্যাংক জমার স্লিপ আপলোড') }}</div>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div><label class="label">{{ L('Amount (৳)', 'টাকার পরিমাণ') }}</label><input v-model="slip.amount" type="number" inputmode="numeric" class="input" /></div>
            <div><label class="label">{{ L('Deposit date', 'জমার তারিখ') }}</label><input v-model="slip.deposit_date" type="date" class="input" /></div>
            <div><label class="label">{{ L('Bank & branch', 'ব্যাংক ও শাখা') }}</label><input v-model="slip.bank" class="input" placeholder="Islami Bank, Agrabad" /></div>
            <div><label class="label">{{ L('Slip / transaction no.', 'স্লিপ / লেনদেন নং') }}</label><input v-model="slip.reference" class="input" /></div>
            <div class="sm:col-span-2"><label class="label">{{ L('Photo of the slip (JPG/PNG/PDF, max 2 MB)', 'স্লিপের ছবি (সর্বোচ্চ ২ এমবি)') }}</label><input type="file" accept="image/*,application/pdf" capture="environment" class="input" @change="pick" />
              <img v-if="slip.image.startsWith('data:image')" :src="slip.image" class="mt-2 max-h-40 rounded border" alt="Slip preview" /></div>
          </div>
          <button class="btn-primary mt-3 w-full sm:w-auto" :disabled="busy || !slip.image || !slip.amount" @click="upload">{{ L('Submit for verification', 'যাচাইয়ের জন্য জমা দিন') }}</button>
        </div>
        <div class="card overflow-hidden">
          <div class="card-h">{{ L('My uploaded slips', 'আমার স্লিপ') }}</div>
          <div v-for="s in deps.slips" :key="s.id" class="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm last:border-0">
            <div><div class="font-medium">{{ tk(s.amount) }} · {{ s.bank }}</div><div class="text-xs text-slate-500">{{ s.reference }} · {{ date(s.deposit_date) }} · {{ s.receipt_no }}</div></div>
            <div class="flex items-center gap-2"><Chip :s="s.status" /><button class="btn-ghost btn-sm" @click="showSlip(s)">{{ L('View', 'দেখুন') }}</button></div>
          </div>
          <div v-if="!deps.slips.length" class="p-6 text-center text-sm text-slate-400">{{ L('No slips uploaded.', 'কোনো স্লিপ নেই।') }}</div>
        </div>
        <div class="card overflow-x-auto"><div class="card-h">{{ L('All payments', 'সব জমা') }}</div>
          <table class="tbl"><tbody><tr v-for="r in deps.receipts" :key="r.no"><td>{{ date(r.date) }}</td><td>{{ r.no }}<div class="text-xs text-slate-400">{{ r.bank || r.mode }}</div></td><td class="num">{{ tk(r.amount) }}</td><td><Chip :s="r.status" /></td></tr></tbody></table></div>
      </div>

      <!-- Points -->
      <div v-else-if="tab === 'points' && pts" class="space-y-3">
        <div class="card flex items-center justify-between p-4"><div><div class="text-xs text-slate-500">{{ L('Available points', 'ব্যবহারযোগ্য পয়েন্ট') }}</div><div class="text-3xl font-semibold text-molten">{{ num(pts.available) }}</div></div><div class="text-right text-xs text-slate-500">{{ L('earned', 'অর্জিত') }} {{ num(pts.earned) }}<br />{{ L('redeemed', 'ব্যবহৃত') }} {{ num(pts.redeemed) }}</div></div>
        <div v-for="s in pts.schemes" :key="s.id" class="card p-4 text-sm">
          <div class="flex justify-between"><b class="text-navy">{{ s.name }}</b><Chip :s="s.status === 'active' ? 'approved' : s.status" :label="s.status" /></div>
          <div class="text-xs text-slate-500">{{ date(s.valid_from) }} – {{ date(s.valid_to) }} · {{ s.points_per_mt }} pts/MT · {{ Array.isArray(s.sizes) ? s.sizes.join(', ') + ' mm' : L('all sizes', 'সব সাইজ') }}</div>
          <div class="mt-2 h-2 overflow-hidden rounded bg-slate-100"><div class="h-full bg-molten" :style="{ width: Math.min(100, s.min_mt ? (s.lifted_mt / s.min_mt) * 100 : 100) + '%' }" /></div>
          <div class="mt-1 flex justify-between text-xs"><span>{{ num(s.lifted_mt, 1) }} MT{{ s.min_mt ? ` / ${s.min_mt} MT slab` : '' }}</span><span><b>{{ num(s.points) }}</b> pts{{ s.to_slab_mt ? ` · ${num(s.to_slab_mt, 1)} MT to bonus ${num(s.bonus_points)}` : s.slab_met ? ' · bonus earned ✓' : '' }}</span></div>
        </div>
        <div v-if="home.can_write" class="card flex flex-wrap items-end gap-2 p-4">
          <div><label class="label">{{ L('Points', 'পয়েন্ট') }}</label><input v-model="redeem.points" type="number" class="input w-28" /></div>
          <div class="flex-1"><label class="label">{{ L('Gift / item', 'উপহার') }}</label><input v-model="redeem.item" class="input" /></div>
          <button class="btn-navy" @click="doRedeem">{{ L('Redeem', 'ব্যবহার করুন') }}</button>
        </div>
        <div v-for="r in pts.redemptions" :key="r.id" class="flex justify-between px-1 text-xs text-slate-500"><span>{{ date(r.created_at) }} · {{ r.item }} · {{ num(r.points) }} pts</span><Chip :s="r.status" /></div>
      </div>

      <!-- Complaints -->
      <div v-else-if="tab === 'help'" class="space-y-4">
        <div v-if="home.can_write" class="card p-4">
          <div class="mb-3 text-sm font-semibold text-navy">{{ L('Report a problem', 'অভিযোগ জানান') }}</div>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div><label class="label">{{ L('Category', 'ধরন') }}</label><select v-model="cmp.category" class="input"><option value="Quality">{{ L('Quality', 'মান') }}</option><option value="Weight">{{ L('Weight', 'ওজন') }}</option><option value="Delivery">{{ L('Delivery', 'ডেলিভারি') }}</option><option value="Behaviour">{{ L('Behaviour', 'আচরণ') }}</option></select></div>
            <div><label class="label">{{ L('Truck / dispatch (optional)', 'ট্রাক (ঐচ্ছিক)') }}</label><select v-model="cmp.dispatch_id" class="input"><option value="">—</option><option v-for="d in myDispatches" :key="d.id" :value="d.id">{{ d.no }} · {{ d.vehicle_no }} · {{ date(d.date) }}</option></select></div>
            <div class="sm:col-span-2"><label class="label">{{ L('Subject', 'বিষয়') }}</label><input v-model="cmp.subject" class="input" /></div>
            <div><label class="label">{{ L('Bundle no. (optional)', 'বান্ডেল নং') }}</label><input v-model="cmp.bundle_no" class="input" /></div>
            <div class="sm:col-span-2"><label class="label">{{ L('Details', 'বিস্তারিত') }}</label><textarea v-model="cmp.description" class="input" rows="3" /></div>
          </div>
          <button class="btn-primary mt-3" @click="sendComplaint">{{ L('Submit', 'জমা দিন') }}</button>
        </div>
        <div class="card overflow-hidden">
          <div v-for="c in complaints" :key="c.id" class="border-b border-slate-100 px-4 py-3 text-sm last:border-0">
            <div class="flex items-center justify-between"><b>{{ c.no }} · {{ c.subject }}</b><Chip :s="c.status === 'closed' ? 'completed' : c.status" :label="human(c.status)" /></div>
            <div class="text-xs text-slate-500">{{ c.category }} · {{ date(c.created_at) }} · {{ L('due', 'নির্ধারিত') }} {{ date(c.sla_due) }}</div>
            <div v-if="c.resolution" class="mt-1 text-xs text-ok">{{ c.resolution }}</div>
          </div>
          <div v-if="!complaints.length" class="p-6 text-center text-sm text-slate-400">{{ L('No complaints.', 'কোনো অভিযোগ নেই।') }}</div>
        </div>
      </div>
    </template>
  </div>
  <div v-if="viewImg" class="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" @click="viewImg = ''">
    <img v-if="viewImg.startsWith('data:image')" :src="viewImg" class="max-h-full max-w-full rounded" alt="Deposit slip" />
    <a v-else :href="viewImg" download="slip.pdf" class="btn-primary">Download PDF</a>
  </div>
</template>
