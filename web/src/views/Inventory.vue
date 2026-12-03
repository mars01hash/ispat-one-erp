<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { store } from '../store';
import { t } from '../i18n';
import { num, date, dateTime, tk, kgToMt, pct } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';

const route = useRoute();
const tab = ref<'summary' | 'bundles' | 'trace'>(route.query.trace ? 'trace' : 'summary');
const s = ref<any>(null);
const bundles = ref<any[]>([]);
const bf = ref({ status: 'released', size: '', q: '' });
const code = ref((route.query.trace as string) ?? '');
const trace = ref<any>(null);

onMounted(async () => {
  s.value = await api.get('/inventory/summary');
  if (code.value) runTrace();
});
async function loadBundles() {
  bundles.value = await api.get(`/inventory/bundles?status=${bf.value.status}&size=${bf.value.size}&q=${encodeURIComponent(bf.value.q)}`);
}
watch([tab, bf], () => tab.value === 'bundles' && loadBundles(), { deep: true });
async function runTrace() {
  tab.value = 'trace';
  trace.value = null;
  trace.value = await api.get(`/inventory/trace/${encodeURIComponent(code.value.trim())}`);
}
</script>

<template>
  <PageHead :title="t('Inventory')" sub="One stock ledger for scrap, billets and finished goods, valued at weighted average. FG is tracked bundle by bundle." />

  <div class="tabs mb-4">
    <span :class="['tab', tab === 'summary' && 'active']" @click="tab = 'summary'">Stock summary</span>
    <span :class="['tab', tab === 'bundles' && 'active']" @click="tab = 'bundles'">Bundle explorer</span>
    <span :class="['tab', tab === 'trace' && 'active']" @click="tab = 'trace'">Traceability</span>
  </div>

  <div v-if="tab === 'summary' && s" class="grid gap-5 lg:grid-cols-3">
    <div class="card">
      <div class="card-h">Scrap yard</div>
      <table class="tbl"><thead><tr><th>Grade</th><th class="num">MT</th><th class="num">Avg rate</th></tr></thead>
        <tbody><tr v-for="r in [...s.scrap, ...s.returns]" :key="r.ref_key"><td>{{ r.ref_key }}</td><td class="num">{{ kgToMt(r.kg, 1) }}</td><td class="num">{{ tk(r.rate) }}</td></tr></tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-h">Billet yard (by heat)</div>
      <div class="max-h-[420px] overflow-y-auto">
        <table class="tbl"><thead><tr><th>Heat</th><th>Cast</th><th class="num">MT</th><th class="num">Cost/MT</th></tr></thead>
          <tbody><tr v-for="r in s.billets" :key="r.ref_key"><td>{{ r.ref_key }}</td><td>{{ date(r.date) }}</td><td class="num">{{ kgToMt(r.kg, 1) }}</td><td class="num">{{ tk(r.rate) }}</td></tr></tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <div class="card-h">Finished goods yard</div>
      <table class="tbl"><thead><tr><th>Size</th><th>Status</th><th class="num">Bundles</th><th class="num">MT</th></tr></thead>
        <tbody><tr v-for="r in s.fg" :key="r.size_mm + r.status"><td>{{ r.size_mm }} mm</td><td><Chip :s="r.status" /></td><td class="num">{{ r.bundles }}</td><td class="num">{{ kgToMt(r.kg, 1) }}</td></tr></tbody>
      </table>
    </div>
  </div>

  <div v-else-if="tab === 'bundles'">
    <div class="mb-3 flex flex-wrap gap-2">
      <select v-model="bf.status" class="input w-auto"><option value="">All status</option><option value="released">Released</option><option value="qc_hold">QC hold</option><option value="blocked">Blocked</option><option value="dispatched">Dispatched</option></select>
      <select v-model="bf.size" class="input w-auto"><option value="">All sizes</option><option v-for="p in store.meta.products" :key="p.id" :value="p.size_mm">{{ p.size_mm }} mm</option></select>
      <input v-model.lazy="bf.q" class="input w-60" placeholder="Bundle or heat no." />
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Bundle</th><th>Heat</th><th>Size</th><th class="num">Pcs</th><th class="num">Actual kg</th><th>Location</th><th>Produced</th><th>Status</th><th></th></tr></thead>
        <tbody>
          <tr v-for="b in bundles" :key="b.id">
            <td class="font-mono text-xs">{{ b.bundle_no }}</td><td>{{ b.heat_no }}</td><td>{{ b.size_mm }} mm</td><td class="num">{{ b.pcs }}</td><td class="num">{{ num(b.actual_kg) }}</td>
            <td>{{ b.location }}</td><td class="text-xs">{{ dateTime(b.produced_at) }}</td><td><Chip :s="b.status" /></td>
            <td><button class="text-xs text-molten" @click="code = b.bundle_no; runTrace()">Trace</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>

  <div v-else>
    <form class="mb-4 flex gap-2" @submit.prevent="runTrace"><input v-model="code" class="input max-w-sm" placeholder="Scan or type a bundle number / QR token" /><button class="btn-navy">Trace</button></form>
    <div v-if="trace" class="card p-5">
      <ol class="relative space-y-5 border-l-2 border-molten/30 pl-6">
        <li v-for="step in [
          { h: 'Scrap supply', b: trace.charge.map((c: any) => `${c.code} ${num(c.weight_kg)} kg`).join(' · '), s: trace.recent_receipts.length ? 'Recent receipts into those bays: ' + trace.recent_receipts.map((r: any) => `${r.no} (${r.vendor})`).join(', ') : '' },
          { h: `Heat ${trace.heat.heat_no}`, b: `${trace.heat.furnace} · ${date(trace.heat.date)} shift ${trace.heat.shift} · ${num(trace.heat.liquid_kg)} kg liquid · yield ${pct(trace.heat.yield_pct)}`, s: `C ${trace.heat.chem_c} · Mn ${trace.heat.chem_mn} · Cu ${trace.heat.chem_cu} · CEV ${trace.heat.chem_cev} · recycled content ${pct(trace.recycled_pct, 0)}` },
          { h: 'Billets (CCM)', b: `${trace.heat.billet_pcs} × ${trace.heat.ccm_section} mm · ${num(trace.heat.billet_kg)} kg · casting yield ${pct(trace.heat.casting_yield_pct)}` },
          { h: `Rolling ${trace.rolling?.no}`, b: `${trace.product.name} · shift ${trace.rolling?.shift} · yield ${pct(trace.rolling?.yield_pct)}` },
          { h: `Bundle ${trace.bundle.bundle_no}`, b: `${trace.bundle.pcs} pcs · ${num(trace.bundle.actual_kg)} kg (theoretical ${num(trace.bundle.theoretical_kg)}) · ${trace.bundle.location} · scanned ${trace.bundle.scans}×` },
          { h: 'Quality release', b: trace.test ? `${trace.test.no}: YS ${trace.test.ys} · UTS ${trace.test.uts} · Agt ${trace.test.agt}% → ${trace.test.result.toUpperCase()}` : 'Not yet tested (QC hold)' },
          { h: 'Customer', b: trace.dispatch ? `${trace.dispatch.customer} · DO ${trace.dispatch.do_no} · ${trace.dispatch.no} · Mushak ${trace.dispatch.mushak_no} · ${date(trace.dispatch.date)}` : 'In stock' },
        ]" :key="step.h">
          <span class="absolute -left-[7px] mt-1.5 h-3 w-3 rounded-full bg-molten" />
          <div class="font-semibold text-navy">{{ step.h }}</div>
          <div class="text-sm">{{ step.b }}</div>
          <div v-if="step.s" class="text-xs text-slate-500">{{ step.s }}</div>
        </li>
      </ol>
      <RouterLink :to="`/verify/${trace.bundle.qr_token}`" target="_blank" class="mt-5 inline-block text-sm text-molten">Open public verification page →</RouterLink>
    </div>
  </div>
</template>
