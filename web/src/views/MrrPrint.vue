<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { store } from '../store';
import { num, dateTime, tk } from '../fmt';

const route = useRoute();
const r = ref<any>(null);
onMounted(async () => (r.value = await api.get(`/yard/receipts/${route.params.id}`)));
</script>

<template>
  <div v-if="r" class="min-h-screen bg-slate-200 py-6 print:bg-white print:py-0">
    <div class="no-print mx-auto mb-4 flex max-w-[210mm] justify-end"><button class="btn-primary" onclick="window.print()">Print</button></div>
    <section class="mx-auto max-w-[210mm] bg-white p-10 text-[12px] shadow">
      <div class="flex justify-between">
        <div><div class="text-lg font-bold">{{ store.meta?.settings?.company_name }}</div><div>Scrap yard · Sitakunda Plant</div></div>
        <div class="text-right"><div class="text-base font-bold">MATERIAL RECEIVING REPORT</div><div>{{ r.no }}</div><div>{{ dateTime(r.graded_at) }}</div></div>
      </div>
      <div class="mt-4 grid grid-cols-2 gap-2 rounded border border-slate-300 p-3">
        <div>Supplier: <b>{{ r.vendor_name }}</b> ({{ r.vendor_code }})</div><div>PO: {{ r.po_no ?? 'Rate board' }}</div>
        <div>Vehicle: {{ r.vehicle_no }} · {{ r.driver }}</div><div>Gate entry: {{ r.ge_no }}</div>
      </div>
      <table class="mt-3 w-full border-collapse">
        <tbody>
          <tr><td class="border p-1.5">Supplier challan weight</td><td class="border p-1.5 text-right">{{ num(r.supplier_weight_kg) }} kg</td></tr>
          <tr v-for="w in r.weighments" :key="w.id"><td class="border p-1.5 capitalize">{{ w.kind }} ({{ w.no }}, {{ w.source }})</td><td class="border p-1.5 text-right">{{ num(w.weight_kg) }} kg</td></tr>
          <tr class="font-semibold"><td class="border p-1.5">Net weight</td><td class="border p-1.5 text-right">{{ num(r.net_kg) }} kg</td></tr>
        </tbody>
      </table>
      <table class="mt-3 w-full border-collapse text-[11px]">
        <thead><tr class="bg-slate-100"><th class="border p-1 text-left">Grade</th><th class="border p-1">Split</th><th class="border p-1">Net kg</th><th class="border p-1">Moist.</th><th class="border p-1">Dust</th><th class="border p-1">Non-Fe</th><th class="border p-1">Other</th><th class="border p-1">Deduction kg</th><th class="border p-1">Accepted kg</th><th class="border p-1">Rate/MT</th><th class="border p-1">Amount</th></tr></thead>
        <tbody>
          <tr v-for="l in r.lines" :key="l.id" class="text-right">
            <td class="border p-1 text-left">{{ l.name }}</td><td class="border p-1">{{ l.pct }}%</td><td class="border p-1">{{ num(l.net_kg) }}</td><td class="border p-1">{{ l.moisture_pct }}%</td><td class="border p-1">{{ l.dust_pct }}%</td>
            <td class="border p-1">{{ l.nonferrous_pct }}%</td><td class="border p-1">{{ l.other_pct }}%</td><td class="border p-1">{{ num(l.deduction_kg) }}</td><td class="border p-1">{{ num(l.accepted_kg) }}</td><td class="border p-1">{{ num(l.rate_per_mt) }}</td><td class="border p-1">{{ num(l.amount, 2) }}</td>
          </tr>
          <tr class="text-right font-semibold"><td colspan="7" class="border p-1">Total</td><td class="border p-1">{{ num(r.deduction_kg) }}</td><td class="border p-1">{{ num(r.accepted_kg) }}</td><td class="border p-1" /><td class="border p-1">{{ tk(r.amount, 2) }}</td></tr>
        </tbody>
      </table>
      <div class="mt-2">Radiation check: {{ r.radiation_ok ? 'Clear' : 'ALARM' }} · Graded by {{ r.graded_by }}</div>
      <div class="mt-14 grid grid-cols-3 gap-8 text-center"><div class="border-t pt-1">Grader</div><div class="border-t pt-1">Yard in-charge</div><div class="border-t pt-1">Supplier representative</div></div>
    </section>
  </div>
</template>
