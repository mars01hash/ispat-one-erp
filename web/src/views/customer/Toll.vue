<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, date, pct, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

const list = ref<any[]>([]);
const sel = ref<number | null>(null);
const c = ref<any>(null);
const tab = ref<'recon' | 'ledger' | 'jobs' | 'deliveries'>('recon');
const w = computed(() => can('toll', 'w'));
async function load() {
  list.value = await api.get('/toll/contracts');
  if (!sel.value && list.value.length) sel.value = list.value[0].id;
  if (sel.value) c.value = await api.get(`/toll/contracts/${sel.value}`);
}
onMounted(load);
async function pick(id: number) { sel.value = id; await load(); }
const mt = (kg: number) => num((kg ?? 0) / 1000, 2);

const nc = ref<any>(null);
async function create() { const r = await api.post('/toll/contracts', nc.value); toast(`Contract ${r.no} created`); nc.value = null; sel.value = r.id; await load(); }
const act = ref<any>(null);
async function post() {
  const { kind, ...b } = act.value;
  const url = kind === 'inward' ? '/toll/inward' : kind === 'job' ? '/toll/jobs' : '/toll/deliveries';
  const body = { ...b, contract_id: sel.value, qty_kg: b.qty_mt ? +b.qty_mt * 1000 : undefined, input_kg: b.input_mt ? +b.input_mt * 1000 : undefined, output_kg: b.output_mt ? +b.output_mt * 1000 : undefined };
  const r = await api.post(url, body);
  toast(kind === 'delivery' ? `Mushak 6.4 ${r.mushak64_no} · invoice ${r.invoice_no} (${tk(r.amount + r.vat)})` : kind === 'job' ? `${r.no}: yield ${pct(r.yield_pct, 2)}` : `${r.no} received`);
  act.value = null; await load();
}
async function settle() {
  if (!confirm('Post the settlement for the yield variance?')) return;
  const r = await api.post(`/toll/contracts/${sel.value}/settle`);
  toast(`${r.no}: ${num(r.qty_kg)} kg ${r.direction === 'credit_customer' ? 'credited to customer FG' : 'retained by mill'}`); await load();
}
const R = computed(() => c.value?.recon);
</script>

<template>
  <PageHead title="Toll Conversion & Job Work" sub="Customer-owned scrap/billets in a separate ledger — conversion against agreed yield, FG delivery on Mushak 6.4, conversion invoices and yield reconciliation.">
    <button v-if="w" class="btn-primary" @click="nc = { customer_id: '', material_in: 'Scrap', product_out: 'TMT rebar', agreed_yield_pct: 86, charge_per_mt: 14000, loss_tolerance_pct: 0.5, settlement_rate_per_mt: 82000 }">+ New contract</button>
  </PageHead>
  <div v-if="!list.length" class="card p-10 text-center text-slate-400">No conversion contracts.</div>
  <div class="mb-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
    <button v-for="x in list" :key="x.id" :class="['card p-4 text-left', sel === x.id ? 'ring-2 ring-molten' : '']" @click="pick(x.id)">
      <div class="flex justify-between"><b class="text-navy">{{ x.customer_name }}</b><Chip :s="x.recon_status === 'within_tolerance' ? 'ok' : x.recon_status === 'short' ? 'warning' : 'info'" :label="human(x.recon_status)" /></div>
      <div class="text-xs text-slate-500">{{ x.no }} · {{ x.material_in }} → {{ x.product_out }} · {{ x.agreed_yield_pct }}% · {{ tk(x.charge_per_mt) }}/MT</div>
      <div class="mt-2 grid grid-cols-3 gap-1 text-xs"><span>Input {{ mt(x.input_balance_kg) }} MT</span><span>FG {{ mt(x.fg_balance_kg) }} MT</span><span>Yield {{ pct(x.actual_yield_pct) }}</span></div>
    </button>
  </div>

  <template v-if="R">
    <div class="mb-4 flex flex-wrap gap-2" v-if="w">
      <button class="btn-navy" @click="act = { kind: 'inward', qty_mt: '', vehicle_no: '', narration: '' }">Receive customer {{ R.contract.material_in.toLowerCase() }}</button>
      <button class="btn-navy" @click="act = { kind: 'job', input_mt: '', output_mt: '', size_mm: 12, heat_ref: '' }">Record production</button>
      <button class="btn-primary" @click="act = { kind: 'delivery', qty_mt: '', vehicle_no: '' }">Deliver FG (Mushak 6.4)</button>
    </div>
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-6">
      <Kpi label="Received" :value="`${mt(R.inward_kg)} MT`" />
      <Kpi label="Input balance" :value="`${mt(R.input_balance_kg)} MT`" />
      <Kpi label="FG produced" :value="`${mt(R.output_kg)} MT`" />
      <Kpi label="FG balance (customer)" :value="`${mt(R.fg_balance_kg)} MT`" tone="accent" />
      <Kpi label="Actual vs agreed yield" :value="pct(R.actual_yield_pct, 2)" :sub="`agreed ${R.contract.agreed_yield_pct}%`" :tone="R.status === 'short' ? 'bad' : 'ok'" />
      <Kpi label="Variance" :value="`${num(R.variance_kg)} kg`" :sub="`tolerance ±${num(R.tolerance_kg)} kg`" :tone="R.status === 'within_tolerance' ? 'ok' : 'warn'" />
    </div>
    <div class="tabs mb-4"><span v-for="[t, l] in ([['recon', 'Reconciliation'], ['ledger', 'Customer material ledger'], ['jobs', 'Job orders'], ['deliveries', 'Deliveries & invoices']] as const)" :key="t" :class="['tab', tab === t && 'active']" @click="tab = t">{{ l }}</span></div>

    <div v-if="tab === 'recon'" class="grid gap-4 lg:grid-cols-2">
      <div class="card p-4 text-sm">
        <div class="mb-2 font-semibold text-navy">Input vs output vs loss</div>
        <div class="flex justify-between border-b py-1"><span>Input issued to production</span><b>{{ num(R.issued_kg) }} kg</b></div>
        <div class="flex justify-between border-b py-1"><span>Entitlement at {{ R.contract.agreed_yield_pct }}%</span><span>{{ num(R.entitlement_kg) }} kg</span></div>
        <div class="flex justify-between border-b py-1"><span>Actual output</span><span>{{ num(R.output_kg) }} kg</span></div>
        <div class="flex justify-between border-b py-1"><span>Process loss</span><span>{{ num(R.process_loss_kg) }} kg ({{ pct(R.process_loss_pct, 2) }})</span></div>
        <div class="flex justify-between border-b py-1"><span>Already settled</span><span>{{ num(R.settled_fg_kg) }} kg</span></div>
        <div class="flex justify-between py-1 text-base"><span>Variance</span><b :class="R.variance_kg < 0 ? 'text-bad' : 'text-ok'">{{ num(R.variance_kg) }} kg</b></div>
        <p class="mt-2 text-xs text-slate-500">{{ R.status === 'short' ? `Output is below the guaranteed yield beyond tolerance: the mill owes the customer ${num(-R.variance_kg)} kg FG (≈ ${tk(R.settlement_value)}).` : R.status === 'excess' ? `Output exceeds entitlement: ${num(R.variance_kg)} kg excess belongs to the mill (≈ ${tk(R.settlement_value)}).` : 'Within the agreed loss tolerance — nothing to settle.' }}</p>
        <button v-if="w && R.status !== 'within_tolerance'" class="btn-primary mt-3" @click="settle">Settle variance</button>
      </div>
      <div class="card overflow-x-auto"><div class="card-h">Settlements</div><table class="tbl"><thead><tr><th>No</th><th>Date</th><th class="num">kg</th><th>Direction</th><th class="num">Value</th></tr></thead>
        <tbody><tr v-for="s in c.settlements" :key="s.id"><td>{{ s.no }}</td><td>{{ date(s.date) }}</td><td class="num">{{ num(s.settled_kg) }}</td><td>{{ human(s.direction) }}</td><td class="num">{{ tk(s.amount) }}</td></tr><tr v-if="!c.settlements.length"><td colspan="5" class="py-6 text-center text-slate-400">None.</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'ledger'" class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Date</th><th>Kind</th><th>Material</th><th>Ref</th><th class="num">In kg</th><th class="num">Out kg</th><th>Narration</th></tr></thead>
      <tbody><tr v-for="l in c.ledger" :key="l.id"><td>{{ date(l.date) }}</td><td>{{ l.kind }}</td><td>{{ l.material === 'fg' ? 'Finished goods' : R.contract.material_in }}</td><td class="text-xs">{{ l.ref_no }}</td><td class="num">{{ l.in_kg ? num(l.in_kg) : '' }}</td><td class="num">{{ l.out_kg ? num(l.out_kg) : '' }}</td><td class="text-xs">{{ l.narration }}{{ l.vehicle_no ? ' · ' + l.vehicle_no : '' }}</td></tr></tbody></table>
      <p class="p-3 text-xs text-slate-400">Customer-owned material — kept out of the company stock ledger and stock valuation.</p></div>

    <div v-else-if="tab === 'jobs'" class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Job</th><th>Date</th><th class="num">Input kg</th><th class="num">Output kg</th><th class="num">Yield</th><th>Size</th><th>Heat / campaign</th></tr></thead>
      <tbody><tr v-for="j in c.jobs" :key="j.id"><td>{{ j.no }}</td><td>{{ date(j.date) }}</td><td class="num">{{ num(j.input_kg) }}</td><td class="num">{{ num(j.output_kg) }}</td><td :class="['num', j.yield_pct < R.contract.agreed_yield_pct ? 'text-bad' : 'text-ok']">{{ pct(j.yield_pct, 2) }}</td><td>{{ j.size_mm ? j.size_mm + ' mm' : '—' }}</td><td>{{ j.heat_ref }}</td></tr>
        <tr v-if="!c.jobs.length"><td colspan="7" class="py-6 text-center text-slate-400">No production yet.</td></tr></tbody></table></div>

    <div v-else class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Mushak 6.4</th><th>Date</th><th>Vehicle</th><th class="num">kg</th><th>Invoice</th><th class="num">Charge + VAT</th><th></th></tr></thead>
      <tbody><tr v-for="d in c.deliveries" :key="d.id"><td>{{ d.mushak64_no }}</td><td>{{ date(d.date) }}</td><td>{{ d.vehicle_no }}</td><td class="num">{{ num(d.qty_kg) }}</td><td>{{ d.invoice_no }}</td><td class="num">{{ tk(d.total) }}</td><td><RouterLink :to="`/print/toll/${d.id}`" class="btn-ghost btn-sm">Print</RouterLink></td></tr>
        <tr v-if="!c.deliveries.length"><td colspan="7" class="py-6 text-center text-slate-400">No deliveries.</td></tr></tbody></table></div>
  </template>

  <Modal v-if="nc" title="New conversion contract" @close="nc = null">
    <div class="grid grid-cols-2 gap-3"><div class="col-span-2"><label class="label">Customer</label><select v-model="nc.customer_id" class="input"><option value="">—</option><option v-for="x in store.meta?.customers" :key="x.id" :value="x.id">{{ x.code }} · {{ x.name }}</option></select></div>
      <div><label class="label">Material in</label><select v-model="nc.material_in" class="input"><option>Scrap</option><option>Billet</option></select></div><div><label class="label">Product out</label><select v-model="nc.product_out" class="input"><option>TMT rebar</option><option>Billet</option></select></div>
      <div><label class="label">Agreed yield %</label><input v-model="nc.agreed_yield_pct" type="number" step="0.1" class="input" /></div><div><label class="label">Conversion charge ৳/MT</label><input v-model="nc.charge_per_mt" type="number" class="input" /></div>
      <div><label class="label">Loss tolerance %</label><input v-model="nc.loss_tolerance_pct" type="number" step="0.1" class="input" /></div><div><label class="label">Settlement rate ৳/MT</label><input v-model="nc.settlement_rate_per_mt" type="number" class="input" /></div>
      <div><label class="label">Valid from</label><input v-model="nc.valid_from" type="date" class="input" /></div><div><label class="label">Valid to</label><input v-model="nc.valid_to" type="date" class="input" /></div></div>
    <template #footer><button class="btn-ghost" @click="nc = null">Cancel</button><button class="btn-primary" @click="create">Create</button></template>
  </Modal>
  <Modal v-if="act" :title="act.kind === 'inward' ? 'Receive customer material' : act.kind === 'job' ? 'Production against job order' : 'Deliver finished goods'" @close="act = null">
    <div class="grid grid-cols-2 gap-3">
      <template v-if="act.kind !== 'job'"><div><label class="label">Quantity (MT)</label><input v-model="act.qty_mt" type="number" step="0.01" class="input" /></div><div><label class="label">Vehicle no.</label><input v-model="act.vehicle_no" class="input" /></div></template>
      <template v-else><div><label class="label">Input issued (MT) — balance {{ mt(R.input_balance_kg) }}</label><input v-model="act.input_mt" type="number" step="0.01" class="input" /></div><div><label class="label">Output (MT)</label><input v-model="act.output_mt" type="number" step="0.01" class="input" /></div>
        <div><label class="label">Size mm</label><input v-model="act.size_mm" type="number" class="input" /></div><div><label class="label">Heat / campaign ref</label><input v-model="act.heat_ref" class="input" /></div></template>
    </div>
    <p v-if="act.kind === 'delivery'" class="mt-2 text-xs text-slate-500">FG balance {{ mt(R.fg_balance_kg) }} MT. A Mushak 6.4 challan and a conversion invoice ({{ tk(R.contract.charge_per_mt) }}/MT + VAT) are generated.</p>
    <template #footer><button class="btn-ghost" @click="act = null">Cancel</button><button class="btn-primary" @click="post">Post</button></template>
  </Modal>
</template>
