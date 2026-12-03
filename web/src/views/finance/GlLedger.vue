<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { store } from '../../store';
import { tk, date } from '../../fmt';
import JournalModal from './JournalModal.vue';

const route = useRoute();
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const accounts = ref<any[]>([]);
const ccs = ref<any[]>([]);
const account = ref((route.query.account as string) || '1120');
const from = ref((route.query.from as string) || today().slice(0, 8) + '01');
const to = ref((route.query.to as string) || today());
const cc = ref((route.query.cc as string) || '');
const data = ref<any>(null);
const open = ref<number | null>(null);
const load = async () => (data.value = await api.get(`/gl/ledger?account=${account.value}&from=${from.value}&to=${to.value}&cc=${cc.value}`));
onMounted(async () => {
  [accounts.value, ccs.value] = await Promise.all([api.get('/gl/accounts'), api.get('/gl/cost-centers')]);
  load();
});
watch(() => route.query.account, (a) => { if (a) { account.value = a as string; load(); } });
</script>

<template>
  <div class="mb-3 flex flex-wrap items-end gap-2">
    <div><label class="label">Account</label><select v-model="account" class="input w-72" @change="load"><option v-for="a in accounts" :key="a.code" :value="a.code">{{ a.code }} · {{ a.name }}</option></select></div>
    <div><label class="label">From</label><input v-model="from" type="date" class="input" @change="load" /></div>
    <div><label class="label">To</label><input v-model="to" type="date" class="input" @change="load" /></div>
    <div><label class="label">Cost centre</label><select v-model="cc" class="input" @change="load"><option value="">All</option><option v-for="c in ccs" :key="c.code" :value="c.code">{{ c.code }}</option></select></div>
  </div>
  <div v-if="data" class="card overflow-x-auto">
    <div class="card-h">{{ data.account.code }} · {{ data.account.name }} <span class="text-xs font-normal text-slate-500">Dr {{ tk(data.debit, 2) }} · Cr {{ tk(data.credit, 2) }}</span></div>
    <table class="tbl">
      <thead><tr><th>Date</th><th>Journal</th><th>Source</th><th>Narration</th><th>CC</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
      <tbody>
        <tr class="bg-slate-50 font-medium"><td colspan="7">Opening balance</td><td class="num">{{ tk(data.opening, 2) }}</td></tr>
        <tr v-for="l in data.lines" :key="l.id" class="cursor-pointer" @click="open = l.journal_id">
          <td class="whitespace-nowrap">{{ date(l.date) }}</td><td class="text-xs text-navy">{{ l.no }}</td><td class="text-xs whitespace-nowrap">{{ l.ref_type }} {{ l.ref_no }}</td>
          <td class="max-w-sm truncate text-slate-600">{{ l.narration }}</td><td class="text-xs">{{ l.cost_center ?? '' }}</td>
          <td class="num">{{ l.debit ? tk(l.debit, 2) : '' }}</td><td class="num">{{ l.credit ? tk(l.credit, 2) : '' }}</td><td class="num">{{ tk(l.balance, 2) }}</td>
        </tr>
        <tr v-if="!data.lines.length"><td colspan="8" class="py-6 text-center text-slate-400">No movements in this range.</td></tr>
        <tr class="font-bold"><td colspan="7">Closing balance</td><td class="num">{{ tk(data.closing, 2) }}</td></tr>
      </tbody>
    </table>
  </div>
  <JournalModal v-if="open" :id="open" @close="open = null" @changed="load" />
</template>
