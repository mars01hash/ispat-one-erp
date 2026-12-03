<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, date, pct, kgToMt } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const shifts = ref<any[]>([]);
async function load() { shifts.value = await api.get('/rolling/shifts'); }
onMounted(load);

const detail = ref<any>(null);
const open = async (s: any) => (detail.value = await api.get(`/rolling/shifts/${s.id}`));

const show = ref(false);
const billets = ref<any[]>([]);
const f = ref<any>({});
async function openNew() {
  billets.value = (await api.get('/melt/billets')).map((b: any) => ({ ...b, use: false, take: Math.round(b.kg) }));
  let need = 75000;
  for (const b of billets.value) {
    if (need <= 0 || !b.chem_ok) continue;
    b.use = true;
    b.take = Math.round(Math.min(b.kg, need));
    need -= b.take;
  }
  const hr = new Date().getHours();
  f.value = { mill: 'M1', shift: hr >= 6 && hr < 14 ? 'A' : hr < 22 ? 'B' : 'C', crew: 'Crew-A', product_id: store.meta.products.find((p: any) => p.size_mm === 12)?.id, hot_charge_pct: 55, end_cut_kg: 1100, missroll_kg: 150, gas_nm3: 2550, kwh: 7800, rolling_hours: 7.5, delay_min: 20, delay_code: 'SC' };
  show.value = true;
}
const input = computed(() => billets.value.filter((b) => b.use).reduce((s, b) => s + (+b.take || 0), 0));
const product = computed(() => store.meta?.products?.find((p: any) => p.id === f.value.product_id));
const bundleKg = computed(() => (product.value ? product.value.pcs_per_bundle * product.value.kg_per_m * product.value.length_m : 0));
const expectedFg = computed(() => input.value - (+f.value.end_cut_kg || 0) - (+f.value.missroll_kg || 0) - input.value * 0.015);
async function submit() {
  const r = await api.post('/rolling/shifts', { ...f.value, inputs: billets.value.filter((b) => b.use).map((b) => ({ heat_id: b.heat_id, weight_kg: +b.take })) });
  toast(`${r.no}: ${r.bundles} bundles tagged, ${num(r.fg_kg / 1000, 1)} MT on QC hold (yield ${r.yield_pct}%)`);
  show.value = false;
  await load();
  open(r);
}
</script>

<template>
  <PageHead :title="t('Rolling Mill')" sub="Shift report for the TMT bar mill. Every bundle gets a QR tag linked to its heat; output goes to the FG yard on QC hold.">
    <button v-if="can('rolling', 'w')" class="btn-primary" @click="openNew">+ Shift report</button>
  </PageHead>

  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Report</th><th>Date</th><th>Shift</th><th>Size</th><th class="num">Billet in (MT)</th><th class="num">FG (MT)</th><th class="num">Bundles</th><th class="num">Yield</th><th class="num">End cut + cobble</th><th class="num">Gas Nm³/MT</th><th class="num">MT/hr</th><th>Delay</th></tr></thead>
      <tbody>
        <tr v-for="s in shifts" :key="s.id" class="cursor-pointer" @click="open(s)">
          <td class="font-medium text-navy">{{ s.no }}</td><td>{{ date(s.date) }}</td><td>{{ s.shift }}</td><td>{{ s.size_mm }} mm</td>
          <td class="num">{{ kgToMt(s.billet_kg, 1) }}</td><td class="num">{{ kgToMt(s.fg_kg, 1) }}</td><td class="num">{{ s.bundles }}</td>
          <td class="num"><span :class="s.yield_pct < 93.5 ? 'text-bad' : 'text-ok'">{{ pct(s.yield_pct) }}</span></td>
          <td class="num">{{ kgToMt(s.end_cut_kg + s.missroll_kg, 2) }}</td><td class="num">{{ num(s.gas_nm3 / (s.billet_kg / 1000), 1) }}</td>
          <td class="num">{{ num(s.fg_kg / 1000 / s.rolling_hours, 1) }}</td><td class="text-xs">{{ s.delay_min }}m {{ s.delay_code }}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="detail" :title="`${detail.no} · ${detail.product_name}`" wide @close="detail = null">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>Billets from {{ detail.inputs.map((i: any) => i.heat_no).join(', ') }} · yield {{ pct(detail.yield_pct) }} · scale loss {{ kgToMt(detail.scale_loss_kg, 2) }} MT</span>
      <RouterLink :to="`/print/tags/${detail.id}`" target="_blank" class="btn-navy btn-sm">Print bundle tags (QR)</RouterLink>
    </div>
    <div class="max-h-96 overflow-y-auto">
      <table class="tbl">
        <thead><tr><th>Bundle</th><th>Heat</th><th class="num">Pcs</th><th class="num">Theoretical kg</th><th class="num">Actual kg</th><th class="num">Dev.</th><th>Status</th><th></th></tr></thead>
        <tbody>
          <tr v-for="b in detail.bundles" :key="b.id">
            <td class="font-mono text-xs">{{ b.bundle_no }}</td><td class="text-xs">{{ b.heat_no }}</td><td class="num">{{ b.pcs }}</td><td class="num">{{ num(b.theoretical_kg) }}</td><td class="num">{{ num(b.actual_kg) }}</td>
            <td class="num text-xs">{{ pct(((b.actual_kg - b.theoretical_kg) / b.theoretical_kg) * 100, 2) }}</td><td><Chip :s="b.status" /></td>
            <td><RouterLink :to="`/verify/${b.qr_token}`" target="_blank" class="text-xs text-molten">QR page</RouterLink></td>
          </tr>
        </tbody>
      </table>
    </div>
  </Modal>

  <Modal v-if="show" title="Rolling shift report — Mill M1" wide @close="show = false">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div><label class="label">Shift</label><select v-model="f.shift" class="input"><option>A</option><option>B</option><option>C</option></select></div>
      <div><label class="label">Crew</label><select v-model="f.crew" class="input"><option>Crew-A</option><option>Crew-B</option><option>Crew-C</option></select></div>
      <div class="col-span-2"><label class="label">Size rolled</label><select v-model.number="f.product_id" class="input"><option v-for="p in store.meta.products" :key="p.id" :value="p.id">{{ p.name }} · {{ p.pcs_per_bundle }} pcs/bundle</option></select></div>
    </div>
    <div class="mt-4 text-xs font-semibold text-slate-500 uppercase">Billets charged (by heat)</div>
    <div class="mt-2 max-h-56 overflow-y-auto rounded-lg border border-slate-200">
      <table class="tbl">
        <thead><tr><th></th><th>Heat</th><th>Cast</th><th>Chem</th><th class="num">In yard kg</th><th>Charge kg</th></tr></thead>
        <tbody>
          <tr v-for="b in billets" :key="b.heat_id">
            <td><input v-model="b.use" type="checkbox" /></td><td class="font-medium">{{ b.heat_no }}</td><td>{{ date(b.date) }}</td>
            <td><Chip :s="b.chem_ok ? 'pass' : 'fail'" :label="b.chem_ok ? 'ok' : 'off spec'" /></td>
            <td class="num">{{ num(b.kg) }}</td><td><input v-model.number="b.take" type="number" class="input w-28" :disabled="!b.use" /></td>
          </tr>
          <tr v-if="!billets.length"><td colspan="6" class="py-4 text-center text-slate-400">No billets in the yard.</td></tr>
        </tbody>
      </table>
    </div>
    <div class="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
      <div><label class="label">Hot charge %</label><input v-model.number="f.hot_charge_pct" type="number" class="input" /></div>
      <div><label class="label">End cuts kg</label><input v-model.number="f.end_cut_kg" type="number" class="input" /></div>
      <div><label class="label">Miss-roll / cobble kg</label><input v-model.number="f.missroll_kg" type="number" class="input" /></div>
      <div><label class="label">RHF gas Nm³</label><input v-model.number="f.gas_nm3" type="number" class="input" /></div>
      <div><label class="label">Mill kWh</label><input v-model.number="f.kwh" type="number" class="input" /></div>
      <div><label class="label">Rolling hours</label><input v-model.number="f.rolling_hours" type="number" step="0.1" class="input" /></div>
      <div><label class="label">Delay min</label><input v-model.number="f.delay_min" type="number" class="input" /></div>
      <div><label class="label">Delay code</label><select v-model="f.delay_code" class="input"><option v-for="d in store.meta.delay_codes" :key="d">{{ d }}</option></select></div>
    </div>
    <div class="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
      Input {{ num(input) }} kg → expected FG ≈ {{ num(expectedFg) }} kg ({{ input ? pct((expectedFg / input) * 100) : '—' }}) ≈ <b>{{ bundleKg ? Math.floor(expectedFg / bundleKg) : 0 }} bundles</b> of {{ num(bundleKg) }} kg. Bundles are weighed on the bundle scale and tagged automatically.
    </div>
    <template #footer><button class="btn-ghost" @click="show = false">{{ t('Cancel') }}</button><button class="btn-primary" :disabled="!input" @click="submit">Post shift &amp; generate bundles</button></template>
  </Modal>
</template>
