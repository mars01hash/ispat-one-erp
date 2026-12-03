<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { num } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Register from '../../components/Register.vue';

const k = ref<any>(null);
const tab = ref<'hse_incidents' | 'hse_permits' | 'hse_inspections'>('hse_incidents');
const load = async () => (k.value = await api.get('/hse/kpis'));
onMounted(load);
</script>

<template>
  <PageHead title="Health, Safety & Environment" sub="Incident reporting with root cause and CAPA, permits to work, and fire/safety inspections." />
  <div v-if="k" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
    <Kpi label="Days since last LTI" :value="num(k.days_since_lti)" :tone="k.days_since_lti > 30 ? 'ok' : 'warn'" />
    <Kpi label="Man-hours without LTI" :value="num(k.man_hours_since_lti)" />
    <Kpi label="LTIFR (12 months)" :value="num(k.ltifr, 2)" sub="per million man-hours" />
    <Kpi label="Open incidents" :value="num(k.open)" :tone="k.open ? 'warn' : 'ok'" />
    <Kpi label="Active permits" :value="num(k.active_permits)" />
  </div>
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'hse_incidents' && 'active']" @click="tab = 'hse_incidents'">Incidents</span>
    <span :class="['tab', tab === 'hse_permits' && 'active']" @click="tab = 'hse_permits'">Permits to work</span>
    <span :class="['tab', tab === 'hse_inspections' && 'active']" @click="tab = 'hse_inspections'">Inspections</span>
  </div>
  <Register :key="tab" :reg="tab" @changed="load" />
</template>
