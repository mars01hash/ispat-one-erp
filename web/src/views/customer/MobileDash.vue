<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../../api';
import { t } from '../../i18n';
import { num, tkShort, pct, date } from '../../fmt';

const d = ref<any>(null);
const p = ref<'today' | 'yesterday' | 'mtd'>('today');
async function load() { d.value = await api.get('/dashboard'); }
let timer: any;
onMounted(() => { load(); timer = setInterval(load, 60000); });
onUnmounted(() => clearInterval(timer));
const P = computed(() => d.value?.production[p.value]);
const S = computed(() => d.value?.sales[p.value]);
const tone = (l: string) => (l === 'danger' ? 'border-bad bg-bad/5 text-bad' : l === 'warning' ? 'border-warn bg-warn/10 text-amber-700' : 'border-navy/20 bg-navy/5 text-navy');
</script>

<template>
  <div v-if="d" class="mx-auto max-w-md space-y-3">
    <div class="flex items-center justify-between"><div><div class="text-lg font-semibold text-navy">{{ t('Executive cockpit') }}</div><div class="text-xs text-slate-400">{{ date(d.date) }}</div></div>
      <div class="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs"><button v-for="x in (['today', 'yesterday', 'mtd'] as const)" :key="x" :class="['rounded-md px-2.5 py-1', p === x ? 'bg-navy text-white' : '']" @click="p = x">{{ t(x === 'mtd' ? 'MTD' : x === 'today' ? 'Today' : 'Yesterday') }}</button></div></div>
    <div class="grid grid-cols-2 gap-2">
      <div class="card p-3"><div class="text-[11px] text-slate-500">{{ t('Rebar') }}</div><div class="text-xl font-semibold">{{ num(P.rebar, 1) }} <span class="text-xs">MT</span></div><div class="text-[11px] text-slate-400">{{ t('Liquid steel') }} {{ num(P.liquid, 1) }} · {{ P.heats }} heats</div></div>
      <div class="card p-3"><div class="text-[11px] text-slate-500">{{ t('Sales MT') }}</div><div class="text-xl font-semibold">{{ num(S.mt, 1) }}</div><div class="text-[11px] text-slate-400">{{ S.trucks }} trucks · {{ tkShort(S.amount) }}</div></div>
      <div class="card p-3"><div class="text-[11px] text-slate-500">{{ t('Collection') }}</div><div class="text-xl font-semibold text-ok">{{ tkShort(S.collection) }}</div></div>
      <div class="card p-3"><div class="text-[11px] text-slate-500">{{ t('Receivables') }}</div><div class="text-xl font-semibold">{{ tkShort(d.finance.ar_receivable) }}</div><div class="text-[11px] text-slate-400">{{ d.finance.debtors }} debtors</div></div>
      <div class="card p-3"><div class="text-[11px] text-slate-500">{{ t('Scrap stock') }}</div><div class="text-xl font-semibold">{{ num(d.stock.scrap_mt, 0) }}</div><div :class="['text-[11px]', d.stock.scrap_days < 5 ? 'text-bad' : 'text-slate-400']">{{ num(d.stock.scrap_days, 1) }} {{ t('Days of cover') }}</div></div>
      <div class="card p-3"><div class="text-[11px] text-slate-500">{{ t('kWh / MT') }}</div><div class="text-xl font-semibold">{{ num(d.ratios.kwh_per_mt) }}</div><div class="text-[11px] text-slate-400">MTD</div></div>
    </div>
    <div class="card p-3 text-sm"><div class="mb-1 text-xs font-semibold text-slate-500 uppercase">{{ t('Key ratios') }} (MTD)</div>
      <div class="grid grid-cols-2 gap-x-3 gap-y-1 text-xs"><span>{{ t('Melt yield') }}</span><b class="text-right">{{ pct(d.ratios.melt_yield) }}</b><span>{{ t('Rolling yield') }}</span><b class="text-right">{{ pct(d.ratios.rolling_yield) }}</b>
        <span>{{ t('Cost / MT') }}</span><b class="text-right">{{ tkShort(d.ratios.cost_per_mt) }}</b><span>{{ t('Realisation / MT') }}</span><b class="text-right">{{ tkShort(d.ratios.realisation_per_mt) }}</b></div></div>
    <div class="space-y-1.5"><div class="text-xs font-semibold text-slate-500 uppercase">{{ t('Alerts') }}</div>
      <RouterLink v-for="a in d.alerts" :key="a.text" :to="a.link" :class="['block rounded-lg border-l-4 px-3 py-2 text-xs', tone(a.level)]">{{ a.text }}</RouterLink>
      <div v-if="!d.alerts.length" class="text-xs text-slate-400">No alerts.</div></div>
    <div class="grid grid-cols-2 gap-2"><RouterLink to="/approvals" class="btn-navy">{{ t('Approvals') }}</RouterLink><RouterLink to="/ai" class="btn-primary">{{ t('Ask IspatOne') }}</RouterLink></div>
  </div>
  <div v-else class="py-20 text-center text-slate-400">Loading…</div>
</template>
