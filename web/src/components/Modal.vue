<script setup lang="ts">
defineProps<{ title: string; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();
</script>
<template>
  <div class="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-navy/40 p-4 md:pt-[6vh]" @click.self="emit('close')">
    <div :class="['w-full rounded-xl bg-white shadow-2xl', wide ? 'max-w-4xl' : 'max-w-xl']">
      <div class="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <h3 class="font-semibold text-navy">{{ title }}</h3>
        <button class="rounded p-1 text-slate-400 hover:bg-slate-100" aria-label="Close" @click="emit('close')">✕</button>
      </div>
      <div class="p-5"><slot /></div>
      <div v-if="$slots.footer" class="flex justify-end gap-2 border-t border-slate-100 px-5 py-3"><slot name="footer" /></div>
    </div>
  </div>
</template>
