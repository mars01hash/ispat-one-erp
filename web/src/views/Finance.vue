<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { t } from '../i18n';
import { num, tk, tkShort, date } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Kpi from '../components/Kpi.vue';

const tab = ref<'ar' | 'ap' | 'cost'>('ar');
const ar = ref<any[]>([]);
const ap = ref<any[]>([]);
const cost = ref<any>(null);
onMounted(async () => {
  [ar.value, ap.value, cost.value] = await Promise.all([api.get('/finance/ar'), api.get('/finance/ap'), api.get('/finance/costing')]);
});
const debtors = computed(() => ar.value.filter((c) => c.balance > 1));
const advances = computed(() => ar.value.filter((c) => c.balance < -1));
const sum = (a: any[], k: string) => a.reduce((s, x) => s + x[k], 0);
const rows = computed(() => (cost.value?.fg ?? []).map((f: any) => {
  const r = cost.value.realisation.find((x: any) => x.size_mm === f.size_mm);
  return { ...f, realisation: r?.realisation, sold: r?.mt, margin: r ? r.realisation - f.cost_per_mt : null };
}));
</script>

<template>
  <PageHead :title="t('Finance & Costing')" sub="Receivables, supplier payables and stage-wise actual cost per MT, all posted automatically from operations." />
  <div class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
    <Kpi label="Dealer receivables" :value="tkShort(sum(debtors, 'balance'))" :sub="`${debtors.length} customers`" tone="bad" />
    <Kpi label="Dealer advances held" :value="tkShort(-sum(advances, 'balance'))" :sub="`${advances.length} customers`" tone="ok" />
    <Kpi label="Supplier payables" :value="tkShort(sum(ap, 'payable'))" :sub="`${ap.length} suppliers`" />
    <Kpi label="Billet cost / MT (MTD)" :value="tk(cost?.billet_cost_per_mt)" :sub="`charge mix ${tk(cost?.charge_cost_per_mt)}/MT`" />
  </div>
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'ar' && 'active']" @click="tab = 'ar'">AR ageing</span>
    <span :class="['tab', tab === 'ap' && 'active']" @click="tab = 'ap'">AP (suppliers)</span>
    <span :class="['tab', tab === 'cost' && 'active']" @click="tab = 'cost'">Cost vs realisation</span>
  </div>
  <div v-if="tab === 'ar'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Customer</th><th>Zone</th><th class="num">Credit limit</th><th class="num">Balance</th><th class="num">Invoiced 0–30 d</th><th class="num">31–60 d</th><th class="num">60+ d</th></tr></thead>
      <tbody>
        <tr v-for="c in debtors" :key="c.id">
          <td><RouterLink :to="`/dealers/${c.id}`" class="text-navy hover:text-molten">{{ c.name }}</RouterLink></td><td>{{ c.zone }}</td>
          <td class="num">{{ tkShort(c.credit_limit) }}</td><td :class="['num font-semibold', c.balance > c.credit_limit ? 'text-bad' : '']">{{ tk(c.balance) }}</td>
          <td class="num">{{ tk(c.d0_30) }}</td><td class="num">{{ tk(c.d31_60) }}</td><td class="num">{{ tk(c.d60p) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
  <div v-else-if="tab === 'ap'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Supplier</th><th>Type</th><th class="num">Bills</th><th>Last bill</th><th class="num">Payable</th></tr></thead>
      <tbody><tr v-for="v in ap" :key="v.id"><td>{{ v.name }}</td><td>{{ v.type }}</td><td class="num">{{ v.bills }}</td><td>{{ date(v.last_bill) }}</td><td class="num font-semibold">{{ tk(v.payable) }}</td></tr></tbody>
    </table>
  </div>
  <div v-else class="card overflow-x-auto">
    <div class="card-h">Month to date · actual weighted cost per MT (scrap → liquid → billet → rebar) vs net realisation</div>
    <table class="tbl">
      <thead><tr><th>Size</th><th class="num">Produced MT</th><th class="num">Cost / MT</th><th class="num">Sold MT</th><th class="num">Realisation / MT</th><th class="num">Contribution / MT</th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.size_mm">
          <td>{{ r.size_mm }} mm</td><td class="num">{{ num(r.produced_mt, 1) }}</td><td class="num">{{ tk(r.cost_per_mt) }}</td><td class="num">{{ num(r.sold, 1) }}</td>
          <td class="num">{{ tk(r.realisation) }}</td><td :class="['num font-semibold', r.margin == null ? '' : r.margin < 0 ? 'text-bad' : 'text-ok']">{{ tk(r.margin) }}</td>
        </tr>
      </tbody>
    </table>
    <p class="p-4 text-xs text-slate-500">Contribution here is before freight and dealer commission. Smaller sizes carry higher conversion cost because the mill rolls them more slowly.</p>
  </div>
</template>
