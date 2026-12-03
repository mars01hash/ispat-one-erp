<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { store, can, toast } from '../../store';
import { num, tk, pct, date, dateTime, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';

type Tab = 'overview' | 'wo' | 'pm' | 'assets' | 'downtime' | 'rolls' | 'lifting';
const TABS: [Tab, string][] = [['overview', 'Reliability'], ['wo', 'Work orders'], ['pm', 'Preventive plans'], ['assets', 'Equipment'], ['downtime', 'Downtime'], ['rolls', 'Roll shop'], ['lifting', 'Lifting certificates']];
const route = useRoute(), router = useRouter();
const tab = ref<Tab>((route.query.tab as Tab) || 'overview');
watch(tab, (t) => { router.replace({ query: { ...route.query, tab: t } }); load(); });
const w = computed(() => can('maint', 'w'));
const canRaise = computed(() => ['melt', 'mill', 'maintenance', 'admin', 'plant_head', 'ppc'].includes(store.user?.role ?? ''));

const days = ref(30);
const k = ref<any>(null), wos = ref<any[]>([]), pm = ref<any[]>([]), assets = ref<any[]>([]), dt = ref<any[]>([]), rolls = ref<any[]>([]), codes = ref<Record<string, string>>({});
const woFilter = ref('open'), woType = ref('');
async function load() {
  if (!Object.keys(codes.value).length) codes.value = await api.get('/maint/delay-codes');
  if (tab.value === 'overview') k.value = await api.get(`/maint/kpis?days=${days.value}`);
  if (tab.value === 'wo') wos.value = await api.get(`/maint/wo?status=${woFilter.value}${woType.value ? `&type=${woType.value}` : ''}`);
  if (tab.value === 'pm') pm.value = await api.get('/maint/pm');
  if (tab.value === 'assets' || !assets.value.length) assets.value = await api.get('/maint/assets');
  if (tab.value === 'downtime') dt.value = await api.get('/maint/downtime');
  if (tab.value === 'rolls') rolls.value = await api.get('/maint/rolls');
}
onMounted(load);

const equipment = computed(() => assets.value.filter((a) => a.level !== 'plant'));
const tree = computed(() => {
  const kids = (pid: number | null): any[] => assets.value.filter((a) => a.parent_id === pid).map((a) => ({ ...a, children: kids(a.id) }));
  const flat: any[] = [];
  const walk = (n: any[], depth: number) => n.forEach((x) => { flat.push({ ...x, depth }); walk(x.children, depth + 1); });
  walk(kids(null), 0);
  return flat;
});

/* Breakdown request */
const req = ref<any>(null);
const openReq = () => (req.value = { asset_id: '', title: '', description: '', priority: 'High', type: 'BD', delay_code: 'M', failure_start: new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 16) });
async function submitReq() {
  const r = await api.post('/maint/wo', { ...req.value, failure_start: req.value.type === 'BD' ? new Date(req.value.failure_start + ':00+06:00').toISOString() : undefined });
  toast(`Work order ${r.no} raised`);
  req.value = null;
  tab.value === 'wo' ? load() : (tab.value = 'wo');
}

/* Work order detail */
const wo = ref<any>(null), done = ref<any>({}), assignee = ref('');
async function openWo(x: any) {
  wo.value = await api.get(`/maint/wo/${x.id}`);
  assignee.value = wo.value.assigned_to ?? '';
  done.value = { labour_hours: 2, root_cause: '', action_taken: '', delay_code: wo.value.delay_code ?? 'M', production_loss_mt: 0, failure_end: new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 16), spares: [{ item: '', qty: 1, uom: 'pc', rate: 0 }] };
}
async function act(action: string, body: any = {}) {
  await api.post(`/maint/wo/${wo.value.id}/${action}`, body);
  toast(`Work order ${wo.value.no}: ${action}`);
  await openWo(wo.value);
  load();
}
const complete = () => act('complete', { ...done.value, failure_end: wo.value.type === 'BD' ? new Date(done.value.failure_end + ':00+06:00').toISOString() : undefined, spares: done.value.spares.filter((s: any) => s.item) });
async function genPm() { const r = await api.post('/maint/pm/generate'); toast(r.created.length ? `${r.created.length} PM work order(s) raised` : 'Nothing due — no work orders raised', r.created.length ? 'ok' : 'info'); load(); }

/* New PM plan */
const pmNew = ref<any>(null);
async function savePm() { await api.post('/maint/pm', pmNew.value); toast('PM plan created'); pmNew.value = null; load(); }

/* Rolls */
const roll = ref<any>(null), rollEvents = ref<any[]>([]), rollForm = ref<any>({});
async function openRoll(r: any) { roll.value = r; rollEvents.value = await api.get(`/maint/rolls/${r.id}/events`); rollForm.value = { stand: r.stand ?? '', cut_mm: r.regroove_cut_mm, remarks: '' }; }
async function rollAct(action: string) {
  const r = await api.post(`/maint/rolls/${roll.value.id}/${action}`, rollForm.value);
  toast(`Roll ${r.serial}: ${action}`);
  await load();
  openRoll(rolls.value.find((x) => x.id === r.id) ?? r);
}
async function syncRolls() { const r = await api.post('/maint/rolls/sync'); toast(r.shifts ? `${num(r.tonnage)} MT from ${r.shifts} shift(s) added; ${r.groove_changes} groove change(s)` : 'Roll tonnage already up to date', 'info'); load(); }
const rollTone = (s: string) => (s === 'due_regroove' ? 'warning' : s === 'in_use' ? 'ok' : s === 'scrapped' ? 'cancelled' : 'pending');
</script>

<template>
  <PageHead title="Maintenance" sub="Equipment hierarchy, preventive and breakdown work orders, downtime by delay code, reliability KPIs and the roll shop.">
    <button v-if="canRaise" class="btn-primary" @click="openReq">+ Breakdown / job request</button>
  </PageHead>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[key, l] in TABS" :key="key" :class="['tab whitespace-nowrap', tab === key && 'active']" @click="tab = key">{{ l }}</span></div>

  <template v-if="tab === 'overview' && k">
    <div class="mb-3 flex items-end gap-2"><div><label class="label">Period (days)</label><select v-model.number="days" class="input" @change="load"><option :value="7">7</option><option :value="30">30</option><option :value="90">90</option></select></div><span class="pb-2 text-sm text-slate-500">{{ date(k.from) }} – {{ date(k.to) }}</span></div>
    <div class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
      <Kpi label="Breakdowns" :value="num(k.totals.failures)" :sub="`${num(k.totals.downtime_h, 1)} h down`" />
      <Kpi label="MTBF (plant)" :value="num(k.totals.mtbf_h, 1) + ' h'" sub="operating h between failures" />
      <Kpi label="MTTR" :value="num(k.totals.mttr_h, 2) + ' h'" />
      <Kpi label="Melt line availability" :value="pct(k.totals.melt_line_availability_pct, 2)" :tone="k.totals.melt_line_availability_pct > 98 ? 'ok' : 'warn'" />
      <Kpi label="Mill line availability" :value="pct(k.totals.mill_line_availability_pct, 2)" :tone="k.totals.mill_line_availability_pct > 98 ? 'ok' : 'warn'" />
      <Kpi label="PM compliance" :value="pct(k.totals.pm_compliance_pct)" :tone="k.totals.pm_compliance_pct >= 90 ? 'ok' : 'warn'" :sub="`${k.totals.pm_on_time} of ${k.totals.pm_due} on time`" />
      <Kpi label="Maintenance cost / MT" :value="tk(k.totals.cost_per_mt, 0)" :sub="`${tk(k.totals.cost)} on ${num(k.totals.rebar_mt)} MT`" />
      <Kpi label="Open work orders" :value="num(k.totals.open_wo)" :tone="k.totals.open_bd ? 'bad' : undefined" :sub="`${k.totals.open_bd} breakdown(s)`" />
    </div>
    <div class="grid gap-4 lg:grid-cols-[2fr_1fr]">
      <div class="card overflow-x-auto">
        <div class="card-h">Reliability by equipment</div>
        <table class="tbl">
          <thead><tr><th>Equipment</th><th>Area</th><th>Crit.</th><th class="num">Failures</th><th class="num">Down h</th><th class="num">MTBF h</th><th class="num">MTTR h</th><th class="num">Availability</th><th class="num">Cost</th><th class="num">Loss MT</th></tr></thead>
          <tbody><tr v-for="e in k.equipment.filter((x: any) => x.failures || x.cost)" :key="e.id"><td><b>{{ e.code }}</b> <span class="text-xs text-slate-400">{{ e.name }}</span></td><td>{{ e.area }}</td><td>{{ e.criticality }}</td><td class="num">{{ e.failures }}</td><td class="num">{{ num(e.downtime_h, 2) }}</td><td class="num">{{ num(e.mtbf_h, 1) }}</td><td class="num">{{ num(e.mttr_h, 2) }}</td><td class="num">{{ pct(e.availability_pct, 2) }}</td><td class="num">{{ tk(e.cost) }}</td><td class="num">{{ num(e.loss_mt, 1) }}</td></tr></tbody>
        </table>
      </div>
      <div class="card">
        <div class="card-h">Downtime by delay code</div>
        <div v-if="!k.by_delay_code.length" class="p-4 text-sm text-slate-500">No downtime in the period.</div>
        <div v-for="c in k.by_delay_code" :key="c.code" class="px-4 py-2 text-sm">
          <div class="flex justify-between"><span><b>{{ c.code }}</b> {{ c.label }}</span><span class="tabular-nums">{{ num(c.hours, 1) }} h · {{ c.n }}</span></div>
          <div class="mt-1 h-1.5 rounded bg-slate-100"><div class="h-1.5 rounded bg-molten" :style="{ width: (c.m / k.by_delay_code[0].m) * 100 + '%' }"></div></div>
        </div>
        <div class="border-t border-slate-100 p-4 text-sm text-slate-500">Roll consumption: <b>{{ num(k.totals.roll_kg_per_mt, 2) }} kg/MT</b> (regrooving wear)</div>
      </div>
    </div>
  </template>

  <template v-if="tab === 'wo'">
    <div class="mb-3 flex flex-wrap gap-2">
      <select v-model="woFilter" class="input w-auto" @change="load"><option value="open">Open</option><option value="completed">Completed (awaiting close)</option><option value="closed">Closed</option><option value="cancelled">Cancelled</option><option value="">All</option></select>
      <select v-model="woType" class="input w-auto" @change="load"><option value="">All types</option><option value="BD">Breakdown</option><option value="PM">Preventive</option><option value="CM">Corrective</option></select>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>WO</th><th>Type</th><th>Equipment</th><th>Job</th><th>Priority</th><th>Due / failed</th><th>Assigned</th><th class="num">Down min</th><th class="num">Cost</th><th>Status</th></tr></thead>
        <tbody><tr v-for="x in wos" :key="x.id" class="cursor-pointer" @click="openWo(x)"><td class="font-medium text-navy">{{ x.no }}</td><td>{{ x.type }}</td><td>{{ x.asset_code }}</td><td>{{ x.title }}</td><td><Chip :s="x.priority === 'High' || x.priority === 'Critical' ? 'danger' : 'pending'" :label="x.priority" /></td>
          <td>{{ x.type === 'BD' ? dateTime(x.failure_start) : date(x.due_date) }}</td><td>{{ x.assigned_to ?? '—' }}</td><td class="num">{{ x.downtime_min ? num(x.downtime_min) : '—' }}</td><td class="num">{{ x.labour_cost + x.spares_cost ? tk(x.labour_cost + x.spares_cost) : '—' }}</td><td><Chip :s="x.status" /></td></tr></tbody>
      </table>
      <p v-if="!wos.length" class="p-4 text-sm text-slate-500">No work orders in this view.</p>
    </div>
  </template>

  <template v-if="tab === 'pm'">
    <div class="mb-3 flex gap-2"><button v-if="w" class="btn-primary" @click="genPm">Raise due PM work orders</button><button v-if="w" class="btn-ghost" @click="pmNew = { asset_id: '', task: '', basis: 'time', interval_days: 30, interval_mt: 3000, meter: 'mill_mt', est_hours: 2 }">+ PM plan</button></div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Equipment</th><th>Task</th><th>Basis</th><th class="num">Interval</th><th>Last done</th><th>Progress / due</th><th>Next due</th><th>Open WO</th></tr></thead>
        <tbody><tr v-for="p in pm" :key="p.id"><td><b>{{ p.asset_code }}</b></td><td>{{ p.task }}</td><td>{{ p.basis }}</td><td class="num">{{ p.basis === 'tonnage' ? num(p.interval_mt) + ' MT' : p.interval_days + ' d' }}</td><td>{{ date(p.last_done_date) }}</td>
          <td><template v-if="p.basis === 'tonnage'"><div class="h-1.5 w-28 rounded bg-slate-100"><div class="h-1.5 rounded" :class="p.progress_pct >= 100 ? 'bg-bad' : p.progress_pct >= 90 ? 'bg-warn' : 'bg-ok'" :style="{ width: Math.min(100, p.progress_pct) + '%' }"></div></div><span class="text-xs text-slate-500">{{ num(p.used_mt) }} / {{ num(p.interval_mt) }} MT</span></template><span v-else :class="p.overdue ? 'text-bad' : ''">{{ p.remaining_days }} d</span></td>
          <td :class="p.overdue ? 'font-semibold text-bad' : ''">{{ date(p.due_date) }}</td><td>{{ p.open_wo ?? '—' }}</td></tr></tbody>
      </table>
    </div>
  </template>

  <template v-if="tab === 'assets'">
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Code</th><th>Name</th><th>Level</th><th>Crit.</th><th>Cost centre</th><th>Status</th><th class="num">Open WOs</th></tr></thead>
        <tbody><tr v-for="a in tree" :key="a.id"><td :style="{ paddingLeft: 12 + a.depth * 18 + 'px' }" :class="a.level === 'area' || a.level === 'plant' ? 'font-semibold' : ''">{{ a.code }}</td><td>{{ a.name }}</td><td class="text-xs text-slate-500">{{ a.level }}</td><td>{{ a.criticality }}</td><td>{{ a.cost_center }}</td><td><Chip :s="a.status === 'running' ? 'ok' : 'danger'" :label="a.status" /></td><td class="num">{{ a.open_wo || '' }}</td></tr></tbody>
      </table>
    </div>
  </template>

  <template v-if="tab === 'downtime'">
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Date</th><th>Equipment</th><th>From</th><th>To</th><th class="num">Minutes</th><th>Delay code</th><th class="num">Loss MT</th><th>WO</th><th>Remarks</th></tr></thead>
        <tbody><tr v-for="d in dt" :key="d.id"><td>{{ date(d.date) }}</td><td><b>{{ d.asset_code }}</b></td><td>{{ dateTime(d.start_ts) }}</td><td>{{ dateTime(d.end_ts) }}</td><td class="num">{{ num(d.minutes) }}</td><td>{{ d.delay_code }} · {{ d.delay_label }}</td><td class="num">{{ num(d.production_loss_mt, 1) }}</td><td>{{ d.wo_no ?? '—' }}</td><td class="text-xs">{{ d.remarks }}</td></tr></tbody>
      </table>
      <p v-if="!dt.length" class="p-4 text-sm text-slate-500">No downtime posted in the last 30 days.</p>
    </div>
  </template>

  <template v-if="tab === 'rolls'">
    <div class="mb-3 flex gap-2"><button v-if="w" class="btn-primary" @click="syncRolls">Post mill tonnage to rolls</button><span class="self-center text-sm text-slate-500">{{ rolls.filter((r) => r.status === 'in_use').length }} in stands · {{ rolls.filter((r) => r.status === 'spare').length }} spare · {{ rolls.filter((r) => r.status === 'due_regroove').length }} due regroove</span></div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Serial</th><th>Group</th><th>Stand</th><th class="num">Dia mm</th><th>Life left</th><th class="num">Groove</th><th class="num">MT on groove</th><th class="num">Total MT</th><th class="num">Regrinds</th><th>Status</th></tr></thead>
        <tbody><tr v-for="r in rolls" :key="r.id" class="cursor-pointer" @click="openRoll(r)"><td class="font-medium text-navy">{{ r.serial }}</td><td>{{ r.stand_group }}</td><td>{{ r.stand ?? '—' }}</td><td class="num">{{ num(r.current_dia_mm, 1) }}</td>
          <td><div class="h-1.5 w-24 rounded bg-slate-100"><div class="h-1.5 rounded" :class="r.life_left_pct < 20 ? 'bg-bad' : 'bg-ok'" :style="{ width: Math.max(0, r.life_left_pct) + '%' }"></div></div></td>
          <td class="num">{{ r.current_groove }}/{{ r.grooves }}</td><td class="num">{{ num(r.groove_mt) }} <span class="text-xs text-slate-400">/ {{ num(r.groove_life_mt) }}</span></td><td class="num">{{ num(r.total_mt) }}</td><td class="num">{{ r.regrinds }}</td><td><Chip :s="rollTone(r.status)" :label="human(r.status)" /></td></tr></tbody>
      </table>
    </div>
  </template>

  <Register v-if="tab === 'lifting'" reg="maint_lifting" />

  <!-- Request modal -->
  <Modal v-if="req" title="Breakdown / job request" @close="req = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Equipment</label><select v-model.number="req.asset_id" class="input"><option value="">— select —</option><option v-for="a in equipment" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></div>
      <div><label class="label">Type</label><select v-model="req.type" class="input"><option value="BD">Breakdown</option><option value="CM">Corrective (no stoppage)</option></select></div>
      <div><label class="label">Priority</label><select v-model="req.priority" class="input"><option>Critical</option><option>High</option><option>Medium</option><option>Low</option></select></div>
      <template v-if="req.type === 'BD'">
        <div><label class="label">Failed at</label><input v-model="req.failure_start" type="datetime-local" class="input" /></div>
        <div><label class="label">Delay code</label><select v-model="req.delay_code" class="input"><option v-for="(l, c) in codes" :key="c" :value="c">{{ c }} · {{ l }}</option></select></div>
      </template>
      <div class="col-span-2"><label class="label">Problem</label><input v-model="req.title" class="input" /></div>
      <div class="col-span-2"><label class="label">Details</label><textarea v-model="req.description" class="input" rows="2"></textarea></div>
    </div>
    <template #footer><button class="btn-ghost" @click="req = null">Cancel</button><button class="btn-primary" :disabled="!req.asset_id || !req.title" @click="submitReq">Raise work order</button></template>
  </Modal>

  <!-- WO modal -->
  <Modal v-if="wo" :title="`${wo.no} · ${wo.asset_code}`" wide @close="wo = null">
    <div class="grid gap-3 text-sm md:grid-cols-3">
      <div><span class="text-slate-500">Job</span><div class="font-medium">{{ wo.title }}</div><div class="text-xs text-slate-500">{{ wo.description }}</div></div>
      <div><span class="text-slate-500">Type / priority</span><div>{{ wo.type }} · {{ wo.priority }} · <Chip :s="wo.status" /></div><div class="text-xs text-slate-500">Raised by {{ wo.requested_by }} {{ dateTime(wo.requested_at) }}</div></div>
      <div v-if="wo.type === 'BD'"><span class="text-slate-500">Failure</span><div>{{ dateTime(wo.failure_start) }} → {{ dateTime(wo.failure_end) }}</div><div v-if="wo.downtime_min" class="text-xs">{{ num(wo.downtime_min) }} min · {{ wo.delay_code }}</div></div>
    </div>
    <div v-if="wo.root_cause || wo.action_taken" class="mt-3 rounded-lg bg-slate-50 p-3 text-sm"><b>Root cause:</b> {{ wo.root_cause ?? '—' }}<br /><b>Action:</b> {{ wo.action_taken ?? '—' }}<br /><b>Labour:</b> {{ wo.labour_hours }} h ({{ tk(wo.labour_cost) }}) · <b>Spares:</b> {{ tk(wo.spares_cost) }}
      <div v-for="s in wo.spares" :key="s.id" class="text-xs text-slate-500">• {{ s.item }} × {{ s.qty }} {{ s.uom }} @ {{ tk(s.rate) }}</div></div>
    <div v-if="w && ['open', 'assigned'].includes(wo.status)" class="mt-4 flex flex-wrap items-end gap-2">
      <div><label class="label">Assign to</label><input v-model="assignee" class="input" list="techs" /><datalist id="techs"><option>Mech team A (Rafiq)</option><option>Mech team B (Sohel)</option><option>Elec team (Anwar)</option><option>Hydraulics (Delwar)</option><option>Instrumentation (Tania)</option></datalist></div>
      <button class="btn-ghost" @click="act('assign', { assigned_to: assignee })">Assign</button><button class="btn-navy" @click="act('start')">Start job</button>
      <button class="btn-ghost text-bad" @click="act('cancel', { reason: 'Duplicate / not required' })">Cancel</button>
    </div>
    <div v-if="w && ['open', 'assigned', 'in_progress'].includes(wo.status)" class="mt-4 rounded-lg border border-slate-200 p-3">
      <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Complete the job</div>
      <div class="grid grid-cols-2 gap-2 md:grid-cols-4">
        <div v-if="wo.type === 'BD'"><label class="label">Restored at</label><input v-model="done.failure_end" type="datetime-local" class="input" /></div>
        <div><label class="label">Labour hours</label><input v-model.number="done.labour_hours" type="number" step="0.5" class="input" /></div>
        <div v-if="wo.type === 'BD'"><label class="label">Delay code</label><select v-model="done.delay_code" class="input"><option v-for="(l, c) in codes" :key="c" :value="c">{{ c }}</option></select></div>
        <div v-if="wo.type === 'BD'"><label class="label">Production loss MT</label><input v-model.number="done.production_loss_mt" type="number" class="input" /></div>
        <div class="col-span-2"><label class="label">Root cause{{ wo.type === 'BD' ? ' *' : '' }}</label><input v-model="done.root_cause" class="input" /></div>
        <div class="col-span-2"><label class="label">Action taken</label><input v-model="done.action_taken" class="input" /></div>
      </div>
      <div class="mt-2 text-xs font-semibold text-slate-500">Spares used</div>
      <div v-for="(s, i) in done.spares" :key="i" class="mt-1 flex gap-1"><input v-model="s.item" class="input" placeholder="Item" /><input v-model.number="s.qty" type="number" class="input w-20" /><input v-model="s.uom" class="input w-16" /><input v-model.number="s.rate" type="number" class="input w-28" placeholder="Rate" /></div>
      <button class="btn-ghost btn-sm mt-1" @click="done.spares.push({ item: '', qty: 1, uom: 'pc', rate: 0 })">+ spare</button>
      <div class="mt-3 text-right"><button class="btn-ok" @click="complete">Complete</button></div>
    </div>
    <div v-if="wo.status === 'completed' && canRaise" class="mt-4 flex items-center justify-between rounded-lg bg-ok/5 p-3 text-sm">
      <span>Completed by {{ wo.completed_by }}. The area owner (someone else) accepts and closes the job.</span><button class="btn-ok" @click="act('close')">Accept & close</button>
    </div>
  </Modal>

  <Modal v-if="pmNew" title="New preventive maintenance plan" @close="pmNew = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Equipment</label><select v-model.number="pmNew.asset_id" class="input"><option value="">— select —</option><option v-for="a in equipment" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></div>
      <div class="col-span-2"><label class="label">Task</label><input v-model="pmNew.task" class="input" /></div>
      <div><label class="label">Basis</label><select v-model="pmNew.basis" class="input"><option value="time">Time</option><option value="tonnage">Tonnage</option></select></div>
      <div v-if="pmNew.basis === 'time'"><label class="label">Every (days)</label><input v-model.number="pmNew.interval_days" type="number" class="input" /></div>
      <template v-else><div><label class="label">Every (MT)</label><input v-model.number="pmNew.interval_mt" type="number" class="input" /></div><div><label class="label">Counter</label><select v-model="pmNew.meter" class="input"><option value="mill_mt">Rebar rolled (mill)</option><option value="melt_mt">Liquid steel (melt)</option></select></div></template>
      <div><label class="label">Est. hours</label><input v-model.number="pmNew.est_hours" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="pmNew = null">Cancel</button><button class="btn-primary" @click="savePm">Create plan</button></template>
  </Modal>

  <Modal v-if="roll" :title="`Roll ${roll.serial}`" wide @close="roll = null">
    <div class="grid gap-2 text-sm md:grid-cols-4">
      <div><span class="text-slate-500">Group / material</span><div>{{ roll.stand_group }} · {{ roll.material }}</div></div>
      <div><span class="text-slate-500">Diameter</span><div>{{ num(roll.current_dia_mm, 1) }} mm (new {{ roll.new_dia_mm }}, scrap {{ roll.scrap_dia_mm }})</div></div>
      <div><span class="text-slate-500">Grooves</span><div>{{ roll.current_groove }} of {{ roll.grooves }} · {{ num(roll.groove_life_mt) }} MT life each</div></div>
      <div><span class="text-slate-500">Status</span><div><Chip :s="rollTone(roll.status)" :label="human(roll.status)" /> {{ roll.stand }}</div></div>
    </div>
    <div v-if="w && roll.status !== 'scrapped'" class="mt-3 flex flex-wrap items-end gap-2">
      <template v-if="roll.status === 'spare'"><div><label class="label">Stand</label><input v-model="rollForm.stand" class="input w-24" placeholder="F3" /></div><button class="btn-navy" @click="rollAct('assign')">Fit in stand</button></template>
      <button v-if="roll.stand" class="btn-ghost" @click="rollAct('unassign')">Remove from stand</button>
      <template v-if="!roll.stand || roll.status !== 'in_use'"><div><label class="label">Cut mm</label><input v-model.number="rollForm.cut_mm" type="number" step="0.5" class="input w-24" /></div><button class="btn-primary" @click="rollAct('regroove')">Regroove</button></template>
      <div><label class="label">Scrap reason</label><input v-model="rollForm.remarks" class="input" /></div><button class="btn-bad" @click="rollAct('scrap')">Scrap out</button>
    </div>
    <table class="tbl mt-3 text-xs"><thead><tr><th>Date</th><th>Event</th><th>Stand</th><th class="num">Groove</th><th class="num">MT</th><th class="num">Dia</th><th>Remarks</th></tr></thead>
      <tbody><tr v-for="e in rollEvents" :key="e.id"><td>{{ date(e.date) }}</td><td>{{ human(e.event) }}</td><td>{{ e.stand ?? '—' }}</td><td class="num">{{ e.groove }}</td><td class="num">{{ num(e.tonnage) }}</td><td class="num">{{ e.dia_before ? `${e.dia_before} → ${e.dia_after ?? '✕'}` : '' }}</td><td>{{ e.remarks }}</td></tr></tbody></table>
  </Modal>
</template>
