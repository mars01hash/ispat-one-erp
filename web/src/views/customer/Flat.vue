<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { num, tk, date, pct, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

const tab = ref<'coils' | 'lines' | 'qc' | 'ci' | 'cost'>('coils');
const k = ref<any>(null);
const meta = ref<any>(null);
const coils = ref<any[]>([]);
const logs = ref<any[]>([]);
const qc = ref<any[]>([]);
const bundles = ref<any[]>([]);
const fProduct = ref('');
const w = computed(() => can('flat', 'w'));
const PRODUCT: Record<string, string> = { HR: 'HR coil', PICKLED: 'Pickled (HRPO)', CR_FH: 'CR full-hard', CR: 'CR annealed', GP: 'GP / GI', PPGI: 'PPGI colour', CI: 'CI sheet' };

async function load() {
  [k.value, coils.value] = await Promise.all([api.get('/flat/kpis'), api.get(`/flat/coils${fProduct.value ? '?product=' + fProduct.value : ''}`)]);
  if (!meta.value) meta.value = await api.get('/flat/meta');
  if (tab.value === 'lines') logs.value = await api.get('/flat/logs');
  if (tab.value === 'qc') qc.value = await api.get('/flat/qc');
  if (tab.value === 'ci') bundles.value = await api.get('/flat/bundles');
}
onMounted(load);
function setTab(t: typeof tab.value) { tab.value = t; load(); }

/* Receive HR coil */
const rcv = ref<any>(null);
async function receive() { const r = await api.post('/flat/coils', rcv.value); toast(`Coil ${r.coil_no} received`); rcv.value = null; await load(); }

/* Process on a line */
const proc = ref<any>(null);
const linesFor = (c: any) => Object.entries(meta.value?.lines ?? {}).filter(([, l]: any) => l.from.includes(c.product)).map(([code, l]: any) => ({ code, name: l.name }));
function startProcess(c: any) {
  const ls = linesFor(c);
  proc.value = { coil: c, line: ls[0]?.code ?? '', outputs: [{ weight_kg: '', thickness_mm: '', width_mm: c.width_mm, colour: '', sheets: '', length_ft: '' }], acid_l: '', zinc_kg: '', paint_kg: '', kwh: '', speed_mpm: '', downtime_min: 0, downtime_reason: '', coating: 'Z120', coating_mass_gsm: '' };
}
const addOut = () => proc.value.outputs.push({ weight_kg: '', thickness_mm: proc.value.outputs[0].thickness_mm, width_mm: proc.value.coil.width_mm, colour: proc.value.outputs[0].colour, sheets: '', length_ft: '' });
async function process() {
  const { coil, ...body } = proc.value;
  const r = await api.post('/flat/process', { ...body, input_coil_id: coil.id });
  toast(`${r.log.no}: yield ${num(r.log.yield_pct, 2)}% · cost ${tk(r.cost_per_mt)}/MT`);
  proc.value = null; await load();
}
/* QC */
const test = ref<any>(null);
async function saveQc() { const r = await api.post('/flat/qc', { ...test.value, coil_id: test.value.coil.id, coil: undefined }); toast(`QC ${r.no}: ${r.result}${r.reasons ? ' — ' + r.reasons : ''}`, r.result === 'pass' ? 'ok' : 'error'); test.value = null; await load(); }
/* Genealogy */
const gen = ref<any>(null);
async function openGen(c: any) { gen.value = await api.get(`/flat/coils/${c.id}/genealogy`); }
const flatTree = computed(() => {
  const out: any[] = [];
  const walk = (n: any, depth: number) => { out.push({ ...n, depth }); n.children.forEach((c: any) => walk(c, depth + 1)); };
  if (gen.value) walk(gen.value.tree, 0);
  return out;
});
</script>

<template>
  <PageHead title="Flat Products: CR, GP, CI & Colour" sub="HR coil → pickling → cold rolling → annealing / galvanising → colour coating → corrugation, with coil genealogy, line logs, QC and cost per MT.">
    <button v-if="w" class="btn-primary" @click="rcv = { supplier: '', supplier_coil_no: '', heat_no: '', grade: 'SPHC', thickness_mm: 2, width_mm: 1250, weight_kg: '', rate_per_mt: '' }">+ Receive HR coil</button>
  </PageHead>
  <div v-if="k" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-6">
    <Kpi v-for="l in k.lines.filter((x: any) => x.runs)" :key="l.line" :label="`${l.line} yield`" :value="pct(l.yield_pct)" :sub="`${num(l.output_mt, 1)} MT · speed ${pct(l.speed_vs_rated_pct, 0)} of rated`" />
    <Kpi label="Coating compliance" :value="pct(k.coating_compliance_pct)" :tone="k.coating_compliance_pct >= 95 ? 'ok' : 'warn'" />
  </div>
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="[t, l] in ([['coils', 'Coil stock & genealogy'], ['lines', 'Line logs'], ['qc', 'Coil QC'], ['ci', 'CI sheet bundles'], ['cost', 'Yield & cost']] as const)" :key="t" :class="['tab whitespace-nowrap', tab === t && 'active']" @click="setTab(t)">{{ l }}</span>
  </div>

  <div v-if="tab === 'coils'">
    <div class="mb-3 flex gap-2"><select v-model="fProduct" class="input w-auto" @change="load"><option value="">All products</option><option v-for="(l, p) in PRODUCT" :key="p" :value="p">{{ l }}</option></select></div>
    <div class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Coil</th><th>Product</th><th>Parent</th><th class="num">t × w (mm)</th><th class="num">Weight kg</th><th>Coating / colour</th><th class="num">Cost / MT</th><th>Status</th><th></th></tr></thead>
        <tbody><tr v-for="c in coils" :key="c.id"><td class="font-medium text-navy">{{ c.coil_no }}<div class="text-xs text-slate-400">{{ c.supplier }} {{ c.supplier_coil_no }}</div></td><td>{{ PRODUCT[c.product] }}</td><td class="text-xs">{{ c.parent_no || '—' }}</td><td class="num">{{ c.thickness_mm }} × {{ c.width_mm }}</td><td class="num">{{ num(c.weight_kg) }}</td><td>{{ c.coating || '' }} {{ c.colour || '' }}</td><td class="num">{{ tk(c.cost_per_mt) }}</td>
          <td><Chip :s="c.status === 'in_stock' ? 'released' : c.status === 'qc_hold' ? 'qc_hold' : 'info'" :label="human(c.status)" /><span v-if="c.qc" :class="['ml-1 text-xs', c.qc === 'pass' ? 'text-ok' : 'text-bad']">QC {{ c.qc }}</span></td>
          <td class="whitespace-nowrap"><button class="btn-ghost btn-sm" @click="openGen(c)">Genealogy</button>
            <template v-if="w && ['in_stock'].includes(c.status)"><button v-if="linesFor(c).length" class="btn-navy btn-sm ml-1" @click="startProcess(c)">Process</button></template>
            <button v-if="w && ['in_stock', 'qc_hold'].includes(c.status)" class="btn-ghost btn-sm ml-1" @click="test = { coil: c, thickness_measured: c.thickness_mm, coating_mass_gsm: '', adhesion_ok: true, delta_e: '' }">QC</button></td></tr>
          <tr v-if="!coils.length"><td colspan="9" class="py-8 text-center text-slate-400">No coils.</td></tr></tbody></table>
    </div>
  </div>

  <div v-else-if="tab === 'lines'" class="card overflow-x-auto">
    <table class="tbl"><thead><tr><th>Log</th><th>Line</th><th>Input coil</th><th class="num">In / out kg</th><th class="num">Yield</th><th class="num">Speed</th><th class="num">Downtime</th><th class="num">Acid L / Zinc / Paint kg</th><th>Coating / reduction</th></tr></thead>
      <tbody><tr v-for="l in logs" :key="l.id"><td>{{ l.no }}<div class="text-xs text-slate-400">{{ date(l.date) }} · {{ l.shift }}</div></td><td>{{ l.line }}</td><td class="text-xs">{{ l.input_coil }}</td><td class="num">{{ num(l.input_kg) }} / {{ num(l.output_kg) }}</td><td class="num">{{ pct(l.yield_pct, 2) }}</td><td class="num">{{ num(l.speed_mpm) }}/{{ num(l.rated_mpm) }}</td><td class="num">{{ l.downtime_min }}m<div v-if="l.downtime_reason" class="text-xs text-slate-400">{{ l.downtime_reason }}</div></td><td class="num">{{ num(l.acid_l) }} / {{ num(l.zinc_kg) }} / {{ num(l.paint_kg) }}</td><td>{{ l.coating_mass_gsm ? `${l.coating_mass_gsm} g/m²` : '' }}{{ l.reduction_pct ? `${l.reduction_pct}% red.` : '' }}</td></tr>
        <tr v-if="!logs.length"><td colspan="9" class="py-8 text-center text-slate-400">No line runs.</td></tr></tbody></table>
  </div>

  <div v-else-if="tab === 'qc'" class="card overflow-x-auto">
    <table class="tbl"><thead><tr><th>Test</th><th>Coil</th><th class="num">Thickness nom / meas</th><th>Coating spec / mass</th><th>Adhesion</th><th class="num">ΔE</th><th>Result</th></tr></thead>
      <tbody><tr v-for="q in qc" :key="q.id"><td>{{ q.no }}<div class="text-xs text-slate-400">{{ date(q.tested_at) }}</div></td><td>{{ q.coil_no }} <span class="text-xs text-slate-400">{{ q.product }}</span></td><td class="num">{{ q.thickness_nominal }} / {{ q.thickness_measured }}</td><td>{{ q.coating_spec || '—' }} {{ q.coating_mass_gsm ? `/ ${q.coating_mass_gsm}` : '' }}</td><td>{{ q.adhesion_ok == null ? '—' : q.adhesion_ok ? 'OK' : 'Fail' }}</td><td class="num">{{ q.delta_e ?? '—' }}</td><td><Chip :s="q.result" /><div v-if="q.reasons" class="text-xs text-bad">{{ q.reasons }}</div></td></tr>
        <tr v-if="!qc.length"><td colspan="7" class="py-8 text-center text-slate-400">No tests.</td></tr></tbody></table>
  </div>

  <div v-else-if="tab === 'ci'">
    <div v-if="k?.ci.length" class="card mb-4 overflow-x-auto"><div class="card-h">CI stock by gauge × length × colour</div>
      <table class="tbl"><thead><tr><th>Gauge (BWG)</th><th class="num">Length ft</th><th>Colour</th><th class="num">Bundles</th><th class="num">Sheets</th><th class="num">MT</th><th class="num">Actual vs theoretical</th><th class="num">Cost / MT</th></tr></thead>
        <tbody><tr v-for="(c, i) in k.ci" :key="i"><td>{{ c.gauge }}</td><td class="num">{{ c.length_ft }}</td><td>{{ c.colour }}</td><td class="num">{{ c.bundles }}</td><td class="num">{{ num(c.sheets) }}</td><td class="num">{{ num(c.mt, 2) }}</td><td class="num">{{ pct(c.wt_var_pct, 2) }}</td><td class="num">{{ tk(c.cost_per_mt) }}</td></tr></tbody></table></div>
    <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Bundle</th><th>Coil</th><th class="num">t mm / BWG</th><th class="num">Length ft</th><th>Colour</th><th class="num">Sheets</th><th class="num">kg (theor.)</th><th>Status</th></tr></thead>
      <tbody><tr v-for="b in bundles" :key="b.id"><td>{{ b.bundle_no }}</td><td class="text-xs">{{ b.coil_no }}</td><td class="num">{{ b.thickness_mm }} / {{ b.gauge }}</td><td class="num">{{ b.length_ft }}</td><td>{{ b.colour }}</td><td class="num">{{ b.sheets }}</td><td class="num">{{ num(b.weight_kg) }} ({{ num(b.theoretical_kg) }})</td><td>{{ human(b.status) }}</td></tr>
        <tr v-if="!bundles.length"><td colspan="8" class="py-8 text-center text-slate-400">No CI bundles.</td></tr></tbody></table></div>
  </div>

  <div v-else-if="tab === 'cost' && k" class="grid gap-4 lg:grid-cols-2">
    <div class="card overflow-x-auto"><div class="card-h">Line performance (30 days)</div>
      <table class="tbl"><thead><tr><th>Line</th><th class="num">Out MT</th><th class="num">Yield</th><th class="num">Acid L/MT</th><th class="num">Zinc kg/MT</th><th class="num">Paint kg/MT</th><th class="num">kWh/MT</th><th class="num">Avail.</th></tr></thead>
        <tbody><tr v-for="l in k.lines" :key="l.line"><td>{{ l.name }}</td><td class="num">{{ num(l.output_mt, 1) }}</td><td class="num">{{ pct(l.yield_pct) }}</td><td class="num">{{ num(l.acid_l_per_mt, 1) }}</td><td class="num">{{ num(l.zinc_kg_per_mt, 1) }}</td><td class="num">{{ num(l.paint_kg_per_mt, 1) }}</td><td class="num">{{ num(l.kwh_per_mt) }}</td><td class="num">{{ pct(l.availability_pct) }}</td></tr></tbody></table></div>
    <div class="card overflow-x-auto"><div class="card-h">Cost per MT by product</div>
      <table class="tbl"><thead><tr><th>Product</th><th class="num">MT made</th><th class="num">Cost / MT</th></tr></thead>
        <tbody><tr v-for="c in k.costByProduct" :key="c.product"><td>{{ PRODUCT[c.product] ?? c.product }}</td><td class="num">{{ num(c.mt, 2) }}</td><td class="num">{{ tk(c.cost_per_mt) }}</td></tr></tbody></table>
      <p class="p-3 text-xs text-slate-400">Cost rolls forward coil to coil: input cost + line conversion rate + acid/zinc/paint/power at standard rates, divided by good output.</p></div>
  </div>

  <Modal v-if="rcv" title="Receive HR coil" @close="rcv = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Supplier</label><input v-model="rcv.supplier" class="input" /></div><div><label class="label">Supplier coil no.</label><input v-model="rcv.supplier_coil_no" class="input" /></div>
      <div><label class="label">Heat no.</label><input v-model="rcv.heat_no" class="input" /></div><div><label class="label">Grade</label><input v-model="rcv.grade" class="input" /></div>
      <div><label class="label">Thickness mm</label><input v-model="rcv.thickness_mm" type="number" step="0.1" class="input" /></div><div><label class="label">Width mm</label><input v-model="rcv.width_mm" type="number" class="input" /></div>
      <div><label class="label">Weight kg</label><input v-model="rcv.weight_kg" type="number" class="input" /></div><div><label class="label">Landed cost / MT</label><input v-model="rcv.rate_per_mt" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="rcv = null">Cancel</button><button class="btn-primary" @click="receive">Receive</button></template>
  </Modal>

  <Modal v-if="proc" :title="`Process ${proc.coil.coil_no}`" wide @close="proc = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
      <div class="col-span-2"><label class="label">Line</label><select v-model="proc.line" class="input"><option v-for="l in linesFor(proc.coil)" :key="l.code" :value="l.code">{{ l.name }}</option></select></div>
      <div><label class="label">Speed m/min</label><input v-model="proc.speed_mpm" type="number" class="input" /></div>
      <div><label class="label">Energy kWh</label><input v-model="proc.kwh" type="number" class="input" /></div>
      <div v-if="proc.line === 'PICKLING'"><label class="label">HCl acid L</label><input v-model="proc.acid_l" type="number" class="input" /></div>
      <template v-if="proc.line === 'GALV'"><div><label class="label">Zinc kg</label><input v-model="proc.zinc_kg" type="number" class="input" /></div><div><label class="label">Coating class</label><select v-model="proc.coating" class="input"><option v-for="c in meta.coatings" :key="c">{{ c }}</option></select></div><div><label class="label">Coating mass g/m²</label><input v-model="proc.coating_mass_gsm" type="number" class="input" /></div></template>
      <div v-if="proc.line === 'COLOUR'"><label class="label">Paint kg</label><input v-model="proc.paint_kg" type="number" class="input" /></div>
      <div><label class="label">Downtime min</label><input v-model="proc.downtime_min" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Downtime reason</label><input v-model="proc.downtime_reason" class="input" /></div>
    </div>
    <div class="mt-4 text-xs font-semibold text-slate-500 uppercase">Outputs ({{ proc.line === 'CORRUGATION' ? 'CI bundles' : 'child coils' }}) — input {{ num(proc.coil.weight_kg) }} kg</div>
    <div v-for="(o, i) in proc.outputs" :key="i" class="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
      <input v-model="o.weight_kg" type="number" class="input" placeholder="Weight kg" />
      <input v-if="proc.line === 'CRM'" v-model="o.thickness_mm" type="number" step="0.01" class="input" placeholder="Thickness mm" />
      <input v-if="['PICKLING', 'CRM'].includes(proc.line)" v-model="o.width_mm" type="number" class="input" placeholder="Width mm" />
      <input v-if="proc.line === 'COLOUR'" v-model="o.colour" class="input" placeholder="Colour code (RAL …)" />
      <template v-if="proc.line === 'CORRUGATION'"><input v-model="o.sheets" type="number" class="input" placeholder="Sheets" /><input v-model="o.length_ft" type="number" class="input" placeholder="Length ft" /></template>
    </div>
    <button class="btn-ghost btn-sm mt-2" @click="addOut">+ Output</button>
    <template #footer><button class="btn-ghost" @click="proc = null">Cancel</button><button class="btn-primary" @click="process">Post run</button></template>
  </Modal>

  <Modal v-if="test" :title="`QC — ${test.coil.coil_no} (${PRODUCT[test.coil.product]})`" @close="test = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Measured thickness mm (nominal {{ test.coil.thickness_mm }})</label><input v-model="test.thickness_measured" type="number" step="0.001" class="input" /></div>
      <template v-if="['GP', 'PPGI'].includes(test.coil.product)"><div><label class="label">Coating mass g/m² ({{ test.coil.coating }})</label><input v-model="test.coating_mass_gsm" type="number" class="input" /></div>
        <label class="flex items-center gap-2 text-sm"><input v-model="test.adhesion_ok" type="checkbox" /> Adhesion / bend OK</label></template>
      <div v-if="test.coil.product === 'PPGI'"><label class="label">Colour ΔE</label><input v-model="test.delta_e" type="number" step="0.1" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="test = null">Cancel</button><button class="btn-primary" @click="saveQc">Record</button></template>
  </Modal>

  <Modal v-if="gen" :title="`Genealogy — ${gen.coil.coil_no}`" wide @close="gen = null">
    <div class="space-y-1 text-sm">
      <div v-for="n in flatTree" :key="n.id" :style="{ paddingLeft: n.depth * 22 + 'px' }" :class="['rounded-lg p-2', n.id === gen.coil.id ? 'bg-molten/10' : 'bg-slate-50']">
        <div class="flex flex-wrap items-center gap-2"><b class="text-navy">{{ n.coil_no }}</b><span class="chip bg-navy/8 text-navy">{{ PRODUCT[n.product] }}</span><span class="text-xs">{{ n.thickness_mm }} × {{ n.width_mm }} mm · {{ num(n.weight_kg) }} kg {{ n.coating || '' }} {{ n.colour || '' }}</span><span class="text-xs text-slate-400">{{ human(n.status) }}</span></div>
        <div v-if="n.log" class="text-xs text-slate-500">via {{ n.log.no }} {{ n.log.line }} · {{ date(n.log.date) }} · yield {{ pct(n.log.yield_pct, 2) }}{{ n.log.coating_mass_gsm ? ` · ${n.log.coating_mass_gsm} g/m²` : '' }}{{ n.log.reduction_pct ? ` · ${n.log.reduction_pct}% reduction` : '' }}</div>
        <div v-for="q in n.qc" :key="q.no" :class="['text-xs', q.result === 'pass' ? 'text-ok' : 'text-bad']">QC {{ q.no }} {{ q.result }} {{ q.reasons || '' }}</div>
        <div v-if="n.bundles.length" class="text-xs text-slate-500">→ {{ n.bundles.length }} CI bundles: {{ n.bundles.map((b: any) => `${b.bundle_no} (${b.sheets}×${b.length_ft}ft)`).join(', ') }}</div>
      </div>
    </div>
  </Modal>
</template>
