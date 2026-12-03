<script setup lang="ts">
// Renders a Lucide icon node, or a single legacy path string as fallback.
import type { IconNode } from '../navIcons';
defineProps<{ node?: IconNode; path?: string; stroke?: number }>();
</script>

<template>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" :stroke-width="stroke ?? 1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <template v-if="node">
      <component :is="tag" v-for="([tag, attrs], i) in node[2]" :key="i" v-bind="attrs" />
    </template>
    <path v-else-if="path" :d="path" />
  </svg>
</template>
