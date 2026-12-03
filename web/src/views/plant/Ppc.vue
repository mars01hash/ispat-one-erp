<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { can, toast } from '../../store';
import { num, tk, pct, date, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import BarChart from '../../components/BarChart.vue';

type Tab = 'overview' | 'mps' | 'campaign' | 'melt' | 'pva' | 'materials' | 'mix';
const TABS: [Tab, string][] = [['overview', 'Overview'], ['mps', 'Master schedule'], ['campaign', 'Rolling campaigns'], ['melt', 'Melt-shop plan'], ['pva', 'Plan vs actual'], ['materials', 'Material requirement'], ['mix', 'Charge-mix optimiser']];
const route = useRoute(), router = useRouter();
const tab = ref<Tab>((route.query.tab as Tab) || 'overview');
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); load(); });
const w = computed(() => can('ppc', 'w'));
const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const month = ref(today.slice(0, 7));

const ov = ref<any>(null), mps = ref<any>(null), camp = ref<any>(null), melt = ref<any>(null), pva = ref<any>(null), mat = ref<any>(null);
const matDays = ref(7), meltDays = ref(14), cycles = ref(2), startDate = ref(today);
const pvaFrom = ref(new Date(Date.now() - 24 * 86400_000).toISOString().slice(0, 10)), pvaTo = ref(today);

async function load() {
  if (tab.value === 'overview') ov.value = await api.get('/ppc/overview');
  if (tab.value === 'mps') mps.value = await api.get(`/ppc/mps?month=${month.value}`);
  if (tab.value === 'campaign') camp.value = await api.get('/ppc/campaigns');
  if (tab.value === 'melt') melt.value = await api.get(`/ppc/melt-plan?days=${meltDays.value}`);
  if (tab.value === 'pva') pva.value = await api.get(`/ppc/plan-vs-actual?from=${pvaFrom.value}&to=${pvaTo.value}`);
  if (tab.value === 'materials') mat.value = await api.get(`/ppc/materials?days=${matDays.value}`);
  if (tab.value === 'mix' && !mix.value) await mixDefaults();
}
onMounted(load);

/* MPS */
async function genMps() { mps.value = await api.post('/ppc/mps/generate', { month: month.value }); toast('Master production schedule generated from demand and capacity'); }
async function setPlan(r: any) { await api.put(`/ppc/mps/${month.value}/${r.size_mm}`, { plan_mt: +r.plan_mt }); toast(`${r.size_mm} mm plan set to ${num(r.plan_mt)} MT`); }
async function setForecast(r: any) { await api.put('/ppc/forecast', { month: month.value, size_mm: r.size_mm, qty_mt: +r.forecast_full_mt }); mps.value = await api.get(`/ppc/mps?month=${month.value}`); }
async function setNorm(r: any) { await api.put(`/ppc/norms/${r.size_mm}`, { norm_mt: +r.norm_mt }); mps.value = await api.get(`/ppc/mps?month=${month.value}`); }
const mpsTotal = computed(() => (mps.value?.rows ?? []).reduce((s: number, r: any) => s + (+r.plan_mt || 0), 0));

/* Campaigns + Gantt */
async function genCampaigns() {
  camp.value = await api.post('/ppc/campaigns/generate', { month: startDate.value.slice(0, 7), start_date: startDate.value, cycles: cycles.value });
  toast(`${camp.value.campaigns.length} campaigns sequenced with ${camp.value.changes} size changes`);
}
const SIZE_COL: Record<number, string> = { 8: '#94a3b8', 10: '#60a5fa', 12: '#2563eb', 16: '#0ea5e9', 20: '#14b8a6', 22: '#22c55e', 25: '#eab308', 28: '#f97316', 32: '#ef4444', 40: '#a855f7' };
const ms = (s: string) => Date.parse(s + ':00Z');
const gantt = computed(() => {
  const c = camp.value?.campaigns ?? [];
  if (!c.length) return null;
  const s0 = ms(c[0].start_ts.slice(0, 10) + 'T00:00'), e0 = ms(c[c.length - 1].end_ts.slice(0, 10) + 'T00:00') + 86400_000;
  const span = e0 - s0;
  const days: { label: string; left: number }[] = [];
  for (let t = s0; t < e0; t += 86400_000) days.push({ label: new Date(t).toISOString().slice(8, 10), left: ((t - s0) / span) * 100 });
  return { days, bars: c.map((x: any) => ({ ...x, left: ((ms(x.start_ts) - s0) / span) * 100, width: Math.max(0.3, ((ms(x.end_ts) - ms(x.start_ts)) / span) * 100) })) };
});

/* Charge mix */
const mix = ref<any>(null), result = ref<any>(null), override = ref<Record<string, number>>({}), evalRes = ref<any>(null), reason = ref(''), plans = ref<any[]>([]);
async function mixDefaults() { mix.value = await api.get('/ppc/charge-mix/defaults'); plans.value = await api.get('/ppc/charge-mix/plans'); result.value = null; evalRes.value = null; }
async function solve() {
  result.value = await api.post('/ppc/charge-mix/solve', mix.value);
  if (result.value.status === 'optimal') override.value = Object.fromEntries(result.value.mix.map((m: any) => [m.code, m.mt]));
  evalRes.value = null;
}
async function evaluate() { evalRes.value = await api.post('/ppc/charge-mix/evaluate', { inputs: mix.value, override: Object.entries(override.value).map(([code, mt]) => ({ code, mt: +mt || 0 })) }); }
async function save(withOverride: boolean) {
  const r = await api.post('/ppc/charge-mix/save', { inputs: mix.value, override: withOverride ? Object.entries(override.value).map(([code, mt]) => ({ code, mt: +mt || 0 })) : undefined, reason: withOverride ? reason.value : undefined });
  toast(`Charge plan ${r.no} saved (${r.status}) — ৳${num(r.cost_per_mt_liquid)}/MT liquid`);
  plans.value = await api.get('/ppc/charge-mix/plans');
}
async function saveChem(g: any) {
  await api.put(`/ppc/scrap-chem/${g.code}`, { cu: +g.cu, s: +g.s, p: +g.p, min_share: +g.min_share, max_share: +g.max_share, use: g.use });
  toast(`${g.code} chemistry & limits saved`);
}
</script>

<template>
  <PageHead title="Production Planning & Control" sub="Demand → master schedule by size → rolling campaigns → melt-shop plan → material requirement, with a least-cost charge-mix optimiser." />
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span>
  </div>

  <!-- Overview -->
  <template v-if="tab === 'overview' && ov">
    <div class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
      <Kpi label="Open DO backlog" :value="num(ov.backlog_mt) + ' MT'" />
      <Kpi label="FG stock" :value="num(ov.fg_stock_mt) + ' MT'" />
      <Kpi label="Plan attainment (7 days)" :value="pct(ov.week.attainment_pct)" :tone="ov.week.attainment_pct >= 95 ? 'ok' : 'warn'" :sub="`${num(ov.week.actual_mt)} of ${num(ov.week.plan_mt)} MT`" />
      <Kpi label="Size-mix adherence" :value="pct(ov.week.adherence_pct)" :tone="ov.week.adherence_pct >= 90 ? 'ok' : 'warn'" sub="rolled in the planned size" />
      <Kpi label="Mill load this month" :value="pct(ov.mps.utilisation_pct)" :tone="ov.mps.utilisation_pct > 100 ? 'bad' : undefined" :sub="`${num(ov.mps.required_hours)} h needed / ${num(ov.mps.capacity_hours)} h`" />
    </div>
    <div class="grid gap-4 lg:grid-cols-2">
      <div class="card">
        <div class="card-h">Material alerts (7-day melt plan) <button class="btn-ghost btn-sm" @click="tab = 'materials'">Details</button></div>
        <div v-if="!ov.shortages.length" class="p-4 text-sm text-slate-500">No shortages — every grade and consumable is covered.</div>
        <table v-else class="tbl"><tbody>
          <tr v-for="s in ov.shortages" :key="s.item"><td>{{ s.item }}</td><td><Chip :s="s.status === 'shortage' ? 'danger' : 'warning'" :label="human(s.status)" /></td><td class="num">{{ num(s.shortfall, 1) }} {{ s.uom }}</td></tr>
        </tbody></table>
      </div>
      <div class="card">
        <div class="card-h">Current campaign plan <button class="btn-ghost btn-sm" @click="tab = 'campaign'">Gantt</button></div>
        <div v-if="!ov.campaign.plan_no" class="p-4 text-sm text-slate-500">No campaign plan yet.</div>
        <div v-else class="p-4 text-sm">
          <div class="mb-2"><b>{{ ov.campaign.plan_no }}</b> · {{ ov.campaign.campaigns.length }} campaigns · {{ num(ov.campaign.total_mt) }} MT · {{ ov.campaign.changes }} size changes ({{ num(ov.campaign.changeover_hours, 1) }} h)</div>
          <div class="flex flex-wrap gap-1"><span v-for="c in ov.campaign.campaigns" :key="c.id" class="chip text-white" :style="{ background: SIZE_COL[c.size_mm] ?? '#64748b' }">{{ c.size_mm }} mm · {{ num(c.plan_mt) }}</span></div>
        </div>
        <div v-if="ov.last_mix" class="border-t border-slate-100 p-4 text-sm">Last charge plan <b>{{ ov.last_mix.no }}</b> ({{ ov.last_mix.status }}): {{ tk(ov.last_mix.cost_per_mt_liquid) }}/MT liquid</div>
      </div>
    </div>
  </template>

  <!-- MPS -->
  <template v-if="tab === 'mps'">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <div><label class="label">Month</label><input v-model="month" type="month" class="input" @change="load" /></div>
      <button v-if="w" class="btn-primary" @click="genMps">Generate plan from demand</button>
      <span v-if="mps" class="text-sm text-slate-500">{{ mps.remaining_days }} days left · capacity {{ num(mps.capacity_hours) }} mill-h (after {{ num(mps.changeover_hours) }} h changeovers) · needed {{ num(mps.required_hours) }} h</span>
    </div>
    <div v-if="mps" class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Size</th><th class="num">Open DOs</th><th class="num">Forecast (month)</th><th class="num">Forecast remaining</th><th class="num">Stock norm</th><th class="num">FG stock</th><th class="num">Net requirement</th><th class="num">MT/hr</th><th class="num">Mill hours</th><th class="num">Plan MT</th></tr></thead>
        <tbody>
          <tr v-for="r in mps.rows" :key="r.size_mm">
            <td class="font-medium">{{ r.size_mm }} mm</td><td class="num">{{ num(r.open_do_mt, 1) }}</td>
            <td class="num"><input v-if="w" v-model.number="r.forecast_full_mt" type="number" class="input w-24 py-1 text-right" @change="setForecast(r)" /><span v-else>{{ num(r.forecast_full_mt) }}</span></td>
            <td class="num">{{ num(r.forecast_mt, 1) }}</td>
            <td class="num"><input v-if="w" v-model.number="r.norm_mt" type="number" class="input w-20 py-1 text-right" @change="setNorm(r)" /><span v-else>{{ num(r.norm_mt) }}</span></td>
            <td class="num">{{ num(r.stock_mt, 1) }}</td><td class="num font-semibold">{{ num(r.net_req_mt, 1) }}</td><td class="num">{{ num(r.mt_per_hr, 2) }}</td><td class="num">{{ num(r.hours, 1) }}</td>
            <td class="num"><input v-if="w && mps.saved" v-model.number="r.plan_mt" type="number" step="10" class="input w-24 py-1 text-right" @change="setPlan(r)" /><span v-else>{{ r.plan_mt == null ? '—' : num(r.plan_mt) }}</span></td>
          </tr>
          <tr class="font-semibold"><td>Total</td><td class="num">{{ num(mps.rows.reduce((s: number, r: any) => s + r.open_do_mt, 0)) }}</td><td></td><td></td><td></td><td class="num">{{ num(mps.rows.reduce((s: number, r: any) => s + r.stock_mt, 0)) }}</td><td class="num">{{ num(mps.rows.reduce((s: number, r: any) => s + r.net_req_mt, 0)) }}</td><td></td><td class="num">{{ num(mps.required_hours) }}</td><td class="num">{{ num(mpsTotal) }}</td></tr>
        </tbody>
      </table>
      <p v-if="!mps.saved" class="p-3 text-sm text-slate-500">No plan saved for this month yet — generate it, then adjust tonnages by size.</p>
    </div>
  </template>

  <!-- Campaigns -->
  <template v-if="tab === 'campaign'">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <div><label class="label">Start</label><input v-model="startDate" type="date" class="input" /></div>
      <div><label class="label">Passes through the size range</label><select v-model.number="cycles" class="input"><option :value="1">1</option><option :value="2">2</option><option :value="3">3</option></select></div>
      <button v-if="w" class="btn-primary" @click="genCampaigns">Sequence campaigns from MPS</button>
    </div>
    <div v-if="!camp?.plan_no" class="card p-6 text-sm text-slate-500">No campaign plan. Generate the master schedule, then sequence it.</div>
    <template v-else>
      <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Campaigns" :value="num(camp.campaigns.length)" :sub="camp.plan_no" />
        <Kpi label="Planned output" :value="num(camp.total_mt) + ' MT'" :sub="`${num(camp.hours)} rolling hours`" />
        <Kpi label="Size changes" :value="num(camp.changes)" tone="ok" sub="small→large then large→small" />
        <Kpi label="Changeover time" :value="num(camp.changeover_hours, 1) + ' h'" />
      </div>
      <div v-if="gantt" class="card mb-4 p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Campaign Gantt</div>
        <div class="relative h-6 border-b border-slate-200 text-[10px] text-slate-400"><span v-for="d in gantt.days" :key="d.left" class="absolute" :style="{ left: d.left + '%' }">{{ d.label }}</span></div>
        <div class="relative mt-1 h-10 rounded bg-slate-50">
          <div v-for="b in gantt.bars" :key="b.id" class="absolute top-1 flex h-8 items-center justify-center overflow-hidden rounded text-[10px] font-semibold text-white" :style="{ left: b.left + '%', width: b.width + '%', background: SIZE_COL[b.size_mm] ?? '#64748b' }" :title="`${b.size_mm} mm · ${b.plan_mt} MT · ${b.start_ts.replace('T', ' ')} → ${b.end_ts.replace('T', ' ')}`">{{ b.width > 2 ? b.size_mm : '' }}</div>
        </div>
      </div>
      <div class="card overflow-x-auto">
        <table class="tbl">
          <thead><tr><th>#</th><th>Size</th><th class="num">Plan MT</th><th class="num">MT/hr</th><th class="num">Rolling h</th><th class="num">Changeover min</th><th>Start</th><th>End</th><th>Status</th></tr></thead>
          <tbody><tr v-for="c in camp.campaigns" :key="c.id"><td>{{ c.seq }}</td><td><span class="mr-1 inline-block h-2.5 w-2.5 rounded-full" :style="{ background: SIZE_COL[c.size_mm] }"></span>{{ c.size_mm }} mm</td><td class="num">{{ num(c.plan_mt) }}</td><td class="num">{{ num(c.mt_per_hr, 2) }}</td><td class="num">{{ num(c.hours, 1) }}</td><td class="num">{{ num(c.changeover_min) }}</td><td>{{ c.start_ts.replace('T', ' ') }}</td><td>{{ c.end_ts.replace('T', ' ') }}</td><td><Chip :s="c.status" /></td></tr></tbody>
        </table>
      </div>
    </template>
  </template>

  <!-- Melt plan -->
  <template v-if="tab === 'melt' && melt">
    <div class="mb-3 flex flex-wrap items-end gap-3 text-sm">
      <div><label class="label">Horizon (days)</label><input v-model.number="meltDays" type="number" min="1" max="31" class="input w-24" @change="load" /></div>
      <span class="text-slate-500">Norms (last 30 days): {{ num(melt.norms.liquid_per_heat_mt, 1) }} MT/heat · casting yield {{ pct(melt.norms.casting_yield * 100) }} · rolling yield {{ pct(melt.norms.rolling_yield * 100) }} · billet yard {{ num(melt.billet_stock_mt) }} MT</span>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Date</th><th class="num">Rebar plan</th><th class="num">Billet for mill</th><th class="num">Billet sales</th><th class="num">From billet yard</th><th class="num">Billet to cast</th><th class="num">Liquid steel</th><th class="num">Heats</th><th>Grade / section</th></tr></thead>
        <tbody><tr v-for="r in melt.rows" :key="r.date"><td>{{ date(r.date) }}</td><td class="num">{{ num(r.rebar_mt, 1) }}</td><td class="num">{{ num(r.billet_mill_mt, 1) }}</td><td class="num">{{ num(r.billet_sales_mt, 1) }}</td><td class="num">{{ num(r.from_stock_mt, 1) }}</td><td class="num">{{ num(r.billet_to_cast_mt, 1) }}</td><td class="num">{{ num(r.liquid_mt, 1) }}</td>
          <td class="num"><span :class="r.over_capacity ? 'font-semibold text-bad' : 'font-semibold'">{{ r.heats }}</span><span v-if="r.over_capacity" class="text-xs text-bad"> &gt; {{ melt.max_heats_per_day }}</span></td><td>{{ r.grade }} · {{ r.section }}</td></tr></tbody>
      </table>
    </div>
  </template>

  <!-- Plan vs actual -->
  <template v-if="tab === 'pva'">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <div><label class="label">From</label><input v-model="pvaFrom" type="date" class="input" /></div>
      <div><label class="label">To</label><input v-model="pvaTo" type="date" class="input" /></div>
      <button class="btn-ghost" @click="load">Show</button>
    </div>
    <template v-if="pva">
      <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Planned rebar" :value="num(pva.totals.plan_mt) + ' MT'" /><Kpi label="Actual rebar" :value="num(pva.totals.actual_mt) + ' MT'" />
        <Kpi label="Attainment" :value="pct(pva.totals.attainment_pct)" :tone="pva.totals.attainment_pct >= 95 ? 'ok' : 'warn'" /><Kpi label="Schedule (size) adherence" :value="pct(pva.totals.adherence_pct)" :tone="pva.totals.adherence_pct >= 90 ? 'ok' : 'warn'" />
      </div>
      <div v-if="pva.days.length" class="card mb-4 p-4"><BarChart :data="pva.days" x-key="date" :x-fmt="(d: string) => d.slice(8)" unit="MT" :series="[{ key: 'plan_mt', label: 'Plan', color: '#cbd5e1' }, { key: 'actual_mt', label: 'Actual', color: '#1e3a5f' }]" /></div>
      <div class="card overflow-x-auto">
        <table class="tbl">
          <thead><tr><th>Date</th><th>Planned sizes</th><th>Rolled sizes</th><th class="num">Plan MT</th><th class="num">Actual MT</th><th class="num">Attainment</th><th class="num">Adherence</th><th class="num">Heats plan / actual</th></tr></thead>
          <tbody><tr v-for="d in [...pva.days].reverse()" :key="d.date"><td>{{ date(d.date) }}</td><td>{{ d.plan_sizes || '—' }}</td><td>{{ d.actual_sizes || '—' }}</td><td class="num">{{ num(d.plan_mt) }}</td><td class="num">{{ num(d.actual_mt) }}</td>
            <td class="num" :class="d.attainment_pct != null && d.attainment_pct < 90 ? 'text-bad' : ''">{{ pct(d.attainment_pct) }}</td><td class="num">{{ pct(d.adherence_pct) }}</td><td class="num">{{ d.plan_heats }} / {{ d.actual_heats }}</td></tr></tbody>
        </table>
        <p v-if="!pva.days.length" class="p-4 text-sm text-slate-500">No plan or production in this period.</p>
      </div>
    </template>
  </template>

  <!-- Materials -->
  <template v-if="tab === 'materials' && mat">
    <div class="mb-3 flex flex-wrap items-end gap-3 text-sm">
      <div><label class="label">Horizon (days)</label><input v-model.number="matDays" type="number" min="1" max="31" class="input w-24" @change="load" /></div>
      <span class="text-slate-500">{{ num(mat.liquid_mt) }} MT liquid → {{ num(mat.charge_mt) }} MT metallic charge · split by: {{ mat.basis }}</span>
    </div>
    <div class="card mb-4 overflow-x-auto">
      <div class="card-h">Scrap & metallics vs yard stock</div>
      <table class="tbl">
        <thead><tr><th>Grade</th><th class="num">Share</th><th class="num">Required MT</th><th class="num">Yard stock</th><th class="num">Expected arisings</th><th class="num">Open PO balance</th><th class="num">Shortfall</th><th class="num">Cover (days)</th><th>Status</th></tr></thead>
        <tbody><tr v-for="s in mat.scrap" :key="s.code"><td><b>{{ s.code }}</b> <span class="text-xs text-slate-400">{{ s.name }}</span></td><td class="num">{{ pct(s.share_pct) }}</td><td class="num">{{ num(s.required_mt, 1) }}</td><td class="num">{{ num(s.stock_mt, 1) }}</td><td class="num">{{ s.arising_mt ? num(s.arising_mt, 1) : '—' }}</td><td class="num">{{ num(s.open_po_mt, 0) }}</td><td class="num" :class="s.shortfall_mt ? 'font-semibold text-bad' : ''">{{ num(s.shortfall_mt, 1) }}</td><td class="num">{{ num(s.cover_days, 1) }}</td><td><Chip :s="s.status === 'ok' ? 'ok' : s.status === 'shortage' ? 'danger' : 'warning'" :label="human(s.status)" /></td></tr></tbody>
      </table>
    </div>
    <div class="card overflow-x-auto">
      <div class="card-h">Alloys, electrodes & consumables</div>
      <table class="tbl">
        <thead><tr><th>Item</th><th class="num">Norm / MT liquid</th><th class="num">Counted</th><th class="num">On hand (after use)</th><th class="num">Required</th><th class="num">Cover (days)</th><th class="num">Lead time</th><th>Status</th></tr></thead>
        <tbody><tr v-for="c in mat.consumables" :key="c.code"><td>{{ c.name }}</td><td class="num">{{ num(c.norm_per_mt, 2) }} {{ c.uom }}</td><td class="num">{{ num(c.stock_qty) }} <span class="text-xs text-slate-400">{{ date(c.counted_on) }}</span></td><td class="num">{{ num(c.on_hand) }}</td><td class="num">{{ num(c.required) }}</td><td class="num">{{ num(c.cover_days, 1) }}</td><td class="num">{{ c.lead_days }} d</td><td><Chip :s="c.status === 'ok' ? 'ok' : c.status === 'shortage' ? 'danger' : 'warning'" :label="human(c.status)" /></td></tr></tbody>
      </table>
    </div>
  </template>

  <!-- Charge mix -->
  <template v-if="tab === 'mix' && mix">
    <div class="grid gap-4 xl:grid-cols-[1fr_1.1fr]">
      <div class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Requirement & limits</div>
        <div class="grid grid-cols-3 gap-2">
          <div><label class="label">Heats</label><input v-model.number="mix.heats" type="number" min="1" class="input" /></div>
          <div><label class="label">Liquid / heat MT</label><input v-model.number="mix.liquid_per_heat_mt" type="number" step="0.5" class="input" /></div>
          <div><label class="label">Max charge / heat MT</label><input v-model.number="mix.max_charge_per_heat_mt" type="number" class="input" /></div>
          <div><label class="label">Max Cu % (in steel)</label><input v-model.number="mix.cu_max" type="number" step="0.01" class="input" /></div>
          <div><label class="label">Max S %</label><input v-model.number="mix.s_max" type="number" step="0.001" class="input" /></div>
          <div><label class="label">Max P %</label><input v-model.number="mix.p_max" type="number" step="0.001" class="input" /></div>
          <div><label class="label">Cu retention</label><input v-model.number="mix.ret_cu" type="number" step="0.05" class="input" /></div>
          <div><label class="label">S retention</label><input v-model.number="mix.ret_s" type="number" step="0.05" class="input" /></div>
          <div><label class="label">P retention</label><input v-model.number="mix.ret_p" type="number" step="0.05" class="input" /></div>
        </div>
        <div class="mt-3 mb-1 text-xs font-semibold text-slate-500 uppercase">Grades — live yard stock & weighted-average landed rate</div>
        <div class="overflow-x-auto">
          <table class="tbl text-xs">
            <thead><tr><th>Use</th><th>Grade</th><th class="num">Stock MT</th><th class="num">৳/MT</th><th class="num">Yield</th><th class="num">Cu</th><th class="num">S</th><th class="num">P</th><th class="num">Min</th><th class="num">Max</th><th></th></tr></thead>
            <tbody><tr v-for="g in mix.grades" :key="g.code">
              <td><input v-model="g.use" type="checkbox" /></td><td class="font-medium">{{ g.code }}</td><td class="num">{{ num(g.stock_mt, 1) }}</td><td class="num">{{ num(g.rate) }}</td><td class="num">{{ g.yield_factor }}</td>
              <td><input v-model.number="g.cu" type="number" step="0.01" class="input w-16 px-1 py-0.5 text-right text-xs" /></td><td><input v-model.number="g.s" type="number" step="0.005" class="input w-16 px-1 py-0.5 text-right text-xs" /></td><td><input v-model.number="g.p" type="number" step="0.005" class="input w-16 px-1 py-0.5 text-right text-xs" /></td>
              <td><input v-model.number="g.min_share" type="number" step="0.05" min="0" max="1" class="input w-14 px-1 py-0.5 text-right text-xs" /></td><td><input v-model.number="g.max_share" type="number" step="0.05" min="0" max="1" class="input w-14 px-1 py-0.5 text-right text-xs" /></td>
              <td><button v-if="w" class="btn-ghost btn-sm" title="Save as default" @click="saveChem(g)">Save</button></td>
            </tr></tbody>
          </table>
        </div>
        <div class="mt-3 flex gap-2"><button class="btn-primary" @click="solve">Optimise (least cost)</button><button class="btn-ghost" @click="mixDefaults">Reset to live data</button></div>
      </div>

      <div>
        <div v-if="!result" class="card p-6 text-sm text-slate-500">Set the requirement and press <b>Optimise</b>. The solver is an exact linear program (two-phase simplex) over every grade in stock.</div>
        <div v-else-if="result.status !== 'optimal'" class="card border-bad/40 p-4 text-sm text-bad">{{ result.message }}</div>
        <template v-else>
          <div class="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Cost / MT liquid" :value="tk(result.cost_per_mt_liquid)" tone="accent" /><Kpi label="Charge" :value="num(result.charge_mt, 1) + ' MT'" :sub="`yield ${pct(result.yield_pct)}`" />
            <Kpi label="Liquid steel" :value="num(result.liquid_mt, 1) + ' MT'" /><Kpi label="Cu / S / P" :value="`${result.chemistry.cu} / ${result.chemistry.s} / ${result.chemistry.p}`" sub="% in liquid steel" />
          </div>
          <div class="card mb-3 overflow-x-auto">
            <div class="card-h">Optimal mix & planner override <span class="text-xs font-normal text-slate-400">edit MT to try an override</span></div>
            <table class="tbl">
              <thead><tr><th>Grade</th><th class="num">Optimal MT</th><th class="num">Share</th><th class="num">Cost</th><th class="num">Override MT</th></tr></thead>
              <tbody><tr v-for="m in result.mix" :key="m.code" :class="m.mt > 0 ? '' : 'text-slate-400'"><td>{{ m.code }}</td><td class="num font-medium">{{ num(m.mt, 2) }}</td><td class="num">{{ pct(m.share_pct) }}</td><td class="num">{{ tk(m.cost) }}</td><td class="num"><input v-model.number="override[m.code]" type="number" step="1" class="input w-24 py-1 text-right" /></td></tr></tbody>
            </table>
            <div class="flex flex-wrap items-center gap-2 border-t border-slate-100 p-3">
              <button class="btn-ghost" @click="evaluate">Evaluate override</button>
              <button v-if="w" class="btn-ok" @click="save(false)">Save optimal plan</button>
              <input v-if="w" v-model="reason" class="input max-w-xs" placeholder="Reason for override" />
              <button v-if="w" class="btn-navy" :disabled="!evalRes" @click="save(true)">Save override</button>
            </div>
            <div v-if="evalRes" class="border-t border-slate-100 p-3 text-sm">
              Override: {{ tk(evalRes.cost_per_mt_liquid) }}/MT liquid
              <b :class="evalRes.cost_per_mt_liquid > result.cost_per_mt_liquid ? 'text-bad' : 'text-ok'">({{ evalRes.cost_per_mt_liquid >= result.cost_per_mt_liquid ? '+' : '' }}{{ tk(evalRes.cost_per_mt_liquid - result.cost_per_mt_liquid) }} vs optimum)</b>
              · Cu {{ evalRes.chemistry.cu }} · {{ num(evalRes.liquid_mt, 1) }} MT liquid
              <div v-for="v in evalRes.violations" :key="v" class="text-bad">✕ {{ v }}</div>
              <div v-if="!evalRes.violations.length" class="text-ok">All constraints met.</div>
            </div>
          </div>
          <div class="card overflow-x-auto">
            <div class="card-h">Binding constraints (what limits a cheaper mix)</div>
            <table class="tbl"><tbody><tr v-for="b in result.binding" :key="b.key"><td>{{ b.label }}</td><td class="num">{{ b.impact == null ? '—' : tk(b.impact) }}</td><td class="text-xs text-slate-500">{{ b.per }}</td></tr></tbody></table>
          </div>
        </template>
        <div v-if="plans.length" class="card mt-3 overflow-x-auto">
          <div class="card-h">Saved charge plans</div>
          <table class="tbl"><tbody><tr v-for="p in plans.slice(0, 8)" :key="p.id"><td>{{ p.no }}</td><td>{{ date(p.date) }}</td><td><Chip :s="p.status === 'optimal' ? 'ok' : 'warning'" :label="p.status" /></td><td class="num">{{ tk(p.cost_per_mt_liquid) }}/MT</td><td class="num text-xs text-slate-400">opt. {{ tk(p.optimum_cost_per_mt) }}</td><td class="text-xs">{{ p.reason }}</td><td class="text-xs text-slate-400">{{ p.created_by }}</td></tr></tbody></table>
        </div>
      </div>
    </div>
  </template>
</template>
