<script setup lang="ts">
// Instant counter receipt in Mushak 6.3 (tax invoice) layout, sized for an 80 mm thermal printer or A5.
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { num, dateTime, tk } from '../../fmt';

const route = useRoute();
const d = ref<any>(null);
const err = ref('');
onMounted(async () => {
  try { d.value = await api.get(`/depot/sales/${route.params.id}`); } catch (e: any) { err.value = e.message; }
});
const s = computed(() => d.value?.settings ?? {});
</script>

<template>
  <div class="min-h-screen bg-slate-200 py-6 print:bg-white print:py-0">
    <div v-if="err" class="mx-auto max-w-sm rounded bg-white p-6 text-center text-bad">{{ err }}</div>
    <template v-if="d">
      <div class="no-print mx-auto mb-3 flex max-w-[90mm] justify-between px-2"><span class="text-sm text-slate-600">Mushak 6.3 counter receipt</span><button class="btn-primary btn-sm" onclick="window.print()">Print</button></div>
      <section class="print-page mx-auto max-w-[90mm] bg-white p-4 font-mono text-[11px] leading-snug text-black shadow">
        <div class="text-center">
          <div class="text-[10px]">Government of the People's Republic of Bangladesh · NBR</div>
          <div class="text-sm font-bold">Tax Invoice — Mushak-6.3</div>
          <div class="mt-1 font-semibold">{{ s.company_name }}</div>
          <div>{{ d.depot.name }}</div><div>{{ d.depot.address }}</div>
          <div>BIN: {{ d.depot.bin }} · Central BIN: {{ s.company_bin }}</div>
        </div>
        <div v-if="d.status === 'void'" class="my-2 border-2 border-bad py-1 text-center text-base font-bold text-bad">VOID — {{ d.void_reason }}</div>
        <div class="mt-2 border-t border-dashed border-black pt-1">
          <div>Invoice: <b>{{ d.no }}</b></div><div>Date &amp; time: {{ dateTime(d.ts) }}</div>
          <div>Buyer: {{ d.customer }}{{ d.phone ? ' · ' + d.phone : '' }}</div><div v-if="d.bin">Buyer BIN: {{ d.bin }}</div>
        </div>
        <table class="mt-2 w-full border-t border-dashed border-black">
          <thead><tr><th class="text-left">Item</th><th class="text-right">Qty</th><th class="text-right">kg</th><th class="text-right">৳/kg</th><th class="text-right">Value</th></tr></thead>
          <tbody>
            <tr v-for="l in d.lines" :key="l.id"><td>{{ l.size_mm }}mm TMT</td><td class="text-right">{{ num(l.qty, l.unit === 'kg' ? 1 : 0) }} {{ l.unit === 'bundle' ? 'bdl' : l.unit === 'piece' ? 'pc' : 'kg' }}</td>
              <td class="text-right">{{ num(l.kg, 1) }}</td><td class="text-right">{{ num(l.rate_per_kg, 2) }}</td><td class="text-right">{{ num(l.amount, 2) }}</td></tr>
          </tbody>
        </table>
        <table class="mt-1 w-full border-t border-dashed border-black">
          <tbody>
            <tr><td>Value of goods</td><td class="text-right">{{ num(d.subtotal, 2) }}</td></tr>
            <tr v-if="d.cutting_charge"><td>Cut-to-length service</td><td class="text-right">{{ num(d.cutting_charge, 2) }}</td></tr>
            <tr v-if="d.discount"><td>Discount</td><td class="text-right">−{{ num(d.discount, 2) }}</td></tr>
            <tr><td>VAT {{ s.vat_rate_pct ?? 15 }}%</td><td class="text-right">{{ num(d.vat, 2) }}</td></tr>
            <tr v-if="d.round_off"><td>Rounding</td><td class="text-right">{{ num(d.round_off, 2) }}</td></tr>
            <tr class="text-sm font-bold"><td>TOTAL</td><td class="text-right">{{ tk(d.total) }}</td></tr>
            <tr><td>Paid by {{ d.mode }}{{ d.pay_ref ? ' (' + d.pay_ref + ')' : '' }}</td><td class="text-right">{{ num(d.tendered, 0) }}</td></tr>
            <tr v-if="d.change_due"><td>Change</td><td class="text-right">{{ num(d.change_due, 0) }}</td></tr>
          </tbody>
        </table>
        <div class="mt-2 border-t border-dashed border-black pt-1 text-center text-[10px]">Cashier: {{ d.cashier }} · Goods once sold are returnable only against this invoice (Mushak 6.7 credit note).<br />Thank you — {{ s.brand }}</div>
      </section>
    </template>
  </div>
</template>
