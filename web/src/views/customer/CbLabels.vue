<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { num } from '../../fmt';
import QrCode from '../../components/QrCode.vue';

const route = useRoute();
const d = ref<any>(null);
onMounted(async () => { d.value = await api.get(`/cutbend/projects/${route.params.id}/labels`); });
const qr = (o: any) => JSON.stringify({ p: d.value.project.no, m: o.member, bm: o.bar_mark, s: o.shape_code, d: o.dia_mm, q: o.qty, l: o.cut_length_mm, h: o.heat_no });
const printPage = () => window.print();
</script>

<template>
  <div class="min-h-screen bg-slate-100 p-4">
    <div class="no-print mb-3 flex gap-2"><button class="btn-ghost" @click="$router.back()">← Back</button><button class="btn-primary" @click="printPage">Print labels</button></div>
    <div v-if="d && !d.labels.length" class="rounded-xl bg-white p-8 text-center text-slate-400">No production orders yet — release a cutting plan first.</div>
    <div v-if="d" class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <div v-for="o in d.labels" :key="o.id" class="flex gap-3 rounded-lg border-2 border-navy bg-white p-3 text-xs" style="break-inside: avoid">
        <QrCode :value="qr(o)" :size="96" />
        <div class="min-w-0 flex-1">
          <div class="truncate font-semibold text-navy">{{ d.project.name }}</div>
          <div class="text-[10px] text-slate-500">{{ d.project.no }} · pour {{ o.pour_seq }}</div>
          <div class="mt-1 text-2xl font-bold">{{ o.bar_mark }}</div>
          <div>{{ o.member }}</div>
          <div class="mt-1">Shape <b>{{ o.shape_code }}</b> · Ø{{ o.dia_mm }} · {{ num(o.cut_length_mm) }} mm</div>
          <div>Qty <b>{{ o.qty }}</b> · {{ num(o.weight_kg) }} kg</div>
          <div class="text-[10px] text-slate-500">Heat {{ o.heat_no || '—' }}</div>
        </div>
      </div>
    </div>
  </div>
</template>
