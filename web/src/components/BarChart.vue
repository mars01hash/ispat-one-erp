<script setup lang="ts">
import { computed, ref } from 'vue';
import { num } from '../fmt';
// Grouped bar chart (inline SVG). series: [{ key, label, color }]
const props = defineProps<{ data: any[]; xKey: string; series: { key: string; label: string; color: string }[]; height?: number; xFmt?: (v: any) => string; unit?: string }>();
const H = computed(() => props.height ?? 200);
const W = 640, PAD_L = 40, PAD_B = 22, PAD_T = 8;
const max = computed(() => {
  const m = Math.max(1, ...props.data.flatMap((d) => props.series.map((s) => +d[s.key] || 0)));
  const p = 10 ** Math.floor(Math.log10(m));
  return Math.ceil(m / p) * p;
});
const band = computed(() => (W - PAD_L) / Math.max(1, props.data.length));
const bw = computed(() => Math.max(3, (band.value * 0.72) / props.series.length));
const y = (v: number) => PAD_T + (H.value - PAD_T - PAD_B) * (1 - v / max.value);
const ticks = computed(() => [0, 0.25, 0.5, 0.75, 1].map((f) => max.value * f));
const hover = ref<number | null>(null);
</script>
<template>
  <div class="relative">
    <div class="mb-2 flex flex-wrap gap-4 text-xs text-slate-500">
      <span v-for="s in series" :key="s.key" class="flex items-center gap-1.5"><i class="h-2.5 w-2.5 rounded-sm" :style="{ background: s.color }" />{{ s.label }}</span>
    </div>
    <svg :viewBox="`0 0 ${W} ${H}`" class="w-full" role="img" @mouseleave="hover = null">
      <g v-for="tk in ticks" :key="tk">
        <line :x1="PAD_L" :x2="W" :y1="y(tk)" :y2="y(tk)" stroke="#e2e8f0" stroke-width="1" />
        <text :x="PAD_L - 6" :y="y(tk) + 3" text-anchor="end" font-size="10" fill="#94a3b8">{{ num(tk) }}</text>
      </g>
      <g v-for="(d, i) in data" :key="i" @mouseenter="hover = i">
        <rect :x="PAD_L + i * band" :y="PAD_T" :width="band" :height="H - PAD_T - PAD_B" :fill="hover === i ? '#f1f5f9' : 'transparent'" />
        <rect v-for="(s, j) in series" :key="s.key" :x="PAD_L + i * band + (band - bw * series.length) / 2 + j * bw" :y="y(+d[s.key] || 0)" :width="bw - 1"
          :height="Math.max(0, H - PAD_B - y(+d[s.key] || 0))" :fill="s.color" rx="1.5" />
        <text v-if="data.length <= 16 || i % 2 === 0" :x="PAD_L + i * band + band / 2" :y="H - 6" text-anchor="middle" font-size="10" fill="#64748b">{{ xFmt ? xFmt(d[xKey]) : d[xKey] }}</text>
      </g>
    </svg>
    <div v-if="hover !== null" class="pointer-events-none absolute top-6 right-2 rounded-lg bg-navy px-3 py-2 text-xs text-white shadow">
      <div class="mb-1 font-semibold">{{ xFmt ? xFmt(data[hover][xKey]) : data[hover][xKey] }}</div>
      <div v-for="s in series" :key="s.key">{{ s.label }}: {{ num(data[hover][s.key], 1) }} {{ unit }}</div>
    </div>
  </div>
</template>
