<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { num, date } from '../fmt';
import QrCode from '../components/QrCode.vue';

const route = useRoute();
const r = ref<any>(null);
onMounted(async () => (r.value = await api.get(`/rolling/shifts/${route.params.shift}`)));
const origin = location.origin;
</script>

<template>
  <div v-if="r" class="min-h-screen bg-slate-200 p-6 print:bg-white print:p-0">
    <div class="no-print mb-4 flex items-center justify-between">
      <span class="text-sm text-slate-600">{{ r.no }} · {{ r.bundles.length }} bundle tags (100 × 60 mm, ZPL-ready layout)</span>
      <button class="btn-primary" onclick="window.print()">Print tags</button>
    </div>
    <div class="flex flex-wrap gap-3 print:gap-1">
      <div v-for="b in r.bundles" :key="b.id" class="flex h-[60mm] w-[100mm] gap-2 rounded border-2 border-navy bg-white p-2.5 text-[11px] leading-tight break-inside-avoid">
        <div class="flex flex-1 flex-col">
          <div class="text-base font-extrabold text-navy">{{ r.brand }}</div>
          <div class="text-[10px] text-slate-500">Meghna Demo Steel Mills Ltd.</div>
          <div class="mt-1.5 text-3xl font-black text-molten">{{ b.size_mm }} mm</div>
          <div class="font-semibold">{{ r.grade }} · 12 m · {{ b.pcs }} pcs</div>
          <div class="mt-auto space-y-0.5">
            <div>Heat <b>{{ b.heat_no }}</b></div>
            <div>Weight <b>{{ num(b.actual_kg) }} kg</b></div>
            <div>{{ date(b.produced_at) }} · Shift {{ r.shift }}</div>
            <div class="font-mono text-[10px]">{{ b.bundle_no }}</div>
          </div>
        </div>
        <div class="flex flex-col items-center justify-center">
          <QrCode :value="`${origin}/verify/${b.qr_token}`" :size="112" />
          <div class="mt-1 text-center text-[9px]">Scan to verify<br />যাচাই করতে স্ক্যান করুন</div>
        </div>
      </div>
    </div>
  </div>
</template>
