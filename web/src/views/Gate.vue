<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, time, minutes, human, date } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const queue = ref<any[]>([]);
const history = ref<any[]>([]);
const tab = ref<'queue' | 'history'>('queue');
async function load() {
  queue.value = await api.get('/gate/queue');
  if (tab.value === 'history') history.value = await api.get('/gate/history');
}
let timer: any;
onMounted(() => { load(); timer = setInterval(load, 15000); });
onUnmounted(() => clearInterval(timer));

const STEPS: Record<string, string[]> = {
  scrap: ['in', 'weighed_in', 'graded', 'weighed_out', 'out'],
  dispatch: ['in', 'loading', 'loaded', 'weighed_out', 'out'],
};
const STEP_LABEL: Record<string, string> = { in: 'Gate in', weighed_in: 'Gross weight', graded: 'Graded', weighed_out: 'Weighed out', out: 'Gate out', loading: 'Tare / loading', loaded: 'Loaded' };
const nextAction = (g: any) => {
  if (g.pending_override) return 'Manual weight awaiting approval';
  if (g.status === 'rejected') return 'Rejected (radiation) — send back';
  if (g.next_weighment) return `Weighbridge: ${g.next_weighment.kind} weight`;
  if (g.purpose === 'scrap' && g.status === 'weighed_in') return 'Scrap yard: grading';
  if (g.purpose === 'dispatch' && g.status === 'loading') return 'Loading bundles';
  if (g.purpose === 'dispatch' && g.status === 'weighed_out' && g.dispatch_status !== 'completed') return 'Weight variance approval';
  if (['weighed_out', 'rejected'].includes(g.status)) return 'Ready for gate out';
  return '';
};
const ready = (g: any) => (g.purpose === 'scrap' ? ['weighed_out', 'rejected'].includes(g.status) : g.dispatch_status === 'completed');

// New inward entry (scrap)
const show = ref(false);
const pos = ref<any[]>([]);
const f = ref<any>({ vehicle_no: '', driver: '', driver_phone: '', vendor_id: '', po_id: '', supplier_weight_kg: '' });
async function openNew() {
  pos.value = await api.get('/procurement/pos/open');
  f.value = { vehicle_no: '', driver: '', driver_phone: '', vendor_id: '', po_id: '', supplier_weight_kg: '' };
  show.value = true;
}
const vendorPos = computed(() => pos.value.filter((p) => p.vendor_id === +f.value.vendor_id));
const knownVehicle = computed(() => store.meta?.vehicles?.find((v: any) => v.reg_no === f.value.vehicle_no.trim().toUpperCase()));
async function submit() {
  const r = await api.post('/gate/in', { ...f.value, vendor_id: +f.value.vendor_id || null, po_id: +f.value.po_id || null, supplier_weight_kg: +f.value.supplier_weight_kg || null });
  toast(`${r.no}: ${r.vehicle_no} entered. Send to weighbridge.`);
  show.value = false;
  load();
}
async function out(g: any) {
  await api.post(`/gate/${g.id}/out`);
  toast(`${g.vehicle_no} left the premises`);
  load();
}
</script>

<template>
  <PageHead :title="t('Gate')" sub="Vehicle queue, inward entry and gate pass verification. A dispatch truck cannot leave until DO, challan, Mushak 6.3 and weigh-out are complete.">
    <button v-if="can('gate', 'w')" class="btn-primary" @click="openNew">+ Inward scrap vehicle</button>
  </PageHead>

  <div class="tabs mb-4">
    <span :class="['tab', tab === 'queue' && 'active']" @click="tab = 'queue'">Inside premises ({{ queue.length }})</span>
    <span :class="['tab', tab === 'history' && 'active']" @click="tab = 'history'; load()">Today's register</span>
  </div>

  <div v-if="tab === 'queue'" class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
    <div v-for="g in queue" :key="g.id" class="card p-4">
      <div class="flex items-start justify-between gap-2">
        <div>
          <div class="font-semibold text-navy">{{ g.vehicle_no }}</div>
          <div class="text-xs text-slate-500">{{ g.no }} · in {{ time(g.in_time) }} · {{ g.driver }}</div>
        </div>
        <span :class="['chip', g.purpose === 'scrap' ? 'bg-navy/10 text-navy' : 'bg-molten/10 text-molten']">{{ g.purpose === 'scrap' ? 'Scrap in' : 'Dispatch out' }}</span>
      </div>
      <div class="mt-2 text-sm">{{ g.purpose === 'scrap' ? g.vendor_name : `${g.customer_name} · ${g.do_no}` }}</div>
      <div class="mt-3 flex items-center gap-1">
        <template v-for="(s, i) in STEPS[g.purpose]" :key="s">
          <div :class="['h-1.5 flex-1 rounded', STEPS[g.purpose].indexOf(g.status) >= i ? 'bg-molten' : 'bg-slate-200']" :title="STEP_LABEL[s]" />
        </template>
      </div>
      <div class="mt-1 flex justify-between text-xs text-slate-500">
        <span>{{ STEP_LABEL[g.status] ?? human(g.status) }}</span>
        <span :class="g.tat_min > 180 ? 'font-semibold text-bad' : ''">TAT {{ minutes(g.tat_min) }}</span>
      </div>
      <div class="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <span :class="['text-xs', g.pending_override ? 'text-amber-700' : 'text-slate-600']">{{ nextAction(g) }}</span>
        <div class="flex gap-1.5">
          <RouterLink v-if="g.dispatch_status === 'completed'" :to="`/print/dispatch/${g.dispatch_id}`" target="_blank" class="btn-ghost btn-sm">Docs</RouterLink>
          <button v-if="can('gate', 'w')" class="btn-navy btn-sm" :disabled="!ready(g)" :title="ready(g) ? '' : 'Gate pass blocked until all steps are complete'" @click="out(g)">Gate out</button>
        </div>
      </div>
    </div>
    <div v-if="!queue.length" class="card p-8 text-center text-slate-400 md:col-span-2 xl:col-span-3">No vehicles inside.</div>
  </div>

  <div v-else class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Entry</th><th>Vehicle</th><th>Purpose</th><th>Party</th><th>In</th><th>Out</th><th class="num">TAT</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="g in history" :key="g.id">
          <td class="text-xs">{{ g.no }}</td><td class="font-medium">{{ g.vehicle_no }}</td><td>{{ g.purpose }}</td>
          <td>{{ g.vendor_name ?? g.customer_name }}</td><td>{{ time(g.in_time) }}</td><td>{{ time(g.out_time) }}</td>
          <td class="num">{{ minutes(g.tat_min) }}</td><td><Chip :s="g.status" /></td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="show" title="Inward gate entry — scrap vehicle" @close="show = false">
    <form id="ge" class="grid grid-cols-2 gap-3" @submit.prevent="submit">
      <div class="col-span-2">
        <label class="label">Vehicle number (ANPR or manual)</label>
        <input v-model="f.vehicle_no" class="input uppercase" list="vehicles" required placeholder="CHATTA METRO-TA 11-2345" />
        <datalist id="vehicles"><option v-for="v in store.meta.vehicles" :key="v.id" :value="v.reg_no" /></datalist>
        <div class="mt-1 text-xs text-slate-500">{{ knownVehicle ? `${knownVehicle.type} · ${knownVehicle.transporter} · std tare ${num(knownVehicle.std_tare_kg)} kg` : 'New vehicle — tare history starts today' }}</div>
      </div>
      <div><label class="label">Driver</label><input v-model="f.driver" class="input" /></div>
      <div><label class="label">Driver phone</label><input v-model="f.driver_phone" class="input" /></div>
      <div class="col-span-2">
        <label class="label">Supplier</label>
        <select v-model="f.vendor_id" class="input" required>
          <option value="" disabled>Select…</option>
          <option v-for="v in store.meta.vendors" :key="v.id" :value="v.id" :disabled="v.blacklisted">{{ v.name }} ({{ v.origin }}){{ v.blacklisted ? ' — blacklisted' : '' }}</option>
        </select>
      </div>
      <div>
        <label class="label">Purchase order</label>
        <select v-model="f.po_id" class="input"><option value="">Daily rate board (no PO)</option><option v-for="p in vendorPos" :key="p.id" :value="p.id">{{ p.no }}</option></select>
      </div>
      <div><label class="label">Supplier's challan weight (kg)</label><input v-model="f.supplier_weight_kg" type="number" class="input" /></div>
    </form>
    <template #footer><button class="btn-ghost" @click="show = false">{{ t('Cancel') }}</button><button form="ge" class="btn-primary">Record entry · {{ date(store.meta.today) }}</button></template>
  </Modal>
</template>
