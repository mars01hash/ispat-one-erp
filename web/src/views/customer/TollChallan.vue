<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { num, tk, date } from '../../fmt';

const route = useRoute();
const d = ref<any>(null);
onMounted(async () => { d.value = await api.get(`/toll/deliveries/${route.params.id}/challan`); });
const printPage = () => window.print();
</script>

<template>
  <div class="min-h-screen bg-slate-100 p-4">
    <div class="no-print mx-auto mb-3 flex max-w-3xl gap-2"><button class="btn-ghost" @click="$router.back()">← Back</button><button class="btn-primary" @click="printPage">Print</button></div>
    <div v-if="d" class="print-page mx-auto max-w-3xl rounded-xl bg-white p-6 text-sm shadow">
      <div class="flex justify-between border-b pb-3">
        <div><div class="text-lg font-bold text-navy">{{ d.settings.company_name }}</div><div class="text-xs text-slate-500">{{ d.settings.company_address }} · BIN {{ d.settings.company_bin }}</div></div>
        <div class="text-right"><div class="font-semibold">Mushak 6.4</div><div class="text-xs">Contractual production challan</div><div class="text-xs">{{ d.mushak64_no }}</div></div>
      </div>
      <div class="grid grid-cols-2 gap-2 py-3 text-xs">
        <div><b>Owner of goods:</b> {{ d.customer_name }} ({{ d.customer_code }})<br />{{ d.district }} · BIN {{ d.customer_bin || '—' }}</div>
        <div class="text-right">Contract {{ d.contract_no }}<br />Date {{ date(d.date) }} · Vehicle {{ d.vehicle_no }}<br />Delivery {{ d.no }}</div>
      </div>
      <table class="tbl"><thead><tr><th>Description</th><th class="num">Quantity</th><th class="num">Conversion rate</th><th class="num">Charge</th></tr></thead>
        <tbody><tr><td>{{ d.product_out }} converted from customer-supplied {{ d.material_in.toLowerCase() }}</td><td class="num">{{ num(d.qty_kg) }} kg</td><td class="num">{{ tk(d.charge_per_mt) }}/MT</td><td class="num">{{ tk(d.amount) }}</td></tr></tbody></table>
      <div class="mt-2 text-right">VAT {{ d.vat_pct }}% {{ tk(d.vat) }} · <b>Total {{ tk(d.total) }}</b> · Invoice {{ d.invoice_no }}</div>
      <p class="mt-4 text-xs text-slate-500">The goods remain the property of the customer; VAT is charged on the conversion service only.</p>
      <div class="mt-10 grid grid-cols-3 gap-6 text-center text-xs"><div class="border-t pt-1">Prepared by</div><div class="border-t pt-1">Authorised signatory</div><div class="border-t pt-1">Received by</div></div>
    </div>
  </div>
</template>
