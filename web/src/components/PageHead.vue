<script setup lang="ts">
defineProps<{ title: string; sub?: string }>();
</script>
<template>
  <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div>
      <h1 class="text-xl font-semibold text-navy">{{ title }}</h1>
      <p v-if="sub" class="mt-0.5 text-sm text-slate-500">{{ sub }}</p>
    </div>
    <div class="flex flex-wrap gap-2"><slot /></div>
  </div>
</template>
