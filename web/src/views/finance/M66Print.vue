<script setup lang="ts">
// Mushak 6.6 — VAT deduction at source certificate (printable). Layout to be confirmed against the current NBR form.
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { tk, date } from '../../fmt';

const route = useRoute();
const c = ref<any>(null);
onMounted(async () => (c.value = await api.get(`/vat/m66/${route.params.id}`)));
</script>

<template>
  <div v-if="c" class="print-page mx-auto max-w-3xl bg-white p-10 text-sm">
    <div class="no-print mb-4 flex justify-end gap-2"><button class="btn-primary" onclick="window.print()">Print</button><RouterLink to="/vat/payments" class="btn-ghost">Back</RouterLink></div>
    <div class="text-center">
      <div class="text-xs">Government of the People's Republic of Bangladesh · National Board of Revenue</div>
      <h1 class="mt-1 text-lg font-bold">Mushak-6.6 — VAT Deduction at Source Certificate</h1>
      <div class="text-xs">[Rule 40(1)(cha)]</div>
    </div>
    <table class="mt-6 w-full border border-slate-400 text-left [&_td]:border [&_td]:border-slate-400 [&_td]:px-2 [&_td]:py-1.5">
      <tbody>
        <tr><td class="w-1/3 font-medium">Certificate no.</td><td>{{ c.cert_no }}</td></tr>
        <tr><td class="font-medium">Date of issue</td><td>{{ date(c.date) }}</td></tr>
        <tr><td class="font-medium">Withholding entity</td><td>{{ c.company.name }} · BIN {{ c.company.bin }}<br />{{ c.company.address }}</td></tr>
        <tr><td class="font-medium">Supplier</td><td>{{ c.vendor }} · BIN {{ c.vendor_bin ?? '—' }}<br />{{ c.vendor_address ?? '' }}</td></tr>
        <tr><td class="font-medium">Against</td><td>{{ c.bill_ref ?? '—' }} · payment {{ c.no }}</td></tr>
        <tr><td class="font-medium">Value of supply (gross)</td><td>{{ tk(c.gross, 2) }}</td></tr>
        <tr><td class="font-medium">VAT deducted at source</td><td class="font-bold">{{ tk(c.vds_amount, 2) }} ({{ c.vds_rate }}% · rule {{ c.vds_rule }})</td></tr>
      </tbody>
    </table>
    <div class="mt-16 flex justify-between text-xs"><div>Prepared by: {{ c.created_by }}</div><div class="border-t border-slate-500 pt-1">Authorised signatory (name, designation, seal)</div></div>
  </div>
</template>
