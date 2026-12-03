<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { store } from '../store';
import { t } from '../i18n';
import { num, date, tk, tkShort } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import BarChart from '../components/BarChart.vue';

const route = useRoute();
const id = computed(() => (route.params.id ? Number(route.params.id) : null));
const list = ref<any[]>([]);
const q = ref('');
const zone = ref('');
const d = ref<any>(null);
onMounted(async () => {
  if (id.value) d.value = await api.get(`/sales/customers/${id.value}`);
  else list.value = await api.get('/sales/customers');
});
const rows = computed(() => list.value.filter((c) => (!zone.value || c.zone === zone.value) && (!q.value || (c.name + c.code + c.district).toLowerCase().includes(q.value.toLowerCase()))));
const dormant = (c: any) => !c.last_lifting || (Date.now() - new Date(c.last_lifting).getTime()) / 86400000 > 14;
</script>

<template>
  <template v-if="!id">
    <PageHead :title="t('Dealers')" sub="Dealer 360°: ledger, credit, DOs, deposits and lifting history." />
    <div class="mb-3 flex flex-wrap gap-2">
      <input v-model="q" class="input w-64" placeholder="Search name, code, district" />
      <select v-model="zone" class="input w-auto"><option value="">All zones</option><option v-for="z in store.meta.zones" :key="z.code" :value="z.code">{{ z.name }}</option></select>
      <span class="self-center text-sm text-slate-500">{{ rows.length }} customers</span>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Zone</th><th class="num">Credit limit</th><th class="num">Balance</th><th class="num">MTD MT</th><th>Last lifting</th><th></th></tr></thead>
        <tbody>
          <tr v-for="c in rows" :key="c.id">
            <td class="text-xs">{{ c.code }}</td>
            <td><RouterLink :to="`/dealers/${c.id}`" class="font-medium text-navy hover:text-molten">{{ c.name }}</RouterLink></td>
            <td>{{ c.type }}</td><td>{{ c.zone }}</td><td class="num">{{ c.credit_limit ? tkShort(c.credit_limit) : 'Cash' }}</td>
            <td :class="['num', c.balance > 0 ? 'text-bad' : c.balance < 0 ? 'text-ok' : '']">{{ c.balance < 0 ? 'Adv ' + tkShort(-c.balance) : tkShort(c.balance) }}</td>
            <td class="num">{{ num(c.mtd_mt, 1) }}</td><td>{{ date(c.last_lifting) }}</td>
            <td><span v-if="dormant(c)" class="chip bg-warn/15 text-amber-700">dormant</span></td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>

  <template v-else-if="d">
    <PageHead :title="d.customer.name" :sub="`${d.customer.code} · ${d.customer.type} · ${d.customer.district}, ${d.customer.zone} · ${d.customer.phone ?? ''} · Officer ${d.customer.sales_officer}`">
      <RouterLink to="/dealers" class="btn-ghost">← All dealers</RouterLink>
    </PageHead>
    <div class="grid gap-3 md:grid-cols-5">
      <div class="card p-4"><div class="text-xs text-slate-500">Credit limit</div><div class="text-lg font-semibold text-navy">{{ d.credit.credit_limit ? tkShort(d.credit.credit_limit) : 'Cash dealer' }}</div><div class="text-xs text-slate-400">{{ d.customer.credit_days }} days</div></div>
      <div class="card p-4"><div class="text-xs text-slate-500">Balance</div><div :class="['text-lg font-semibold', d.credit.balance > 0 ? 'text-bad' : 'text-ok']">{{ d.credit.balance < 0 ? 'Advance ' + tkShort(-d.credit.balance) : tkShort(d.credit.balance) }}</div></div>
      <div class="card p-4"><div class="text-xs text-slate-500">Open DOs</div><div class="text-lg font-semibold text-navy">{{ tkShort(d.credit.open_do) }}</div></div>
      <div class="card p-4"><div class="text-xs text-slate-500">Available</div><div class="text-lg font-semibold text-navy">{{ tkShort(d.credit.available) }}</div></div>
      <div class="card p-4"><div class="text-xs text-slate-500">Security deposit</div><div class="text-lg font-semibold text-navy">{{ tkShort(d.customer.security_deposit) }}</div></div>
    </div>
    <div class="mt-5 grid gap-5 lg:grid-cols-2">
      <div class="card">
        <div class="card-h">Lifting by month</div>
        <div class="p-4"><BarChart :data="d.monthly" x-key="month" unit="MT" :height="160" :series="[{ key: 'mt', label: 'MT lifted', color: '#F26B1D' }]" /></div>
      </div>
      <div class="card">
        <div class="card-h">Recent DOs</div>
        <div class="max-h-60 overflow-y-auto"><table class="tbl"><tbody>
          <tr v-for="o in d.dos" :key="o.id"><td>{{ o.no }}</td><td>{{ date(o.date) }}</td><td class="num">{{ num(o.total_mt, 1) }} MT</td><td><Chip :s="o.status" /></td></tr>
        </tbody></table></div>
      </div>
    </div>
    <div class="card mt-5 overflow-x-auto">
      <div class="card-h">Ledger (latest first)</div>
      <table class="tbl">
        <thead><tr><th>Date</th><th>Type</th><th>Document</th><th>Narration</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
        <tbody>
          <tr v-for="l in d.ledger" :key="l.id">
            <td>{{ date(l.date) }}</td><td>{{ l.doc_type }}</td><td class="text-xs">{{ l.doc_no }}</td><td class="text-xs text-slate-500">{{ l.narration }}</td>
            <td class="num">{{ l.debit ? tk(l.debit) : '' }}</td><td class="num">{{ l.credit ? tk(l.credit) : '' }}</td><td class="num font-medium">{{ tk(l.balance) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>
