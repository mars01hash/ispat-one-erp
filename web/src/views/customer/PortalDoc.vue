<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { num, tk, date, dateTime } from '../../fmt';
import QrCode from '../../components/QrCode.vue';

const route = useRoute();
const d = ref<any>(null);
const err = ref('');
onMounted(async () => {
  const qs = route.query.customer_id ? `?customer_id=${route.query.customer_id}` : '';
  try { d.value = await api.get(`/portal/dealer/dispatch/${route.params.id}/documents${qs}`, { quiet: true }); } catch (e: any) { err.value = e.message; }
});
const origin = location.origin;
const printPage = () => window.print();
</script>

<template>
  <div class="min-h-screen bg-slate-100 p-3 md:p-6">
    <div class="no-print mx-auto mb-3 flex max-w-3xl gap-2"><button class="btn-ghost" @click="$router.back()">← Back</button><div class="flex-1" /><button class="btn-primary" @click="printPage">Print / save PDF</button></div>
    <div v-if="err" class="mx-auto max-w-3xl rounded-xl bg-white p-8 text-center text-bad">{{ err }}</div>
    <template v-if="d">
      <!-- Delivery challan + Mushak 6.3 summary -->
      <div class="print-page mx-auto mb-4 max-w-3xl rounded-xl bg-white p-5 text-sm shadow">
        <div class="flex items-start justify-between border-b pb-3">
          <div><div class="text-lg font-bold text-navy">{{ d.settings.company_name }}</div><div class="text-xs text-slate-500">{{ d.settings.company_address }} · BIN {{ d.settings.company_bin }}</div></div>
          <div class="text-right"><div class="font-semibold">Mushak 6.3 / Delivery challan</div><div class="text-xs">{{ d.dispatch.mushak_no }}</div><div class="text-xs">{{ d.dispatch.challan_no }}</div></div>
        </div>
        <div class="grid grid-cols-2 gap-2 py-3 text-xs">
          <div><b>Buyer:</b> {{ d.customer.name }} ({{ d.customer.code }})<br />{{ d.customer.district }} · BIN {{ d.customer.bin || '—' }}</div>
          <div class="text-right">DO {{ d.do.no }} · {{ date(d.do.date) }}<br />Truck {{ d.dispatch.vehicle_no }} · {{ d.dispatch.driver }}<br />Issued {{ dateTime(d.dispatch.completed_at) }}</div>
        </div>
        <table class="tbl"><thead><tr><th>Item</th><th class="num">Bundles</th><th class="num">Pcs</th><th class="num">Weight (kg)</th><th class="num">Rate / MT</th><th class="num">Value</th></tr></thead>
          <tbody><tr v-for="i in d.items" :key="i.size_mm"><td>{{ i.name }}</td><td class="num">{{ i.bundles }}</td><td class="num">{{ num(i.pcs) }}</td><td class="num">{{ num(i.kg) }}</td><td class="num">{{ tk(i.rate_per_mt) }}</td><td class="num">{{ tk((i.kg / 1000) * i.rate_per_mt) }}</td></tr></tbody></table>
        <div class="mt-2 text-right text-sm">Value {{ tk(d.dispatch.amount) }} · VAT {{ tk(d.dispatch.vat_amount) }} · <b>Total {{ tk(d.dispatch.amount + d.dispatch.vat_amount) }}</b></div>
        <div class="mt-2 text-xs text-slate-500">Weighbridge net {{ num(d.dispatch.net_kg) }} kg (bundle tags {{ num(d.dispatch.bundle_kg) }} kg). <span v-if="d.pod">Received by {{ d.pod.receiver_name }} on {{ dateTime(d.pod.captured_at) }} ({{ d.pod.method }}).</span></div>
      </div>
      <!-- MTC -->
      <div class="print-page mx-auto max-w-3xl rounded-xl bg-white p-5 text-sm shadow">
        <div class="mb-2 flex justify-between border-b pb-2"><b class="text-navy">Mill Test Certificate</b><span class="text-xs">{{ d.dispatch.mtc_no }}</span></div>
        <div v-for="h in d.heats" :key="h.id" class="mb-3">
          <div class="text-xs font-semibold">Heat {{ h.heat_no }} · {{ h.grade }}</div>
          <div class="text-xs text-slate-600">C {{ h.chem_c }} · Mn {{ h.chem_mn }} · Si {{ h.chem_si }} · S {{ h.chem_s }} · P {{ h.chem_p }} · Cu {{ h.chem_cu }} · CEV {{ h.chem_cev }}</div>
          <table class="tbl mt-1"><thead><tr><th>Size</th><th class="num">YS</th><th class="num">UTS</th><th class="num">TS/YS</th><th class="num">Elong %</th><th class="num">Agt %</th><th>Bend</th></tr></thead>
            <tbody><tr v-for="t in h.tests" :key="t.tested_at + t.size_mm"><td>{{ t.size_mm }} mm</td><td class="num">{{ t.ys }}</td><td class="num">{{ t.uts }}</td><td class="num">{{ t.ts_ys }}</td><td class="num">{{ t.elongation }}</td><td class="num">{{ t.agt }}</td><td>{{ t.bend_ok ? 'OK' : '—' }}</td></tr></tbody></table>
        </div>
        <div class="mt-3 text-xs font-semibold">Bundles — scan to verify authenticity</div>
        <div class="mt-1 grid grid-cols-3 gap-2 sm:grid-cols-5">
          <div v-for="b in d.bundles.slice(0, 20)" :key="b.bundle_no" class="text-center text-[10px]"><QrCode :value="`${origin}/verify/${b.qr_token}`" :size="64" /><div>{{ b.bundle_no }}</div></div>
        </div>
      </div>
    </template>
  </div>
</template>
