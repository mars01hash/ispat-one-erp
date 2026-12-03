<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, ApiError } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, date, time, tk, human } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const route = useRoute();
const router = useRouter();
const id = computed(() => (route.params.id ? Number(route.params.id) : null));

const board = ref<any>(null);
const d = ref<any>(null);
async function load() {
  if (id.value) d.value = await api.get(`/dispatch/${id.value}`);
  else board.value = await api.get('/dispatch/board');
}
let timer: any;
onMounted(() => { load(); timer = setInterval(load, 10000); });
onUnmounted(() => clearInterval(timer));

// Truck allocation
const alloc = ref<any>(null);
const af = ref({ vehicle_no: '', driver: '', driver_phone: '' });
async function allocate() {
  const r = await api.post('/dispatch/allocate', { do_id: alloc.value.id, ...af.value });
  toast(`${r.no}: ${r.vehicle_no} allocated. Queue token sent to driver by SMS.`);
  alloc.value = null;
  router.push(`/dispatch/${r.id}`);
}

// Loading by bundle scan
const scan = ref('');
const scanInput = ref<HTMLInputElement>();
const lastScan = ref<{ ok: boolean; text: string } | null>(null);
async function load1(code: string) {
  try {
    const r = await api.post(`/dispatch/${id.value}/load`, { code }, { quiet: true });
    lastScan.value = { ok: true, text: `✓ ${r.bundle.bundle_no} · ${r.bundle.size_mm} mm · ${num(r.bundle.actual_kg)} kg${r.fifo_warning ? ' — ' + r.fifo_warning : ''}` };
  } catch (e) {
    lastScan.value = { ok: false, text: `✗ ${(e as ApiError).message}` };
  }
  scan.value = '';
  await load();
  nextTick(() => scanInput.value?.focus());
}
async function unload(b: any) {
  await api.del(`/dispatch/${id.value}/bundles/${b.id}`);
  load();
}
async function finish() {
  await api.post(`/dispatch/${id.value}/finish-loading`);
  toast('Loading closed. Send the truck to the weighbridge for gross weight.', 'info');
  load();
}
const loadedKg = computed(() => (d.value?.loaded ?? []).reduce((s: number, b: any) => s + b.actual_kg, 0));
const STEPS = ['awaiting_tare', 'loading', 'awaiting_gross', 'completed'];
const STEP_L: Record<string, string> = { awaiting_tare: 'Tare weight', loading: 'Loading', awaiting_gross: 'Gross weight', completed: 'Documents' };
</script>

<template>
  <!-- Board -->
  <template v-if="!id && board">
    <PageHead :title="t('Dispatch')" sub="Pending DOs → truck allocation → tare → loading by bundle scan (FIFO) → gross → Mushak 6.3, challan, MTC and gate pass." />
    <div class="grid gap-5 xl:grid-cols-[1fr_420px]">
      <div class="card overflow-x-auto">
        <div class="card-h">Pending DOs ({{ board.open.length }})</div>
        <table class="tbl">
          <thead><tr><th>DO</th><th>Customer</th><th>Sizes (open MT)</th><th>Valid</th><th></th></tr></thead>
          <tbody>
            <tr v-for="o in board.open" :key="o.id">
              <td class="font-medium text-navy">{{ o.no }}<div class="text-xs text-slate-400">{{ date(o.date) }}</div></td>
              <td>{{ o.customer_name }}<div class="text-xs text-slate-400">{{ o.district }}</div></td>
              <td class="text-xs"><span v-for="l in o.lines" :key="l.size_mm" class="mr-2 inline-block rounded bg-slate-100 px-1.5 py-0.5">{{ l.size_mm }}mm · {{ num(l.qty_mt - l.lifted_mt, 1) }}</span></td>
              <td :class="o.valid_until < store.meta.today ? 'text-bad' : ''">{{ date(o.valid_until) }}</td>
              <td class="text-right">
                <RouterLink v-if="o.active_dispatch" :to="`/dispatch/${o.active_dispatch.id}`" class="btn-ghost btn-sm">{{ o.active_dispatch.vehicle_no.slice(-7) }} →</RouterLink>
                <button v-else-if="can('dispatch', 'w')" class="btn-primary btn-sm" @click="alloc = o; af = { vehicle_no: '', driver: '', driver_phone: '' }">Allocate truck</button>
              </td>
            </tr>
            <tr v-if="!board.open.length"><td colspan="5" class="py-8 text-center text-slate-400">No pending DOs.</td></tr>
          </tbody>
        </table>
      </div>
      <div class="space-y-5">
        <div class="card">
          <div class="card-h">Trucks in process</div>
          <RouterLink v-for="x in board.active" :key="x.id" :to="`/dispatch/${x.id}`" class="block border-b border-slate-100 px-4 py-3 text-sm hover:bg-slate-50">
            <div class="flex justify-between"><b class="text-navy">{{ x.vehicle_no }}</b><Chip :s="x.status" /></div>
            <div class="text-xs text-slate-500">{{ x.no }} · {{ x.customer_name }} · {{ x.bundles }} bundles</div>
          </RouterLink>
          <div v-if="!board.active.length" class="p-6 text-center text-sm text-slate-400">None.</div>
        </div>
        <div class="card">
          <div class="card-h">Dispatched today ({{ board.done.length }} trucks · {{ num(board.done.reduce((s: number, x: any) => s + x.net_kg, 0) / 1000, 1) }} MT)</div>
          <div class="max-h-80 overflow-y-auto">
            <div v-for="x in board.done" :key="x.id" class="flex items-center justify-between border-b border-slate-100 px-4 py-2 text-sm">
              <div><div>{{ x.vehicle_no }}</div><div class="text-xs text-slate-400">{{ x.customer_name }} · {{ time(x.completed_at) }}</div></div>
              <RouterLink :to="`/print/dispatch/${x.id}`" target="_blank" class="text-xs text-molten">Docs</RouterLink>
            </div>
          </div>
        </div>
      </div>
    </div>
  </template>

  <!-- Loading console -->
  <template v-else-if="id && d">
    <PageHead :title="`${d.no} · ${d.vehicle_no}`" :sub="`${d.customer_name} · DO ${d.do_no} · gate ${d.ge_no}`">
      <RouterLink to="/dispatch" class="btn-ghost">← Board</RouterLink>
      <RouterLink v-if="d.status === 'completed'" :to="`/print/dispatch/${d.id}`" target="_blank" class="btn-navy">Print documents</RouterLink>
    </PageHead>

    <div class="mb-5 flex gap-2">
      <div v-for="(s, i) in STEPS" :key="s" :class="['flex-1 rounded-lg border px-3 py-2 text-center text-sm', d.status === s ? 'border-molten bg-molten/10 font-semibold text-navy' : STEPS.indexOf(d.status) > i ? 'border-ok/30 bg-ok/5 text-ok' : 'border-slate-200 text-slate-400']">
        {{ i + 1 }}. {{ STEP_L[s] }}
      </div>
    </div>
    <div v-if="d.status === 'variance_hold'" class="mb-4 rounded-lg border border-bad/30 bg-bad/5 p-3 text-sm text-bad">
      Weighbridge net {{ num(d.net_kg) }} kg vs bundles {{ num(d.bundle_kg) }} kg = {{ d.variance_pct }}% (tolerance ±{{ store.meta.settings.dispatch_tolerance_pct }}%). Held for Plant Head approval ({{ d.approval?.no }}).
    </div>
    <div v-if="d.status === 'awaiting_tare' || d.status === 'awaiting_gross'" class="mb-4 rounded-lg border border-navy/15 bg-navy/5 p-3 text-sm text-navy">
      Waiting at the weighbridge for the {{ d.status === 'awaiting_tare' ? 'tare' : 'gross' }} weight. <RouterLink v-if="can('weighbridge')" to="/weighbridge" class="text-molten underline">Open weighbridge console</RouterLink>
    </div>

    <div class="grid gap-5 lg:grid-cols-[1fr_380px]">
      <div class="space-y-5">
        <div v-if="d.status === 'loading' && can('dispatch', 'w')" class="card p-4">
          <form class="flex gap-2" @submit.prevent="load1(scan)">
            <input ref="scanInput" v-model="scan" class="input py-3 font-mono text-lg" placeholder="Scan bundle QR / type bundle no." autofocus />
            <button class="btn-primary px-6">Load</button>
          </form>
          <div v-if="lastScan" :class="['mt-2 rounded-lg px-3 py-2 text-sm', lastScan.ok ? 'bg-ok/10 text-ok' : 'bg-bad/10 font-medium text-bad']">{{ lastScan.text }}</div>
          <div class="mt-3 grid gap-3 md:grid-cols-2">
            <div v-for="s in d.suggestions" :key="s.size_mm">
              <div class="mb-1 text-xs font-semibold text-slate-500">FIFO picks · {{ s.size_mm }} mm</div>
              <button v-for="b in s.bundles.slice(0, 5)" :key="b.id" class="mb-1 flex w-full justify-between rounded border border-slate-200 px-2 py-1 text-left text-xs hover:border-molten" @click="load1(b.bundle_no)">
                <span class="font-mono">{{ b.bundle_no }}</span><span class="text-slate-500">{{ b.location }} · {{ num(b.actual_kg) }} kg</span>
              </button>
              <div v-if="!s.bundles.length" class="text-xs text-bad">No released stock</div>
            </div>
          </div>
        </div>
        <div class="card overflow-x-auto">
          <div class="card-h">Loaded bundles ({{ d.loaded.length }} · {{ num(loadedKg) }} kg)
            <button v-if="d.status === 'loading' && d.loaded.length && can('dispatch', 'w')" class="btn-navy btn-sm" @click="finish">Finish loading → gross weight</button>
          </div>
          <table class="tbl">
            <thead><tr><th>Bundle</th><th>Heat</th><th>Size</th><th class="num">kg</th><th></th></tr></thead>
            <tbody>
              <tr v-for="b in d.loaded" :key="b.id">
                <td class="font-mono text-xs">{{ b.bundle_no }}</td><td>{{ b.heat_no }}</td><td>{{ b.size_mm }} mm</td><td class="num">{{ num(b.actual_kg) }}</td>
                <td class="text-right"><button v-if="d.status === 'loading'" class="text-xs text-slate-400 hover:text-bad" @click="unload(b)">remove</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="space-y-5">
        <div class="card">
          <div class="card-h">DO balance</div>
          <div v-for="l in d.lines" :key="l.size_mm" class="border-b border-slate-100 px-4 py-2.5 text-sm">
            <div class="flex justify-between"><b>{{ l.size_mm }} mm</b><span class="text-slate-500">{{ num(l.qty_mt, 2) }} MT ordered</span></div>
            <div class="mt-1 flex h-2 overflow-hidden rounded bg-slate-100">
              <div class="bg-ok" :style="{ width: (l.lifted_mt / l.qty_mt) * 100 + '%' }" />
              <div class="bg-molten" :style="{ width: Math.min(100, (l.loading_mt / l.qty_mt) * 100) + '%' }" />
            </div>
            <div class="mt-1 text-xs text-slate-500">lifted {{ num(l.lifted_mt, 2) }} · this truck {{ num(l.loading_mt, 2) }} · left {{ num(l.qty_mt - l.lifted_mt - l.loading_mt, 2) }}</div>
          </div>
        </div>
        <div class="card p-4 text-sm">
          <div class="mb-2 font-semibold text-navy">Weights</div>
          <div class="flex justify-between"><span>Tare</span><span>{{ num(d.tare_kg) }} kg</span></div>
          <div class="flex justify-between"><span>Gross</span><span>{{ num(d.gross_kg) }} kg</span></div>
          <div class="flex justify-between"><span>Net</span><b>{{ num(d.net_kg) }} kg</b></div>
          <div class="flex justify-between"><span>Bundle scale total</span><span>{{ num(d.bundle_kg ?? loadedKg) }} kg</span></div>
          <div v-if="d.variance_pct != null" class="flex justify-between"><span>Variance</span><span :class="Math.abs(d.variance_pct) > 0.5 ? 'text-bad' : 'text-ok'">{{ d.variance_pct }}%</span></div>
          <template v-if="d.status === 'completed'">
            <div class="mt-3 border-t pt-2 font-semibold text-navy">Documents</div>
            <div v-for="r in [['Mushak 6.3', d.mushak_no], ['Challan', d.challan_no], ['MTC', d.mtc_no], ['Gate pass', d.gate_pass_no]]" :key="r[0]" class="flex justify-between text-xs"><span>{{ r[0] }}</span><span class="font-mono">{{ r[1] }}</span></div>
            <div class="mt-2 flex justify-between"><span>Invoice</span><b>{{ tk(d.amount + d.vat_amount) }}</b></div>
            <div class="mt-1 text-xs text-slate-500">Gate status: {{ human(d.gate_status) }}</div>
          </template>
        </div>
      </div>
    </div>
  </template>

  <Modal v-if="alloc" :title="`Allocate truck — ${alloc.no}`" @close="alloc = null">
    <div class="mb-3 text-sm text-slate-600">{{ alloc.customer_name }} · {{ num(alloc.total_mt - (alloc.lifted_mt ?? 0), 1) }} MT open</div>
    <div class="space-y-3">
      <div><label class="label">Vehicle no.</label><input v-model="af.vehicle_no" class="input uppercase" list="veh" /><datalist id="veh"><option v-for="v in store.meta.vehicles" :key="v.id" :value="v.reg_no" /></datalist></div>
      <div class="grid grid-cols-2 gap-3"><div><label class="label">Driver</label><input v-model="af.driver" class="input" /></div><div><label class="label">Driver phone</label><input v-model="af.driver_phone" class="input" /></div></div>
    </div>
    <template #footer><button class="btn-ghost" @click="alloc = null">{{ t('Cancel') }}</button><button class="btn-primary" :disabled="!af.vehicle_no" @click="allocate">Allocate &amp; gate in</button></template>
  </Modal>
</template>
