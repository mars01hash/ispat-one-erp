<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, ApiError } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, tkShort, date, pct, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

const projects = ref<any[]>([]);
const sel = ref<number | null>(null);
const p = ref<any>(null);
const shapes = ref<any[]>([]);
const offcuts = ref<any[]>([]);
const tab = ref<'bbs' | 'plans' | 'orders' | 'pours' | 'price' | 'shapes'>('bbs');
const w = computed(() => can('cutbend', 'w'));
async function load() {
  projects.value = await api.get('/cutbend/projects');
  if (!shapes.value.length) shapes.value = await api.get('/cutbend/shapes');
  offcuts.value = await api.get('/cutbend/offcuts');
  if (!sel.value && projects.value.length) sel.value = projects.value[0].id;
  if (sel.value) p.value = await api.get(`/cutbend/projects/${sel.value}`);
}
onMounted(load);
async function pick(id: number) { sel.value = id; plan.value = null; await load(); }
const dias = computed(() => [...new Set((p.value?.bbs ?? []).map((b: any) => b.dia_mm))].sort((a: any, b: any) => a - b) as number[]);
const unplannedDias = computed(() => dias.value.filter((d) => p.value.bbs.some((b: any) => b.dia_mm === d && !b.plan_id)));

/* New project */
const np = ref<any>(null);
async function createProject() { const r = await api.post('/cutbend/projects', np.value); toast(`Project ${r.no} created`); np.value = null; sel.value = r.id; await load(); }
/* BBS entry */
const row = ref<any>(null);
const calc = ref<any>(null);
const shapeOf = (c: string) => shapes.value.find((s) => s.code === c);
async function recalc() {
  calc.value = null;
  const s = shapeOf(row.value.shape_code);
  if (!s || !row.value.dia_mm) return;
  const need = String(s.params).split(',').filter((k) => k !== 'R');
  if (need.some((k) => !(+row.value[k.toLowerCase()] > 0))) return;
  try { calc.value = await api.post('/cutbend/calc', { shape_code: s.code, dia_mm: +row.value.dia_mm, A: +row.value.a, B: +row.value.b, C: +row.value.c, D: +row.value.d, E: +row.value.e }, { quiet: true }); } catch { /* incomplete */ }
}
async function addRow() { await api.post(`/cutbend/projects/${sel.value}/bbs`, row.value); toast(`Bar mark ${row.value.bar_mark} added`); row.value = null; await load(); }
async function delRow(b: any) { if (!confirm(`Delete ${b.bar_mark}?`)) return; await api.del(`/cutbend/bbs/${b.id}`); await load(); }
/* CSV import */
const csv = ref<string | null>(null);
const csvErrors = ref<string[]>([]);
async function importCsv() {
  csvErrors.value = [];
  try { const r = await api.post(`/cutbend/projects/${sel.value}/bbs/import`, { csv: csv.value }, { quiet: true }); toast(`${r.added} BBS lines imported (${num(r.weight_kg / 1000, 2)} MT)`); csv.value = null; await load(); }
  catch (e) { csvErrors.value = [(e as ApiError).message]; }
}
async function readFile(e: Event) { const f = (e.target as HTMLInputElement).files?.[0]; if (f) csv.value = await f.text(); }
const SAMPLE = 'member,bar_mark,shape_code,dia,no_of_bars,cut_length,A,B,C,D,E,pour_seq\nSlab S2,S2-01,00,12,120,5800,,,,,,4\nBeam B13,B13-02,51,10,200,,250,450,90,,,4';
/* Optimise */
const plan = ref<any>(null);
async function optimise(dia: number) { plan.value = await api.post(`/cutbend/projects/${sel.value}/optimise`, { dia_mm: dia }); tab.value = 'plans'; await load(); }
async function openPlan(id: number) { plan.value = await api.get(`/cutbend/plans/${id}`); }
async function release() { plan.value = await api.post(`/cutbend/plans/${plan.value.id}/release`); toast(`${plan.value.no} released — production orders raised`); await load(); }
async function produce(o: any) { const q = prompt(`Bars produced for ${o.bar_mark} (left ${o.qty - o.produced_qty})`, String(o.qty - o.produced_qty)); if (!q) return; await api.post(`/cutbend/orders/${o.id}/produce`, { qty: +q }); await load(); }
/* Pours */
const pourDates = ref<Record<string, string>>({});
async function schedule() { await api.post(`/cutbend/projects/${sel.value}/deliveries`, { dates: pourDates.value }); toast('Pour schedule saved'); await load(); }
async function deliver(d: any) { const v = prompt('Vehicle no.'); if (!v) return; await api.post(`/cutbend/deliveries/${d.id}/deliver`, { vehicle_no: v }); toast(`Pour ${d.pour_seq} delivered`); await load(); }
/* Shapes */
async function saveShape(s: any) { await api.put(`/cutbend/shapes/${s.id}`, s); toast(`Shape ${s.code} saved`); }
const scale = (len: number, total: number) => `${(len / total) * 100}%`;
const COLORS = ['#0f2a44', '#f26b1d', '#1e9e5a', '#21496f', '#d9590f', '#64748b', '#8b5cf6', '#0ea5e9'];
const colorOf = (ref: string) => COLORS[Math.abs([...ref].reduce((h, c) => h * 31 + c.charCodeAt(0), 7)) % COLORS.length];
</script>

<template>
  <PageHead title="Cut & Bend" sub="Bar bending schedules, BS 8666 shape library, 12 m cutting optimisation with offcut reuse, QR-labelled production and delivery by pour.">
    <span class="self-center text-xs text-slate-500">Offcut stock: <template v-for="o in offcuts" :key="o.dia_mm">{{ o.dia_mm }}mm×{{ o.pcs }} </template><template v-if="!offcuts.length">none</template></span>
    <button v-if="w" class="btn-primary" @click="np = { name: '', customer_id: '', site: '', consultant: '', contractor: '', processing_rate: 4500, wastage_policy_pct: 3 }">+ New project</button>
  </PageHead>
  <div class="mb-4 flex flex-wrap gap-2"><button v-for="x in projects" :key="x.id" :class="['rounded-lg border px-3 py-2 text-left text-sm', sel === x.id ? 'border-molten bg-molten/5' : 'border-slate-200 bg-white']" @click="pick(x.id)">
    <div class="font-medium text-navy">{{ x.name }}</div><div class="text-xs text-slate-500">{{ x.no }} · {{ x.marks }} marks · {{ num(x.mt, 1) }} MT{{ x.unplanned ? ` · ${x.unplanned} unplanned` : '' }}</div></button></div>
  <div v-if="!projects.length" class="card p-10 text-center text-slate-400">No cut & bend projects yet.</div>

  <template v-if="p">
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
      <Kpi label="Scheduled" :value="`${num(p.quote.mt, 1)} MT`" :sub="`${p.bbs.length} bar marks`" />
      <Kpi label="Plans released" :value="`${p.plans.filter((x: any) => x.status === 'released').length} / ${dias.length} dia`" />
      <Kpi label="Avg cutting waste" :value="pct(p.plans.length ? p.plans.reduce((s: number, x: any) => s + x.waste_pct, 0) / p.plans.length : null, 2)" tone="ok" />
      <Kpi label="Orders done" :value="`${p.orders.filter((o: any) => o.status === 'done').length} / ${p.orders.length}`" />
      <Kpi label="Contract value" :value="tkShort(p.quote.total)" :sub="`${tk(p.quote.per_mt)}/MT`" />
    </div>
    <div class="tabs mb-4 overflow-x-auto"><span v-for="[t, l] in ([['bbs', 'Bar bending schedule'], ['plans', 'Cutting plans'], ['orders', 'Production & labels'], ['pours', 'Delivery by pour'], ['price', 'Pricing'], ['shapes', 'Shape library']] as const)" :key="t" :class="['tab whitespace-nowrap', tab === t && 'active']" @click="tab = t">{{ l }}</span></div>

    <div v-if="tab === 'bbs'">
      <div class="mb-3 flex flex-wrap gap-2">
        <template v-if="w"><button class="btn-navy" @click="row = { member: '', bar_mark: '', shape_code: '00', dia_mm: 12, no_of_bars: '', a: '', b: '', c: '', d: '', e: '', cut_length_mm: '', pour_seq: 1 }; calc = null">+ Bar mark</button><button class="btn-ghost" @click="csv = ''; csvErrors = []">Import CSV</button></template>
        <div class="flex-1" /><button v-for="d in unplannedDias" :key="d" class="btn-primary btn-sm" :disabled="!w" @click="optimise(d)">Optimise {{ d }} mm</button>
      </div>
      <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Pour</th><th>Member</th><th>Bar mark</th><th>Shape</th><th class="num">Dia</th><th class="num">Bars</th><th>A/B/C/D/E</th><th class="num">Cut length</th><th class="num">kg</th><th>Plan</th><th></th></tr></thead>
        <tbody><tr v-for="b in p.bbs" :key="b.id"><td>{{ b.pour_seq }}</td><td>{{ b.member }}</td><td class="font-medium">{{ b.bar_mark }}</td><td>{{ b.shape_code }} <span class="text-xs text-slate-400">{{ shapeOf(b.shape_code)?.name }}</span></td><td class="num">{{ b.dia_mm }}</td><td class="num">{{ num(b.no_of_bars) }}</td>
          <td class="text-xs">{{ [b.a, b.b, b.c, b.d, b.e].filter((x: any) => x).join(' / ') || '—' }}</td><td class="num">{{ num(b.cut_length_mm) }}</td><td class="num">{{ num(b.weight_kg) }}</td><td class="text-xs">{{ b.plan_no || '—' }}</td><td><button v-if="w && !b.plan_id" class="text-xs text-bad" @click="delRow(b)">✕</button></td></tr>
          <tr v-if="!p.bbs.length"><td colspan="11" class="py-8 text-center text-slate-400">No BBS lines — add bar marks or import a CSV.</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'plans'" class="grid gap-4 lg:grid-cols-3">
      <div class="card overflow-x-auto lg:col-span-1"><table class="tbl"><thead><tr><th>Plan</th><th class="num">Dia</th><th class="num">Bars</th><th class="num">Waste</th><th>Status</th></tr></thead>
        <tbody><tr v-for="x in p.plans" :key="x.id" class="cursor-pointer" @click="openPlan(x.id)"><td>{{ x.no }}</td><td class="num">{{ x.dia_mm }}</td><td class="num">{{ x.stock_bars }}<span v-if="x.offcuts_used" class="text-xs text-ok"> +{{ x.offcuts_used }} oc</span></td><td class="num">{{ pct(x.waste_pct, 2) }}</td><td><Chip :s="x.status === 'released' ? 'released' : 'pending'" :label="x.status" /></td></tr>
          <tr v-if="!p.plans.length"><td colspan="5" class="py-6 text-center text-slate-400">No plans. Optimise from the BBS tab.</td></tr></tbody></table></div>
      <div class="lg:col-span-2">
        <div v-if="!plan" class="card p-10 text-center text-slate-400">Select a plan.</div>
        <div v-else class="card p-4">
          <div class="mb-3 flex flex-wrap items-center gap-2"><b class="text-navy">{{ plan.no }} · {{ plan.dia_mm }} mm</b><Chip :s="plan.status === 'released' ? 'released' : 'pending'" :label="plan.status" /><div class="flex-1" /><button v-if="w && plan.status === 'draft'" class="btn-primary btn-sm" @click="release">Release to production</button></div>
          <div class="mb-3 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
            <div><div class="text-xs text-slate-500">12 m bars</div><b>{{ plan.stock_bars }}</b> <span class="text-xs text-slate-400">(LB {{ plan.lower_bound }})</span></div>
            <div><div class="text-xs text-slate-500">vs cutting mark-by-mark</div><b class="text-ok">−{{ plan.saving_bars }} bars</b> <span class="text-xs text-slate-400">({{ plan.naive_bars }})</span></div>
            <div><div class="text-xs text-slate-500">Scrap waste</div><b>{{ pct(plan.waste_pct, 2) }}</b> <span class="text-xs text-slate-400">{{ num(plan.waste_mm / 1000, 1) }} m</span></div>
            <div><div class="text-xs text-slate-500">Offcuts used / created</div><b>{{ plan.offcuts_used }} / {{ plan.new_offcuts.length }}</b> <span class="text-xs text-slate-400">{{ num(plan.offcut_mm / 1000, 1) }} m back to stock</span></div>
          </div>
          <div class="space-y-1.5">
            <div v-for="(g, i) in plan.patterns" :key="i" class="flex items-center gap-2 text-xs">
              <span class="w-14 shrink-0 text-right font-semibold">{{ g.times }}×</span>
              <div class="flex h-6 flex-1 overflow-hidden rounded border border-slate-200 bg-slate-50" :title="`${g.source} ${g.length} mm`">
                <div v-for="(c, j) in g.cuts" :key="j" class="flex items-center justify-center border-r border-white text-[10px] text-white" :style="{ width: scale(c.len, g.length), background: colorOf(c.ref) }">{{ c.ref }}</div>
                <div class="flex items-center justify-center text-[10px]" :class="g.remnant >= 1000 ? 'bg-ok/15 text-ok' : 'bg-bad/10 text-bad'" :style="{ width: scale(g.remnant, g.length) }">{{ g.remnant ? num(g.remnant) : '' }}</div>
              </div>
              <span class="w-16 shrink-0 text-slate-400">{{ g.source === 'offcut' ? `offcut ${num(g.length)}` : '12 m' }}</span>
            </div>
          </div>
          <p class="mt-3 text-xs text-slate-400">Best-fit decreasing seeded with stock offcuts, then bar-elimination and swap passes. Green remnants ≥ 1 m return to offcut stock; red is scrap.</p>
        </div>
      </div>
    </div>

    <div v-else-if="tab === 'orders'">
      <div class="mb-3 flex justify-end"><RouterLink :to="`/print/cutbend/${sel}`" class="btn-navy">Print QR labels</RouterLink></div>
      <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Order</th><th>Member</th><th>Shape</th><th class="num">Dia</th><th class="num">Cut length</th><th>Machine</th><th>Heat</th><th class="num">Produced</th><th>Status</th><th></th></tr></thead>
        <tbody><tr v-for="o in p.orders" :key="o.id"><td>{{ o.no }}</td><td>{{ o.member }}</td><td>{{ o.shape_code }}</td><td class="num">{{ o.dia_mm }}</td><td class="num">{{ num(o.cut_length_mm) }}</td><td>{{ o.machine }}</td><td class="text-xs">{{ o.heat_no || '—' }}</td><td class="num">{{ o.produced_qty }} / {{ o.qty }}</td><td><Chip :s="o.status === 'done' ? 'completed' : o.status === 'in_progress' ? 'pending' : 'info'" :label="human(o.status)" /></td><td><button v-if="w && o.status !== 'done'" class="btn-ghost btn-sm" @click="produce(o)">Report</button></td></tr>
          <tr v-if="!p.orders.length"><td colspan="10" class="py-8 text-center text-slate-400">Release a cutting plan to raise production orders.</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'pours'" class="grid gap-4 lg:grid-cols-2">
      <div class="card p-4"><div class="mb-2 text-sm font-semibold text-navy">Pour sequence schedule</div>
        <div v-for="x in p.pours" :key="x.pour_seq" class="mb-2 flex items-center gap-2 text-sm"><span class="w-20">Pour {{ x.pour_seq }}</span><span class="w-28 text-xs text-slate-500">{{ x.marks }} marks · {{ num(x.mt, 2) }} MT</span>
          <input v-model="pourDates[x.pour_seq]" type="date" class="input" :placeholder="p.deliveries.find((d: any) => d.pour_seq === x.pour_seq)?.planned_date" /></div>
        <button v-if="w" class="btn-navy mt-2" @click="schedule">Save schedule</button></div>
      <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Pour</th><th>Planned</th><th class="num">MT</th><th>Status</th><th></th></tr></thead>
        <tbody><tr v-for="d in p.deliveries" :key="d.id"><td>{{ d.pour_seq }}</td><td :class="d.status === 'planned' && d.planned_date < store.meta?.today ? 'font-semibold text-bad' : ''">{{ date(d.planned_date) }}</td><td class="num">{{ num(d.weight_kg / 1000, 2) }}</td><td><Chip :s="d.status === 'delivered' ? 'completed' : 'pending'" :label="d.status" /><div v-if="d.delivered_on" class="text-xs text-slate-400">{{ date(d.delivered_on) }} · {{ d.vehicle_no }}</div></td><td><button v-if="w && d.status === 'planned'" class="btn-ghost btn-sm" @click="deliver(d)">Deliver</button></td></tr>
          <tr v-if="!p.deliveries.length"><td colspan="5" class="py-6 text-center text-slate-400">No pours scheduled.</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'price'" class="grid gap-4 lg:grid-cols-2">
      <div class="card p-4 text-sm"><div class="mb-2 font-semibold text-navy">Contract price</div>
        <div class="flex justify-between border-b py-1"><span>Rebar {{ num(p.quote.mt, 2) }} MT × {{ tk(p.project.rebar_rate) }}</span><span>{{ tk(p.quote.rebar) }}</span></div>
        <div class="flex justify-between border-b py-1"><span>Processing × {{ tk(p.project.processing_rate) }}/MT</span><span>{{ tk(p.quote.processing) }}</span></div>
        <div class="flex justify-between border-b py-1"><span>Shape complexity surcharge</span><span>{{ tk(p.quote.surcharge) }}</span></div>
        <div class="flex justify-between border-b py-1"><span>Wastage ({{ num(p.quote.chargeable_waste_mt, 2) }} of {{ num(p.quote.waste_mt, 2) }} MT, policy {{ p.project.wastage_policy_pct }}%)</span><span>{{ tk(p.quote.wastage) }}</span></div>
        <div class="flex justify-between py-1 text-base font-semibold"><span>Total (ex-VAT)</span><span>{{ tk(p.quote.total) }}</span></div><div class="text-right text-xs text-slate-500">{{ tk(p.quote.per_mt) }} / MT</div></div>
      <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Shape</th><th class="num">Marks</th><th class="num">Bars</th><th class="num">MT</th></tr></thead><tbody><tr v-for="s in p.quote.byShape" :key="s.shape_code"><td>{{ s.shape_code }} {{ s.name }}</td><td class="num">{{ s.marks }}</td><td class="num">{{ num(s.bars) }}</td><td class="num">{{ num(s.mt, 3) }}</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'shapes'" class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Code</th><th>Name</th><th>Dimensions</th><th>Cut-length formula (d = dia, r = min bend radius)</th><th class="num">Surcharge ৳/MT</th><th></th></tr></thead>
      <tbody><tr v-for="s in shapes" :key="s.id"><td class="font-semibold">{{ s.code }}</td><td>{{ s.name }}</td><td>{{ s.params }}</td><td><input v-model="s.formula" class="input font-mono text-xs" :disabled="!w" /></td><td class="num"><input v-model="s.surcharge_per_mt" type="number" class="input w-24" :disabled="!w" /></td><td><button v-if="w" class="btn-ghost btn-sm" @click="saveShape(s)">Save</button></td></tr></tbody></table></div>
  </template>

  <Modal v-if="np" title="New cut & bend project" @close="np = null">
    <div class="grid grid-cols-2 gap-3"><div class="col-span-2"><label class="label">Project</label><input v-model="np.name" class="input" /></div>
      <div class="col-span-2"><label class="label">Customer</label><select v-model="np.customer_id" class="input"><option value="">—</option><option v-for="c in store.meta?.customers" :key="c.id" :value="c.id">{{ c.code }} · {{ c.name }}</option></select></div>
      <div><label class="label">Site</label><input v-model="np.site" class="input" /></div><div><label class="label">Consultant</label><input v-model="np.consultant" class="input" /></div>
      <div><label class="label">Processing ৳/MT</label><input v-model="np.processing_rate" type="number" class="input" /></div><div><label class="label">Wastage policy %</label><input v-model="np.wastage_policy_pct" type="number" class="input" /></div></div>
    <template #footer><button class="btn-ghost" @click="np = null">Cancel</button><button class="btn-primary" @click="createProject">Create</button></template>
  </Modal>
  <Modal v-if="row" title="Add bar mark" @close="row = null">
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div class="col-span-2"><label class="label">Member</label><input v-model="row.member" class="input" /></div><div><label class="label">Bar mark</label><input v-model="row.bar_mark" class="input" /></div><div><label class="label">Pour</label><input v-model="row.pour_seq" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Shape</label><select v-model="row.shape_code" class="input" @change="recalc"><option v-for="s in shapes" :key="s.code" :value="s.code">{{ s.code }} · {{ s.name }}</option></select></div>
      <div><label class="label">Dia mm</label><select v-model="row.dia_mm" class="input" @change="recalc"><option v-for="d in [8, 10, 12, 16, 20, 22, 25, 28, 32, 40]" :key="d" :value="d">{{ d }}</option></select></div><div><label class="label">No. of bars</label><input v-model="row.no_of_bars" type="number" class="input" /></div>
      <template v-if="row.shape_code !== '00'"><div v-for="k in String(shapeOf(row.shape_code)?.params ?? '').split(',').filter((x) => x !== 'R')" :key="k"><label class="label">{{ k }} mm</label><input v-model="row[k.toLowerCase()]" type="number" class="input" @input="recalc" /></div></template>
      <div v-else class="col-span-2"><label class="label">Cut length mm</label><input v-model="row.cut_length_mm" type="number" class="input" /></div>
    </div>
    <div class="mt-2 text-xs text-slate-500">Formula: <code>{{ shapeOf(row.shape_code)?.formula }}</code><span v-if="calc"> → cut length <b>{{ num(calc.cut_length_mm) }} mm</b> · {{ calc.kg_per_m }} kg/m · r = {{ calc.bend_radius }}</span></div>
    <template #footer><button class="btn-ghost" @click="row = null">Cancel</button><button class="btn-primary" @click="addRow">Add</button></template>
  </Modal>
  <Modal v-if="csv !== null" title="Import BBS from CSV" wide @close="csv = null">
    <p class="mb-2 text-xs text-slate-500">Columns: member, bar_mark, shape_code, dia, no_of_bars, cut_length (or A–E dimensions for bent shapes), pour_seq. Excel/CAD exports saved as CSV work. All rows are validated; nothing is imported if any row fails.</p>
    <input type="file" accept=".csv,text/csv" class="input mb-2" @change="readFile" />
    <textarea v-model="csv" rows="8" class="input font-mono text-xs" :placeholder="SAMPLE" />
    <button class="btn-ghost btn-sm mt-1" @click="csv = SAMPLE">Use sample</button>
    <div v-for="e in csvErrors" :key="e" class="mt-2 rounded bg-bad/10 p-2 text-xs text-bad">{{ e }}</div>
    <template #footer><button class="btn-ghost" @click="csv = null">Cancel</button><button class="btn-primary" :disabled="!csv" @click="importCsv">Import</button></template>
  </Modal>
</template>
