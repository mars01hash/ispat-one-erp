<script setup lang="ts">
// Module 22 — By-product & scrap sales.
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, tkShort, date, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

type Tab = 'stock' | 'auctions' | 'sales' | 'generation';
const tab = ref<Tab>('stock');
const w = computed(() => can('byproduct', 'w'));
const sum = ref<any>(null), items = ref<any[]>([]), norms = ref<any[]>([]), auctions = ref<any[]>([]), sales = ref<any[]>([]), gen = ref<any[]>([]);
async function load() {
  [sum.value, items.value, norms.value, auctions.value, sales.value, gen.value] = await Promise.all([
    api.get('/byproduct/summary'), api.get('/byproduct/items'), api.get('/byproduct/norms'), api.get('/byproduct/auctions'), api.get('/byproduct/sales'), api.get('/byproduct/generation')]);
}
onMounted(load);
const normOf = (id: number) => norms.value.find((n) => n.item_id === id);

const genForm = ref<any>(null);
async function saveGen() { await api.post('/byproduct/generation', genForm.value); toast('Generation recorded'); genForm.value = null; load(); }
const aucForm = ref<any>(null);
async function saveAuc() { const r = await api.post('/byproduct/auctions', aucForm.value); toast(`${r.no} published`); aucForm.value = null; load(); }
const auc = ref<any>(null);
const bid = ref<any>({});
async function openAuc(id: number) { auc.value = await api.get(`/byproduct/auctions/${id}`); bid.value = { bidder: '', phone: '', bin: '', rate: '', emd_mode: 'Pay order', emd_ref: '' }; }
async function addBid() { await api.post(`/byproduct/auctions/${auc.value.id}/bids`, bid.value); toast('Bid registered, EMD received'); await openAuc(auc.value.id); load(); }
async function awardAuc() { const r = await api.post(`/byproduct/auctions/${auc.value.id}/award`); toast(`Awarded — sale order ${r.no}; other EMDs refunded`); auc.value = null; load(); }
async function cancelAuc() { await api.post(`/byproduct/auctions/${auc.value.id}/cancel`); toast('Auction cancelled, EMDs refunded'); auc.value = null; load(); }
const saleForm = ref<any>(null);
async function saveSale() { const r = await api.post('/byproduct/sales', saleForm.value); toast(`${r.no} created`); saleForm.value = null; load(); }
const del = ref<any>(null);
async function saveDel() { const r = await api.post(`/byproduct/sales/${del.value.s.id}/deliver`, del.value); toast(`Invoice ${r.invoice_no}: ${tk(r.total)} incl. VAT`); del.value = null; load(); }
const col = ref<any>(null);
async function saveCol() { await api.post(`/byproduct/sales/${col.value.s.id}/collect`, { amount: col.value.amount === '' ? undefined : col.value.amount, mode: col.value.mode }); toast('Collection recorded'); col.value = null; load(); }
const itemById = (id: number) => items.value.find((i) => i.id === id);
</script>

<template>
  <PageHead title="By-product & Scrap Sales" sub="Slag, mill scale, EAF dust and other by-products: generation norms, auctions with EMD, sale orders, weighbridge delivery with VAT invoice and collection.">
    <button v-if="w" class="btn-ghost" @click="genForm = { item_id: items[0]?.id, qty: '', date: store.meta?.today, source: '' }">+ Generation</button>
    <button v-if="w" class="btn-ghost" @click="saleForm = { item_id: '', buyer: '', buyer_phone: '', buyer_bin: '', qty: '', rate: '' }">+ Direct sale</button>
    <button v-if="w" class="btn-primary" @click="aucForm = { item_id: '', qty: '', reserve_price: '', emd_pct: 10, closing_date: '' }">+ Auction</button>
  </PageHead>
  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
    <Kpi label="Revenue (30 days)" :value="tkShort(sum.revenue_30)" tone="accent" />
    <Kpi label="Credit to cost / MT liquid" :value="sum.per_mt_liquid ? tk(sum.per_mt_liquid) : '—'" :sub="`${num(sum.liquid_mt_30)} MT liquid`" />
    <Kpi label="Stock value (ref. price)" :value="tkShort(sum.stock_value)" />
    <Kpi label="Abnormal generation" :value="num(sum.abnormal)" :tone="sum.abnormal ? 'bad' : 'ok'" sub="vs norm, 30 days" />
    <Kpi label="Open auctions" :value="num(sum.open_auctions)" />
    <Kpi label="Receivable" :value="tkShort(sum.receivable)" :tone="sum.receivable ? 'warn' : 'ok'" />
  </div>
  <div class="tabs mb-4">
    <span v-for="[k, l] in ([['stock', 'Stock & norms'], ['auctions', 'Auctions'], ['sales', 'Sale orders & invoices'], ['generation', 'Generation log']] as [Tab, string][])" :key="k" :class="['tab', tab === k && 'active']" @click="tab = k">{{ l }}</span>
  </div>

  <div v-if="tab === 'stock'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>By-product</th><th class="num">Stock</th><th class="num">Ref. price</th><th class="num">Value</th><th>Norm</th><th class="num">Expected (30 d)</th><th class="num">Actual</th><th class="num">Deviation</th><th>Outlet</th></tr></thead>
      <tbody>
        <tr v-for="i in items" :key="i.id">
          <td class="font-medium">{{ i.name }}</td><td class="num">{{ num(i.stock, i.uom === 'MT' ? 1 : 0) }} {{ i.uom }}</td><td class="num">{{ tk(i.ref_price) }}/{{ i.uom }}</td><td class="num">{{ tk(i.stock_value) }}</td>
          <template v-if="normOf(i.id)">
            <td class="text-xs">{{ num(i.norm_per_mt * 1000) }} kg / {{ normOf(i.id).basis }} ±{{ i.tolerance_pct }}%</td>
            <td class="num">{{ num(normOf(i.id).expected, 1) }}</td><td class="num">{{ num(normOf(i.id).actual, 1) }}</td>
            <td class="num"><span :class="['chip', normOf(i.id).abnormal ? 'bg-bad/10 text-bad' : 'bg-ok/10 text-ok']">{{ normOf(i.id).deviation_pct != null ? pct(normOf(i.id).deviation_pct) : '—' }}</span></td>
          </template>
          <template v-else><td class="text-xs text-slate-400" colspan="4">no generation norm</td></template>
          <td class="text-xs text-slate-500">{{ i.use_note }}</td>
        </tr>
        <tr v-if="!items.length"><td colspan="9" class="py-8 text-center text-slate-400">No by-products configured.</td></tr>
      </tbody>
    </table>
    <p class="px-4 py-2 text-[11px] text-slate-400">Expected = norm × liquid steel (heats) or rolled steel (rolling shifts) for the last 30 days. Large positive deviation may mean a process problem (e.g. bag-filter leak); negative may mean unrecorded or diverted material.</p>
  </div>

  <div v-if="tab === 'auctions'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Auction</th><th>Lot</th><th class="num">Reserve</th><th class="num">Bids</th><th class="num">Top bid</th><th>Closes</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="a in auctions" :key="a.id" class="cursor-pointer" @click="openAuc(a.id)">
          <td class="font-medium text-navy">{{ a.no }}</td><td>{{ a.item }} · {{ num(a.qty) }} {{ a.uom }}</td><td class="num">{{ tk(a.reserve_price) }}</td><td class="num">{{ a.bids }}</td>
          <td :class="['num', a.top_rate && a.top_rate < a.reserve_price ? 'text-bad' : '']">{{ a.top_rate ? tk(a.top_rate) : '—' }}</td><td>{{ date(a.closing_date) }}</td><td><Chip :s="a.status" /></td>
        </tr>
        <tr v-if="!auctions.length"><td colspan="7" class="py-8 text-center text-slate-400">No auctions.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-if="tab === 'sales'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Order</th><th>Buyer</th><th>Item</th><th class="num">Ordered</th><th class="num">Delivered</th><th class="num">Rate</th><th class="num">Invoiced</th><th class="num">Collected</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <template v-for="s in sales" :key="s.id">
          <tr>
            <td class="font-medium text-navy">{{ s.no }}<div class="text-xs text-slate-400">{{ s.auction_no ?? 'direct sale' }}</div></td><td>{{ s.buyer }}<div class="text-xs text-slate-400">{{ s.buyer_phone }}</div></td><td>{{ s.item }}</td>
            <td class="num">{{ num(s.qty) }} {{ s.uom }}</td><td class="num">{{ num(s.delivered_qty, 1) }}</td><td class="num">{{ tk(s.rate) }}</td><td class="num">{{ tk(s.invoiced) }}</td>
            <td class="num">{{ tk(s.collected) }}<div v-if="s.emd_held" class="text-[11px] text-slate-400">EMD held {{ tk(s.emd_held) }}</div></td><td><Chip :s="s.status" /></td>
            <td class="whitespace-nowrap">
              <button v-if="w && ['open', 'partly_delivered'].includes(s.status)" class="btn-ghost btn-sm mr-1" @click="del = { s, qty: '', vehicle_no: '', weighment_no: '' }">Deliver</button>
              <button v-if="w && s.invoiced - s.collected > 0.5" class="btn-ghost btn-sm" @click="col = { s, amount: '', mode: 'Bank' }">Collect</button>
            </td>
          </tr>
          <tr v-for="d in s.deliveries" :key="'d' + d.id" class="text-xs text-slate-500"><td></td><td colspan="9">↳ {{ date(d.date) }} · invoice {{ d.invoice_no }} · {{ num(d.qty, 2) }} {{ s.uom }} · {{ d.vehicle_no }} · {{ tk(d.amount) }} + VAT {{ tk(d.vat) }} = {{ tk(d.total) }}</td></tr>
        </template>
        <tr v-if="!sales.length"><td colspan="10" class="py-8 text-center text-slate-400">No sale orders.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-if="tab === 'generation'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Date</th><th>By-product</th><th>Document</th><th>Source / party</th><th class="num">In</th><th class="num">Out</th></tr></thead>
      <tbody>
        <tr v-for="g in gen" :key="g.id"><td>{{ date(g.date) }}</td><td>{{ g.name }}</td><td>{{ g.doc_type }} {{ g.doc_no }}</td><td>{{ g.source }}</td><td class="num">{{ g.qty_in ? num(g.qty_in, 2) + ' ' + g.uom : '' }}</td><td class="num">{{ g.qty_out ? num(g.qty_out, 2) + ' ' + g.uom : '' }}</td></tr>
        <tr v-if="!gen.length"><td colspan="6" class="py-8 text-center text-slate-400">Nothing recorded.</td></tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="auc" :title="`${auc.no} · ${auc.item}`" wide @close="auc = null">
    <div class="mb-3 text-sm text-slate-600">{{ num(auc.qty) }} {{ auc.uom }} · reserve {{ tk(auc.reserve_price) }}/{{ auc.uom }} · EMD {{ auc.emd_pct }}% · closes {{ date(auc.closing_date) }} · <Chip :s="auc.status" /></div>
    <table class="tbl mb-3">
      <thead><tr><th>#</th><th>Bidder</th><th class="num">Rate</th><th class="num">vs reserve</th><th class="num">Lot value</th><th class="num">EMD</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="b in auc.bids" :key="b.id" :class="b.rank === 1 ? 'font-medium' : ''"><td>{{ b.rank }}</td><td>{{ b.bidder }}<div class="text-xs text-slate-400">{{ b.phone }} {{ b.bin ? '· BIN ' + b.bin : '' }}</div></td>
          <td class="num">{{ tk(b.rate) }}</td><td :class="['num', b.vs_reserve_pct < 0 ? 'text-bad' : 'text-ok']">{{ pct(b.vs_reserve_pct) }}</td><td class="num">{{ tk(b.value) }}</td><td class="num">{{ tk(b.emd_amount) }}<div class="text-[11px] text-slate-400">{{ b.emd_mode }} {{ b.emd_ref }}</div></td><td><Chip :s="b.status" /></td></tr>
        <tr v-if="!auc.bids.length"><td colspan="7" class="py-6 text-center text-slate-400">No bids yet.</td></tr>
      </tbody>
    </table>
    <div v-if="w && auc.status === 'open'" class="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 p-3 md:grid-cols-6">
      <input v-model="bid.bidder" class="input md:col-span-2" placeholder="Bidder" /><input v-model="bid.phone" class="input" placeholder="Mobile" /><input v-model="bid.bin" class="input" placeholder="BIN" />
      <input v-model.number="bid.rate" type="number" class="input" placeholder="Rate ৳" /><input v-model="bid.emd_ref" class="input" placeholder="EMD pay order no" />
      <div class="md:col-span-6 flex items-center justify-between"><span class="text-xs text-slate-500">EMD due: {{ bid.rate ? tk(auc.qty * bid.rate * auc.emd_pct / 100) : '—' }}</span><button class="btn-ghost btn-sm" :disabled="!bid.bidder || !bid.rate" @click="addBid">Register bid</button></div>
    </div>
    <template #footer><template v-if="w && auc.status === 'open'"><button class="btn-bad" @click="cancelAuc">Cancel auction</button><button class="btn-primary" :disabled="!auc.bids.length" @click="awardAuc">Evaluate &amp; award to H1</button></template><button v-else class="btn-navy" @click="auc = null">Close</button></template>
  </Modal>

  <Modal v-if="genForm" title="Record by-product generation" @close="genForm = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">By-product</label><select v-model.number="genForm.item_id" class="input"><option v-for="i in items" :key="i.id" :value="i.id">{{ i.name }} ({{ i.uom }})</option></select></div>
      <div><label class="label">Quantity ({{ itemById(genForm.item_id)?.uom }})</label><input v-model.number="genForm.qty" type="number" class="input" /></div><div><label class="label">Date</label><input v-model="genForm.date" type="date" class="input" /></div>
      <div class="col-span-2"><label class="label">Source</label><input v-model="genForm.source" class="input" placeholder="Melt shop / Rolling mill / Maintenance" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="genForm = null">Cancel</button><button class="btn-primary" @click="saveGen">Save</button></template>
  </Modal>
  <Modal v-if="aucForm" title="New auction" @close="aucForm = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">By-product</label><select v-model.number="aucForm.item_id" class="input"><option value="" disabled>Select…</option><option v-for="i in items" :key="i.id" :value="i.id">{{ i.name }} — stock {{ num(i.stock, 1) }} {{ i.uom }}</option></select></div>
      <div><label class="label">Lot quantity</label><input v-model.number="aucForm.qty" type="number" class="input" /></div><div><label class="label">Reserve price / unit</label><input v-model.number="aucForm.reserve_price" type="number" class="input" /></div>
      <div><label class="label">EMD %</label><input v-model.number="aucForm.emd_pct" type="number" class="input" /></div><div><label class="label">Closing date</label><input v-model="aucForm.closing_date" type="date" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="aucForm = null">Cancel</button><button class="btn-primary" :disabled="!aucForm.item_id" @click="saveAuc">Publish</button></template>
  </Modal>
  <Modal v-if="saleForm" title="Direct sale order" @close="saleForm = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">By-product</label><select v-model.number="saleForm.item_id" class="input"><option value="" disabled>Select…</option><option v-for="i in items" :key="i.id" :value="i.id">{{ i.name }} — ref {{ tk(i.ref_price) }}/{{ i.uom }}</option></select></div>
      <div class="col-span-2"><label class="label">Buyer</label><input v-model="saleForm.buyer" class="input" /></div>
      <div><label class="label">Mobile</label><input v-model="saleForm.buyer_phone" class="input" /></div><div><label class="label">BIN</label><input v-model="saleForm.buyer_bin" class="input" /></div>
      <div><label class="label">Quantity</label><input v-model.number="saleForm.qty" type="number" class="input" /></div><div><label class="label">Rate / unit</label><input v-model.number="saleForm.rate" type="number" class="input" /></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">Direct sales more than 10% below the reference price must go to auction.</p>
    <template #footer><button class="btn-ghost" @click="saleForm = null">Cancel</button><button class="btn-primary" :disabled="!saleForm.item_id" @click="saveSale">Create</button></template>
  </Modal>
  <Modal v-if="del" :title="`Deliver ${del.s.no}`" @close="del = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Net weight / qty ({{ del.s.uom }})</label><input v-model.number="del.qty" type="number" class="input" /></div><div><label class="label">Vehicle</label><input v-model="del.vehicle_no" class="input" /></div>
      <div class="col-span-2"><label class="label">Weighment no</label><input v-model="del.weighment_no" class="input" /></div>
    </div>
    <div v-if="del.qty" class="mt-2 text-sm">Invoice {{ tk(del.qty * del.s.rate) }} + VAT {{ store.meta?.settings?.vat_rate_pct ?? 15 }}%</div>
    <template #footer><button class="btn-ghost" @click="del = null">Cancel</button><button class="btn-primary" @click="saveDel">Deliver &amp; invoice</button></template>
  </Modal>
  <Modal v-if="col" :title="`Collect · ${col.s.buyer}`" @close="col = null">
    <div class="mb-2 text-sm">Due {{ tk(col.s.invoiced - col.s.collected) }}<span v-if="col.s.emd_held"> — EMD {{ tk(col.s.emd_held) }} will be adjusted first</span></div>
    <div class="grid grid-cols-2 gap-3"><div><label class="label">Amount (blank = balance)</label><input v-model.number="col.amount" type="number" class="input" /></div>
      <div><label class="label">Mode</label><select v-model="col.mode" class="input"><option>Bank</option><option>Pay order</option><option>Cash</option></select></div></div>
    <template #footer><button class="btn-ghost" @click="col = null">Cancel</button><button class="btn-primary" @click="saveCol">Record</button></template>
  </Modal>
</template>
