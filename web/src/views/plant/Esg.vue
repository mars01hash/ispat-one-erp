<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { store, can, toast } from '../../store';
import { num, pct, date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import BarChart from '../../components/BarChart.vue';
import Register from '../../components/Register.vue';

type Tab = 'overview' | 'dispatch' | 'environment' | 'training' | 'factors';
const TABS: [Tab, string][] = [['overview', 'Carbon & KPIs'], ['dispatch', 'Shipment emissions'], ['environment', 'Waste & water'], ['training', 'Training log'], ['factors', 'Factors & installation']];
const route = useRoute(), router = useRouter();
const tab = ref<Tab>((route.query.tab as Tab) || 'overview');
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); load(); });
const w = computed(() => can('esg', 'w'));
const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const from = ref(new Date(Date.now() - 29 * 86400_000).toISOString().slice(0, 10)), to = ref(today);
const fy = (() => { const y = +today.slice(0, 4), m = +today.slice(5, 7); const s = m >= 7 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; })();

const ov = ref<any>(null), dsp = ref<any[]>([]), dq = ref(''), factors = ref<any[]>([]), inst = ref<any>(null), waste = ref<any[]>([]);
async function load() {
  if (tab.value === 'overview' || tab.value === 'environment') ov.value = await api.get(`/esg/overview?from=${from.value}&to=${to.value}`);
  if (tab.value === 'dispatch') dsp.value = await api.get(`/esg/dispatches${dq.value ? `?q=${encodeURIComponent(dq.value)}` : ''}`);
  if (tab.value === 'environment') waste.value = await api.get('/esg/waste');
  if (tab.value === 'factors') { factors.value = await api.get('/esg/factors'); inst.value = await api.get('/esg/installation'); }
}
onMounted(load);
const trend = computed(() => (ov.value?.series ?? []).filter((s: any) => s.t_per_t_rebar != null));
const s1 = computed(() => (ov.value?.breakdown ?? []).filter((b: any) => b.scope === 1));
const s2 = computed(() => (ov.value?.breakdown ?? []).filter((b: any) => b.scope === 2));
const maxB = computed(() => Math.max(1, ...(ov.value?.breakdown ?? []).map((b: any) => b.t)));

async function saveFactor(x: any) { await api.put(`/esg/factors/${x.key}`, { value: x.value }); toast(`${x.label} = ${x.value} ${x.unit}`); }
async function saveInst() { inst.value = await api.put('/esg/installation', inst.value); toast('Installation details saved'); }
const wf = ref<any>({ month: today.slice(0, 7), stream: 'EAF slag', generated_t: 0, utilised_t: 0, route: '' });
async function saveWaste() { await api.post('/esg/waste', wf.value); toast('Waste figures logged'); load(); }
async function pack() {
  const res = await fetch(`/api/esg/datapack.csv?fy=${fy}`, { headers: { authorization: `Bearer ${store.token}` } });
  if (!res.ok) { toast('Download failed', 'error'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob());
  a.download = `esg-data-pack-${fy}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
</script>

<template>
  <PageHead title="ESG, Carbon & Sustainability" sub="Scope 1 & 2 from actual heat, rolling and meter data; intensity per tonne; recycled content; buyer-ready shipment emissions; environmental and social KPIs.">
    <button class="btn-navy" @click="pack">Annual data pack {{ fy }} (CSV)</button>
  </PageHead>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span></div>

  <div v-if="tab === 'overview' || tab === 'environment'" class="mb-3 flex flex-wrap items-end gap-2">
    <div><label class="label">From</label><input v-model="from" type="date" class="input" /></div>
    <div><label class="label">To</label><input v-model="to" type="date" class="input" /></div>
    <button class="btn-ghost" @click="load">Show</button>
  </div>

  <template v-if="tab === 'overview' && ov">
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      <Kpi label="t CO₂ / t liquid" :value="num(ov.totals.t_per_t_liquid, 3)" />
      <Kpi label="t CO₂ / t billet" :value="num(ov.totals.t_per_t_billet, 3)" />
      <Kpi label="t CO₂ / t rebar" :value="num(ov.totals.t_per_t_rebar, 3)" tone="accent" :sub="`direct ${ov.totals.rebar_direct_t_per_t} · indirect ${ov.totals.rebar_indirect_t_per_t}`" />
      <Kpi label="Scope 1" :value="num(ov.totals.scope1_t) + ' t'" />
      <Kpi label="Scope 2" :value="num(ov.totals.scope2_t) + ' t'" :sub="ov.energy_meters_used ? 'metered grid kWh' : 'heat/mill kWh'" />
      <Kpi label="Recycled content" :value="pct(ov.recycled.recycled_pct)" tone="ok" :sub="`post-consumer ${pct(ov.recycled.post_consumer_pct)}`" />
      <Kpi label="LTIFR" :value="ov.social.ltifr == null ? '—' : num(ov.social.ltifr, 2)" :sub="`${ov.social.lti ?? 0} LTI · ${num(ov.social.man_hours)} man-h`" />
    </div>
    <div class="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <div class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Daily intensity (kg CO₂ per t)</div>
        <BarChart v-if="trend.length" :data="trend.map((s: any) => ({ ...s, liq: Math.round(s.t_per_t_liquid * 1000), reb: Math.round(s.t_per_t_rebar * 1000) }))" x-key="date" :x-fmt="(d: string) => d.slice(8)" unit="kg" :series="[{ key: 'liq', label: 'per t liquid', color: '#94a3b8' }, { key: 'reb', label: 'per t rebar', color: '#15803d' }]" />
        <p v-else class="text-sm text-slate-500">No production in the period.</p>
      </div>
      <div class="card">
        <div class="card-h">Emission sources ({{ date(ov.from) }} – {{ date(ov.to) }})</div>
        <div class="p-4 text-sm">
          <div class="mb-1 text-xs font-semibold text-slate-500">SCOPE 1 — DIRECT</div>
          <div v-for="b in s1" :key="b.source" class="mb-1.5"><div class="flex justify-between"><span>{{ b.source }}</span><span class="tabular-nums">{{ num(b.t, 1) }} t</span></div><div class="h-1.5 rounded bg-slate-100"><div class="h-1.5 rounded bg-molten" :style="{ width: (b.t / maxB) * 100 + '%' }"></div></div></div>
          <div class="mt-3 mb-1 text-xs font-semibold text-slate-500">SCOPE 2 — PURCHASED ELECTRICITY</div>
          <div v-for="b in s2" :key="b.source" class="mb-1.5"><div class="flex justify-between"><span>{{ b.source }}</span><span class="tabular-nums">{{ num(b.t, 1) }} t</span></div><div class="h-1.5 rounded bg-slate-100"><div class="h-1.5 rounded bg-navy" :style="{ width: (b.t / maxB) * 100 + '%' }"></div></div></div>
        </div>
      </div>
    </div>
    <div class="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
      <Kpi label="Water intensity" :value="num(ov.environment.water_m3_per_t, 2) + ' m³/t'" :sub="ov.environment.water_basis" />
      <Kpi v-for="w2 in ov.environment.waste" :key="w2.stream" :label="`${w2.stream} utilisation`" :value="pct(w2.utilisation_pct)" :sub="`${num(w2.generated_t)} t generated`" />
      <Kpi label="Training hours" :value="num(ov.social.training_hours)" :sub="`${num(ov.social.training_hours_per_employee, 2)} h per employee`" />
      <Kpi label="OT within legal limit" :value="pct(ov.social.ot_compliance_pct)" :sub="`wage benchmark ${pct(ov.social.wage_compliance_pct)}`" />
    </div>
  </template>

  <template v-if="tab === 'dispatch'">
    <div class="mb-3 flex gap-2"><input v-model="dq" class="input max-w-xs" placeholder="Dispatch no. or customer" @keyup.enter="load" /><button class="btn-ghost" @click="load">Search</button></div>
    <div class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Dispatch</th><th>Date</th><th>Customer</th><th>Destination</th><th class="num">MT</th><th></th></tr></thead>
        <tbody><tr v-for="d in dsp" :key="d.id"><td class="font-medium text-navy">{{ d.no }}</td><td>{{ date(d.date) }}</td><td>{{ d.customer }}</td><td>{{ d.district }}</td><td class="num">{{ num(d.bundle_kg / 1000, 2) }}</td><td><a :href="`/print/esg/dispatch/${d.id}`" target="_blank" class="text-molten">Embedded-emissions statement</a></td></tr></tbody></table>
      <p v-if="!dsp.length" class="p-4 text-sm text-slate-500">No completed dispatches.</p>
    </div>
  </template>

  <template v-if="tab === 'environment' && ov">
    <div class="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <div class="card overflow-x-auto"><div class="card-h">Waste & by-product log</div>
        <table class="tbl"><thead><tr><th>Month</th><th>Stream</th><th class="num">Generated t</th><th class="num">Utilised t</th><th class="num">Utilisation</th><th>Route</th></tr></thead>
          <tbody><tr v-for="x in waste" :key="x.month + x.stream"><td>{{ x.month }}</td><td>{{ x.stream }}</td><td class="num">{{ num(x.generated_t, 1) }}</td><td class="num">{{ num(x.utilised_t, 1) }}</td><td class="num">{{ pct(x.generated_t ? (x.utilised_t / x.generated_t) * 100 : null) }}</td><td class="text-xs">{{ x.route }}</td></tr></tbody></table>
        <p v-if="!waste.length" class="p-4 text-sm text-slate-500">Nothing logged yet.</p>
        <div class="border-t border-slate-100 p-4 text-sm"><b>This period</b> (estimated where not logged):
          <span v-for="x in ov.environment.waste" :key="x.stream" class="ml-3">{{ x.stream }} {{ num(x.generated_t) }} t</span> · water {{ num(ov.environment.water_m3) }} m³</div>
      </div>
      <div v-if="w" class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Log a month</div>
        <div class="grid grid-cols-2 gap-2">
          <div><label class="label">Month</label><input v-model="wf.month" type="month" class="input" /></div>
          <div><label class="label">Stream</label><select v-model="wf.stream" class="input"><option>EAF slag</option><option>Bag-filter dust</option><option>Mill scale</option></select></div>
          <div><label class="label">Generated t</label><input v-model.number="wf.generated_t" type="number" class="input" /></div>
          <div><label class="label">Utilised t</label><input v-model.number="wf.utilised_t" type="number" class="input" /></div>
          <div class="col-span-2"><label class="label">Route</label><input v-model="wf.route" class="input" /></div>
        </div>
        <button class="btn-primary mt-3" @click="saveWaste">Save</button>
      </div>
    </div>
  </template>

  <Register v-if="tab === 'training'" reg="esg_training" />

  <template v-if="tab === 'factors'">
    <div class="grid gap-4 lg:grid-cols-2">
      <div class="card overflow-x-auto"><div class="card-h">Emission & activity factors</div>
        <table class="tbl"><thead><tr><th>Factor</th><th class="num">Value</th><th>Unit</th><th>Source</th></tr></thead>
          <tbody><tr v-for="x in factors" :key="x.key"><td>{{ x.label }}<div class="text-xs text-slate-400">{{ x.category }}</div></td><td class="num"><input v-if="w" v-model.number="x.value" type="number" step="any" class="input w-24 py-1 text-right" @change="saveFactor(x)" /><span v-else>{{ x.value }}</span></td><td class="text-xs">{{ x.unit }}</td><td class="text-xs text-slate-500">{{ x.source }}</td></tr></tbody></table></div>
      <div v-if="inst" class="card p-4"><div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Installation (used on buyer statements)</div>
        <div v-for="(v, k) in inst" :key="k" class="mb-2"><label class="label">{{ String(k).replace(/_/g, ' ') }}</label><input v-model="inst[k]" class="input" :disabled="!w" /></div>
        <button v-if="w" class="btn-primary" @click="saveInst">Save</button></div>
    </div>
  </template>
</template>
