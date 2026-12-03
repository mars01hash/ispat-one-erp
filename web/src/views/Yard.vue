<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, time, date, tk, pct, kgToMt } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const pending = ref<any[]>([]);
const receipts = ref<any[]>([]);
const stock = ref<any>(null);
const tab = ref<'pending' | 'receipts' | 'stock'>('pending');
async function load() {
  pending.value = await api.get('/yard/pending');
  receipts.value = await api.get('/yard/receipts');
  if (can('inventory')) stock.value = await api.get('/inventory/summary');
}
onMounted(load);

const grades = computed(() => (store.meta?.scrap_grades ?? []).filter((g: any) => g.code !== 'RET'));
const sel = ref<any>(null);
const lines = ref<any[]>([]);
const radiation = ref(true);
const remarks = ref('');
function openGrade(g: any) {
  sel.value = g;
  const first = grades.value[0];
  lines.value = [{ scrap_grade_id: first.id, pct: 100, moisture_pct: 0, dust_pct: first.std_deduction_pct, nonferrous_pct: 0, other_pct: 0 }];
  radiation.value = true;
  remarks.value = '';
}
const addLine = () => lines.value.push({ scrap_grade_id: grades.value[1].id, pct: 0, moisture_pct: 0, dust_pct: 0, nonferrous_pct: 0, other_pct: 0 });
const total = computed(() => lines.value.reduce((s, l) => s + (+l.pct || 0), 0));
const gross = computed(() => sel.value?.weighments?.find((w: any) => w.kind === 'gross' && w.status === 'posted')?.weight_kg ?? 0);
const dedPct = (l: any) => (+l.moisture_pct || 0) + (+l.dust_pct || 0) + (+l.nonferrous_pct || 0) + (+l.other_pct || 0);
const avgDed = computed(() => lines.value.reduce((s, l) => s + ((+l.pct || 0) * dedPct(l)) / 100, 0));
async function submit() {
  const r = await api.post(`/yard/${sel.value.id}/grade`, { lines: lines.value, radiation_ok: radiation.value, remarks: remarks.value });
  toast(r.rejected ? 'Load rejected on radiation alarm. Vehicle to be sent back.' : `${sel.value.vehicle_no} graded. Send for tare weighment.`, r.rejected ? 'error' : 'ok');
  sel.value = null;
  load();
}
const avgDeduction = computed(() => {
  const p = receipts.value.filter((r) => r.status === 'posted');
  const n = p.reduce((s, r) => s + r.net_kg, 0);
  return n ? (p.reduce((s, r) => s + r.deduction_kg, 0) / n) * 100 : 0;
});
</script>

<template>
  <PageHead :title="t('Scrap Yard')" sub="Grade each truck with a % split by grade and structured deductions. Accepted weight = net − deductions; it drives the MRR, yard stock and the supplier bill automatically." />

  <div class="tabs mb-4">
    <span :class="['tab', tab === 'pending' && 'active']" @click="tab = 'pending'">Trucks to grade ({{ pending.filter((p) => p.status === 'weighed_in').length }})</span>
    <span :class="['tab', tab === 'receipts' && 'active']" @click="tab = 'receipts'">MRR / receipts</span>
    <span v-if="stock" :class="['tab', tab === 'stock' && 'active']" @click="tab = 'stock'">Yard stock by bay</span>
  </div>

  <div v-if="tab === 'pending'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>Vehicle</th><th>Supplier</th><th>In</th><th class="num">Gross (kg)</th><th class="num">Supplier wt (kg)</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <tr v-for="g in pending" :key="g.id">
          <td class="font-medium">{{ g.vehicle_no }}<div class="text-xs text-slate-400">{{ g.no }}</div></td>
          <td>{{ g.vendor_name }}</td><td>{{ time(g.in_time) }}</td>
          <td class="num">{{ num(g.weighments.find((w: any) => w.kind === 'gross')?.weight_kg) }}</td>
          <td class="num">{{ num(g.supplier_weight_kg) }}</td>
          <td><Chip :s="g.status === 'graded' ? 'pending' : 'qc_hold'" :label="g.status === 'graded' ? 'awaiting tare' : 'to grade'" /></td>
          <td class="text-right"><button v-if="g.status === 'weighed_in' && can('yard', 'w')" class="btn-primary btn-sm" @click="openGrade(g)">Grade load</button></td>
        </tr>
        <tr v-if="!pending.length"><td colspan="7" class="py-8 text-center text-slate-400">No trucks in the yard.</td></tr>
      </tbody>
    </table>
  </div>

  <div v-else-if="tab === 'receipts'" class="card overflow-x-auto">
    <div class="card-h">Last 30 days <span class="text-xs font-normal text-slate-500">Average deduction {{ pct(avgDeduction, 2) }}</span></div>
    <table class="tbl">
      <thead><tr><th>MRR</th><th>Date</th><th>Supplier</th><th>Vehicle</th><th class="num">Supplier wt</th><th class="num">Net</th><th class="num">Deduction</th><th class="num">Accepted (MT)</th><th class="num">Amount</th><th>Grader</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in receipts" :key="r.id">
          <td class="text-xs">{{ r.no ?? '—' }}</td><td>{{ date(r.graded_at) }}</td><td>{{ r.vendor_name }}</td><td class="text-xs">{{ r.vehicle_no }}</td>
          <td class="num">{{ num(r.supplier_weight_kg) }}</td><td class="num">{{ num(r.net_kg) }}</td>
          <td class="num">{{ r.deduction_pct != null ? pct(r.deduction_pct, 2) : '—' }}</td><td class="num">{{ kgToMt(r.accepted_kg, 3) }}</td>
          <td class="num">{{ tk(r.amount) }}</td><td class="text-xs">{{ r.graded_by }}</td>
          <td><RouterLink v-if="r.status === 'posted'" :to="`/print/mrr/${r.id}`" target="_blank" class="text-xs text-molten">Print</RouterLink><Chip v-else :s="r.status" /></td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-else-if="stock" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <div v-for="b in [...stock.scrap, ...stock.returns]" :key="b.ref_key" class="card p-4">
      <div class="text-xs text-slate-500">{{ b.location }}</div>
      <div class="font-medium text-navy">{{ b.name ?? 'Return scrap' }}</div>
      <div class="mt-2 text-2xl font-semibold tabular-nums">{{ kgToMt(b.kg, 1) }} <span class="text-sm font-normal text-slate-400">MT</span></div>
      <div class="text-xs text-slate-400">avg {{ tk(b.rate) }}/MT</div>
    </div>
  </div>

  <Modal v-if="sel" :title="`Grade ${sel.vehicle_no} · ${sel.vendor_name}`" wide @close="sel = null">
    <div class="mb-4 grid grid-cols-3 gap-3 text-sm">
      <div class="rounded-lg bg-slate-50 p-3"><div class="text-xs text-slate-500">Gross weight</div><div class="font-semibold">{{ num(gross) }} kg</div></div>
      <div class="rounded-lg bg-slate-50 p-3"><div class="text-xs text-slate-500">Supplier challan</div><div class="font-semibold">{{ num(sel.supplier_weight_kg) }} kg</div></div>
      <div class="rounded-lg bg-slate-50 p-3"><div class="text-xs text-slate-500">Weighted deduction</div><div class="font-semibold">{{ pct(avgDed, 2) }}</div></div>
    </div>
    <div class="overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Grade</th><th>Split %</th><th>Moisture %</th><th>Dust/soil %</th><th>Non-ferrous %</th><th>Other %</th><th class="num">Ded. %</th><th></th></tr></thead>
        <tbody>
          <tr v-for="(l, i) in lines" :key="i">
            <td><select v-model.number="l.scrap_grade_id" class="input min-w-40"><option v-for="g in grades" :key="g.id" :value="g.id">{{ g.code }} — {{ g.name }}</option></select></td>
            <td><input v-model.number="l.pct" type="number" step="1" class="input w-20" /></td>
            <td><input v-model.number="l.moisture_pct" type="number" step="0.1" class="input w-20" /></td>
            <td><input v-model.number="l.dust_pct" type="number" step="0.1" class="input w-20" /></td>
            <td><input v-model.number="l.nonferrous_pct" type="number" step="0.1" class="input w-20" /></td>
            <td><input v-model.number="l.other_pct" type="number" step="0.1" class="input w-20" /></td>
            <td class="num">{{ num(dedPct(l), 1) }}</td>
            <td><button v-if="lines.length > 1" class="text-slate-400 hover:text-bad" @click="lines.splice(i, 1)">✕</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="mt-2 flex items-center justify-between text-sm">
      <button class="text-molten" @click="addLine">+ Split into another grade</button>
      <span :class="Math.abs(total - 100) > 0.01 ? 'font-semibold text-bad' : 'text-slate-500'">Split total {{ total }}%</span>
    </div>
    <div class="mt-4 grid gap-3 md:grid-cols-2">
      <label :class="['flex items-center gap-3 rounded-lg border p-3 text-sm', radiation ? 'border-ok/40 bg-ok/5' : 'border-bad/40 bg-bad/5']">
        <input v-model="radiation" type="checkbox" class="h-4 w-4" />
        <span><b>Radiation portal clear</b><br /><span class="text-xs text-slate-500">Untick if the monitor alarmed — the load is rejected.</span></span>
      </label>
      <div><label class="label">Remarks</label><input v-model="remarks" class="input" placeholder="Sealed containers removed, heavy pieces for cutting…" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="sel = null">{{ t('Cancel') }}</button><button class="btn-primary" :disabled="radiation && Math.abs(total - 100) > 0.01" @click="submit">{{ radiation ? 'Confirm grading' : 'Reject load' }}</button></template>
  </Modal>
</template>
