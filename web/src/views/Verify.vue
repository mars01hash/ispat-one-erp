<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import { store, persist } from '../store';
import { t } from '../i18n';
import { date, num } from '../fmt';

const route = useRoute();
const router = useRouter();
const code = ref((route.params.code as string) ?? '');
const r = ref<any>(null);
const busy = ref(false);
async function check() {
  if (!code.value.trim()) return;
  busy.value = true;
  try {
    r.value = await api.get(`/public/verify/${encodeURIComponent(code.value.trim())}`);
    if (route.params.code !== code.value.trim()) router.replace(`/verify/${encodeURIComponent(code.value.trim())}`);
  } finally { busy.value = false; }
}
onMounted(() => code.value && check());
function lang() { store.lang = store.lang === 'en' ? 'bn' : 'en'; persist('ispat.lang', store.lang); }
</script>

<template>
  <div class="min-h-screen bg-surface">
    <header class="bg-navy px-4 py-4 text-white">
      <div class="mx-auto flex max-w-lg items-center justify-between">
        <div class="flex items-center gap-2"><svg viewBox="0 0 32 32" class="h-7 w-7"><rect width="32" height="32" rx="7" fill="#21496f" /><path d="M8 22h16M8 16h16M8 10h16" stroke="#F26B1D" stroke-width="3" stroke-linecap="round" /></svg><b>{{ t('Verify a bundle') }}</b></div>
        <button class="rounded border border-white/30 px-2 py-0.5 text-xs" @click="lang">{{ store.lang === 'en' ? 'বাংলা' : 'EN' }}</button>
      </div>
    </header>
    <main class="mx-auto max-w-lg p-4">
      <form class="flex gap-2" @submit.prevent="check">
        <input v-model="code" class="input" placeholder="Bundle number or QR code" />
        <button class="btn-primary" :disabled="busy">Check</button>
      </form>

      <div v-if="r && !r.authentic" class="card mt-4 border-bad/40 p-6 text-center">
        <div class="text-4xl">⚠</div>
        <div class="mt-2 text-lg font-semibold text-bad">{{ t('Not recognised') }}</div>
        <p class="mt-1 text-sm text-slate-600">This code is not in our production records. The product may be counterfeit — please contact the dealer or our hotline.</p>
      </div>

      <template v-if="r?.authentic">
        <div class="card mt-4 overflow-hidden">
          <div class="bg-ok p-5 text-center text-white">
            <div class="text-4xl">✓</div>
            <div class="text-xl font-semibold">{{ t('Authentic') }} {{ r.product.brand }}</div>
            <div class="text-sm opacity-90">{{ r.company }}</div>
          </div>
          <div class="grid grid-cols-2 gap-3 p-5 text-sm">
            <div><div class="text-xs text-slate-500">Product</div><b>{{ r.product.name }}</b></div>
            <div><div class="text-xs text-slate-500">Standard</div><b>{{ r.standard }}</b></div>
            <div><div class="text-xs text-slate-500">Bundle</div><b class="font-mono text-xs">{{ r.bundle.no }}</b></div>
            <div><div class="text-xs text-slate-500">Produced</div><b>{{ date(r.bundle.produced_at) }}</b></div>
            <div><div class="text-xs text-slate-500">Pieces · weight</div><b>{{ r.bundle.pcs }} pcs · {{ num(r.bundle.actual_kg) }} kg</b></div>
            <div><div class="text-xs text-slate-500">Heat</div><b>{{ r.heat.no }}</b></div>
          </div>
        </div>

        <div class="card mt-4 p-5">
          <div class="mb-2 font-semibold text-navy">{{ t('Mill Test Certificate') }}</div>
          <div v-if="r.test" class="grid grid-cols-3 gap-2 text-center text-sm">
            <div class="rounded bg-slate-50 p-2"><div class="text-xs text-slate-500">Yield</div><b>{{ r.test.ys }}</b> <span class="text-xs">MPa</span></div>
            <div class="rounded bg-slate-50 p-2"><div class="text-xs text-slate-500">Tensile</div><b>{{ r.test.uts }}</b> <span class="text-xs">MPa</span></div>
            <div class="rounded bg-slate-50 p-2"><div class="text-xs text-slate-500">TS/YS</div><b>{{ r.test.ts_ys }}</b></div>
            <div class="rounded bg-slate-50 p-2"><div class="text-xs text-slate-500">Elongation</div><b>{{ r.test.elongation }}%</b></div>
            <div class="rounded bg-slate-50 p-2"><div class="text-xs text-slate-500">Agt</div><b>{{ r.test.agt }}%</b></div>
            <div :class="['rounded p-2', r.test.result === 'pass' ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']"><div class="text-xs">Result</div><b>{{ r.test.result.toUpperCase() }}</b></div>
          </div>
          <div v-else class="text-sm text-amber-700">This bundle is still under quality testing and has not been released for sale.</div>
          <div class="mt-3 text-xs text-slate-500">Chemistry: C {{ r.heat.c }} · Mn {{ r.heat.mn }} · Si {{ r.heat.si }} · S {{ r.heat.s }} · P {{ r.heat.p }} · Cu {{ r.heat.cu }} · CEV {{ r.heat.cev }}</div>
        </div>

        <div class="card mt-4 grid grid-cols-2 gap-3 p-5 text-sm">
          <div><div class="text-xs text-slate-500">Recycled content</div><b class="text-lg text-ok">{{ num(r.recycled_pct, 0) }}%</b></div>
          <div><div class="text-xs text-slate-500">Embedded CO₂ (indicative)</div><b class="text-lg">{{ r.co2_t_per_mt }}</b> <span class="text-xs">t / MT</span></div>
          <div v-if="r.sold_to" class="col-span-2 text-xs text-slate-500">Sold through our dealer network in {{ r.sold_to.district }} on {{ date(r.sold_to.date) }}. Scanned {{ r.scans }} time(s).</div>
          <div v-if="r.scans > 25" class="col-span-2 rounded bg-warn/10 p-2 text-xs text-amber-800">This code has been scanned unusually often. If the tag looks copied, please report it.</div>
        </div>
      </template>
      <p class="mt-6 text-center text-xs text-slate-400">IspatOne public verification · no sign-in needed</p>
    </main>
  </div>
</template>
