<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { can, store } from '../../store';
import { num, pct, date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import BarChart from '../../components/BarChart.vue';

const route = useRoute();
const tab = ref<'ask' | 'forecast' | 'anomalies'>(((route.query.tab as string) || 'ask') as any);
const q = ref('');
const chat = ref<{ q: string; a: any }[]>([]);
const sugg = ref<any>(null);
const busy = ref(false);
const box = ref<HTMLElement>();
async function ask(text?: string) {
  const question = (text ?? q.value).trim();
  if (!question || busy.value) return;
  busy.value = true; q.value = '';
  try { chat.value.push({ q: question, a: await api.post('/ai/ask', { q: question }) }); } finally { busy.value = false; }
  await nextTick(); box.value?.scrollTo({ top: box.value.scrollHeight, behavior: 'smooth' });
}
const fc = ref<any>(null);
const fView = ref<'size' | 'zone'>('size');
const anom = ref<any[]>([]);
const alerts = ref<any>(null);
const cat = ref('');
async function setTab(t: typeof tab.value) {
  tab.value = t;
  if (t === 'forecast' && !fc.value) fc.value = await api.get('/ai/forecast');
  if (t === 'anomalies' && !alerts.value) [anom.value, alerts.value] = await Promise.all([api.get('/ai/anomalies'), api.get('/ai/alerts')]);
}
onMounted(async () => { sugg.value = await api.get('/ai/suggestions'); if (tab.value !== 'ask') setTab(tab.value); });
const cats = computed(() => [...new Set(anom.value.map((a) => a.category))]);
const shown = computed(() => anom.value.filter((a) => !cat.value || a.category === cat.value));
const canForecast = computed(() => can('sales') || can('dispatch'));
const fmtCell = (v: any) => (typeof v === 'number' ? num(v, Number.isInteger(v) ? 0 : 2) : v ?? '—');
const fRows = computed(() => (fc.value ? (fView.value === 'size' ? fc.value.bySize : fc.value.byZone) : []));
const chartData = computed(() => fc.value ? [...fc.value.history_weeks.map((h: any) => ({ wk: h.from.slice(5), actual: h.mt, forecast: 0 })), ...fc.value.total.weeks.map((w: any) => ({ wk: w.from.slice(5), actual: 0, forecast: w.mt }))] : []);
</script>

<template>
  <PageHead title="IspatOne Intelligence" sub="Ask questions in English or বাংলা, demand forecast, anomaly detection and smart alerts. Recommendations support decisions — a responsible person acts on them." />
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'ask' && 'active']" @click="setTab('ask')">{{ store.lang === 'bn' ? 'জিজ্ঞাসা' : 'Ask IspatOne' }}</span>
    <span v-if="canForecast" :class="['tab', tab === 'forecast' && 'active']" @click="setTab('forecast')">Demand forecast</span>
    <span :class="['tab', tab === 'anomalies' && 'active']" @click="setTab('anomalies')">Anomalies & alerts</span>
    <RouterLink to="/ai/live" class="tab">Live plant ↗</RouterLink>
  </div>

  <div v-if="tab === 'ask'" class="grid gap-4 lg:grid-cols-3">
    <div class="card flex flex-col lg:col-span-2" style="min-height: 60vh">
      <div ref="box" class="flex-1 space-y-4 overflow-y-auto p-4" style="max-height: 65vh">
        <div v-if="!chat.length" class="py-10 text-center text-slate-400">Ask about production, sales, collections, energy, yields, stock, dealers or open DOs — in English or বাংলা.<br /><span class="text-xs">Answers use only the data your role can see.</span></div>
        <div v-for="(m, i) in chat" :key="i">
          <div class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-navy px-3.5 py-2 text-sm text-white">{{ m.q }}</div>
          <div :class="['mt-2 max-w-[95%] rounded-2xl rounded-bl-sm border px-3.5 py-2.5 text-sm', m.a.ok ? 'border-slate-200 bg-white' : 'border-warn/40 bg-warn/5']">
            <div :class="m.a.lang === 'bn' ? 'bn' : ''">{{ m.a.text }}</div>
            <div v-if="m.a.chart && m.a.chart.data.length > 1" class="mt-2"><BarChart :data="m.a.chart.data" :x-key="m.a.chart.xKey" :series="m.a.chart.series" :height="150" :unit="m.a.chart.unit" /></div>
            <div v-if="m.a.table?.rows.length" class="mt-2 max-h-64 overflow-auto rounded border border-slate-100">
              <table class="tbl text-xs"><thead><tr><th v-for="c in m.a.table.columns" :key="c.k" :class="c.num ? 'num' : ''">{{ c.label }}</th></tr></thead>
                <tbody><tr v-for="(r, j) in m.a.table.rows" :key="j"><td v-for="c in m.a.table.columns" :key="c.k" :class="c.num ? 'num' : ''">{{ fmtCell(r[c.k]) }}</td></tr></tbody></table>
            </div>
            <div class="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span v-if="m.a.intent" class="chip bg-slate-100 text-slate-500">{{ m.a.intent }}</span>
              <span v-if="m.a.period">{{ date(m.a.period.from) }}–{{ date(m.a.period.to) }}</span>
              <RouterLink v-if="m.a.link && m.a.ok" :to="m.a.link" class="text-molten">Open source screen →</RouterLink>
            </div>
            <div v-if="m.a.suggestions" class="mt-2 flex flex-wrap gap-1"><button v-for="s in m.a.suggestions" :key="s" class="chip bg-molten/10 text-molten" @click="ask(s)">{{ s }}</button></div>
          </div>
        </div>
        <div v-if="busy" class="text-sm text-slate-400">Thinking…</div>
      </div>
      <form class="flex gap-2 border-t border-slate-100 p-3" @submit.prevent="ask()">
        <input v-model="q" class="input" placeholder="e.g. What was EAF-1 kWh per tonne last week vs last month? / গতকাল উৎপাদন কত ছিল?" />
        <button class="btn-primary" :disabled="busy">Ask</button>
      </form>
    </div>
    <div v-if="sugg" class="space-y-3">
      <div class="card p-3"><div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Try asking</div>
        <button v-for="s in sugg.en" :key="s" class="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50" @click="ask(s)">{{ s }}</button></div>
      <div class="card p-3"><div class="mb-2 text-xs font-semibold text-slate-500 uppercase">বাংলায় জিজ্ঞাসা করুন</div>
        <button v-for="s in sugg.bn" :key="s" class="bn block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50" @click="ask(s)">{{ s }}</button></div>
    </div>
  </div>

  <div v-else-if="tab === 'forecast'">
    <div v-if="!fc" class="card p-10 text-center text-slate-400">Calculating…</div>
    <template v-else>
      <div class="card mb-4 p-4">
        <div class="mb-1 flex flex-wrap items-baseline justify-between gap-2"><div class="text-sm font-semibold text-navy">Total demand — last 6 weeks actual vs next {{ fc.horizon_weeks }} weeks forecast (MT)</div><div class="text-xs text-slate-500">Backtest WAPE {{ pct(fc.total.wape_pct) }} over {{ fc.total.backtest_days }} days</div></div>
        <BarChart :data="chartData" x-key="wk" :series="[{ key: 'actual', label: 'Actual', color: '#0f2a44' }, { key: 'forecast', label: 'Forecast', color: '#f26b1d' }]" :height="200" unit="MT" />
        <p class="mt-2 text-xs text-slate-500">{{ fc.method }}</p>
      </div>
      <div class="grid gap-4 lg:grid-cols-3">
        <div class="card overflow-x-auto lg:col-span-2">
          <div class="card-h">Forecast by <select v-model="fView" class="input w-auto py-1"><option value="size">size</option><option value="zone">zone</option></select></div>
          <table class="tbl"><thead><tr><th>{{ fView === 'size' ? 'Size' : 'Zone' }}</th><th class="num">Last {{ fc.window_days }}d MT</th><th class="num">Level MT/day</th><th v-for="w in fc.total.weeks.slice(0, 6)" :key="w.week" class="num">Wk {{ w.week }}<div class="text-[10px] font-normal normal-case">{{ w.from.slice(5) }}</div></th><th class="num">WAPE</th></tr></thead>
            <tbody><tr v-for="r in fRows" :key="r.size_mm ?? r.zone"><td>{{ r.size_mm ? r.size_mm + ' mm' : r.zone }}</td><td class="num">{{ num(r.history_mt, 1) }}</td><td class="num">{{ num(r.level_per_day, 2) }}</td><td v-for="w in r.weeks.slice(0, 6)" :key="w.week" class="num">{{ num(w.mt, 1) }}</td><td :class="['num', (r.wape_pct ?? 0) > 50 ? 'text-amber-600' : '']">{{ pct(r.wape_pct, 0) }}</td></tr></tbody></table>
        </div>
        <div class="space-y-4">
          <div class="card p-3 text-sm"><div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Seasonal index</div>
            <div class="grid grid-cols-6 gap-1 text-center text-xs"><div v-for="s in fc.seasonal_index" :key="s.month" :class="['rounded p-1', s.factor >= 1.05 ? 'bg-ok/10' : s.factor < 0.9 ? 'bg-bad/10' : 'bg-slate-50']"><div class="text-slate-400">{{ ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'][s.month - 1] }}</div><b>{{ s.factor }}</b></div></div>
            <p class="mt-2 text-xs text-slate-400">Construction season Nov–May, monsoon dip Jun–Sep.</p></div>
          <div class="card p-3 text-sm"><div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Upcoming events</div>
            <div v-for="e in fc.events" :key="e.name" class="flex justify-between py-0.5 text-xs"><span>{{ e.name }}</span><span>{{ date(e.from) }} · ×{{ e.factor }}</span></div></div>
        </div>
      </div>
    </template>
  </div>

  <div v-else-if="tab === 'anomalies'">
    <div v-if="alerts?.alerts.length" class="mb-4 space-y-2"><div v-for="a in alerts.alerts" :key="a.text" class="rounded-lg border-l-4 border-warn bg-warn/10 px-3 py-2 text-sm text-amber-800">⚡ {{ a.text }}</div></div>
    <div v-else-if="alerts" class="mb-4 rounded-lg bg-ok/10 px-3 py-2 text-sm text-ok">No smart alerts right now (kWh/MT trend and dealer lifting are normal).</div>
    <div class="mb-3 flex flex-wrap items-center gap-2"><select v-model="cat" class="input w-auto"><option value="">All categories ({{ anom.length }})</option><option v-for="c in cats" :key="c" :value="c">{{ c }}</option></select>
      <span class="text-xs text-slate-500">Robust z-score (median ± 1.4826·MAD) with IQR fences over the last 30 days; flagged at |z| ≥ 3.</span></div>
    <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Severity</th><th>Category</th><th>Who / what</th><th>Ref</th><th>Date</th><th class="num">Value</th><th class="num">Median</th><th class="num">z</th><th>Explanation</th></tr></thead>
      <tbody><tr v-for="(a, i) in shown" :key="i"><td><span :class="['chip', a.severity === 'high' ? 'bg-bad/10 text-bad' : 'bg-warn/15 text-amber-700']">{{ a.severity }}</span></td><td class="whitespace-nowrap">{{ a.category }}</td><td>{{ a.entity }}</td><td class="text-xs"><RouterLink :to="a.link" class="text-molten">{{ a.ref }}</RouterLink></td><td class="whitespace-nowrap">{{ date(a.date) }}</td><td class="num">{{ num(a.value, 2) }}</td><td class="num">{{ num(a.expected, 2) }}</td><td class="num">{{ num(a.z, 1) }}</td><td class="text-xs">{{ a.explanation }}</td></tr>
        <tr v-if="!shown.length"><td colspan="9" class="py-8 text-center text-slate-400">No anomalies in the data you can see.</td></tr></tbody></table></div>
  </div>
</template>
