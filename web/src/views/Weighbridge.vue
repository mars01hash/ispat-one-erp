<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { api } from '../api';
import { can, toast } from '../store';
import { t } from '../i18n';
import { num, time, dateTime } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const queue = ref<any[]>([]);
const register = ref<any[]>([]);
const sel = ref<any>(null);
const live = ref<any>(null);
const bridge = ref('WB-1');
const busy = ref(false);

async function load() {
  queue.value = await api.get('/weighbridge/queue');
  register.value = await api.get('/weighbridge/register');
  if (sel.value) sel.value = queue.value.find((g) => g.id === sel.value.id) ?? null;
}
const due = computed(() => queue.value.filter((g) => g.next_weighment || g.pending_override));

// The indicator is polled from the server-side device gateway. The browser never sends a weight.
let poll: any, refresh: any;
async function tick() {
  if (!sel.value) return (live.value = null);
  live.value = await api.get(`/weighbridge/${sel.value.id}/live`, { quiet: true }).catch(() => null);
}
onMounted(() => { load(); poll = setInterval(tick, 700); refresh = setInterval(load, 15000); });
onUnmounted(() => { clearInterval(poll); clearInterval(refresh); });
function choose(g: any) { sel.value = g; live.value = null; tick(); }

const snapshot = ref<string | null>(null);
async function capture() {
  busy.value = true;
  try {
    const w = await api.post(`/weighbridge/${sel.value.id}/capture`, { bridge: bridge.value });
    snapshot.value = `${sel.value.vehicle_no} · ${num(w.weight_kg)} kg · ${dateTime(w.ts)}`;
    toast(`${w.kind} ${num(w.weight_kg)} kg captured for ${sel.value.vehicle_no} (${w.no})`);
    await load();
  } finally { busy.value = false; }
}

const manual = ref(false);
const mf = ref({ weight_kg: '', reason: '' });
async function submitManual() {
  await api.post(`/weighbridge/${sel.value.id}/manual`, { ...mf.value, bridge: bridge.value });
  toast('Manual weight sent to the Plant Head for approval', 'info');
  manual.value = false;
  mf.value = { weight_kg: '', reason: '' };
  load();
}
</script>

<template>
  <PageHead :title="t('Weighbridge')" sub="Weights are read from the indicator only. A manual weight needs a reason and supervisor approval, and is logged permanently.">
    <select v-model="bridge" class="input w-auto"><option>WB-1</option><option>WB-2</option></select>
  </PageHead>

  <div class="grid gap-5 lg:grid-cols-[320px_1fr]">
    <div class="card self-start">
      <div class="card-h">Vehicles due ({{ due.length }})</div>
      <ul class="divide-y divide-slate-100">
        <li v-for="g in due" :key="g.id" :class="['cursor-pointer px-4 py-3 text-sm hover:bg-slate-50', sel?.id === g.id && 'bg-molten/5']" @click="choose(g)">
          <div class="flex justify-between"><span class="font-medium text-navy">{{ g.vehicle_no }}</span><span class="text-xs text-slate-400">{{ time(g.in_time) }}</span></div>
          <div class="mt-0.5 flex justify-between text-xs text-slate-500">
            <span>{{ g.purpose === 'scrap' ? g.vendor_name : g.customer_name }}</span>
            <span v-if="g.pending_override" class="text-amber-700">awaiting approval</span>
            <span v-else class="font-medium uppercase">{{ g.next_weighment.kind }}</span>
          </div>
        </li>
        <li v-if="!due.length" class="p-6 text-center text-sm text-slate-400">No vehicle waiting.</li>
      </ul>
    </div>

    <div>
      <div v-if="sel" class="card overflow-hidden">
        <div class="grid md:grid-cols-[1fr_260px]">
          <div class="bg-[#0b1520] p-6 text-center">
            <div class="text-xs tracking-widest text-slate-400 uppercase">{{ bridge }} · indicator · {{ live?.kind ?? '—' }}</div>
            <div class="my-4 font-mono text-6xl font-bold text-[#7CFC9A] tabular-nums md:text-7xl" style="text-shadow: 0 0 18px rgba(124,252,154,.35)">
              {{ live?.ready ? num(live.weight) : '-----' }}<span class="ml-2 text-2xl text-slate-500">kg</span>
            </div>
            <div class="flex justify-center gap-4 text-xs">
              <span :class="live?.stable ? 'text-[#7CFC9A]' : 'text-slate-600'">● STABLE</span>
              <span :class="live && !live.stable ? 'text-warn' : 'text-slate-600'">● MOTION</span>
            </div>
            <div v-if="live && !live.ready" class="mt-3 text-sm text-slate-400">{{ live.message }}</div>
          </div>
          <div class="space-y-3 p-5">
            <div>
              <div class="text-lg font-semibold text-navy">{{ sel.vehicle_no }}</div>
              <div class="text-xs text-slate-500">{{ sel.no }} · {{ sel.driver }}</div>
              <div class="mt-1 text-sm">{{ sel.purpose === 'scrap' ? sel.vendor_name : `${sel.customer_name} · ${sel.do_no}` }}</div>
            </div>
            <div class="rounded-lg bg-slate-50 p-3 text-xs">
              <div class="mb-1 font-medium text-slate-600">Camera snapshot</div>
              <div class="grid h-20 place-items-center rounded bg-slate-200 text-slate-500">📷 {{ sel.vehicle_no }}</div>
            </div>
            <div v-for="w in sel.weighments" :key="w.id" class="flex justify-between text-sm">
              <span class="capitalize">{{ w.kind }} <span v-if="w.source === 'manual'" class="text-xs text-amber-700">(manual)</span></span>
              <span class="tabular-nums">{{ num(w.weight_kg) }} kg <Chip v-if="w.status !== 'posted'" :s="w.status" /></span>
            </div>
            <button v-if="can('weighbridge', 'w')" class="btn-primary w-full py-3 text-base" :disabled="busy || !live?.ready || !live?.stable" @click="capture">
              Capture {{ live?.kind ?? '' }} weight
            </button>
            <button v-if="can('weighbridge', 'w') && live?.ready" class="btn-ghost w-full" @click="manual = true">Manual override…</button>
          </div>
        </div>
        <div v-if="snapshot" class="border-t border-slate-100 bg-ok/5 px-5 py-2 text-sm text-ok">Last slip: {{ snapshot }}</div>
      </div>
      <div v-else class="card grid h-64 place-items-center text-slate-400">Select a vehicle on the left to start weighing.</div>

      <div class="card mt-5 overflow-x-auto">
        <div class="card-h">Weighbridge register — today</div>
        <table class="tbl">
          <thead><tr><th>Slip</th><th>Time</th><th>Vehicle</th><th>Type</th><th class="num">Weight (kg)</th><th>Source</th><th>Bridge</th><th>Status</th></tr></thead>
          <tbody>
            <tr v-for="w in register" :key="w.id">
              <td class="text-xs">{{ w.no }}</td><td>{{ time(w.ts) }}</td><td>{{ w.vehicle_no }}</td><td class="capitalize">{{ w.kind }}</td>
              <td class="num">{{ num(w.weight_kg) }}</td><td :class="w.source === 'manual' ? 'font-medium text-amber-700' : ''">{{ w.source }}</td><td>{{ w.bridge }}</td><td><Chip :s="w.status" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <Modal v-if="manual" title="Manual weight override" @close="manual = false">
    <div class="mb-4 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm text-amber-800">
      Manual weights are a red flag in internal audit. The weight is not posted until the Plant Head approves it, and you cannot approve your own request.
    </div>
    <form id="mw" class="space-y-3" @submit.prevent="submitManual">
      <div><label class="label">Weight (kg)</label><input v-model="mf.weight_kg" type="number" class="input" required min="1" /></div>
      <div><label class="label">Reason</label><textarea v-model="mf.reason" class="input" rows="3" required minlength="5" placeholder="e.g. indicator display fault; weight read from printer slip" /></div>
    </form>
    <template #footer><button class="btn-ghost" @click="manual = false">{{ t('Cancel') }}</button><button form="mw" class="btn-primary">Request approval</button></template>
  </Modal>
</template>
