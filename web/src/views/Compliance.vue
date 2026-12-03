<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../api';
import { date } from '../fmt';
import PageHead from '../components/PageHead.vue';

// Expiry & due-date calendar across every register that declares a due field
// (licences, LC maturities, BGs, insurance, contracts, permits, calibrations…).
const rows = ref<any[]>([]);
const days = ref(60);
async function load() { rows.value = await api.get(`/compliance/due?days=${days.value}`); }
onMounted(load);
</script>

<template>
  <PageHead title="Compliance & expiry calendar" sub="Everything with a due or expiry date, across all modules.">
    <select v-model.number="days" class="input w-auto" @change="load"><option :value="15">Next 15 days</option><option :value="60">Next 60 days</option><option :value="180">Next 6 months</option></select>
  </PageHead>
  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Due</th><th>Register</th><th>Item</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.register + r.id">
          <td :class="r.overdue ? 'font-semibold text-bad' : ''">{{ date(r.due) }}<span v-if="r.overdue"> · overdue</span></td>
          <td>{{ r.title }}</td><td>{{ r.no ? r.no + ' · ' : '' }}{{ r.label }}</td>
          <td><RouterLink :to="`/r/${r.register}`" class="text-xs text-molten">Open register →</RouterLink></td>
        </tr>
        <tr v-if="!rows.length"><td colspan="4" class="py-8 text-center text-slate-400">Nothing due.</td></tr>
      </tbody>
    </table>
  </div>
</template>
