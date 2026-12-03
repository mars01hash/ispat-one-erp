<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { store } from '../store';
import { t } from '../i18n';
import PageHead from '../components/PageHead.vue';
import Register from '../components/Register.vue';

// Generic page: /r/:key shows any register the user can read.
const route = useRoute();
const key = computed(() => route.params.key as string);
const def = ref<any>(null);
onMounted(async () => {
  if (!store.registers) store.registers = await api.get('/registers');
  def.value = store.registers!.find((r: any) => r.key === key.value);
});
</script>

<template>
  <PageHead :title="t(def?.title ?? 'Register')" :sub="def?.description" />
  <Register :key="key" :reg="key" />
</template>
