<script setup lang="ts">
defineProps<{ label: string; value: string; sub?: string; tone?: 'ok' | 'warn' | 'bad' | 'accent'; to?: string }>();
</script>
<template>
  <component :is="to ? 'RouterLink' : 'div'" :to="to" class="card block p-4 transition hover:border-slate-300">
    <div class="text-xs font-medium text-slate-500">{{ label }}</div>
    <div :class="['mt-1 text-2xl font-semibold tabular-nums', tone === 'ok' ? 'text-ok' : tone === 'bad' ? 'text-bad' : tone === 'warn' ? 'text-amber-600' : tone === 'accent' ? 'text-molten' : 'text-navy']">{{ value }}</div>
    <div v-if="sub" class="mt-0.5 text-xs text-slate-400">{{ sub }}</div>
  </component>
</template>
