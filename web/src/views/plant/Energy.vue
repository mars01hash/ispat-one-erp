<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { store, can, toast } from '../../store';
import { num, tk, tkShort, pct, date, dateTime } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import BarChart from '../../components/BarChart.vue';

type Tab = 'overview' | 'readings' | 'interruptions' | 'bills' | 'allocation' | 'loadshed';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['readings', 'Meter readings'], ['interruptions', 'Grid interruptions'], ['bills', 'Utility bills'], ['allocation', 'Cost allocation'], ['loadshed', 'Load-shedding plan']];
const route = useRoute(), router = useRouter();
const tab = ref<Tab>((route.query.tab as Tab) || 'overview');
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); load(); });
const w = computed(() => can('energy', 'w'));
const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const prevMonth = (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(0); return d.toISOString().slice(0, 7); })();

const ov = ref<any>(null), meters = ref<any[]>([]), readings = ref<any[]>([]), intr = ref<any[]>([]), bills = ref<any[]>([]), alloc = ref<any>(null), loads = ref<any[]>([]), shed = ref<any>(null);
const shedKw = ref(8000), allocMonth = ref(prevMonth), readDate = ref('');
async function load() {
  if (!meters.value.length) meters.value = await api.get('/energy/meters');
  if (tab.value === 'overview') ov.value = await api.get('/energy/overview');
  if (tab.value === 'readings') readings.value = await api.get(`/energy/readings?from=${new Date(Date.now() - 13 * 86400_000).toISOString().slice(0, 10)}`);
  if (tab.value === 'interruptions') intr.value = await api.get('/energy/interruptions');
  if (tab.value === 'bills') bills.value = await api.get('/energy/bills');
  if (tab.value === 'allocation') alloc.value = await api.get(`/energy/allocation?month=${allocMonth.value}`);
  if (tab.value === 'loadshed') loads.value = await api.get('/energy/load-plan');
}
onMounted(load);

/* Readings grid: one row per date, one column per meter */
const grid = computed(() => {
  const by: Record<string, any> = {};
  for (const r of readings.value) (by[r.date] ??= { date: r.date })[r.code] = r;
  return Object.values(by).filter((x: any) => !readDate.value || x.date === readDate.value);
});
const rd = ref<any>(null);
const openReading = () => (rd.value = { meter_id: meters.value[0]?.id, date: today, consumption: '', peak: 0, max_kva: '', pf: '' });
async function saveReading() { await api.post('/energy/readings', rd.value); toast('Reading saved (manual readings are never overwritten by derivation)'); rd.value = null; load(); }
async function derive() { const r = await api.post('/energy/readings/derive', {}); toast(`${r.readings} readings refreshed from heat & rolling logs`); load(); }

const it = ref<any>(null);
const openIntr = () => (it.value = { type: 'Grid outage', start_ts: today + 'T10:00', end_ts: today + 'T10:30', feeder: '132 kV incomer', areas_affected: 'Melt shop, Rolling mill', production_loss_mt: 0, heats_delayed: 0, remarks: '' });
async function saveIntr() { await api.post('/energy/interruptions', { ...it.value, start_ts: new Date(it.value.start_ts + ':00+06:00').toISOString(), end_ts: new Date(it.value.end_ts + ':00+06:00').toISOString() }); toast('Interruption logged'); it.value = null; load(); }

const bill = ref<any>(null);
const openBill = () => (bill.value = { meter_code: 'INC-132', month: prevMonth, period_from: prevMonth + '-01', period_to: prevMonth + '-28', billed_units: '', billed_peak: 0, demand_kva: 0, billed_pf: '', energy_charge: 0, demand_charge: 0, pf_penalty: 0, vat: 0, total: '', due_date: '' });
async function saveBill() { const r = await api.post('/energy/bills', bill.value); toast(`Bill ${r.no} recorded — variance vs meter ${r.variance_pct}%`); bill.value = null; load(); }
async function billAct(b: any, action: string) {
  const remarks = action === 'dispute' ? prompt('Reason for dispute') : undefined;
  if (action === 'dispute' && !remarks) return;
  await api.post(`/energy/bills/${b.id}/${action}`, { remarks });
  toast(`Bill ${b.no}: ${action}`);
  load();
}
const tol = computed(() => 1);
async function simulate() { shed.value = await api.post('/energy/load-plan/simulate', { shed_kw: shedKw.value }); }
</script>

<template>
  <PageHead title="Energy & Utilities" sub="Feeder meters, kWh/MT by area, peak/off-peak, maximum demand & power factor, grid interruptions, utility bill reconciliation and cost allocation.">
    <button v-if="w && tab === 'readings'" class="btn-primary" @click="openReading">+ Manual reading</button>
    <button v-if="w && tab === 'interruptions'" class="btn-primary" @click="openIntr">+ Log interruption</button>
    <button v-if="w && tab === 'bills'" class="btn-primary" @click="openBill">+ Record utility bill</button>
  </PageHead>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span></div>

  <template v-if="tab === 'overview' && ov">
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
      <Kpi label="Melt shop kWh/MT" :value="num(ov.kpis.melt_kwh_per_mt)" :sub="`EAF ${num(ov.kpis.eaf_kwh_per_mt)} · liquid`" :tone="ov.kpis.melt_kwh_per_mt > 520 ? 'warn' : undefined" />
      <Kpi label="Rolling mill kWh/MT" :value="num(ov.kpis.mill_kwh_per_mt)" sub="per MT rebar" />
      <Kpi label="Plant kWh/MT rebar" :value="num(ov.kpis.total_kwh_per_mt_rebar)" :sub="`${num(ov.kpis.grid_mwh)} MWh grid`" />
      <Kpi label="RHF gas m³/MT" :value="num(ov.kpis.gas_m3_per_mt, 1)" />
      <Kpi label="Max demand" :value="num(ov.kpis.max_demand_kva) + ' kVA'" :sub="`contract ${num(ov.kpis.contract_demand_kva)} · ${date(ov.kpis.max_demand_date)}`" />
      <Kpi label="Power factor" :value="num(ov.kpis.pf_avg, 3)" :tone="ov.kpis.pf_days_below ? 'warn' : 'ok'" :sub="`min ${ov.kpis.pf_min} · ${ov.kpis.pf_days_below} day(s) < threshold`" />
      <Kpi label="Peak-hour share" :value="pct(ov.kpis.peak_share_pct)" sub="17:00–23:00 units" />
      <Kpi label="Energy cost / MT" :value="tk(ov.kpis.energy_cost_per_mt)" :sub="tkShort(ov.kpis.energy_cost)" tone="accent" />
    </div>
    <div class="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <div class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Daily consumption by area (MWh)</div>
        <BarChart :data="ov.series" x-key="date" :x-fmt="(d: string) => d.slice(8)" unit="MWh" :series="[{ key: 'melt_mwh', label: 'Melt shop', color: '#e8590c' }, { key: 'mill_mwh', label: 'Rolling mill', color: '#1e3a5f' }, { key: 'aux_mwh', label: 'Utilities', color: '#94a3b8' }]" />
      </div>
      <div class="card">
        <div class="card-h">Period {{ date(ov.from) }} – {{ date(ov.to) }}</div>
        <div class="space-y-1.5 p-4 text-sm">
          <div class="flex justify-between"><span class="text-slate-500">Liquid steel / rebar</span><span>{{ num(ov.production.liquid_mt) }} / {{ num(ov.production.rebar_mt) }} MT</span></div>
          <div class="flex justify-between"><span class="text-slate-500">Utilities kWh/MT liquid</span><span>{{ num(ov.kpis.aux_kwh_per_mt, 1) }}</span></div>
          <div class="flex justify-between"><span class="text-slate-500">Water m³/MT liquid</span><span>{{ num(ov.kpis.water_m3_per_mt, 2) }}</span></div>
          <div class="flex justify-between"><span class="text-slate-500">Incomer vs feeder losses</span><span>{{ pct(ov.kpis.losses_pct, 2) }}</span></div>
          <div class="flex justify-between"><span class="text-slate-500">Colony & offices</span><span>{{ num(ov.kpis.colony_mwh) }} MWh</span></div>
          <div class="flex justify-between"><span class="text-slate-500">Grid interruptions</span><span>{{ ov.kpis.interruptions }} · {{ num(ov.kpis.interruption_min) }} min</span></div>
          <div class="flex justify-between"><span class="text-slate-500">Production lost to power</span><span class="font-semibold text-bad">{{ num(ov.kpis.interruption_loss_mt, 1) }} MT</span></div>
        </div>
      </div>
    </div>
    <div class="card mt-4 overflow-x-auto">
      <div class="card-h">Daily specific consumption, demand and power factor</div>
      <table class="tbl"><thead><tr><th>Date</th><th class="num">Melt kWh/MT</th><th class="num">Mill kWh/MT</th><th class="num">Grid MWh</th><th class="num">Gas m³</th><th class="num">Max kVA</th><th class="num">PF</th></tr></thead>
        <tbody><tr v-for="d in [...ov.series].reverse()" :key="d.date"><td>{{ date(d.date) }}</td><td class="num">{{ num(d.melt_kwh_per_mt) }}</td><td class="num">{{ num(d.mill_kwh_per_mt) }}</td><td class="num">{{ num(d.incomer / 1000, 1) }}</td><td class="num">{{ num(d.gas) }}</td><td class="num">{{ num(d.max_kva) }}</td><td class="num" :class="d.pf && d.pf < 0.95 ? 'font-semibold text-bad' : ''">{{ d.pf ?? '—' }}</td></tr></tbody></table>
    </div>
  </template>

  <template v-if="tab === 'readings'">
    <div class="mb-3 flex flex-wrap items-end gap-2"><div><label class="label">Date</label><input v-model="readDate" type="date" class="input" /></div><button v-if="w" class="btn-ghost" @click="derive">Refresh derived readings (30 days)</button>
      <span class="pb-2 text-xs text-slate-500">Derived readings come from heat/rolling kWh &amp; gas; manual readings (marked ✎) override them.</span></div>
    <div class="card overflow-x-auto">
      <table class="tbl text-xs">
        <thead><tr><th>Date</th><th v-for="m in meters" :key="m.id" class="num" :title="m.name">{{ m.code }}<div class="font-normal normal-case">{{ m.unit }}</div></th></tr></thead>
        <tbody><tr v-for="g in grid" :key="g.date"><td>{{ date(g.date) }}</td><td v-for="m in meters" :key="m.id" class="num">{{ g[m.code] ? num(g[m.code].consumption) : '—' }}<span v-if="g[m.code]?.source === 'manual'" class="text-molten"> ✎</span></td></tr></tbody>
      </table>
      <p v-if="!grid.length" class="p-4 text-sm text-slate-500">No readings for this selection.</p>
    </div>
  </template>

  <template v-if="tab === 'interruptions'">
    <div class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Start</th><th class="num">Minutes</th><th>Type</th><th>Feeder</th><th>Areas affected</th><th class="num">Loss MT</th><th class="num">Heats delayed</th><th>Remarks</th></tr></thead>
        <tbody><tr v-for="x in intr" :key="x.id"><td>{{ dateTime(x.start_ts) }}</td><td class="num">{{ num(x.minutes) }}</td><td><Chip :s="x.type === 'Voltage dip' ? 'pending' : 'danger'" :label="x.type" /></td><td>{{ x.feeder }}</td><td>{{ x.areas_affected }}</td><td class="num">{{ num(x.production_loss_mt, 1) }}</td><td class="num">{{ x.heats_delayed || '' }}</td><td class="text-xs">{{ x.remarks }}</td></tr></tbody></table>
      <p v-if="!intr.length" class="p-4 text-sm text-slate-500">No interruptions in the last 30 days.</p>
    </div>
  </template>

  <template v-if="tab === 'bills'">
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Bill</th><th>Utility</th><th>Period</th><th class="num">Billed units</th><th class="num">Metered</th><th class="num">Variance</th><th class="num">Bill total</th><th class="num">Tariff check</th><th>Status</th><th></th></tr></thead>
        <tbody><tr v-for="b in bills" :key="b.id">
          <td class="font-medium text-navy">{{ b.no }}<div class="text-xs font-normal text-slate-400">{{ b.account_no }}</div></td><td>{{ b.provider }} · {{ b.utility }}</td><td>{{ date(b.period_from) }} – {{ date(b.period_to) }}</td>
          <td class="num">{{ num(b.billed_units) }}</td><td class="num">{{ num(b.metered_units) }}</td><td class="num" :class="Math.abs(b.variance_pct) > tol ? 'font-semibold text-bad' : 'text-ok'">{{ b.variance_pct > 0 ? '+' : '' }}{{ pct(b.variance_pct, 2) }}</td>
          <td class="num">{{ tk(b.total) }}</td><td class="num text-xs">{{ tk(b.expected_amount) }}<div :class="Math.abs(b.total - b.expected_amount) / b.expected_amount > 0.01 ? 'text-bad' : 'text-slate-400'">on metered units</div></td>
          <td><Chip :s="b.status === 'posted' ? 'posted' : b.status === 'disputed' ? 'danger' : b.status === 'verified' ? 'approved' : 'pending'" :label="b.status" /><div v-if="b.journal_no" class="text-xs text-slate-400">{{ b.journal_no }}</div></td>
          <td class="whitespace-nowrap"><template v-if="w"><button v-if="b.status === 'received' && b.created_by !== store.user?.username" class="btn-ok btn-sm" @click="billAct(b, 'verify')">Verify</button>
            <button v-if="b.status === 'verified'" class="btn-navy btn-sm" @click="billAct(b, 'post')">Post to GL</button>
            <button v-if="['received', 'verified'].includes(b.status)" class="btn-ghost btn-sm ml-1" @click="billAct(b, 'dispute')">Dispute</button></template></td>
        </tr></tbody>
      </table>
      <p v-if="!bills.length" class="p-4 text-sm text-slate-500">No utility bills recorded.</p>
      <p class="border-t border-slate-100 p-3 text-xs text-slate-500">Variance = billed − metered on the tariff meter for the billing period. Verification must be done by someone other than whoever entered the bill. Posting splits the bill across cost centres by metered use (Dr 5200/5210, Cr 2500).</p>
    </div>
  </template>

  <template v-if="tab === 'allocation'">
    <div class="mb-3"><label class="label">Month</label><input v-model="allocMonth" type="month" class="input w-auto" @change="load" /></div>
    <template v-if="alloc">
      <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi v-for="c in alloc.cost_centers" :key="c.cost_center" :label="c.cost_center" :value="tkShort(c.cost)" :sub="c.per_mt ? `${tk(c.per_mt)} ${c.per_mt_basis}` : `${num(c.power_kwh)} kWh`" />
      </div>
      <div class="card overflow-x-auto">
        <table class="tbl"><thead><tr><th>Meter</th><th>Cost centre</th><th>Utility</th><th class="num">Units</th><th class="num">Incl. losses</th><th class="num">Rate</th><th>Basis</th><th class="num">Cost</th></tr></thead>
          <tbody><tr v-for="l in alloc.lines" :key="l.meter"><td><b>{{ l.meter }}</b> <span class="text-xs text-slate-400">{{ l.name }}</span></td><td>{{ l.cost_center }}</td><td>{{ l.provider }}</td><td class="num">{{ num(l.units) }} {{ l.unit }}</td><td class="num">{{ num(l.units_incl_losses) }}</td><td class="num">{{ num(l.rate, 2) }}</td><td><Chip :s="l.rate_basis === 'bill' ? 'ok' : 'pending'" :label="l.rate_basis" /></td><td class="num">{{ tk(l.cost) }}</td></tr>
            <tr class="font-semibold"><td colspan="7">Total (PDB loss factor {{ alloc.loss_factor }})</td><td class="num">{{ tk(alloc.total_cost) }}</td></tr></tbody></table>
      </div>
    </template>
  </template>

  <template v-if="tab === 'loadshed'">
    <div class="grid gap-4 lg:grid-cols-2">
      <div class="card overflow-x-auto">
        <div class="card-h">Shedding priority list</div>
        <table class="tbl"><thead><tr><th>#</th><th>Load</th><th class="num">kW</th><th>Action</th><th class="num">MT/h lost</th></tr></thead>
          <tbody><tr v-for="l in loads" :key="l.id" :class="l.essential ? 'bg-ok/5' : ''"><td>{{ l.priority }}</td><td>{{ l.load_name }} <Chip v-if="l.essential" s="ok" label="protected" /></td><td class="num">{{ num(l.kw) }}</td><td class="text-xs">{{ l.action }}</td><td class="num">{{ l.impact_mt_per_hr || '' }}</td></tr></tbody></table>
      </div>
      <div class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Utility asks us to shed load</div>
        <div class="flex items-end gap-2"><div><label class="label">Load to shed (kW)</label><input v-model.number="shedKw" type="number" step="500" class="input w-40" /></div><button class="btn-primary" @click="simulate">Build shedding sequence</button></div>
        <div v-if="shed" class="mt-4 text-sm">
          <div :class="shed.met ? 'text-ok' : 'text-bad'" class="mb-2 font-semibold">{{ shed.met ? 'Target met' : 'Target cannot be met without protected loads' }}: {{ num(shed.achieved_kw) }} kW shed · production impact {{ num(shed.production_impact_mt_per_hr, 1) }} MT/h</div>
          <ol class="list-decimal space-y-1 pl-5"><li v-for="s in shed.steps" :key="s.id">{{ s.load_name }} — {{ num(s.kw) }} kW <span class="text-xs text-slate-500">(cumulative {{ num(s.cumulative_kw) }} kW) · {{ s.action }}</span></li></ol>
          <div class="mt-3 text-xs text-slate-500">Never shed: {{ shed.protected.map((p: any) => p.load_name).join('; ') }}</div>
        </div>
      </div>
    </div>
  </template>

  <Modal v-if="rd" title="Manual meter reading" @close="rd = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Meter</label><select v-model.number="rd.meter_id" class="input"><option v-for="m in meters" :key="m.id" :value="m.id">{{ m.code }} · {{ m.name }} ({{ m.unit }})</option></select></div>
      <div><label class="label">Date</label><input v-model="rd.date" type="date" :max="today" class="input" /></div>
      <div><label class="label">Consumption</label><input v-model.number="rd.consumption" type="number" class="input" /></div>
      <div><label class="label">of which peak-hour</label><input v-model.number="rd.peak" type="number" class="input" /></div>
      <div><label class="label">Max demand kVA</label><input v-model.number="rd.max_kva" type="number" class="input" /></div>
      <div><label class="label">Power factor</label><input v-model.number="rd.pf" type="number" step="0.001" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="rd = null">Cancel</button><button class="btn-primary" @click="saveReading">Save</button></template>
  </Modal>

  <Modal v-if="it" title="Grid / utility interruption" @close="it = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Type</label><select v-model="it.type" class="input"><option>Grid outage</option><option>Load shedding</option><option>Feeder tripping</option><option>Voltage dip</option><option>Gas pressure low</option></select></div>
      <div><label class="label">Feeder</label><input v-model="it.feeder" class="input" /></div>
      <div><label class="label">From</label><input v-model="it.start_ts" type="datetime-local" class="input" /></div>
      <div><label class="label">To</label><input v-model="it.end_ts" type="datetime-local" class="input" /></div>
      <div class="col-span-2"><label class="label">Areas affected</label><input v-model="it.areas_affected" class="input" /></div>
      <div><label class="label">Production loss MT</label><input v-model.number="it.production_loss_mt" type="number" class="input" /></div>
      <div><label class="label">Heats delayed</label><input v-model.number="it.heats_delayed" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Remarks</label><input v-model="it.remarks" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="it = null">Cancel</button><button class="btn-primary" @click="saveIntr">Log</button></template>
  </Modal>

  <Modal v-if="bill" title="Record utility bill" wide @close="bill = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div class="col-span-2"><label class="label">Tariff meter / account</label><select v-model="bill.meter_code" class="input"><option v-for="m in meters.filter((x) => x.is_main && ['PDB', 'REB', 'Titas'].includes(x.provider))" :key="m.code" :value="m.code">{{ m.provider }} · {{ m.account_no }} ({{ m.code }})</option></select></div>
      <div><label class="label">Bill month</label><input v-model="bill.month" type="month" class="input" /></div>
      <div><label class="label">Due date</label><input v-model="bill.due_date" type="date" class="input" /></div>
      <div><label class="label">Reading from</label><input v-model="bill.period_from" type="date" class="input" /></div>
      <div><label class="label">Reading to</label><input v-model="bill.period_to" type="date" class="input" /></div>
      <div><label class="label">Billed units</label><input v-model.number="bill.billed_units" type="number" class="input" /></div>
      <div><label class="label">Peak units</label><input v-model.number="bill.billed_peak" type="number" class="input" /></div>
      <div><label class="label">Demand kVA</label><input v-model.number="bill.demand_kva" type="number" class="input" /></div>
      <div><label class="label">Billed PF</label><input v-model.number="bill.billed_pf" type="number" step="0.001" class="input" /></div>
      <div><label class="label">Energy charge</label><input v-model.number="bill.energy_charge" type="number" class="input" /></div>
      <div><label class="label">Demand charge</label><input v-model.number="bill.demand_charge" type="number" class="input" /></div>
      <div><label class="label">PF penalty</label><input v-model.number="bill.pf_penalty" type="number" class="input" /></div>
      <div><label class="label">VAT</label><input v-model.number="bill.vat" type="number" class="input" /></div>
      <div><label class="label">Bill total</label><input v-model.number="bill.total" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="bill = null">Cancel</button><button class="btn-primary" @click="saveBill">Record & reconcile</button></template>
  </Modal>
</template>
