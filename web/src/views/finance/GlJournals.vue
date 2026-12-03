<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { store } from '../../store';
import { tk, date } from '../../fmt';
import JournalModal from './JournalModal.vue';

const route = useRoute();
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const from = ref((route.query.from as string) || new Date(Date.parse(today()) - 30 * 86400_000).toISOString().slice(0, 10));
const to = ref((route.query.to as string) || today());
const refType = ref((route.query.ref_type as string) || '');
const q = ref('');
const rows = ref<any[]>([]);
const open = ref<number | null>(null);
const TYPES = ['MRR', 'HEAT', 'ROLLING', 'DISPATCH', 'RECEIPT', 'OPENING', 'MJV', 'REV', 'FA-DEP', 'FA-ADD', 'FA-DISP', 'FA-CWIP', 'FA-CAP', 'FA-OPEN', 'VAT-PUR', 'VAT-PAY', 'VAT-CN', 'VAT-DN', 'VAT-91', 'LOAN', 'LOAN-INT', 'LOAN-REPAY'];
const load = async () => (rows.value = await api.get(`/gl/journals?from=${from.value}&to=${to.value}&ref_type=${encodeURIComponent(refType.value)}&q=${encodeURIComponent(q.value)}`));
onMounted(load);
</script>

<template>
  <div class="mb-3 flex flex-wrap items-end gap-2">
    <div><label class="label">From</label><input v-model="from" type="date" class="input" @change="load" /></div>
    <div><label class="label">To</label><input v-model="to" type="date" class="input" @change="load" /></div>
    <div><label class="label">Source</label><select v-model="refType" class="input" @change="load"><option value="">All sources</option><option v-for="x in TYPES" :key="x">{{ x }}</option></select></div>
    <div><label class="label">Search</label><input v-model="q" class="input w-60" placeholder="JV no, document no, narration" @keyup.enter="load" /></div>
    <span class="pb-2 text-sm text-slate-500">{{ rows.length }} journals{{ rows.length >= 300 ? ' (first 300)' : '' }}</span>
  </div>
  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Date</th><th>Journal</th><th>Source</th><th>Narration</th><th>By</th><th class="num">Amount</th></tr></thead>
      <tbody>
        <tr v-for="j in rows" :key="j.id" class="cursor-pointer" @click="open = j.id">
          <td class="whitespace-nowrap">{{ date(j.date) }}</td><td class="text-xs font-medium whitespace-nowrap text-navy">{{ j.no }}</td>
          <td class="text-xs whitespace-nowrap"><span class="chip bg-navy/8 text-navy">{{ j.ref_type }}</span> {{ j.ref_no }}</td>
          <td class="max-w-md truncate text-slate-600">{{ j.narration }}<span v-if="j.reversed_by" class="chip ml-1 bg-bad/10 text-bad">reversed</span></td>
          <td class="text-xs text-slate-500">{{ j.created_by }}</td><td class="num">{{ tk(j.amount) }}</td>
        </tr>
        <tr v-if="!rows.length"><td colspan="6" class="py-8 text-center text-slate-400">No journals in this range.</td></tr>
      </tbody>
    </table>
  </div>
  <JournalModal v-if="open" :id="open" @close="open = null" @changed="load" />
</template>
