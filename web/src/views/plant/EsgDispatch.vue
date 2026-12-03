<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { num, date, dateTime } from '../../fmt';

const route = useRoute();
const r = ref<any>(null), err = ref('');
onMounted(async () => {
  try { r.value = await api.get(`/esg/dispatch/${route.params.id}`, { quiet: true }); } catch (e: any) { err.value = e.message; }
});
</script>

<template>
  <div class="min-h-screen bg-slate-200 py-6 print:bg-white print:py-0">
    <div v-if="err" class="mx-auto max-w-md rounded-lg bg-white p-6 text-center text-bad">{{ err }}</div>
    <template v-if="r">
      <div class="no-print mx-auto mb-4 flex max-w-[210mm] justify-end"><button class="btn-primary" onclick="window.print()">Print</button></div>
      <section class="print-page mx-auto max-w-[210mm] bg-white p-10 text-[12px] shadow">
        <div class="flex justify-between border-b-2 border-slate-800 pb-3">
          <div><div class="text-lg font-bold">{{ r.installation.installation_name }}</div><div>{{ r.installation.address }}, {{ r.installation.country }}</div></div>
          <div class="text-right"><div class="text-base font-bold">EMBEDDED EMISSIONS STATEMENT</div><div>Shipment {{ r.dispatch.no }}</div><div class="text-slate-500">Issued {{ dateTime(r.generated_at) }}</div></div>
        </div>
        <table class="mt-3 w-full border-collapse"><tbody>
          <tr v-for="[l, v] in [['Installation', r.installation.installation_name], ['UN/LOCODE', r.installation.unlocode], ['Production route', r.installation.production_route], ['Goods (CN code)', r.installation.cn_code], ['Reporting period (production)', `${date(r.period.from)} – ${date(r.period.to)}`], ['Customer / destination', `${r.dispatch.customer} (${r.dispatch.customer_code}), ${r.dispatch.destination}`], ['Dispatch / DO / Mushak 6.3', `${r.dispatch.no} · ${r.dispatch.do_no} · ${r.dispatch.mushak_no ?? '—'} · ${date(r.dispatch.date)}`], ['Quantity', `${num(r.quantity_t, 3)} t (bundle weight)`], ['Contact', r.installation.operator_contact]]" :key="l"><td class="w-1/3 border bg-slate-50 p-1.5 font-medium">{{ l }}</td><td class="border p-1.5">{{ v }}</td></tr>
        </tbody></table>
        <div class="mt-4 grid grid-cols-3 gap-3 text-center">
          <div class="rounded border p-3"><div class="text-[10px] text-slate-500 uppercase">Direct (Scope 1) per tonne</div><div class="text-xl font-bold">{{ num(r.specific.direct_t_per_t, 3) }}</div><div class="text-[10px]">t CO₂e / t</div></div>
          <div class="rounded border p-3"><div class="text-[10px] text-slate-500 uppercase">Indirect (electricity) per tonne</div><div class="text-xl font-bold">{{ num(r.specific.indirect_t_per_t, 3) }}</div><div class="text-[10px]">t CO₂e / t</div></div>
          <div class="rounded border-2 border-slate-800 p-3"><div class="text-[10px] text-slate-500 uppercase">Total specific embedded</div><div class="text-xl font-bold">{{ num(r.specific.total_t_per_t, 3) }}</div><div class="text-[10px]">t CO₂e / t</div></div>
        </div>
        <div class="mt-2 text-center">Embedded in this shipment: <b>{{ num(r.embedded.direct_t, 3) }} t direct + {{ num(r.embedded.indirect_t, 3) }} t indirect = {{ num(r.embedded.total_t, 3) }} t CO₂e</b> · recycled metallic content <b>{{ num(r.recycled_pct, 1) }}%</b></div>
        <table class="mt-4 w-full border-collapse text-[11px]">
          <thead><tr class="bg-slate-100"><th class="border p-1 text-left">Heat</th><th class="border p-1">Cast</th><th class="border p-1 text-left">Rolling</th><th class="border p-1">Size</th><th class="border p-1">Bundles</th><th class="border p-1">t</th><th class="border p-1">Direct t/t</th><th class="border p-1">Indirect t/t</th><th class="border p-1">Total t/t</th><th class="border p-1">Recycled %</th></tr></thead>
          <tbody><tr v-for="l in r.lines" :key="l.heat_no + l.rolling_no"><td class="border p-1">{{ l.heat_no }}</td><td class="border p-1 text-center">{{ date(l.heat_date) }}</td><td class="border p-1">{{ l.rolling_no }}</td><td class="border p-1 text-center">{{ l.size_mm }} mm</td><td class="border p-1 text-right">{{ l.bundles }}</td><td class="border p-1 text-right">{{ num(l.mt, 3) }}</td><td class="border p-1 text-right">{{ num(l.direct_t_per_t, 3) }}</td><td class="border p-1 text-right">{{ num(l.indirect_t_per_t, 3) }}</td><td class="border p-1 text-right font-semibold">{{ num(l.total_t_per_t, 3) }}</td><td class="border p-1 text-right">{{ num(l.recycled_pct, 1) }}</td></tr></tbody>
        </table>
        <div class="mt-4 text-[11px] font-semibold">Method & factors</div>
        <p class="text-[11px] text-slate-600">{{ r.installation.methodology }}. Melt-shop emissions of each source heat are allocated per tonne of billet and carried into rebar by the rolling shift's billet-to-rebar ratio; rolling-mill gas and electricity are allocated per tonne of rebar of that shift. Utilities power is shared between melt shop and mill; colony load and transformer losses are excluded from product emissions.</p>
        <table class="mt-1 w-full border-collapse text-[10px]"><tbody><tr v-for="f in r.factors.filter((x: any) => !['min_wage_gross', 'max_ot_hours_day', 'slag_kg_per_t', 'dust_kg_per_t', 'water_m3_per_t'].includes(x.key))" :key="f.key"><td class="border p-1">{{ f.label }}</td><td class="border p-1 text-right">{{ f.value }} {{ f.unit }}</td><td class="border p-1 text-slate-500">{{ f.source }}</td></tr></tbody></table>
        <p class="mt-3 text-[10px] text-slate-500">Prepared from the plant's production records for information of the buyer. Values are not third-party verified unless a verification statement is attached.</p>
      </section>
    </template>
  </div>
</template>
