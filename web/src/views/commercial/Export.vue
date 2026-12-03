<script setup lang="ts">
// Module 34 — Export sales: export PI → export LC scrutiny → shipment with EXP form → negotiation → realisation (BB 120-day rule) → cash incentive.
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, tkShort, date, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';

type Tab = 'shipments' | 'orders' | 'incentives' | 'buyers';
const tab = ref<Tab>('shipments');
const w = computed(() => can('export', 'w'));
const sum = ref<any>(null), meta = ref<any>(null);
const orders = ref<any[]>([]), ships = ref<any[]>([]), incentives = ref<any[]>([]);
async function load() {
  [sum.value, meta.value, orders.value, ships.value, incentives.value] = await Promise.all([api.get('/export/summary'), api.get('/export/meta'), api.get('/export/orders'), api.get('/export/shipments'), api.get('/export/incentives')]);
}
onMounted(load);
const realChip: Record<string, string> = { realised: 'bg-ok/10 text-ok', overdue: 'bg-bad/10 text-bad', due_soon: 'bg-warn/15 text-amber-700', open: 'bg-navy/8 text-navy' };

const piForm = ref<any>(null);
function newPi() { piForm.value = { buyer_id: '', product: '', standard: 'IS 1786 Fe500D', qty_mt: '', price_usd: '', incoterm: 'FCA', port: meta.value?.ports[3], tenor_days: 30, tolerance_pct: 5 }; }
async function savePi() { const r = await api.post('/export/orders', piForm.value); toast(`${r.no} issued`); piForm.value = null; load(); }

const lcForm = ref<any>(null);
function openLc(o: any) { lcForm.value = { id: o.id, o, lc_no: '', lc_bank: '', lc_date: store.meta?.today, last_ship_date: '', lc_expiry: '', lc_amount_usd: o.qty_mt * o.price_usd, tenor_days: o.tenor_days, scrutiny: Object.fromEntries((meta.value?.scrutiny ?? []).map((s: string) => [s, false])) }; }
async function saveLc() { await api.post(`/export/orders/${lcForm.value.id}/lc`, lcForm.value); toast('Export LC recorded'); lcForm.value = null; load(); }

const shipForm = ref<any>(null);
function openShip(o: any) {
  shipForm.value = { id: o.id, o, qty_mt: Math.max(0, o.qty_mt - o.shipped_mt), exp_no: '', exp_date: store.meta?.today, bill_of_export: '', ship_date: store.meta?.today, carrier: '', fx: 122.5,
    docs: Object.fromEntries((meta.value?.docs ?? []).map((d: string) => [d, true])) };
}
async function saveShip() { await api.post(`/export/orders/${shipForm.value.id}/ship`, shipForm.value); toast('Shipment recorded and receivable booked'); shipForm.value = null; load(); }

const act = ref<any>(null);
function openAct(s: any) { act.value = { s, submitted_on: store.meta?.today, discrepancies: '', accepted_on: store.meta?.today, realised_usd: s.invoice_usd, bank_charges_usd: 0, realised_fx: '', docs: { ...s.docs } }; }
async function doAct(path: string, body: any, msg: string) { await api.post(`/export/shipments/${act.value.s.id}/${path}`, body); toast(msg); act.value = null; load(); }
async function incStep(i: any, to: string) { await api.post(`/export/incentives/${i.id}/step`, { to }); toast(`Claim ${human(to)}`); load(); }
</script>

<template>
  <PageHead title="Export Sales" sub="Export PI and LC scrutiny, EXP form & bill of export, document negotiation, realisation within Bangladesh Bank's 120 days, cash incentive.">
    <button v-if="w" class="btn-primary" @click="newPi">+ Export PI</button>
  </PageHead>
  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
    <Kpi label="Open orders" :value="num(sum.orders_open)" />
    <Kpi label="Shipped this year" :value="`${num(sum.shipped_ytd_mt)} MT`" :sub="`USD ${num(sum.shipped_ytd_usd)}`" />
    <Kpi label="Unrealised" :value="`USD ${num(sum.outstanding_usd)}`" />
    <Kpi label="Overdue realisation" :value="num(sum.overdue)" :sub="`USD ${num(sum.overdue_usd)}`" :tone="sum.overdue ? 'bad' : 'ok'" />
    <Kpi label="Due in 15 days" :value="num(sum.due_soon)" :tone="sum.due_soon ? 'warn' : undefined" />
    <Kpi label="Incentive receivable" :value="tkShort(sum.incentive_pending)" tone="accent" />
  </div>
  <div class="tabs mb-4">
    <span v-for="[k, l] in ([['shipments', 'Shipments & realisation'], ['orders', 'Export PI / LC'], ['incentives', 'Cash incentive'], ['buyers', 'Buyers']] as [Tab, string][])" :key="k" :class="['tab', tab === k && 'active']" @click="tab = k">{{ l }}</span>
  </div>

  <div v-if="tab === 'shipments'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Shipment</th><th>Buyer</th><th>EXP / B/E</th><th>Shipped</th><th class="num">MT</th><th class="num">USD</th><th>Stage</th><th>Realisation due</th><th></th></tr></thead>
      <tbody>
        <tr v-for="s in ships" :key="s.id">
          <td class="font-medium text-navy">{{ s.no }}<div class="text-xs text-slate-400">{{ s.order_no }} · LC {{ s.lc_no }}</div></td>
          <td>{{ s.buyer }}<div class="text-xs text-slate-500">{{ s.country }} · {{ s.port }}</div></td>
          <td>{{ s.exp_no }}<div class="text-xs text-slate-400">{{ s.bill_of_export }}</div></td><td>{{ date(s.ship_date) }}</td>
          <td class="num">{{ num(s.qty_mt, 1) }}</td><td class="num">{{ num(s.invoice_usd) }}</td><td><Chip :s="s.status" /><div v-if="s.discrepancies" class="mt-0.5 max-w-40 text-[11px] text-amber-700">{{ s.discrepancies }}</div></td>
          <td><span :class="['chip', realChip[s.realisation]]">{{ s.realised_on ? 'realised ' + date(s.realised_on) : date(s.due_date) }}</span>
            <div v-if="!s.realised_on" class="text-[11px] text-slate-400">{{ s.days_to_due < 0 ? `${-s.days_to_due} days overdue` : `${s.days_to_due} days left` }}</div></td>
          <td><button v-if="w && s.status !== 'realised'" class="btn-ghost btn-sm" @click="openAct(s)">Next step</button>
            <button v-else-if="w && !s.incentive_status" class="btn-ghost btn-sm" @click="api.post(`/export/shipments/${s.id}/incentive`, {}).then(() => { toast('Cash incentive claim filed'); load(); })">Claim incentive</button>
            <span v-else-if="s.incentive_status" class="text-xs text-slate-500">incentive {{ s.incentive_status }}</span></td>
        </tr>
        <tr v-if="!ships.length"><td colspan="9" class="py-8 text-center text-slate-400">No export shipments yet.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-if="tab === 'orders'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>PI</th><th>Buyer</th><th>Product / standard</th><th class="num">Qty MT</th><th class="num">USD/MT</th><th>Terms</th><th>Export LC</th><th class="num">Shipped</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <tr v-for="o in orders" :key="o.id">
          <td class="font-medium text-navy">{{ o.no }}<div class="text-xs text-slate-400">{{ date(o.pi_date) }}</div></td><td>{{ o.buyer }}<div class="text-xs text-slate-500">{{ o.country }}</div></td>
          <td>{{ o.product }}<div class="text-xs text-slate-500">{{ o.standard }}</div></td><td class="num">{{ num(o.qty_mt) }}</td><td class="num">{{ num(o.price_usd) }}</td>
          <td>{{ o.incoterm }} {{ o.port }}<div class="text-xs text-slate-500">{{ o.tenor_days ? o.tenor_days + ' days' : 'at sight' }}</div></td>
          <td>{{ o.lc_no ?? '—' }}<div v-if="o.lc_no" class="text-xs text-slate-500">{{ o.lc_bank }} · ship by {{ date(o.last_ship_date) }}</div></td>
          <td class="num">{{ num(o.shipped_mt, 1) }}</td><td><Chip :s="o.status" /></td>
          <td><button v-if="w && o.status === 'pi_issued'" class="btn-ghost btn-sm" @click="openLc(o)">Record LC</button>
            <button v-if="w && ['lc_received', 'partly_shipped'].includes(o.status)" class="btn-ghost btn-sm" @click="openShip(o)">Ship</button></td>
        </tr>
        <tr v-if="!orders.length"><td colspan="10" class="py-8 text-center text-slate-400">No export PIs.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-if="tab === 'incentives'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Shipment</th><th>Buyer</th><th>Filed</th><th class="num">Net FOB realised</th><th class="num">Rate</th><th class="num">Claim</th><th>Status</th><th class="num">Received</th><th></th></tr></thead>
      <tbody>
        <tr v-for="i in incentives" :key="i.id">
          <td>{{ i.shipment_no }}<div class="text-xs text-slate-400">{{ i.exp_no }}</div></td><td>{{ i.buyer }}</td><td>{{ date(i.filed_on) }}</td><td class="num">{{ tk(i.net_fob_bdt) }}</td><td class="num">{{ i.rate_pct }}%</td>
          <td class="num">{{ tk(i.claim_amount) }}</td><td><Chip :s="i.status" /></td><td class="num">{{ i.received_amount ? tk(i.received_amount) : '—' }}</td>
          <td><button v-if="w && i.status === 'filed'" class="btn-ghost btn-sm" @click="incStep(i, 'audited')">Audit done</button><button v-if="w && i.status === 'audited'" class="btn-ok btn-sm" @click="incStep(i, 'received')">Received</button></td>
        </tr>
        <tr v-if="!incentives.length"><td colspan="9" class="py-8 text-center text-slate-400">No claims — incentives are claimed after realisation.</td></tr>
      </tbody>
    </table>
  </div>

  <Register v-if="tab === 'buyers'" reg="export_buyers" @changed="load" />

  <Modal v-if="piForm" title="Export proforma invoice" wide @close="piForm = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-3">
      <div><label class="label">Buyer</label><select v-model.number="piForm.buyer_id" class="input"><option value="" disabled>Select…</option><option v-for="b in meta?.buyers ?? []" :key="b.id" :value="b.id">{{ b.name }} ({{ b.country }})</option></select></div>
      <div class="md:col-span-2"><label class="label">Product</label><input v-model="piForm.product" class="input" placeholder="16 mm TMT rebar" /></div>
      <div><label class="label">Standard</label><select v-model="piForm.standard" class="input"><option>IS 1786 Fe500D</option><option>BS 4449 B500B</option><option>ASTM A615 Gr 60</option><option>BDS ISO 6935-2 B500DWR</option></select></div>
      <div><label class="label">Qty MT</label><input v-model.number="piForm.qty_mt" type="number" class="input" /></div>
      <div><label class="label">Price USD/MT</label><input v-model.number="piForm.price_usd" type="number" class="input" /></div>
      <div><label class="label">Incoterm</label><select v-model="piForm.incoterm" class="input"><option>FOB</option><option>CFR</option><option>CIF</option><option>FCA</option><option>DAP</option></select></div>
      <div><label class="label">Port / land port</label><select v-model="piForm.port" class="input"><option v-for="p in meta?.ports ?? []" :key="p">{{ p }}</option></select></div>
      <div><label class="label">Tenor (days)</label><input v-model.number="piForm.tenor_days" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="piForm = null">Cancel</button><button class="btn-primary" :disabled="!piForm.buyer_id" @click="savePi">Issue PI</button></template>
  </Modal>

  <Modal v-if="lcForm" :title="`Export LC · ${lcForm.o.no}`" wide @close="lcForm = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-3">
      <div><label class="label">LC no</label><input v-model="lcForm.lc_no" class="input" /></div><div class="md:col-span-2"><label class="label">Issuing bank</label><input v-model="lcForm.lc_bank" class="input" /></div>
      <div><label class="label">LC date</label><input v-model="lcForm.lc_date" type="date" class="input" /></div><div><label class="label">Last shipment</label><input v-model="lcForm.last_ship_date" type="date" class="input" /></div>
      <div><label class="label">Expiry</label><input v-model="lcForm.lc_expiry" type="date" class="input" /></div>
      <div><label class="label">Amount USD</label><input v-model.number="lcForm.lc_amount_usd" type="number" class="input" /></div><div><label class="label">Tenor days</label><input v-model.number="lcForm.tenor_days" type="number" class="input" /></div>
    </div>
    <div class="mt-3 text-sm font-semibold text-navy">Scrutiny checklist</div>
    <label v-for="(_, k) in lcForm.scrutiny" :key="k" class="mt-1 flex items-center gap-2 text-sm"><input v-model="lcForm.scrutiny[k]" type="checkbox" /> {{ k }}</label>
    <template #footer><button class="btn-ghost" @click="lcForm = null">Cancel</button><button class="btn-primary" @click="saveLc">Accept LC</button></template>
  </Modal>

  <Modal v-if="shipForm" :title="`Ship against ${shipForm.o.no}`" wide @close="shipForm = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-3">
      <div><label class="label">Qty MT</label><input v-model.number="shipForm.qty_mt" type="number" class="input" /></div>
      <div><label class="label">EXP form no (Bangladesh Bank)</label><input v-model="shipForm.exp_no" class="input" /></div><div><label class="label">EXP date</label><input v-model="shipForm.exp_date" type="date" class="input" /></div>
      <div><label class="label">Bill of export</label><input v-model="shipForm.bill_of_export" class="input" /></div><div><label class="label">Shipment date</label><input v-model="shipForm.ship_date" type="date" class="input" /></div>
      <div><label class="label">Vessel / trucks</label><input v-model="shipForm.carrier" class="input" /></div><div><label class="label">Rate BDT/USD</label><input v-model.number="shipForm.fx" type="number" class="input" /></div>
    </div>
    <div class="mt-2 text-sm text-slate-500">Invoice USD {{ num(shipForm.qty_mt * shipForm.o.price_usd, 2) }} · realisation must reach the bank within {{ meta?.realisation_days }} days of shipment.</div>
    <template #footer><button class="btn-ghost" @click="shipForm = null">Cancel</button><button class="btn-primary" @click="saveShip">Record shipment</button></template>
  </Modal>

  <Modal v-if="act" :title="`${act.s.no} · ${human(act.s.status)}`" @close="act = null">
    <div v-if="act.s.status === 'shipped'">
      <div class="mb-2 text-sm font-semibold text-navy">Submit documents for negotiation</div>
      <label v-for="(_, k) in act.docs" :key="k" class="flex items-center gap-2 text-sm"><input v-model="act.docs[k]" type="checkbox" /> {{ k }}</label>
      <div class="mt-2 grid grid-cols-2 gap-2"><div><label class="label">Submitted on</label><input v-model="act.submitted_on" type="date" class="input" /></div><div><label class="label">Discrepancies (if any)</label><input v-model="act.discrepancies" class="input" /></div></div>
      <button class="btn-primary btn-sm mt-3" @click="doAct('submit', { docs: act.docs, submitted_on: act.submitted_on, discrepancies: act.discrepancies }, 'Documents submitted')">Submit to bank</button>
    </div>
    <div v-if="act.s.status === 'docs_submitted'" class="mb-4 flex items-end gap-2">
      <div><label class="label">Accepted by issuing bank on</label><input v-model="act.accepted_on" type="date" class="input" /></div>
      <button class="btn-ghost btn-sm" @click="doAct('accept', { accepted_on: act.accepted_on }, 'Acceptance recorded')">Record acceptance</button>
    </div>
    <div v-if="['docs_submitted', 'accepted'].includes(act.s.status)">
      <div class="mb-2 text-sm font-semibold text-navy">Realisation (invoice USD {{ num(act.s.invoice_usd, 2) }} booked @ {{ act.s.fx }})</div>
      <div class="grid grid-cols-3 gap-2"><div><label class="label">Realised USD</label><input v-model.number="act.realised_usd" type="number" class="input" /></div>
        <div><label class="label">Foreign bank charges USD</label><input v-model.number="act.bank_charges_usd" type="number" class="input" /></div><div><label class="label">Rate</label><input v-model.number="act.realised_fx" type="number" class="input" /></div></div>
      <button class="btn-ok btn-sm mt-3" @click="doAct('realise', act, 'Proceeds realised')">Record realisation</button>
    </div>
  </Modal>
</template>
