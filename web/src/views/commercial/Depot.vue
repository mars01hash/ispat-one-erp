<script setup lang="ts">
// Module 33 — Depot & counter sales: POS, day-end cash closing, factory transfers (Mushak 6.5), replenishment, depot P&L.
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, tkShort, date, time, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import BarChart from '../../components/BarChart.vue';

type Tab = 'pos' | 'day' | 'transfers' | 'replenish' | 'pnl';
const tab = ref<Tab>('pos');
const w = computed(() => can('depot', 'w'));
const isDepotUser = computed(() => store.user?.role === 'depot');
const depots = ref<any[]>([]);
const depotId = ref<number | null>(null);
const depot = computed(() => depots.value.find((d) => d.id === depotId.value));
const catalog = ref<any[]>([]);
const day = ref<any>(null);
const transfers = ref<any[]>([]), replen = ref<any[]>([]), pnl = ref<any[]>([]), closings = ref<any[]>([]), trend = ref<any[]>([]);
const MODES = ['Cash', 'Card', 'bKash', 'Nagad', 'Rocket', 'Bank transfer'];
const vat = computed(() => Number(store.meta?.settings?.vat_rate_pct ?? 15));
const cutCharge = 10;

async function loadAll() {
  depots.value = await api.get('/depot/depots');
  if (!depotId.value && depots.value.length) depotId.value = depots.value[0].id;
  [transfers.value, replen.value, pnl.value, closings.value, trend.value] = await Promise.all([api.get('/depot/transfers'), api.get('/depot/replenishment'), api.get('/depot/pnl'), api.get('/depot/closings'), api.get('/depot/trend')]);
  await loadDepot();
}
async function loadDepot() {
  if (!depotId.value) return;
  [catalog.value, day.value] = await Promise.all([api.get(`/depot/${depotId.value}/catalog`), api.get(`/depot/${depotId.value}/day`)]);
}
onMounted(loadAll);
watch(depotId, () => { cart.value = []; loadDepot(); });

/* ── POS ── */
const cart = ref<any[]>([]);
const pay = ref<any>({ mode: 'Cash', pay_ref: '', customer: '', phone: '', bin: '', cuts: 0, discount: 0, tendered: '' });
const lineKg = (l: any) => (l.unit === 'bundle' ? l.p.bundle_kg * l.qty : l.unit === 'piece' ? l.p.piece_kg * l.qty : l.qty) || 0;
function addToCart(p: any) {
  const ex = cart.value.find((l) => l.p.id === p.id && l.unit === 'piece');
  if (ex) ex.qty++;
  else cart.value.push({ p, unit: 'piece', qty: 10 });
}
const cartKgBy = (pidv: number) => cart.value.filter((l) => l.p.id === pidv).reduce((a, l) => a + lineKg(l), 0);
const subtotal = computed(() => cart.value.reduce((a, l) => a + Math.round(lineKg(l) * l.p.rate_per_kg * 100) / 100, 0));
const taxable = computed(() => subtotal.value + (pay.value.cuts || 0) * cutCharge - (pay.value.discount || 0));
const vatAmt = computed(() => Math.round(taxable.value * vat.value) / 100);
const total = computed(() => Math.round(taxable.value + vatAmt.value));
const overStock = computed(() => cart.value.some((l) => cartKgBy(l.p.id) > l.p.stock_kg + 0.001));
const change = computed(() => (pay.value.mode === 'Cash' && pay.value.tendered ? pay.value.tendered - total.value : 0));
const canSell = computed(() => w.value && cart.value.length && !overStock.value && !depot.value?.closed_today && (pay.value.mode === 'Cash' || pay.value.pay_ref) && (pay.value.mode !== 'Cash' || !pay.value.tendered || change.value >= 0));
const lastSale = ref<any>(null);
async function sell() {
  const r = await api.post('/depot/sales', { depot_id: depotId.value, ...pay.value, tendered: pay.value.tendered || undefined, lines: cart.value.map((l) => ({ product_id: l.p.id, unit: l.unit, qty: l.qty })) });
  lastSale.value = r;
  toast(`${r.no} · ${tk(r.total)} received`);
  cart.value = [];
  pay.value = { mode: 'Cash', pay_ref: '', customer: '', phone: '', bin: '', cuts: 0, discount: 0, tendered: '' };
  await Promise.all([loadDepot(), api.get('/depot/depots').then((d) => (depots.value = d))]);
}
const printReceipt = (id: number) => window.open(`/print/depot-receipt/${id}`, '_blank');
async function voidSale(s: any) {
  const reason = prompt(`Void ${s.no}? Reason:`);
  if (!reason) return;
  await api.post(`/depot/sales/${s.id}/void`, { reason });
  toast('Sale voided, stock restored');
  loadDepot();
}

/* ── Day-end ── */
const close = ref<any>({ counted_cash: '', bank_deposit: 0, deposit_ref: '', reason: '' });
const expectedTill = computed(() => (day.value ? day.value.opening + day.value.sales.cash - day.value.cash_expenses : 0));
const variance = computed(() => (close.value.counted_cash === '' ? 0 : close.value.counted_cash - expectedTill.value));
async function closeDay() {
  await api.post('/depot/closings', { depot_id: depotId.value, date: day.value.date, ...close.value });
  toast(`Cash closed for ${date(day.value.date)}`);
  close.value = { counted_cash: '', bank_deposit: 0, deposit_ref: '', reason: '' };
  loadAll();
}
const exp = ref<any>(null);
async function saveExp() { await api.post('/depot/expenses', { depot_id: depotId.value, ...exp.value }); toast('Expense recorded'); exp.value = null; loadDepot(); }
const viewDate = ref('');
async function loadDay() { day.value = await api.get(`/depot/${depotId.value}/day${viewDate.value ? '?date=' + viewDate.value : ''}`); }

/* ── Transfers ── */
const trf = ref<any>(null);
function newTransfer(prefill?: any[]) {
  trf.value = { depot_id: depotId.value, vehicle_no: '', driver: '', freight: 0, lines: (store.meta?.products ?? []).map((p: any) => ({ product_id: p.id, name: p.name, bundles: prefill?.find((x) => x.product_id === p.id)?.suggest_bundles ?? 0 })) };
}
async function saveTransfer() {
  const r = await api.post('/depot/transfers', { ...trf.value, lines: trf.value.lines.filter((l: any) => l.bundles > 0) });
  toast(`Challan ${r.no} issued`);
  trf.value = null;
  loadAll();
}
const recv = ref<any>(null);
function openRecv(t: any) { recv.value = { t, received: Object.fromEntries(t.lines.map((l: any) => [l.id, l.kg_sent])) }; }
async function saveRecv() { await api.post(`/depot/transfers/${recv.value.t.id}/receive`, { received: recv.value.received }); toast('Transfer received into depot stock'); recv.value = null; loadAll(); }
const depotReplen = computed(() => replen.value.filter((r) => r.depot_id === depotId.value));
const pnlTot = computed(() => pnl.value.reduce((a, r) => ({ revenue: a.revenue + r.revenue, net: a.net + r.net_profit }), { revenue: 0, net: 0 }));
</script>

<template>
  <PageHead title="Depots & Counter Sales" sub="Depot stock from factory transfers (Mushak 6.5), quick POS with instant Mushak 6.3 receipt, day-end cash closing, replenishment and depot P&L.">
    <select v-if="depots.length" v-model.number="depotId" class="input w-auto"><option v-for="d in depots" :key="d.id" :value="d.id">{{ d.name }}</option></select>
  </PageHead>

  <div v-if="!depots.length" class="card py-12 text-center text-slate-400">No depot is assigned to you.</div>
  <template v-else>
    <div v-if="depot" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Kpi label="Today's sales" :value="tk(depot.today_sales)" :sub="`${depot.today_count} receipt(s)`" tone="accent" />
      <Kpi label="Cash today" :value="tk(day?.sales.cash)" :sub="`digital ${tk(day?.sales.non_cash)}`" />
      <Kpi label="Day status" :value="depot.closed_today ? 'Closed' : 'Open'" :tone="depot.closed_today ? 'ok' : undefined" />
      <Kpi label="Unclosed past days" :value="num(depot.unclosed_days.length)" :tone="depot.unclosed_days.length ? 'bad' : 'ok'" />
      <Kpi label="Lines to replenish" :value="num(depotReplen.filter((r) => r.suggest_bundles).length)" :tone="depotReplen.some((r) => r.suggest_bundles) ? 'warn' : 'ok'" />
      <Kpi label="30-day net (all depots)" :value="tkShort(pnlTot.net)" :sub="`revenue ${tkShort(pnlTot.revenue)}`" :tone="pnlTot.net >= 0 ? 'ok' : 'bad'" />
    </div>
    <div class="tabs mb-4 overflow-x-auto">
      <span v-for="[k, l] in ([['pos', 'Counter sale (POS)'], ['day', 'Day & cash closing'], ['transfers', 'Transfers'], ['replenish', 'Replenishment'], ['pnl', 'Depot P&L']] as [Tab, string][])" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span>
    </div>

    <!-- POS -->
    <div v-if="tab === 'pos'" class="grid gap-4 lg:grid-cols-5">
      <div class="lg:col-span-3">
        <div v-if="depot?.closed_today" class="mb-3 rounded-lg bg-warn/15 px-3 py-2 text-sm text-amber-800">Today's cash is closed at this depot — no more sales today.</div>
        <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
          <button v-for="p in catalog" :key="p.id" :disabled="!w || p.stock_kg <= 0" class="card p-3 text-left transition hover:border-molten disabled:opacity-40" @click="addToCart(p)">
            <div class="text-lg font-semibold text-navy">{{ p.size_mm }} mm</div>
            <div class="text-sm font-medium text-molten">{{ tk(p.rate_per_kg, 2) }}/kg</div>
            <div class="mt-1 text-[11px] text-slate-500">pc {{ num(p.piece_kg, 2) }} kg · bdl {{ num(p.bundle_kg / 1000, 2) }} MT</div>
            <div :class="['text-[11px]', p.stock_kg < p.bundle_kg ? 'text-bad' : 'text-slate-500']">stock {{ num(p.stock_kg / 1000, 2) }} MT</div>
          </button>
          <div v-if="!catalog.length" class="col-span-full py-8 text-center text-slate-400">No products.</div>
        </div>
      </div>
      <div class="card lg:col-span-2">
        <div class="card-h">Cart <span v-if="cart.length" class="text-xs font-normal text-slate-400">{{ num(cart.reduce((a, l) => a + lineKg(l), 0), 1) }} kg</span></div>
        <div class="p-3">
          <div v-if="!cart.length" class="py-6 text-center text-sm text-slate-400">Tap a size to add it.</div>
          <div v-for="(l, i) in cart" :key="i" class="mb-2 flex items-center gap-2 text-sm">
            <span class="w-14 font-medium">{{ l.p.size_mm }} mm</span>
            <select v-model="l.unit" class="input w-24 px-2 py-1"><option value="piece">piece</option><option value="bundle">bundle</option><option value="kg">kg</option></select>
            <input v-model.number="l.qty" type="number" min="0" class="input w-20 px-2 py-1" />
            <span :class="['flex-1 text-right tabular-nums', cartKgBy(l.p.id) > l.p.stock_kg ? 'text-bad' : '']">{{ num(lineKg(l), 1) }} kg<br /><span class="text-xs">{{ tk(lineKg(l) * l.p.rate_per_kg) }}</span></span>
            <button class="text-slate-400 hover:text-bad" @click="cart.splice(i, 1)">✕</button>
          </div>
          <div v-if="overStock" class="mb-2 text-xs text-bad">Quantity exceeds depot stock.</div>
          <div class="mt-3 grid grid-cols-2 gap-2">
            <div><label class="label">Cuts (cut-to-length, ৳{{ cutCharge }}/cut)</label><input v-model.number="pay.cuts" type="number" min="0" class="input" /></div>
            <div><label class="label">Discount ৳ (max 2%)</label><input v-model.number="pay.discount" type="number" min="0" class="input" /></div>
            <div><label class="label">Customer</label><input v-model="pay.customer" class="input" placeholder="Walk-in customer" /></div>
            <div><label class="label">Mobile (SMS receipt)</label><input v-model="pay.phone" class="input" /></div>
          </div>
          <div class="mt-3 flex flex-wrap gap-1">
            <button v-for="m in MODES" :key="m" :class="['rounded-lg border px-2.5 py-1 text-xs font-medium', pay.mode === m ? 'border-molten bg-molten/10 text-molten' : 'border-slate-300 text-slate-600']" @click="pay.mode = m">{{ m }}</button>
          </div>
          <div class="mt-2 grid grid-cols-2 gap-2">
            <div v-if="pay.mode !== 'Cash'" class="col-span-2"><label class="label">{{ pay.mode }} transaction ID</label><input v-model="pay.pay_ref" class="input" /></div>
            <div v-else><label class="label">Cash tendered</label><input v-model.number="pay.tendered" type="number" class="input" /></div>
            <div v-if="pay.mode === 'Cash' && pay.tendered" class="self-end pb-2 text-sm">Change <b :class="change < 0 ? 'text-bad' : ''">{{ tk(change) }}</b></div>
          </div>
          <table class="mt-3 w-full text-sm">
            <tbody>
              <tr><td class="text-slate-500">Goods</td><td class="text-right tabular-nums">{{ tk(subtotal, 2) }}</td></tr>
              <tr v-if="pay.cuts"><td class="text-slate-500">Cutting</td><td class="text-right tabular-nums">{{ tk(pay.cuts * cutCharge) }}</td></tr>
              <tr v-if="pay.discount"><td class="text-slate-500">Discount</td><td class="text-right tabular-nums">−{{ tk(pay.discount) }}</td></tr>
              <tr><td class="text-slate-500">VAT {{ vat }}%</td><td class="text-right tabular-nums">{{ tk(vatAmt, 2) }}</td></tr>
              <tr class="text-lg font-semibold text-navy"><td>Total</td><td class="text-right tabular-nums">{{ tk(total) }}</td></tr>
            </tbody>
          </table>
          <button class="btn-primary mt-3 w-full" :disabled="!canSell" @click="sell">Receive {{ tk(total) }} &amp; issue receipt</button>
          <div v-if="lastSale" class="mt-3 flex items-center justify-between rounded-lg bg-ok/10 px-3 py-2 text-sm text-ok">
            <span>{{ lastSale.no }} · {{ tk(lastSale.total) }}<span v-if="lastSale.change_due"> · change {{ tk(lastSale.change_due) }}</span></span>
            <button class="btn-ghost btn-sm" @click="printReceipt(lastSale.id)">Print Mushak 6.3</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Day -->
    <div v-if="tab === 'day' && day" class="grid gap-4 lg:grid-cols-3">
      <div class="card lg:col-span-2">
        <div class="card-h">
          <span>Receipts · {{ date(day.date) }}</span>
          <span class="flex items-center gap-2"><input v-model="viewDate" type="date" class="input w-auto px-2 py-1 text-xs" @change="loadDay" /><button v-if="w && !day.closing" class="btn-ghost btn-sm" @click="exp = { head: 'Loading / unloading', amount: '', paid_from: 'Cash', note: '', date: day.date }">+ Expense</button></span>
        </div>
        <div class="overflow-x-auto">
          <table class="tbl">
            <thead><tr><th>Receipt</th><th>Time</th><th>Customer</th><th>Mode</th><th class="num">Total</th><th></th></tr></thead>
            <tbody>
              <tr v-for="s in day.sales" :key="s.id" :class="s.status === 'void' ? 'text-slate-400 line-through' : ''">
                <td class="font-medium">{{ s.no }}</td><td>{{ time(s.ts) }}</td><td>{{ s.customer }}</td><td>{{ s.mode }}<span v-if="s.pay_ref" class="text-xs text-slate-400"> {{ s.pay_ref }}</span></td><td class="num">{{ tk(s.total) }}</td>
                <td class="whitespace-nowrap"><button class="text-xs text-molten" @click="printReceipt(s.id)">Print</button>
                  <button v-if="w && s.status === 'paid' && !day.closing && day.date === store.meta?.today" class="ml-2 text-xs text-bad" @click="voidSale(s)">Void</button></td>
              </tr>
              <tr v-if="!day.sales.length"><td colspan="6" class="py-6 text-center text-slate-400">No sales on this day.</td></tr>
            </tbody>
          </table>
          <table v-if="day.expenses_list.length" class="tbl"><thead><tr><th>Expense</th><th>Paid from</th><th>Note</th><th class="num">Amount</th></tr></thead>
            <tbody><tr v-for="e in day.expenses_list" :key="e.id"><td>{{ e.head }}</td><td>{{ e.paid_from }}</td><td>{{ e.note }}</td><td class="num">{{ tk(e.amount) }}</td></tr></tbody></table>
        </div>
      </div>
      <div class="card p-4">
        <div class="mb-2 text-sm font-semibold text-navy">Cash closing — {{ date(day.date) }}</div>
        <table class="w-full text-sm"><tbody>
          <tr><td class="text-slate-500">Opening cash (float)</td><td class="text-right tabular-nums">{{ tk(day.opening) }}</td></tr>
          <tr><td class="text-slate-500">+ Cash sales</td><td class="text-right tabular-nums">{{ tk(day.sales.cash) }}</td></tr>
          <tr><td class="text-slate-500">− Cash expenses</td><td class="text-right tabular-nums">{{ tk(day.cash_expenses) }}</td></tr>
          <tr class="font-semibold"><td>Expected in till</td><td class="text-right tabular-nums">{{ tk(expectedTill) }}</td></tr>
          <tr v-for="m in day.by_mode.filter((x: any) => x.mode !== 'Cash')" :key="m.mode"><td class="text-xs text-slate-400">{{ m.mode }} ({{ m.n }}) — settles to bank</td><td class="text-right text-xs tabular-nums text-slate-400">{{ tk(m.total) }}</td></tr>
        </tbody></table>
        <div v-if="day.closing" class="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
          Closed by {{ day.closing.closed_by }} · counted {{ tk(day.closing.counted_cash) }} · deposited {{ tk(day.closing.bank_deposit) }} ({{ day.closing.deposit_ref ?? '—' }})
          <div :class="day.closing.variance < 0 ? 'text-bad' : day.closing.variance > 0 ? 'text-amber-700' : 'text-ok'">Variance {{ tk(day.closing.variance) }} {{ day.closing.reason ? '— ' + day.closing.reason : '' }}</div>
        </div>
        <div v-else-if="w" class="mt-3 space-y-2">
          <div><label class="label">Cash counted in till</label><input v-model.number="close.counted_cash" type="number" class="input" /></div>
          <div v-if="close.counted_cash !== ''" :class="['text-sm font-medium', Math.abs(variance) > 500 ? 'text-bad' : variance ? 'text-amber-700' : 'text-ok']">Variance {{ tk(variance) }}</div>
          <div><label class="label">Bank deposit</label><input v-model.number="close.bank_deposit" type="number" class="input" /></div>
          <div v-if="close.bank_deposit > 0"><label class="label">Deposit slip no</label><input v-model="close.deposit_ref" class="input" /></div>
          <div v-if="Math.abs(variance) > 500"><label class="label">Variance reason (required above ৳500)</label><input v-model="close.reason" class="input" /></div>
          <button class="btn-navy w-full" :disabled="close.counted_cash === ''" @click="closeDay">Close day &amp; post to ledger</button>
        </div>
        <div v-if="depot?.unclosed_days.length" class="mt-3 text-xs text-bad">Unclosed: <a v-for="d in depot.unclosed_days" :key="d" class="mr-2 cursor-pointer underline" @click="viewDate = d; loadDay()">{{ date(d) }}</a></div>
      </div>
      <div class="card overflow-x-auto lg:col-span-3">
        <div class="card-h">Recent closings</div>
        <table class="tbl"><thead><tr><th>Date</th><th>Depot</th><th class="num">Sales</th><th class="num">Cash sales</th><th class="num">Digital</th><th class="num">Expected</th><th class="num">Counted</th><th class="num">Variance</th><th class="num">Deposit</th><th>Closed by</th></tr></thead>
          <tbody><tr v-for="c in closings.slice(0, 30)" :key="c.id"><td>{{ date(c.date) }}</td><td>{{ c.depot }}</td><td class="num">{{ c.sales_count }}</td><td class="num">{{ tk(c.cash_sales) }}</td><td class="num">{{ tk(c.non_cash_sales) }}</td>
            <td class="num">{{ tk(c.expected_cash) }}</td><td class="num">{{ tk(c.counted_cash) }}</td><td :class="['num', c.variance < 0 ? 'text-bad' : c.variance > 0 ? 'text-amber-700' : '']">{{ tk(c.variance) }}</td><td class="num">{{ tk(c.bank_deposit) }}</td><td>{{ c.closed_by }}</td></tr>
            <tr v-if="!closings.length"><td colspan="10" class="py-6 text-center text-slate-400">No closings yet.</td></tr></tbody></table>
      </div>
    </div>

    <!-- Transfers -->
    <template v-if="tab === 'transfers'">
      <div class="mb-3 flex justify-between"><span class="text-sm text-slate-500">Factory → depot challans. The receiving person must differ from the dispatcher.</span>
        <button v-if="w && !isDepotUser" class="btn-primary btn-sm" @click="newTransfer()">+ Transfer challan</button></div>
      <div class="card overflow-x-auto">
        <table class="tbl">
          <thead><tr><th>Challan</th><th>Date</th><th>Depot</th><th>Vehicle</th><th>Lines</th><th class="num">Sent MT</th><th class="num">Shortage kg</th><th>Status</th><th></th></tr></thead>
          <tbody>
            <tr v-for="t in transfers" :key="t.id">
              <td class="font-medium text-navy">{{ t.no }}</td><td>{{ date(t.date) }}</td><td>{{ t.depot }}</td><td>{{ t.vehicle_no }}<div class="text-xs text-slate-400">{{ t.driver }}</div></td>
              <td class="text-xs">{{ t.lines.map((l: any) => `${l.size_mm}mm×${l.bundles}`).join(', ') }}</td><td class="num">{{ num(t.total_kg / 1000, 2) }}</td>
              <td :class="['num', t.flag ? 'text-bad' : '']">{{ t.shortage_kg != null ? num(t.shortage_kg, 1) : '—' }}</td><td><Chip :s="t.status === 'received' ? 'completed' : 'pending'" :label="t.status.replace('_', ' ')" /></td>
              <td class="whitespace-nowrap"><button v-if="w && t.status === 'in_transit'" class="btn-ghost btn-sm mr-1" @click="openRecv(t)">Receive</button><a class="text-xs text-molten" :href="`/print/depot-challan/${t.id}`" target="_blank">Challan</a></td>
            </tr>
            <tr v-if="!transfers.length"><td colspan="9" class="py-8 text-center text-slate-400">No transfers.</td></tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Replenishment -->
    <div v-if="tab === 'replenish'" class="card overflow-x-auto">
      <div class="card-h">Suggested transfers for {{ depot?.name }} <span class="text-xs font-normal text-slate-400">14-day sales velocity · reorder below 6 days cover · order up to 10 + 2 days lead time · whole bundles</span>
        <button v-if="w && !isDepotUser && depotReplen.some((r) => r.suggest_bundles)" class="btn-primary btn-sm" @click="newTransfer(depotReplen); tab = 'transfers'">Create challan from suggestion</button></div>
      <table class="tbl">
        <thead><tr><th>Product</th><th class="num">Sales kg/day</th><th class="num">Stock kg</th><th class="num">In transit kg</th><th class="num">Days of cover</th><th class="num">Suggest</th></tr></thead>
        <tbody>
          <tr v-for="r in depotReplen" :key="r.product_id">
            <td>{{ r.product }}</td><td class="num">{{ num(r.velocity_kg_day, 1) }}</td><td class="num">{{ num(r.stock_kg) }}</td><td class="num">{{ num(r.in_transit_kg) }}</td>
            <td :class="['num', r.cover_days != null && r.cover_days < 6 ? 'font-semibold text-bad' : '']">{{ r.cover_days ?? '∞' }}</td>
            <td class="num">{{ r.suggest_bundles ? `${r.suggest_bundles} bdl (${num(r.suggest_kg / 1000, 2)} MT)` : '—' }}</td>
          </tr>
          <tr v-if="!depotReplen.length"><td colspan="6" class="py-8 text-center text-slate-400">No stock or sales yet at this depot.</td></tr>
        </tbody>
      </table>
    </div>

    <!-- P&L -->
    <template v-if="tab === 'pnl'">
      <div class="card mb-4 overflow-x-auto">
        <div class="card-h">Depot P&amp;L — last 30 days</div>
        <table class="tbl">
          <thead><tr><th>Depot</th><th class="num">Receipts</th><th class="num">Sold MT</th><th class="num">Revenue</th><th class="num">COGS</th><th class="num">Gross margin</th><th class="num">Expenses</th><th class="num">Freight in</th><th class="num">Cash var.</th><th class="num">Net</th><th class="num">Stock</th><th class="num">Stock days</th></tr></thead>
          <tbody>
            <tr v-for="r in pnl" :key="r.depot_id">
              <td class="font-medium">{{ r.depot }}</td><td class="num">{{ r.sales_count }}</td><td class="num">{{ num(r.sold_mt, 1) }}</td><td class="num">{{ tk(r.revenue) }}</td><td class="num">{{ tk(r.cogs) }}</td>
              <td class="num">{{ tk(r.gross_margin) }} <span class="text-xs text-slate-400">{{ r.margin_pct != null ? pct(r.margin_pct) : '' }}</span></td><td class="num">{{ tk(r.expenses) }}</td><td class="num">{{ tk(r.freight) }}</td>
              <td :class="['num', r.cash_variance < 0 ? 'text-bad' : '']">{{ tk(r.cash_variance) }}</td><td :class="['num font-semibold', r.net_profit < 0 ? 'text-bad' : 'text-ok']">{{ tk(r.net_profit) }}</td>
              <td class="num">{{ tkShort(r.stock_value) }}</td><td class="num">{{ r.stock_days ?? '—' }}</td>
            </tr>
            <tr v-if="!pnl.length"><td colspan="12" class="py-8 text-center text-slate-400">No depots.</td></tr>
          </tbody>
        </table>
      </div>
      <div class="card p-4">
        <div class="mb-2 text-sm font-semibold text-navy">Counter sales — 14 days (৳)</div>
        <BarChart v-if="trend.length" :data="trend" x-key="date" :x-fmt="(d: string) => d.slice(8)" :series="[{ key: 'cash', label: 'Cash', color: '#0f2a44' }, { key: 'digital', label: 'Card / MFS / bank', color: '#f26b1d' }]" />
        <div v-else class="py-8 text-center text-slate-400">No sales in the last 14 days.</div>
      </div>
    </template>
  </template>

  <Modal v-if="trf" title="Factory → depot transfer (Mushak 6.5 challan)" @close="trf = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Depot</label><select v-model.number="trf.depot_id" class="input"><option v-for="d in depots" :key="d.id" :value="d.id">{{ d.name }}</option></select></div>
      <div><label class="label">Vehicle</label><input v-model="trf.vehicle_no" class="input" /></div><div><label class="label">Driver</label><input v-model="trf.driver" class="input" /></div>
      <div><label class="label">Freight ৳</label><input v-model.number="trf.freight" type="number" class="input" /></div>
    </div>
    <table class="tbl mt-3"><thead><tr><th>Product</th><th>Bundles</th></tr></thead>
      <tbody><tr v-for="l in trf.lines" :key="l.product_id"><td>{{ l.name }}</td><td><input v-model.number="l.bundles" type="number" min="0" class="input w-24 px-2 py-1" /></td></tr></tbody></table>
    <template #footer><button class="btn-ghost" @click="trf = null">Cancel</button><button class="btn-primary" :disabled="!trf.vehicle_no || !trf.lines.some((l: any) => l.bundles > 0)" @click="saveTransfer">Issue challan</button></template>
  </Modal>
  <Modal v-if="recv" :title="`Receive ${recv.t.no}`" @close="recv = null">
    <p class="mb-2 text-sm text-slate-500">Enter the weight actually received (depot scale). Shortage above 0.5% is flagged.</p>
    <table class="tbl"><thead><tr><th>Product</th><th class="num">Sent kg</th><th>Received kg</th></tr></thead>
      <tbody><tr v-for="l in recv.t.lines" :key="l.id"><td>{{ l.product }} × {{ l.bundles }} bdl</td><td class="num">{{ num(l.kg_sent, 1) }}</td><td><input v-model.number="recv.received[l.id]" type="number" class="input w-32 px-2 py-1" /></td></tr></tbody></table>
    <template #footer><button class="btn-ghost" @click="recv = null">Cancel</button><button class="btn-primary" @click="saveRecv">Receive into stock</button></template>
  </Modal>
  <Modal v-if="exp" title="Depot expense" @close="exp = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Head</label><select v-model="exp.head" class="input"><option>Rent</option><option>Salaries</option><option>Utilities</option><option>Loading / unloading</option><option>Entertainment</option><option>Miscellaneous</option></select></div>
      <div><label class="label">Amount</label><input v-model.number="exp.amount" type="number" class="input" /></div>
      <div><label class="label">Paid from</label><select v-model="exp.paid_from" class="input"><option>Cash</option><option>Bank</option></select></div>
      <div><label class="label">Note</label><input v-model="exp.note" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="exp = null">Cancel</button><button class="btn-primary" @click="saveExp">Save</button></template>
  </Modal>
</template>
