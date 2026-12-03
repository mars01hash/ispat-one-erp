<script setup lang="ts">
import { ref, watchEffect } from 'vue';
import QRCode from 'qrcode';
const props = defineProps<{ value: string; size?: number }>();
const src = ref('');
watchEffect(async () => { src.value = await QRCode.toDataURL(props.value, { margin: 1, width: (props.size ?? 120) * 2, errorCorrectionLevel: 'M' }); });
</script>
<template><img :src="src" :width="size ?? 120" :height="size ?? 120" alt="QR code" /></template>
