<script setup lang="ts">
// Module 16 — Transport & fleet.
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { num, tk, tkShort, date, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';

type Tab = 'trips' | 'fuel' | 'pnl' | 'fleet_documents' | 'fleet_drivers' | 'fleet_jobs' | 'fleet_incidents';
const tab = ref<Tab>('trips');
const w = computed(() => can('fleet', 'w'));
const sum = ref<any>(null), meta = ref<any>(null), trips = ref<any[]>([]), fuel = ref<any[]>([]), pnl = ref<any[]>([]);
const from = ref(''), to = ref('');
async function load() {
  [sum.value, meta.value, trips.value, fuel.value] = await Promise.all([api.get('/fleet/summary'), api.get('/fleet/meta'), api.get('/fleet/trips'), api.get('/fleet/fuel')]);
  await loadPnl();
}
async function loadPnl() { pnl.value = await api.get(`/fleet/pnl?${new URLSearchParams({ ...(from.value ? { from: from.value } : {}), ...(to.value ? { to: to.value } : {}) })}`); }
onMounted(load);
const flagLabel = (f: string | null) => (f ? f.split(',').map(human).join(', ') : '');

const tripForm = ref<any>(null);
function newTrip() { tripForm.value = { vehicle_id: '', driver_id: '', route: Object.keys(meta.value?.routes ?? {})[1], purpose: 'Delivery', load_mt: 20, odo_out: '', fuel_l: '', ref_doc: '' }; }
const selVehicle = computed(() => meta.value?.vehicles.find((v: any) => v.id === tripForm.value?.vehicle_id));
function pickVehicle() {
  const v = selVehicle.value;
  if (!v) return;
  tripForm.value.odo_out = v.odometer || '';
  const d = meta.value.drivers.find((x: any) => x.vehicle_id === v.id);
  if (d) tripForm.value.driver_id = d.id;
}
async function saveTrip() { const r = await api.post('/fleet/trips', tripForm.value); toast(`${r.no} opened`); tripForm.value = null; load(); }
const closeForm = ref<any>(null);
function openClose(t: any) { closeForm.value = { t, odo_in: t.odo_out + (t.std_km ?? 0), tolls: 0, allowance: meta.value?.drivers.find((d: any) => d.id === t.driver_id)?.allowance_per_trip ?? 0, other_exp: 0, freight_revenue: '' }; }
async function saveClose() { const { t, ...body } = closeForm.value; const r = await api.post(`/fleet/trips/${t.id}/close`, body); toast(`${r.no} closed${r.flags ? ' — flagged: ' + flagLabel(r.flags) : ''}`); closeForm.value = null; load(); }
const fuelForm = ref<any>(null);
async function saveFuel() { const r = await api.post('/fleet/fuel', fuelForm.value); toast(r.flags ? `Fuel recorded — flagged: ${flagLabel(r.flags)}` : `Fuel recorded${r.kmpl ? ` (${r.kmpl} km/L)` : ''}`, r.flags ? 'error' : 'ok'); fuelForm.value = null; load(); }
const totals = computed(() => pnl.value.reduce((a, v) => ({ rev: a.rev + v.revenue, cost: a.cost + v.cost, km: a.km + v.km }), { rev: 0, cost: 0, km: 0 }));
</script>

<template>
  <PageHead title="Transport & Fleet" sub="Own trucks: documents and licences, trip sheets, fuel with km/L and theft flags, workshop job cards and vehicle-wise P&L.">
    <button v-if="w" class="btn-ghost" @click="fuelForm = { vehicle_id: '', litres: '', rate: 114, odometer: '', station: 'Own pump (Sitakunda)', card_no: '' }">+ Fuel issue</button>
    <button v-if="w" class="btn-primary" @click="newTrip">+ Trip sheet</button>
  </PageHead>
  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
    <Kpi label="Own vehicles" :value="num(sum.vehicles)" :sub="`${sum.on_trip} on trip now`" />
    <Kpi label="Km (30 days)" :value="num(sum.km_30)" />
    <Kpi label="Fleet result (30 days)" :value="tkShort(sum.profit_30)" :sub="`cost ${tkShort(sum.cost_30)}`" :tone="sum.profit_30 >= 0 ? 'ok' : 'bad'" />
    <Kpi label="Suspicious fuel fills" :value="num(sum.fuel_flags_30)" :sub="`~${num(sum.suspected_loss_l)} L suspected`" :tone="sum.fuel_flags_30 ? 'bad' : 'ok'" />
    <Kpi label="Documents due ≤30 d" :value="num(sum.docs_due)" :sub="`${sum.docs_expired} expired`" :tone="sum.docs_expired ? 'bad' : sum.docs_due ? 'warn' : 'ok'" />
    <Kpi label="Licences due ≤30 d" :value="num(sum.licences_due)" :tone="sum.licences_due ? 'warn' : 'ok'" />
  </div>
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="[k, l] in ([['trips', 'Trip sheets'], ['fuel', 'Fuel log'], ['pnl', 'Vehicle P&L'], ['fleet_documents', 'Documents'], ['fleet_drivers', 'Drivers'], ['fleet_jobs', 'Job cards & tyres'], ['fleet_incidents', 'Accidents & fines']] as [Tab, string][])"
      :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span>
  </div>

  <div v-if="tab === 'trips'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Trip</th><th>Date</th><th>Vehicle / driver</th><th>Route</th><th class="num">Load MT</th><th class="num">Km (std)</th><th class="num">Fuel L (exp.)</th><th class="num">Tolls + exp.</th><th class="num">Freight value</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="t in trips" :key="t.id">
          <td class="font-medium text-navy">{{ t.no }}<div class="text-xs text-slate-400">{{ t.purpose }}</div></td><td>{{ date(t.date) }}</td>
          <td>{{ t.reg_no }}<div class="text-xs text-slate-500">{{ t.driver }}</div></td><td>{{ t.route }}</td><td class="num">{{ num(t.load_mt, 1) }}</td>
          <td class="num">{{ t.distance_km != null ? num(t.distance_km) : '—' }} <span class="text-xs text-slate-400">({{ t.std_km ?? '—' }})</span></td>
          <td class="num">{{ num(t.fuel_l) }} <span class="text-xs text-slate-400">({{ t.expected_fuel_l != null ? num(t.expected_fuel_l) : '—' }})</span></td>
          <td class="num">{{ t.status === 'closed' ? tk(t.tolls + t.allowance + t.other_exp) : '—' }}</td><td class="num">{{ t.freight_revenue ? tk(t.freight_revenue) : '—' }}</td>
          <td><Chip :s="t.status === 'open' ? 'pending' : t.flags ? 'warning' : 'completed'" :label="t.status === 'open' ? 'on trip' : t.flags ? flagLabel(t.flags) : 'closed'" />
            <button v-if="w && t.status === 'open'" class="btn-ghost btn-sm ml-1" @click="openClose(t)">Close</button></td>
        </tr>
        <tr v-if="!trips.length"><td colspan="10" class="py-8 text-center text-slate-400">No trip sheets yet.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-if="tab === 'fuel'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Date</th><th>Vehicle</th><th>Station / card</th><th class="num">Litres</th><th class="num">Amount</th><th class="num">Odometer</th><th class="num">Km since last</th><th class="num">km/L (norm)</th><th>Flags</th></tr></thead>
      <tbody>
        <tr v-for="f in fuel" :key="f.id" :class="f.flags ? 'bg-bad/5' : ''">
          <td>{{ date(f.date) }}</td><td>{{ f.reg_no }}<div class="text-xs text-slate-400">{{ f.vehicle_type }}</div></td><td>{{ f.station }}<div class="text-xs text-slate-400">{{ f.card_no }}</div></td>
          <td class="num">{{ num(f.litres, 1) }}</td><td class="num">{{ tk(f.amount) }}</td><td class="num">{{ num(f.odometer) }}</td><td class="num">{{ f.km != null ? num(f.km) : '—' }}</td>
          <td :class="['num', f.flags?.includes('low_kmpl') ? 'font-semibold text-bad' : '']">{{ f.kmpl != null ? num(f.kmpl, 2) : '—' }} <span class="text-xs text-slate-400">({{ f.norm_kmpl }})</span></td>
          <td><span v-if="f.flags" class="text-xs text-bad">{{ flagLabel(f.flags) }}<span v-if="f.suspected_loss_l"> · ~{{ num(f.suspected_loss_l) }} L</span></span></td>
        </tr>
        <tr v-if="!fuel.length"><td colspan="9" class="py-8 text-center text-slate-400">No fuel issues recorded.</td></tr>
      </tbody>
    </table>
  </div>

  <template v-if="tab === 'pnl'">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <div><label class="label">From</label><input v-model="from" type="date" class="input" /></div><div><label class="label">To</label><input v-model="to" type="date" class="input" /></div>
      <button class="btn-navy btn-sm" @click="loadPnl">Apply</button>
      <span class="ml-auto text-sm text-slate-500">Freight value {{ tkShort(totals.rev) }} · cost {{ tkShort(totals.cost) }} · {{ totals.km ? tk(totals.cost / totals.km, 1) : '—' }}/km</span>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Vehicle</th><th class="num">Trips</th><th class="num">Km</th><th class="num">km/L (norm)</th><th class="num">Freight value</th><th class="num">Fuel</th><th class="num">Trip exp.</th><th class="num">Workshop</th><th class="num">Fines</th><th class="num">Result</th><th class="num">Cost/km</th></tr></thead>
        <tbody>
          <tr v-for="v in pnl" :key="v.id">
            <td class="font-medium">{{ v.reg_no }}<div class="text-xs text-slate-400">{{ v.type }}</div></td><td class="num">{{ v.trips }}</td><td class="num">{{ num(v.km) }}</td>
            <td :class="['num', v.kmpl && v.kmpl < v.norm_kmpl * 0.85 ? 'font-semibold text-bad' : '']">{{ v.kmpl ?? '—' }} <span class="text-xs text-slate-400">({{ v.norm_kmpl }})</span></td>
            <td class="num">{{ tk(v.revenue) }}</td><td class="num">{{ tk(v.fuel) }}</td><td class="num">{{ tk(v.trip_exp) }}</td><td class="num">{{ tk(v.workshop) }}</td><td class="num">{{ tk(v.fines) }}</td>
            <td :class="['num font-semibold', v.profit < 0 ? 'text-bad' : 'text-ok']">{{ tk(v.profit) }}</td><td class="num">{{ v.cost_per_km ? tk(v.cost_per_km, 1) : '—' }}</td>
          </tr>
          <tr v-if="!pnl.length"><td colspan="11" class="py-8 text-center text-slate-400">No company-owned vehicles.</td></tr>
        </tbody>
      </table>
      <p class="px-4 py-2 text-[11px] text-slate-400">Freight value = load × zone freight rate a hired carrier would charge (benchmark for own-fleet economics).</p>
    </div>
  </template>

  <Register v-if="tab.startsWith('fleet_')" :key="tab" :reg="tab" @changed="load" />

  <Modal v-if="tripForm" title="Open trip sheet" @close="tripForm = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Vehicle</label><select v-model.number="tripForm.vehicle_id" class="input" @change="pickVehicle"><option value="" disabled>Select…</option><option v-for="v in meta?.vehicles ?? []" :key="v.id" :value="v.id" :disabled="v.on_trip">{{ v.reg_no }} · {{ v.type }}{{ v.on_trip ? ' (on trip)' : '' }}</option></select></div>
      <div><label class="label">Driver</label><select v-model.number="tripForm.driver_id" class="input"><option value="" disabled>Select…</option><option v-for="d in meta?.drivers ?? []" :key="d.id" :value="d.id">{{ d.name }}</option></select></div>
      <div class="col-span-2"><label class="label">Route</label><select v-model="tripForm.route" class="input"><option v-for="(km, r) in meta?.routes ?? {}" :key="r" :value="r">{{ r }} ({{ km }} km one way)</option></select></div>
      <div><label class="label">Purpose</label><select v-model="tripForm.purpose" class="input"><option>Delivery</option><option>Port (import scrap)</option><option>Depot transfer</option><option>Scrap pickup</option><option>Other</option></select></div>
      <div><label class="label">Load MT <span v-if="selVehicle">(cap. {{ selVehicle.capacity_mt }})</span></label><input v-model.number="tripForm.load_mt" type="number" class="input" /></div>
      <div><label class="label">Odometer out</label><input v-model.number="tripForm.odo_out" type="number" class="input" /></div>
      <div><label class="label">Fuel issued (L)</label><input v-model.number="tripForm.fuel_l" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Reference (dispatch / challan)</label><input v-model="tripForm.ref_doc" class="input" /></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">A vehicle with an expired fitness/tax token/route permit/insurance, or a driver with an expired licence, cannot be dispatched.</p>
    <template #footer><button class="btn-ghost" @click="tripForm = null">Cancel</button><button class="btn-primary" :disabled="!tripForm.vehicle_id || !tripForm.driver_id" @click="saveTrip">Open trip</button></template>
  </Modal>
  <Modal v-if="closeForm" :title="`Close ${closeForm.t.no}`" @close="closeForm = null">
    <div class="mb-2 text-sm text-slate-500">{{ closeForm.t.reg_no }} · {{ closeForm.t.route }} · out at {{ num(closeForm.t.odo_out) }} km</div>
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Odometer in</label><input v-model.number="closeForm.odo_in" type="number" class="input" /></div>
      <div><label class="label">Tolls &amp; bridge fees</label><input v-model.number="closeForm.tolls" type="number" class="input" /></div>
      <div><label class="label">Driver allowance</label><input v-model.number="closeForm.allowance" type="number" class="input" /></div>
      <div><label class="label">Other expenses</label><input v-model.number="closeForm.other_exp" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Freight value ৳ (benchmark)</label><input v-model.number="closeForm.freight_revenue" type="number" class="input" /></div>
    </div>
    <div class="mt-2 text-sm">Distance {{ num(closeForm.odo_in - closeForm.t.odo_out) }} km<span v-if="closeForm.t.std_km"> (standard {{ closeForm.t.std_km }})</span></div>
    <template #footer><button class="btn-ghost" @click="closeForm = null">Cancel</button><button class="btn-primary" @click="saveClose">Close trip</button></template>
  </Modal>
  <Modal v-if="fuelForm" title="Fuel issue (full-to-full)" @close="fuelForm = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Vehicle</label><select v-model.number="fuelForm.vehicle_id" class="input"><option value="" disabled>Select…</option><option v-for="v in meta?.vehicles ?? []" :key="v.id" :value="v.id">{{ v.reg_no }} · last {{ num(v.odometer) }} km</option></select></div>
      <div><label class="label">Litres</label><input v-model.number="fuelForm.litres" type="number" class="input" /></div><div><label class="label">Rate / L</label><input v-model.number="fuelForm.rate" type="number" class="input" /></div>
      <div><label class="label">Odometer</label><input v-model.number="fuelForm.odometer" type="number" class="input" /></div><div><label class="label">Fuel card</label><input v-model="fuelForm.card_no" class="input" /></div>
      <div class="col-span-2"><label class="label">Station</label><input v-model="fuelForm.station" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="fuelForm = null">Cancel</button><button class="btn-primary" :disabled="!fuelForm.vehicle_id" @click="saveFuel">Record</button></template>
  </Modal>
</template>
