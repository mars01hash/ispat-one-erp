<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api, ApiError } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, date, tk, tkShort } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const tab = ref<'dos' | 'prices' | 'atp'>('dos');
const dos = ref<any[]>([]);
const status = ref('');
const prices = ref<any>(null);
const atp = ref<any[]>([]);
async function load() {
  dos.value = await api.get(`/sales/dos${status.value ? '?status=' + status.value : ''}`);
  atp.value = await api.get('/sales/atp');
}
onMounted(load);
watch(status, load);
watch(tab, async (v) => { if (v === 'prices') prices.value = await api.get('/sales/prices'); });
const vat = computed(() => +(store.meta?.settings?.vat_rate_pct ?? 0));

const detail = ref<any>(null);
const open = async (o: any) => (detail.value = await api.get(`/sales/dos/${o.id}`));
async function cancel(o: any) {
  await api.post(`/sales/dos/${o.id}/cancel`);
  toast(`${o.no} cancelled`);
  detail.value = null;
  load();
}

// New DO
const show = ref(false);
const f = ref<any>({ customer_id: '', lines: [], remarks: '' });
const credit = ref<any>(null);
const priceRows = ref<any[]>([]);
const custQ = ref('');
const needReason = ref(false);
const reason = ref('');
async function openNew() {
  priceRows.value = (await api.get('/sales/prices')).matrix;
  f.value = { customer_id: '', lines: priceRows.value.map((p: any) => ({ product_id: p.product_id, size_mm: p.size_mm, qty_mt: '' })), remarks: '' };
  credit.value = null;
  custQ.value = '';
  needReason.value = false;
  reason.value = '';
  show.value = true;
}
const customer = computed(() => store.meta?.customers?.find((c: any) => c.id === f.value.customer_id));
const custOptions = computed(() => {
  const q = custQ.value.toLowerCase();
  return (store.meta?.customers ?? []).filter((c: any) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)).slice(0, 40);
});
watch(() => f.value.customer_id, async (id) => { credit.value = id ? await api.get(`/sales/credit/${id}`) : null; });
const rate = (l: any) => (customer.value ? priceRows.value.find((p) => p.product_id === l.product_id)?.prices[customer.value.zone] : null);
const atpOf = (size: number) => atp.value.find((a) => a.size_mm === size);
const total = computed(() => f.value.lines.reduce((s: number, l: any) => s + (+l.qty_mt || 0) * (rate(l) || 0), 0));
const totalMt = computed(() => f.value.lines.reduce((s: number, l: any) => s + (+l.qty_mt || 0), 0));
const withVat = computed(() => total.value * (1 + vat.value / 100));
async function submit() {
  try {
    const r = await api.post('/sales/dos', { customer_id: f.value.customer_id, lines: f.value.lines.filter((l: any) => +l.qty_mt > 0), remarks: f.value.remarks, credit_reason: needReason.value ? reason.value : undefined }, { quiet: true });
    toast(r.status === 'approved' ? `${r.no} issued — SMS sent to dealer` : `${r.no} sent to Head of Sales for credit override`, r.status === 'approved' ? 'ok' : 'info');
    r.warnings?.forEach((w: string) => toast(w, 'info'));
    show.value = false;
    load();
  } catch (e) {
    if (e instanceof ApiError && e.code === 'CREDIT') { needReason.value = true; toast(e.message, 'error'); }
    else if (e instanceof ApiError) toast(e.message, 'error');
  }
}

// Price publishing
const canPublish = computed(() => ['admin', 'sales_head', 'md'].includes(store.user?.role ?? ''));
const bump = ref(500);
async function publish() {
  const items = prices.value.matrix.flatMap((p: any) => Object.entries(p.prices).map(([zone, v]) => ({ product_id: p.product_id, zone, price_per_mt: (v as number) + bump.value })));
  const r = await api.post('/sales/prices', { items });
  toast(`New prices effective now. SMS/app notification queued to ${r.notified} dealers.`);
  prices.value = await api.get('/sales/prices');
}
</script>

<template>
  <PageHead :title="t('DO Desk')" :sub="`Delivery orders are issued against verified payment or available credit. VAT ${vat}% (configurable rule table).`">
    <button v-if="can('sales', 'w')" class="btn-primary" @click="openNew">+ {{ t('New DO') }}</button>
  </PageHead>

  <div class="tabs mb-4">
    <span :class="['tab', tab === 'dos' && 'active']" @click="tab = 'dos'">{{ t('Delivery orders') }}</span>
    <span :class="['tab', tab === 'atp' && 'active']" @click="tab = 'atp'">{{ t('Stock availability') }}</span>
    <span :class="['tab', tab === 'prices' && 'active']" @click="tab = 'prices'">{{ t('Price list') }}</span>
  </div>

  <div v-if="tab === 'dos'">
    <select v-model="status" class="input mb-3 w-auto"><option value="">All</option><option value="approved">Approved</option><option value="partially_lifted">Partially lifted</option><option value="pending_approval">Pending approval</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>DO</th><th>Date</th><th>Customer</th><th>Zone</th><th class="num">Qty MT</th><th class="num">Lifted MT</th><th class="num">Value (ex-VAT)</th><th>Valid until</th><th>Status</th></tr></thead>
        <tbody>
          <tr v-for="o in dos" :key="o.id" class="cursor-pointer" @click="open(o)">
            <td class="font-medium text-navy">{{ o.no }}</td><td>{{ date(o.date) }}</td><td>{{ o.customer_name }}</td><td>{{ o.zone }}</td>
            <td class="num">{{ num(o.total_mt, 2) }}</td><td class="num">{{ num(o.lifted_mt, 2) }}</td><td class="num">{{ tk(o.total_amount) }}</td><td>{{ date(o.valid_until) }}</td>
            <td><Chip :s="o.status" /><span v-if="o.credit_override" class="ml-1 text-xs text-amber-700" title="Issued on credit override">⚑</span></td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>

  <div v-else-if="tab === 'atp'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Size</th><th class="num">Released MT</th><th class="num">On QC hold MT</th><th class="num">Open DO MT</th><th class="num">Free to promise MT</th></tr></thead>
      <tbody>
        <tr v-for="a in atp" :key="a.size_mm">
          <td>{{ a.name }}</td><td class="num">{{ num(a.released_mt, 1) }}</td><td class="num">{{ num(a.qc_hold_mt, 1) }}</td><td class="num">{{ num(a.open_do_mt, 1) }}</td>
          <td :class="['num font-semibold', a.released_mt - a.open_do_mt < 0 ? 'text-bad' : 'text-ok']">{{ num(a.released_mt - a.open_do_mt, 1) }}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-else-if="prices">
    <div v-if="canPublish" class="card mb-4 flex flex-wrap items-center gap-3 p-4 text-sm">
      Change all prices by <input v-model.number="bump" type="number" step="500" class="input w-28" /> BDT/MT
      <button class="btn-primary" @click="publish">Publish &amp; notify dealers</button>
      <span class="text-slate-500">Takes effect immediately; history is kept.</span>
    </div>
    <div class="card overflow-x-auto">
      <div class="card-h">Current price per MT (ex-VAT, delivered price includes zone freight)</div>
      <table class="tbl">
        <thead><tr><th>Size</th><th v-for="z in prices.zones" :key="z.code" class="num">{{ store.lang === 'bn' ? z.name_bn : z.name }}</th></tr></thead>
        <tbody><tr v-for="p in prices.matrix" :key="p.product_id"><td>{{ p.size_mm }} mm</td><td v-for="z in prices.zones" :key="z.code" class="num">{{ num(p.prices[z.code]) }}</td></tr></tbody>
      </table>
    </div>
  </div>

  <Modal v-if="detail" :title="detail.no" @close="detail = null">
    <div class="mb-3 text-sm">{{ detail.customer_name }} · {{ detail.district }} · <Chip :s="detail.status" /></div>
    <table class="tbl"><thead><tr><th>Size</th><th class="num">Qty</th><th class="num">Lifted</th><th class="num">Rate</th></tr></thead>
      <tbody><tr v-for="l in detail.lines" :key="l.id"><td>{{ l.name }}</td><td class="num">{{ num(l.qty_mt, 2) }}</td><td class="num">{{ num(l.lifted_mt, 3) }}</td><td class="num">{{ tk(l.rate_per_mt) }}</td></tr></tbody>
    </table>
    <div v-if="detail.dispatches.length" class="mt-3 space-y-1 text-sm">
      <div v-for="d in detail.dispatches" :key="d.id" class="flex justify-between"><span>{{ d.no }} · {{ d.vehicle_no }}</span><span><Chip :s="d.status" /> <RouterLink v-if="d.status === 'completed'" :to="`/print/dispatch/${d.id}`" target="_blank" class="ml-2 text-molten">Documents</RouterLink></span></div>
    </div>
    <template v-if="can('sales', 'w') && ['approved', 'pending_approval'].includes(detail.status)" #footer><button class="btn-bad" @click="cancel(detail)">Cancel DO</button></template>
  </Modal>

  <Modal v-if="show" :title="t('New DO')" wide @close="show = false">
    <div class="grid gap-4 md:grid-cols-[1fr_280px]">
      <div>
        <label class="label">Customer</label>
        <input v-model="custQ" class="input mb-1" placeholder="Search dealer / project…" />
        <select v-model.number="f.customer_id" class="input" size="5">
          <option v-for="c in custOptions" :key="c.id" :value="c.id" :disabled="c.blocked">{{ c.code }} · {{ c.name }} ({{ c.zone }})</option>
        </select>
        <table v-if="customer" class="tbl mt-4">
          <thead><tr><th>Size</th><th class="num">Free MT</th><th class="num">Rate</th><th>Qty MT</th><th class="num">Value</th></tr></thead>
          <tbody>
            <tr v-for="l in f.lines" :key="l.product_id">
              <td>{{ l.size_mm }} mm</td>
              <td :class="['num', (atpOf(l.size_mm)?.released_mt ?? 0) - (atpOf(l.size_mm)?.open_do_mt ?? 0) < (+l.qty_mt || 0) ? 'text-bad' : 'text-slate-500']">{{ num((atpOf(l.size_mm)?.released_mt ?? 0) - (atpOf(l.size_mm)?.open_do_mt ?? 0), 1) }}</td>
              <td class="num">{{ num(rate(l)) }}</td>
              <td><input v-model="l.qty_mt" type="number" step="0.5" min="0" class="input w-24 py-1" /></td>
              <td class="num">{{ +l.qty_mt ? tk(+l.qty_mt * rate(l)) : '' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="credit" class="space-y-2 self-start rounded-lg bg-slate-50 p-4 text-sm">
        <div class="font-semibold text-navy">Credit position</div>
        <div class="flex justify-between"><span>Credit limit</span><b>{{ tkShort(credit.credit_limit) }}</b></div>
        <div class="flex justify-between"><span>Ledger balance</span><b :class="credit.balance < 0 ? 'text-ok' : ''">{{ credit.balance < 0 ? 'Adv ' + tkShort(-credit.balance) : tkShort(credit.balance) }}</b></div>
        <div class="flex justify-between"><span>Open DOs (incl. VAT)</span><b>{{ tkShort(credit.open_do) }}</b></div>
        <div class="flex justify-between"><span>Overdue</span><b :class="credit.overdue > 0 ? 'text-bad' : ''">{{ tkShort(credit.overdue) }}</b></div>
        <div class="flex justify-between border-t pt-2"><span>Available</span><b :class="credit.available < withVat ? 'text-bad' : 'text-ok'">{{ tkShort(credit.available) }}</b></div>
        <div class="flex justify-between border-t pt-2"><span>This DO {{ num(totalMt, 1) }} MT + VAT</span><b>{{ tkShort(withVat) }}</b></div>
        <div v-if="withVat > credit.available" class="rounded bg-bad/10 p-2 text-xs text-bad">Exceeds available credit — needs a deposit or a credit override by the Head of Sales.</div>
      </div>
    </div>
    <div v-if="needReason" class="mt-4"><label class="label">Reason for credit override request</label><textarea v-model="reason" class="input" rows="2" /></div>
    <template #footer>
      <button class="btn-ghost" @click="show = false">{{ t('Cancel') }}</button>
      <button class="btn-primary" :disabled="!f.customer_id || !totalMt || (needReason && reason.length < 5)" @click="submit">{{ needReason ? 'Request credit override' : 'Issue DO' }}</button>
    </template>
  </Modal>
</template>
