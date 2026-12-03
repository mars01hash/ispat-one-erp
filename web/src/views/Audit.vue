<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../api';
import { t } from '../i18n';
import { num, dateTime, tk, pct } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';

const tab = ref<'radar' | 'log'>('radar');
const ex = ref<any>(null);
const log = ref<any[]>([]);
const chain = ref<any>(null);
const entity = ref('');
onMounted(async () => { ex.value = await api.get('/audit/exceptions'); });
async function loadLog() { log.value = await api.get(`/audit/log${entity.value ? '?entity=' + entity.value : ''}`); }
async function verify() { chain.value = await api.get('/audit/verify'); }
</script>

<template>
  <PageHead :title="t('Audit & Fraud')" sub="Continuous control monitoring rules, plus an append-only, hash-chained audit trail for every change." />
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'radar' && 'active']" @click="tab = 'radar'">Fraud radar</span>
    <span :class="['tab', tab === 'log' && 'active']" @click="tab = 'log'; loadLog()">Audit trail</span>
  </div>

  <div v-if="tab === 'radar' && ex" class="grid gap-5 xl:grid-cols-2">
    <div class="card">
      <div class="card-h">Scrap grading — deduction % by grader <span class="text-xs font-normal text-slate-500">flag if &gt; 1 pt from plant average</span></div>
      <table class="tbl"><thead><tr><th>Grader</th><th class="num">Loads</th><th class="num">Deduction</th><th class="num">Plant avg</th><th></th></tr></thead>
        <tbody><tr v-for="g in ex.graders" :key="g.graded_by"><td>{{ g.graded_by }}</td><td class="num">{{ g.loads }}</td><td class="num">{{ pct(g.deduction_pct, 2) }}</td><td class="num">{{ pct(g.overall, 2) }}</td><td><Chip v-if="g.flag" s="danger" label="outlier" /></td></tr></tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-h">Supplier challan weight vs plant net weight</div>
      <table class="tbl"><thead><tr><th>Supplier</th><th class="num">Loads</th><th class="num">Short-weight</th><th class="num">Deduction</th></tr></thead>
        <tbody><tr v-for="s in ex.suppliers" :key="s.vendor"><td>{{ s.vendor }}</td><td class="num">{{ s.loads }}</td><td :class="['num', s.weight_variance_pct > 1 ? 'font-semibold text-bad' : '']">{{ pct(s.weight_variance_pct, 2) }}</td><td class="num">{{ pct(s.deduction_pct, 2) }}</td></tr></tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-h">Manual weighbridge overrides ({{ ex.overrides.length }})</div>
      <table class="tbl"><thead><tr><th>Slip</th><th>Time</th><th>Vehicle</th><th class="num">kg</th><th>Reason</th><th>Status</th></tr></thead>
        <tbody><tr v-for="w in ex.overrides" :key="w.id"><td class="text-xs">{{ w.no }}</td><td class="text-xs">{{ dateTime(w.ts) }}</td><td class="text-xs">{{ w.vehicle_no }}</td><td class="num">{{ num(w.weight_kg) }}</td><td class="text-xs">{{ w.reason }}</td><td><Chip :s="w.status" /><div class="text-[10px] text-slate-400">{{ w.approved_by }}</div></td></tr></tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-h">Repeated identical tare weights</div>
      <table class="tbl"><thead><tr><th>Vehicle</th><th class="num">Tare kg</th><th class="num">Times</th><th>Entries</th></tr></thead>
        <tbody>
          <tr v-for="d in ex.dupTare" :key="d.vehicle_no + d.weight_kg"><td>{{ d.vehicle_no }}</td><td class="num">{{ num(d.weight_kg) }}</td><td class="num">{{ d.times }}</td><td class="text-xs">{{ d.entries }}</td></tr>
          <tr v-if="!ex.dupTare.length"><td colspan="4" class="py-4 text-center text-slate-400">No repeated tares.</td></tr>
        </tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-h">DOs issued on credit override</div>
      <table class="tbl"><thead><tr><th>DO</th><th>Customer</th><th class="num">Value</th><th>Requested → approved</th></tr></thead>
        <tbody>
          <tr v-for="c in ex.credit" :key="c.no"><td class="text-xs">{{ c.no }}</td><td>{{ c.customer }}</td><td class="num">{{ tk(c.total_amount) }}</td><td class="text-xs">{{ c.requested_by }} → {{ c.decided_by }}</td></tr>
          <tr v-if="!ex.credit.length"><td colspan="4" class="py-4 text-center text-slate-400">None.</td></tr>
        </tbody>
      </table>
    </div>
    <div class="card">
      <div class="card-h">Weighments outside 06:00–22:00</div>
      <table class="tbl"><thead><tr><th>Slip</th><th>Time</th><th>Vehicle</th><th class="num">kg</th></tr></thead>
        <tbody>
          <tr v-for="w in ex.offHours" :key="w.no"><td class="text-xs">{{ w.no }}</td><td>{{ dateTime(w.ts) }}</td><td>{{ w.vehicle_no }}</td><td class="num">{{ num(w.weight_kg) }}</td></tr>
          <tr v-if="!ex.offHours.length"><td colspan="4" class="py-4 text-center text-slate-400">None.</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <div v-else-if="tab === 'log'">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <select v-model="entity" class="input w-auto" @change="loadLog"><option value="">All entities</option><option v-for="e in ['weighment', 'gate_entry', 'scrap_receipt', 'heat', 'rolling_shift', 'qc_test', 'delivery_order', 'receipt', 'dispatch', 'approval', 'price_list', 'customers', 'scrap_grades', 'settings']" :key="e">{{ e }}</option></select>
      <button class="btn-navy" @click="verify">Verify hash chain</button>
      <span v-if="chain" :class="['chip', chain.ok ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">{{ chain.ok ? `Intact — ${num(chain.entries)} entries, no tampering detected` : `Chain broken at entry ${chain.brokenAt}` }}</span>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>#</th><th>Time</th><th>User</th><th>Entity</th><th>Action</th><th>Change</th><th>Hash</th></tr></thead>
        <tbody>
          <tr v-for="l in log" :key="l.id">
            <td class="text-xs text-slate-400">{{ l.id }}</td><td class="text-xs whitespace-nowrap">{{ dateTime(l.ts) }}</td><td>{{ l.username }}</td><td class="text-xs">{{ l.entity }} {{ l.entity_id }}</td><td>{{ l.action }}</td>
            <td class="max-w-md truncate font-mono text-[11px] text-slate-500" :title="(l.old_value ?? '') + ' → ' + (l.new_value ?? '')"><span v-if="l.old_value" class="text-bad">{{ l.old_value }}</span><span v-if="l.old_value"> → </span>{{ l.new_value }}</td>
            <td class="font-mono text-[10px] text-slate-400">{{ l.hash.slice(0, 10) }}…</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
