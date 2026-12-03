<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { num, dateTime, date, tk } from '../fmt';
import QrCode from '../components/QrCode.vue';

const route = useRoute();
const d = ref<any>(null);
onMounted(async () => (d.value = await api.get(`/dispatch/${route.params.id}/documents`)));
const s = computed(() => d.value?.settings ?? {});
const origin = location.origin;

/** Amount in words, Bangladesh style (crore / lakh / thousand). */
function words(n: number): string {
  const a = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const two = (x: number) => (x < 20 ? a[x] : `${b[Math.floor(x / 10)]} ${a[x % 10]}`.trim());
  const three = (x: number) => (x >= 100 ? `${a[Math.floor(x / 100)]} Hundred ${two(x % 100)}`.trim() : two(x));
  n = Math.round(n);
  if (!n) return 'Zero';
  const parts: string[] = [];
  const cr = Math.floor(n / 1e7); n %= 1e7;
  const lk = Math.floor(n / 1e5); n %= 1e5;
  const th = Math.floor(n / 1e3); n %= 1e3;
  if (cr) parts.push(`${three(cr)} Crore`);
  if (lk) parts.push(`${two(lk)} Lakh`);
  if (th) parts.push(`${two(th)} Thousand`);
  if (n) parts.push(three(n));
  return parts.join(' ');
}
const total = computed(() => (d.value ? d.value.dispatch.amount + d.value.dispatch.vat_amount : 0));
</script>

<template>
  <div v-if="d" class="min-h-screen bg-slate-200 py-6 print:bg-white print:py-0">
    <div class="no-print mx-auto mb-4 flex max-w-[210mm] justify-between px-2">
      <span class="text-sm text-slate-600">Mushak 6.3 · Delivery challan · Mill Test Certificate · Gate pass</span>
      <button class="btn-primary" onclick="window.print()">Print all</button>
    </div>

    <!-- Mushak 6.3 -->
    <section class="print-page mx-auto mb-6 max-w-[210mm] bg-white p-10 text-[12px] shadow">
      <div class="text-center">
        <div class="text-[11px]">Government of the People's Republic of Bangladesh · National Board of Revenue</div>
        <div class="mt-1 text-lg font-bold">Tax Invoice</div>
        <div class="text-[11px]">[See clauses (c) and (f) of Sub-rule (1) of Rule 40] · <b>Mushak-6.3</b></div>
      </div>
      <div class="mt-4 grid grid-cols-2 gap-6">
        <div>
          <div class="font-semibold">{{ s.company_name }}</div><div>{{ s.company_address }}</div>
          <div>BIN: {{ s.company_bin }}</div><div>Place of supply: Sitakunda Plant</div>
        </div>
        <div class="text-right">
          <div>Invoice no: <b>{{ d.dispatch.mushak_no }}</b></div><div>Issue date &amp; time: {{ dateTime(d.dispatch.completed_at) }}</div>
          <div>Vehicle: {{ d.dispatch.vehicle_no }}</div><div>DO: {{ d.do.no }}</div>
        </div>
      </div>
      <div class="mt-3 rounded border border-slate-300 p-2">
        <b>Buyer:</b> {{ d.customer.name }} · {{ d.customer.district }} · BIN: {{ d.customer.bin ?? 'Not registered' }} · Destination: {{ d.customer.district }}
      </div>
      <table class="mt-3 w-full border-collapse text-[11px]">
        <thead><tr class="bg-slate-100"><th class="border p-1.5">#</th><th class="border p-1.5 text-left">Description of goods</th><th class="border p-1.5">Unit</th><th class="border p-1.5">Quantity</th><th class="border p-1.5">Unit price (BDT)</th><th class="border p-1.5">Value (BDT)</th><th class="border p-1.5">VAT rate</th><th class="border p-1.5">VAT (BDT)</th><th class="border p-1.5">Value incl. VAT</th></tr></thead>
        <tbody>
          <tr v-for="(it, i) in d.items" :key="it.size_mm">
            <td class="border p-1.5 text-center">{{ i + 1 }}</td><td class="border p-1.5">{{ it.name }} ({{ it.bundles }} bundles, {{ it.pcs }} pcs)</td><td class="border p-1.5 text-center">MT</td>
            <td class="border p-1.5 text-right">{{ num(it.kg / 1000, 3) }}</td><td class="border p-1.5 text-right">{{ num(it.rate_per_mt, 2) }}</td>
            <td class="border p-1.5 text-right">{{ num((it.kg / 1000) * it.rate_per_mt, 2) }}</td><td class="border p-1.5 text-center">{{ s.vat_rate_pct }}%</td>
            <td class="border p-1.5 text-right">{{ num(((it.kg / 1000) * it.rate_per_mt * s.vat_rate_pct) / 100, 2) }}</td>
            <td class="border p-1.5 text-right">{{ num((it.kg / 1000) * it.rate_per_mt * (1 + s.vat_rate_pct / 100), 2) }}</td>
          </tr>
          <tr class="font-semibold"><td colspan="5" class="border p-1.5 text-right">Total</td><td class="border p-1.5 text-right">{{ num(d.dispatch.amount, 2) }}</td><td class="border" /><td class="border p-1.5 text-right">{{ num(d.dispatch.vat_amount, 2) }}</td><td class="border p-1.5 text-right">{{ num(total, 2) }}</td></tr>
        </tbody>
      </table>
      <div class="mt-2">In words: <b>Taka {{ words(total) }} only</b></div>
      <div class="mt-12 flex items-end justify-between">
        <QrCode :value="`${origin}/verify/${d.bundles[0]?.qr_token}`" :size="80" />
        <div class="text-center"><div class="w-56 border-t border-slate-500 pt-1">Authorised person's signature &amp; seal</div><div class="text-[10px] text-slate-500">Name / designation</div></div>
      </div>
      <div class="mt-3 text-[10px] text-slate-500">VAT rate and form layout are held in configurable rule tables; validate with the company's VAT consultant before go-live.</div>
    </section>

    <!-- Delivery challan -->
    <section class="print-page mx-auto mb-6 max-w-[210mm] bg-white p-10 text-[12px] shadow">
      <div class="flex items-start justify-between">
        <div><div class="text-lg font-bold">{{ s.company_name }}</div><div>{{ s.company_address }}</div></div>
        <div class="text-right"><div class="text-base font-bold">DELIVERY CHALLAN</div><div>{{ d.dispatch.challan_no }}</div><div>{{ date(d.dispatch.date) }}</div></div>
      </div>
      <div class="mt-4 grid grid-cols-2 gap-4 rounded border border-slate-300 p-3">
        <div><b>Deliver to:</b> {{ d.customer.name }}<br />{{ d.customer.district }} · {{ d.customer.phone }}</div>
        <div><b>DO:</b> {{ d.do.no }}<br /><b>Truck:</b> {{ d.dispatch.vehicle_no }} · <b>Driver:</b> {{ d.dispatch.driver }}</div>
      </div>
      <table class="mt-3 w-full border-collapse text-[11px]">
        <thead><tr class="bg-slate-100"><th class="border p-1.5 text-left">Bundle no.</th><th class="border p-1.5">Heat</th><th class="border p-1.5">Size</th><th class="border p-1.5">Pcs</th><th class="border p-1.5">Weight (kg)</th></tr></thead>
        <tbody>
          <tr v-for="b in d.bundles" :key="b.id"><td class="border p-1 font-mono">{{ b.bundle_no }}</td><td class="border p-1 text-center">{{ b.heat_no }}</td><td class="border p-1 text-center">{{ b.size_mm }} mm</td><td class="border p-1 text-center">{{ b.pcs }}</td><td class="border p-1 text-right">{{ num(b.actual_kg) }}</td></tr>
          <tr class="font-semibold"><td colspan="3" class="border p-1.5 text-right">Total {{ d.bundles.length }} bundles</td><td class="border p-1.5 text-center">{{ d.bundles.reduce((s2: number, b: any) => s2 + b.pcs, 0) }}</td><td class="border p-1.5 text-right">{{ num(d.dispatch.bundle_kg) }}</td></tr>
        </tbody>
      </table>
      <div class="mt-2">Weighbridge: gross {{ num(d.dispatch.gross_kg) }} kg − tare {{ num(d.dispatch.tare_kg) }} kg = net <b>{{ num(d.dispatch.net_kg) }} kg</b> (variance {{ d.dispatch.variance_pct }}%)</div>
      <div class="mt-14 grid grid-cols-3 gap-8 text-center"><div class="border-t pt-1">Dispatch officer</div><div class="border-t pt-1">Driver</div><div class="border-t pt-1">Received by (customer)</div></div>
    </section>

    <!-- MTC -->
    <section class="print-page mx-auto mb-6 max-w-[210mm] bg-white p-10 text-[12px] shadow">
      <div class="flex items-start justify-between border-b-2 border-navy pb-3">
        <div><div class="text-lg font-bold text-navy">{{ s.company_name }}</div><div class="text-molten">{{ s.brand }}</div></div>
        <div class="text-right"><div class="text-base font-bold">MILL TEST CERTIFICATE</div><div>{{ d.dispatch.mtc_no }} · {{ date(d.dispatch.date) }}</div><div>EN 10204 type 3.1 format</div></div>
      </div>
      <div class="mt-3">Customer: <b>{{ d.customer.name }}</b> · DO {{ d.do.no }} · Invoice {{ d.dispatch.mushak_no }}</div>
      <div class="mt-3 font-semibold">Chemical composition (%)</div>
      <table class="mt-1 w-full border-collapse text-[11px]">
        <thead><tr class="bg-slate-100"><th class="border p-1">Heat</th><th class="border p-1">Grade</th><th class="border p-1">Standard</th><th class="border p-1">C</th><th class="border p-1">Mn</th><th class="border p-1">Si</th><th class="border p-1">S</th><th class="border p-1">P</th><th class="border p-1">Cu</th><th class="border p-1">CEV</th></tr></thead>
        <tbody><tr v-for="h in d.heats" :key="h.id" class="text-center"><td class="border p-1">{{ h.heat_no }}</td><td class="border p-1">{{ h.grade }}</td><td class="border p-1">{{ h.standard }}</td><td class="border p-1">{{ h.chem_c }}</td><td class="border p-1">{{ h.chem_mn }}</td><td class="border p-1">{{ h.chem_si }}</td><td class="border p-1">{{ h.chem_s }}</td><td class="border p-1">{{ h.chem_p }}</td><td class="border p-1">{{ h.chem_cu }}</td><td class="border p-1">{{ h.chem_cev }}</td></tr></tbody>
      </table>
      <div class="mt-3 font-semibold">Mechanical properties</div>
      <table class="mt-1 w-full border-collapse text-[11px]">
        <thead><tr class="bg-slate-100"><th class="border p-1">Heat</th><th class="border p-1">Size</th><th class="border p-1">YS (MPa)</th><th class="border p-1">UTS (MPa)</th><th class="border p-1">TS/YS</th><th class="border p-1">Elong. %</th><th class="border p-1">Agt %</th><th class="border p-1">Bend</th><th class="border p-1">Rebend</th><th class="border p-1">Result</th></tr></thead>
        <tbody>
          <template v-for="h in d.heats" :key="h.id">
            <tr v-for="x in h.tests" :key="x.id" class="text-center"><td class="border p-1">{{ h.heat_no }}</td><td class="border p-1">{{ x.size_mm }} mm</td><td class="border p-1">{{ x.ys }}</td><td class="border p-1">{{ x.uts }}</td><td class="border p-1">{{ x.ts_ys }}</td><td class="border p-1">{{ x.elongation }}</td><td class="border p-1">{{ x.agt }}</td><td class="border p-1">{{ x.bend_ok ? 'OK' : 'Fail' }}</td><td class="border p-1">{{ x.rebend_ok ? 'OK' : 'Fail' }}</td><td class="border p-1 font-semibold">{{ x.result.toUpperCase() }}</td></tr>
          </template>
        </tbody>
      </table>
      <div class="mt-3">We certify that the material described above has been manufactured and tested in accordance with the stated standard and meets its requirements.</div>
      <div class="mt-10 flex items-end justify-between">
        <div class="flex items-center gap-3"><QrCode :value="`${origin}/verify/${d.bundles[0]?.qr_token}`" :size="80" /><span class="text-[10px] text-slate-500">Scan to verify this certificate and the bundles online.</span></div>
        <div class="w-56 border-t border-slate-500 pt-1 text-center">Head of Quality Control</div>
      </div>
    </section>

    <!-- Gate pass -->
    <section class="print-page mx-auto max-w-[210mm] bg-white p-10 text-[12px] shadow">
      <div class="flex items-start justify-between">
        <div><div class="text-lg font-bold">{{ s.company_name }}</div><div class="text-base font-bold text-molten">OUTWARD GATE PASS (non-returnable)</div></div>
        <QrCode :value="d.dispatch.gate_pass_no" :size="90" />
      </div>
      <div class="mt-4 grid grid-cols-2 gap-x-8 gap-y-1">
        <div>Gate pass: <b>{{ d.dispatch.gate_pass_no }}</b></div><div>Gate entry: {{ d.gate_entry.no }}</div>
        <div>Vehicle: <b>{{ d.dispatch.vehicle_no }}</b></div><div>Driver: {{ d.dispatch.driver }}</div>
        <div>DO: {{ d.do.no }}</div><div>Mushak 6.3: {{ d.dispatch.mushak_no }}</div>
        <div>Challan: {{ d.dispatch.challan_no }}</div><div>Net weight: {{ num(d.dispatch.net_kg) }} kg · {{ d.bundles.length }} bundles</div>
        <div>Customer: {{ d.customer.name }}</div><div>Invoice value: {{ tk(total) }}</div>
      </div>
      <div class="mt-14 grid grid-cols-3 gap-8 text-center"><div class="border-t pt-1">Dispatch</div><div class="border-t pt-1">Weighbridge</div><div class="border-t pt-1">Security (gate out)</div></div>
    </section>
  </div>
  <div v-else class="p-10 text-center text-slate-400">Loading documents…</div>
</template>
