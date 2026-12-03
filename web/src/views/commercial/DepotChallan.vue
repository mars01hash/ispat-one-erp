<script setup lang="ts">
// Factory → depot transfer challan in Mushak 6.5 (central registration / inter-unit transfer) layout.
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { num, date, dateTime, tk } from '../../fmt';

const route = useRoute();
const d = ref<any>(null);
onMounted(async () => (d.value = await api.get(`/depot/transfers/${route.params.id}`)));
const s = computed(() => d.value?.settings ?? {});
const value = computed(() => (d.value?.lines ?? []).reduce((a: number, l: any) => a + l.kg_sent * l.rate_per_kg, 0));
</script>

<template>
  <div v-if="d" class="min-h-screen bg-slate-200 py-6 print:bg-white print:py-0">
    <div class="no-print mx-auto mb-4 flex max-w-[210mm] justify-between px-2"><span class="text-sm text-slate-600">Mushak 6.5 transfer challan</span><button class="btn-primary" onclick="window.print()">Print</button></div>
    <section class="print-page mx-auto max-w-[210mm] bg-white p-10 text-[12px] shadow">
      <div class="text-center">
        <div class="text-[11px]">Government of the People's Republic of Bangladesh · National Board of Revenue</div>
        <div class="mt-1 text-lg font-bold">Transfer Challan for goods transferred between units</div>
        <div class="text-[11px]">[See clause (e) of Sub-rule (1) of Rule 40] · <b>Mushak-6.5</b></div>
      </div>
      <div class="mt-4 grid grid-cols-2 gap-6">
        <div><div class="font-semibold">Sending unit</div><div>{{ s.company_name }}</div><div>{{ s.company_address }}</div><div>BIN: {{ s.company_bin }}</div></div>
        <div><div class="font-semibold">Receiving unit</div><div>{{ d.depot }}</div><div>{{ d.depot_address }}</div><div>BIN: {{ d.depot_bin }}</div></div>
      </div>
      <div class="mt-3 grid grid-cols-3 gap-2 rounded border border-slate-300 p-2">
        <div>Challan no: <b>{{ d.no }}</b></div><div>Date: {{ date(d.date) }}</div><div>Vehicle: {{ d.vehicle_no }} {{ d.driver ? '(' + d.driver + ')' : '' }}</div>
      </div>
      <table class="mt-4 w-full border-collapse text-[12px]">
        <thead><tr class="bg-slate-100"><th class="border border-slate-300 p-1">SL</th><th class="border border-slate-300 p-1 text-left">Description</th><th class="border border-slate-300 p-1">Bundles</th><th class="border border-slate-300 p-1">Quantity (kg)</th><th class="border border-slate-300 p-1">Unit value (৳/kg)</th><th class="border border-slate-300 p-1">Value (৳)</th><th class="border border-slate-300 p-1">Received (kg)</th></tr></thead>
        <tbody>
          <tr v-for="(l, i) in d.lines" :key="l.id"><td class="border border-slate-300 p-1 text-center">{{ i + 1 }}</td><td class="border border-slate-300 p-1">{{ l.product }}</td><td class="border border-slate-300 p-1 text-center">{{ l.bundles }}</td>
            <td class="border border-slate-300 p-1 text-right">{{ num(l.kg_sent, 1) }}</td><td class="border border-slate-300 p-1 text-right">{{ num(l.rate_per_kg, 2) }}</td><td class="border border-slate-300 p-1 text-right">{{ num(l.kg_sent * l.rate_per_kg, 2) }}</td>
            <td class="border border-slate-300 p-1 text-right">{{ l.kg_received != null ? num(l.kg_received, 1) : '' }}</td></tr>
          <tr class="font-semibold"><td class="border border-slate-300 p-1" colspan="3">Total</td><td class="border border-slate-300 p-1 text-right">{{ num(d.total_kg, 1) }}</td><td class="border border-slate-300 p-1"></td><td class="border border-slate-300 p-1 text-right">{{ tk(value, 2) }}</td><td class="border border-slate-300 p-1"></td></tr>
        </tbody>
      </table>
      <div class="mt-12 grid grid-cols-2 gap-10 text-center">
        <div class="border-t border-slate-400 pt-1">Dispatched by: {{ d.dispatched_by }}</div>
        <div class="border-t border-slate-400 pt-1">Received by: {{ d.received_by ?? '' }} {{ d.received_at ? '· ' + dateTime(d.received_at) : '' }}<div v-if="d.shortage_kg" class="text-bad">Shortage {{ num(d.shortage_kg, 1) }} kg</div></div>
      </div>
    </section>
  </div>
</template>
