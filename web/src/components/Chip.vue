<script setup lang="ts">
import { chipClass, human } from '../fmt';
defineProps<{ s: string; label?: string }>();
</script>
<template><span :class="['chip', chipClass(s)]">{{ label ?? human(s) }}</span></template>
