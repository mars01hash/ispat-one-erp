<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api';
import { t } from '../i18n';
import { store } from '../store';
import { num, tkShort, tk, pct, date } from '../fmt';
import Kpi from '../components/Kpi.vue';
import BarChart from '../components/BarChart.vue';

const d = ref<any>(null);
const period = ref<'today' | 'yesterday' | 'mtd'>('today');
const showAllAlerts = ref(false);
const RANK: Record<string, number> = { danger: 0, warning: 1, info: 2 };
const alertsSorted = computed(() => [...(d.value?.alerts ?? [])].sort((x: any, y: any) => (RANK[x.level] ?? 3) - (RANK[y.level] ?? 3)));
const alertsShown = computed(() => (showAllAlerts.value ? alertsSorted.value : alertsSorted.value.slice(0, 6)));
async function load() { d.value = await api.get('/dashboard'); }
let timer: any;
onMounted(() => { load(); timer = setInterval(load, 60000); });
onUnmounted(() => clearInterval(timer));

const P = computed(() => d.value?.production[period.value]);
const S = computed(() => d.value?.sales[period.value]);
const fgMax = computed(() => Math.max(1, ...(d.value?.stock.fgBySize ?? []).map((r: any) => r.released + r.qc_hold + r.blocked)));
const zoneMax = computed(() => Math.max(1, ...(d.value?.zoneSales ?? []).map((z: any) => z.mt)));
const zoneName = (z: any) => (store.lang === 'bn' ? store.meta?.zones?.find((x: any) => x.code === z.zone)?.name_bn ?? z.name : z.name);
const margin = computed(() => (d.value?.ratios.realisation_per_mt && d.value?.ratios.cost_per_mt ? d.value.ratios.realisation_per_mt - d.value.ratios.cost_per_mt : null));
</script>

<template>
  <div v-if="d">
    <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-xl font-semibold text-navy">{{ t('Executive cockpit') }}</h1>
        <p class="text-sm text-slate-500">{{ date(d.date) }} · refreshes every minute · every tile drills down</p>
      </div>
      <div class="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
        <button v-for="p in (['today', 'yesterday', 'mtd'] as const)" :key="p" :class="['rounded-md px-3 py-1.5', period === p ? 'bg-navy text-white' : 'text-slate-600']" @click="period = p">
          {{ t(p === 'mtd' ? 'MTD' : p === 'today' ? 'Today' : 'Yesterday') }}
        </button>
      </div>
    </div>

    <div v-if="d.alerts.length" class="mb-5 flex flex-wrap gap-2">
      <RouterLink v-for="a in alertsShown" :key="a.text" :to="a.link"
        :class="['rounded-lg border px-3 py-2 text-sm', a.level === 'danger' ? 'border-bad/30 bg-bad/5 text-bad' : a.level === 'warning' ? 'border-warn/40 bg-warn/10 text-amber-800' : 'border-navy/15 bg-navy/5 text-navy']">
        {{ a.text }} →
      </RouterLink>
      <button v-if="alertsSorted.length > 6" class="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50" @click="showAllAlerts = !showAllAlerts">
        {{ showAllAlerts ? 'Show fewer' : `+${alertsSorted.length - 6} more alerts` }}
      </button>
    </div>

    <div class="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      <Kpi :label="t('Liquid steel')" :value="num(P.liquid, 1) + ' MT'" :sub="`${num(P.heats)} heats`" to="/melt" />
      <Kpi :label="t('Billet')" :value="num(P.billet, 1) + ' MT'" to="/melt" />
      <Kpi :label="t('Rebar')" :value="num(P.rebar, 1) + ' MT'" to="/rolling" />
      <Kpi :label="t('Sales MT')" :value="num(S.mt, 1) + ' MT'" :sub="`${num(S.trucks)} trucks`" to="/dispatch" tone="accent" />
      <Kpi :label="t('Sales value')" :value="tkShort(S.amount)" sub="ex-VAT" to="/sales" />
      <Kpi :label="t('Collection')" :value="tkShort(S.collection)" to="/payments" tone="ok" />
      <Kpi :label="t('Vehicles inside')" :value="num(d.gate.inside)" :sub="`avg TAT ${num(d.gate.avg_tat_min)} min (7d)`" to="/gate" />
    </div>

    <div class="mt-5 grid gap-5 xl:grid-cols-3">
      <div class="card xl:col-span-2">
        <div class="card-h">{{ t('Production vs dispatch (14 days)') }}</div>
        <div class="p-4">
          <BarChart :data="d.trend" x-key="date" unit="MT" :x-fmt="(v: string) => v.slice(8)"
            :series="[{ key: 'liquid', label: t('Liquid steel'), color: '#21496f' }, { key: 'rebar', label: t('Rebar'), color: '#F26B1D' }, { key: 'sales', label: t('Sales MT'), color: '#1E9E5A' }]" />
        </div>
      </div>
      <div class="card">
        <div class="card-h">{{ t('Key ratios') }} <span class="text-xs font-normal text-slate-400">MTD</span></div>
        <dl class="divide-y divide-slate-100 text-sm">
          <div v-for="r in [
            [t('Melt yield'), pct(d.ratios.melt_yield), 'Liquid ÷ metallic charge'],
            [t('Casting yield'), pct(d.ratios.casting_yield), 'Good billet ÷ liquid'],
            [t('Rolling yield'), pct(d.ratios.rolling_yield), 'FG ÷ billet charged'],
            [t('kWh / MT'), num(d.ratios.kwh_per_mt), 'EAF + LRF per MT liquid'],
            ['Electrode kg/MT', num(d.ratios.electrode_kg_per_mt, 2), ''],
            ['RHF gas Nm³/MT', num(d.ratios.gas_nm3_per_mt, 1), ''],
            ['Mill rate', num(d.ratios.mill_rate, 1) + ' MT/h', ''],
            [t('Cost / MT'), tk(d.ratios.cost_per_mt), 'Rebar, actual costing'],
            [t('Realisation / MT'), tk(d.ratios.realisation_per_mt), 'Net of VAT'],
            ['Contribution / MT', tk(margin), 'Realisation − cost'],
          ]" :key="r[0]" class="flex items-center justify-between px-4 py-2">
            <dt><div>{{ r[0] }}</div><div v-if="r[2]" class="text-[11px] text-slate-400">{{ r[2] }}</div></dt>
            <dd class="font-semibold text-navy tabular-nums">{{ r[1] }}</dd>
          </div>
        </dl>
      </div>
    </div>

    <div class="mt-5 grid gap-5 lg:grid-cols-3">
      <div class="card">
        <div class="card-h">{{ t('FG stock by size') }} <RouterLink to="/inventory" class="text-xs font-normal text-molten">Details →</RouterLink></div>
        <div class="space-y-2 p-4">
          <div v-for="r in d.stock.fgBySize" :key="r.size_mm" class="flex items-center gap-3 text-sm">
            <span class="w-12 text-slate-500 tabular-nums">{{ r.size_mm }} mm</span>
            <div class="flex h-4 flex-1 overflow-hidden rounded bg-slate-100">
              <div class="bg-ok" :style="{ width: (r.released / fgMax) * 100 + '%' }" :title="`Released ${r.released} MT`" />
              <div class="bg-warn" :style="{ width: (r.qc_hold / fgMax) * 100 + '%' }" :title="`QC hold ${r.qc_hold} MT`" />
              <div class="bg-bad" :style="{ width: (r.blocked / fgMax) * 100 + '%' }" :title="`Blocked ${r.blocked} MT`" />
            </div>
            <span class="w-16 text-right tabular-nums">{{ num(r.released + r.qc_hold + r.blocked, 1) }}</span>
          </div>
          <div class="flex gap-4 pt-1 text-xs text-slate-500">
            <span class="flex items-center gap-1"><i class="h-2 w-2 rounded-sm bg-ok" />{{ t('Released') }}</span>
            <span class="flex items-center gap-1"><i class="h-2 w-2 rounded-sm bg-warn" />{{ t('QC hold') }}</span>
            <span class="flex items-center gap-1"><i class="h-2 w-2 rounded-sm bg-bad" />{{ t('Blocked') }}</span>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-h">{{ t('Scrap stock') }} <span :class="['text-xs', d.stock.scrap_days < 7 ? 'text-bad' : 'text-slate-400']">{{ num(d.stock.scrap_days, 1) }} {{ t('Days of cover') }}</span></div>
        <div class="p-4">
          <div class="text-2xl font-semibold text-navy tabular-nums">{{ num(d.stock.scrap_mt, 0) }} MT</div>
          <div class="mb-3 text-xs text-slate-400">Billet yard: {{ num(d.stock.billet_mt, 0) }} MT</div>
          <div class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <div v-for="g in d.stock.scrapByGrade" :key="g.code" class="flex justify-between"><span class="text-slate-500">{{ g.code }}</span><span class="tabular-nums">{{ num(g.mt, 0) }}</span></div>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-h">{{ t('Sales by zone (MTD)') }}</div>
        <div class="space-y-2 p-4">
          <div v-for="z in d.zoneSales" :key="z.zone" class="text-sm">
            <div class="flex justify-between"><span>{{ zoneName(z) }}</span><span class="tabular-nums text-slate-500">{{ num(z.mt, 0) }} MT · {{ tkShort(z.amount) }}</span></div>
            <div class="mt-1 h-1.5 rounded bg-slate-100"><div class="h-1.5 rounded bg-molten" :style="{ width: (z.mt / zoneMax) * 100 + '%' }" /></div>
          </div>
        </div>
        <div class="grid grid-cols-2 border-t border-slate-100 text-sm">
          <RouterLink to="/finance" class="p-4 hover:bg-slate-50"><div class="text-xs text-slate-500">{{ t('Receivables') }}</div><div class="font-semibold text-navy">{{ tkShort(d.finance.ar_receivable) }}</div><div class="text-[11px] text-slate-400">{{ d.finance.debtors }} customers</div></RouterLink>
          <RouterLink to="/finance" class="border-l border-slate-100 p-4 hover:bg-slate-50"><div class="text-xs text-slate-500">{{ t('Payables') }}</div><div class="font-semibold text-navy">{{ tkShort(d.finance.ap) }}</div><div class="text-[11px] text-slate-400">scrap suppliers</div></RouterLink>
        </div>
      </div>
    </div>
  </div>
  <div v-else class="py-20 text-center text-slate-400">Loading…</div>
</template>
