<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, date, dateTime, human, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';
import BarChart from '../../components/BarChart.vue';

type Tab = 'pipeline' | 'complaints' | 'campaigns' | 'nps' | 'prices';
const route = useRoute();
const tab = ref<Tab>(((route.query.tab as string) || 'pipeline') as Tab);
const k = ref<any>(null);
const leads = ref<any[]>([]);
const board = ref<any>(null);
const q = ref('');
const STAGES = ['lead', 'site_visit', 'quotation', 'negotiation', 'won', 'lost'];
const STAGE_LABEL: Record<string, string> = { lead: 'Lead', site_visit: 'Site visit', quotation: 'Quotation', negotiation: 'Negotiation', won: 'Won', lost: 'Lost' };
const w = computed(() => can('crm', 'w'));

async function load() {
  [k.value, leads.value] = await Promise.all([api.get('/crm/kpis'), api.get(`/crm/leads${q.value ? '?q=' + encodeURIComponent(q.value) : ''}`)]);
  if (tab.value === 'prices') board.value = await api.get('/crm/price-board');
}
onMounted(load);
const byStage = (s: string) => leads.value.filter((l) => l.stage === s);
const stageMt = (s: string) => byStage(s).reduce((a, l) => a + (l.est_rebar_mt || 0), 0);
async function setTab(t: Tab) { tab.value = t; if (t === 'prices' && !board.value) board.value = await api.get('/crm/price-board'); }

/* Lead detail / move */
const lead = ref<any>(null);
const move = ref<{ to: string; reason: string; quoted_price: any; customer_id: any } | null>(null);
const note = ref('');
async function open(l: any) { lead.value = await api.get(`/crm/leads/${l.id}`); move.value = null; note.value = ''; }
async function doMove() {
  await api.post(`/crm/leads/${lead.value.id}/stage`, move.value);
  toast(`${lead.value.no} → ${STAGE_LABEL[move.value!.to]}`);
  await open(lead.value); await load();
}
async function addNote() {
  if (!note.value.trim()) return;
  await api.post(`/crm/leads/${lead.value.id}/note`, { text: note.value, kind: 'note' });
  note.value = ''; await open(lead.value);
}
async function saveLead() {
  const { id, name, est_rebar_mt, consultant, contractor, competitor, competitor_price, expected_close, notes } = lead.value;
  await api.put(`/crm/leads/${id}`, { name, est_rebar_mt, consultant, contractor, competitor, competitor_price, expected_close, notes });
  toast('Lead saved'); await load();
}
const nl = ref<any>(null);
async function createLead() {
  const r = await api.post('/crm/leads', nl.value);
  toast(`Lead ${r.no} created`); nl.value = null; await load();
}
/* Drag & drop between stages */
const drag = ref<any>(null);
function drop(to: string) {
  const l = drag.value; drag.value = null;
  if (!l || l.stage === to || !w.value) return;
  open(l).then(() => (move.value = { to, reason: '', quoted_price: l.quoted_price ?? '', customer_id: '' }));
}
const npsChart = computed(() => (k.value?.npsTrend ?? []).map((x: any) => ({ ...x, nps: x.nps ?? 0 })));
</script>

<template>
  <PageHead title="CRM, Marketing & After-Sales" sub="Project pipeline, campaigns, complaints with SLA, NPS and the market price survey.">
    <button v-if="w && tab === 'pipeline'" class="btn-primary" @click="nl = { name: '', est_rebar_mt: '', zone: '', district: '', consultant: '', contractor: '', competitor: '' }">+ New lead</button>
  </PageHead>
  <div v-if="k" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-6">
    <Kpi label="Open pipeline" :value="`${num(k.open_mt)} MT`" :sub="`weighted ${num(k.weighted_mt)} MT`" />
    <Kpi label="Win rate" :value="pct(k.win_rate)" />
    <Kpi label="Open complaints" :value="num(k.complaints.open)" :tone="k.complaints.open ? 'warn' : 'ok'" />
    <Kpi label="Past SLA" :value="num(k.complaints.overdue)" :tone="k.complaints.overdue ? 'bad' : 'ok'" />
    <Kpi label="Resolved within SLA" :value="pct(k.complaints.within_sla_pct)" :sub="`avg ${num(k.complaints.avg_resolution_days, 1)} days`" />
    <Kpi label="NPS" :value="k.nps == null ? '—' : num(k.nps)" :tone="k.nps >= 30 ? 'ok' : k.nps >= 0 ? 'warn' : 'bad'" :sub="`${num(k.responses)} responses`" />
  </div>
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="t in (['pipeline', 'complaints', 'campaigns', 'nps', 'prices'] as Tab[])" :key="t" :class="['tab whitespace-nowrap', tab === t && 'active']" @click="setTab(t)">
      {{ { pipeline: 'Project pipeline', complaints: 'Complaints', campaigns: 'Campaigns', nps: 'NPS surveys', prices: 'Market prices' }[t] }}
    </span>
  </div>

  <!-- Kanban -->
  <div v-if="tab === 'pipeline'">
    <div class="mb-3 flex gap-2"><input v-model="q" class="input w-64" placeholder="Search project, contractor…" @keyup.enter="load" /><button class="btn-ghost" @click="load">Search</button></div>
    <div class="flex gap-3 overflow-x-auto pb-3">
      <div v-for="s in STAGES" :key="s" class="w-64 shrink-0 rounded-xl bg-slate-100 p-2" @dragover.prevent @drop="drop(s)">
        <div class="mb-2 flex items-center justify-between px-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">
          <span>{{ STAGE_LABEL[s] }} · {{ byStage(s).length }}</span><span class="tabular-nums">{{ num(stageMt(s)) }} MT</span>
        </div>
        <div v-for="l in byStage(s)" :key="l.id" class="mb-2 cursor-pointer rounded-lg border border-slate-200 bg-white p-2.5 text-sm shadow-sm hover:border-molten" :draggable="w" @dragstart="drag = l" @click="open(l)">
          <div class="font-medium text-navy">{{ l.name }}</div>
          <div class="mt-0.5 text-xs text-slate-500">{{ l.district || l.location || '—' }} · {{ l.contractor || 'contractor ?' }}</div>
          <div class="mt-1.5 flex items-center justify-between text-xs">
            <span class="chip bg-navy/8 text-navy">{{ num(l.est_rebar_mt) }} MT</span>
            <span v-if="l.competitor" class="text-slate-400">vs {{ l.competitor }}</span>
          </div>
        </div>
        <div v-if="!byStage(s).length" class="px-1 py-4 text-center text-xs text-slate-400">No leads</div>
      </div>
    </div>
    <p class="text-xs text-slate-400">Drag a card to another stage, or open it to move it. Lost needs a reason; quotation needs a price.</p>
  </div>

  <Register v-else-if="tab === 'complaints'" reg="crm_complaints" @changed="load" />

  <div v-else-if="tab === 'campaigns'">
    <div v-if="k?.campaigns.length" class="card mb-4 overflow-x-auto">
      <div class="card-h">Campaign return</div>
      <table class="tbl">
        <thead><tr><th>Campaign</th><th>Type</th><th>Date</th><th class="num">Cost</th><th class="num">Attendees</th><th class="num">Leads</th><th class="num">Cost / lead</th><th class="num">Weighted MT</th><th class="num">Won MT</th></tr></thead>
        <tbody><tr v-for="c in k.campaigns" :key="c.id"><td>{{ c.name }}</td><td>{{ c.type }}</td><td>{{ date(c.date) }}</td><td class="num">{{ tk(c.cost) }}</td><td class="num">{{ num(c.attendees) }}</td><td class="num">{{ num(c.leads) }}</td><td class="num">{{ tk(c.cost_per_lead) }}</td><td class="num">{{ num(c.weighted_mt) }}</td><td class="num">{{ num(c.won_mt) }}</td></tr></tbody>
      </table>
    </div>
    <Register reg="crm_campaigns" @changed="load" />
  </div>

  <div v-else-if="tab === 'nps'">
    <div class="card mb-4 p-4"><div class="mb-2 text-sm font-semibold text-navy">NPS by month</div><BarChart v-if="npsChart.length" :data="npsChart" x-key="month" :series="[{ key: 'nps', label: 'NPS', color: '#1e9e5a' }]" :height="180" /><div v-else class="py-6 text-center text-sm text-slate-400">No surveys yet.</div></div>
    <Register reg="crm_nps" @changed="load" />
  </div>

  <div v-else-if="tab === 'prices'">
    <div v-if="board" class="mb-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      <div v-for="m in board.markets" :key="m.market + m.size_mm" class="card p-4">
        <div class="flex items-baseline justify-between"><div class="font-semibold text-navy">{{ m.market }} · {{ m.size_mm }} mm</div><div class="text-xs text-slate-400">{{ date(m.date) }}</div></div>
        <div class="mt-1 text-sm">Ours {{ tk(m.ours) }} · competitors avg {{ tk(m.competitor_avg) }}
          <span v-if="m.gap != null" :class="['ml-1 font-semibold', m.gap > 0 ? 'text-amber-600' : 'text-ok']">({{ m.gap > 0 ? '+' : '' }}{{ num(m.gap) }})</span></div>
        <div class="mt-2 space-y-1"><div v-for="b in m.brands" :key="b.brand" class="flex justify-between text-xs"><span>{{ b.brand }}</span><span class="tabular-nums">{{ tk(b.price) }}</span></div></div>
      </div>
      <div v-if="!board.markets.length" class="card p-8 text-center text-slate-400">No survey data.</div>
    </div>
    <Register reg="crm_price_survey" @changed="() => { board = null; setTab('prices'); }" />
  </div>

  <!-- New lead -->
  <Modal v-if="nl" title="New project lead" @close="nl = null">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="sm:col-span-2"><label class="label">Project *</label><input v-model="nl.name" class="input" /></div>
      <div><label class="label">Developer / owner</label><input v-model="nl.developer" class="input" /></div>
      <div><label class="label">Estimated rebar (MT)</label><input v-model="nl.est_rebar_mt" type="number" class="input" /></div>
      <div><label class="label">Zone</label><select v-model="nl.zone" class="input"><option value="">—</option><option v-for="z in store.meta?.zones" :key="z.code" :value="z.code">{{ z.name }}</option></select></div>
      <div><label class="label">District / location</label><input v-model="nl.district" class="input" /></div>
      <div><label class="label">Consultant</label><input v-model="nl.consultant" class="input" /></div>
      <div><label class="label">Contractor</label><input v-model="nl.contractor" class="input" /></div>
      <div><label class="label">Competitor supplying</label><input v-model="nl.competitor" class="input" /></div>
      <div><label class="label">Expected close</label><input v-model="nl.expected_close" type="date" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="nl = null">Cancel</button><button class="btn-primary" @click="createLead">Create</button></template>
  </Modal>

  <!-- Lead detail -->
  <Modal v-if="lead" :title="`${lead.no} · ${lead.name}`" wide @close="lead = null">
    <div class="mb-3 flex flex-wrap items-center gap-2 text-sm"><span class="chip bg-molten/10 text-molten">{{ STAGE_LABEL[lead.stage] }}</span><span class="text-slate-500">probability {{ num(lead.probability) }}%</span>
      <span v-if="lead.quoted_price" class="text-slate-500">· quoted {{ tk(lead.quoted_price) }}/MT</span><span v-if="lead.customer_name" class="text-slate-500">· account {{ lead.customer_name }}</span><span v-if="lead.lost_reason" class="text-bad">· {{ lead.lost_reason }}</span></div>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div><label class="label">Estimated rebar (MT)</label><input v-model="lead.est_rebar_mt" type="number" class="input" :disabled="!w" /></div>
      <div><label class="label">Consultant</label><input v-model="lead.consultant" class="input" :disabled="!w" /></div>
      <div><label class="label">Contractor</label><input v-model="lead.contractor" class="input" :disabled="!w" /></div>
      <div><label class="label">Competitor</label><input v-model="lead.competitor" class="input" :disabled="!w" /></div>
      <div><label class="label">Competitor price / MT</label><input v-model="lead.competitor_price" type="number" class="input" :disabled="!w" /></div>
      <div><label class="label">Expected close</label><input v-model="lead.expected_close" type="date" class="input" :disabled="!w" /></div>
    </div>
    <div v-if="w && lead.next.length" class="mt-4 rounded-lg bg-slate-50 p-3">
      <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Move to</div>
      <div class="flex flex-wrap gap-2"><button v-for="s in lead.next" :key="s" :class="['btn-sm', move?.to === s ? 'btn-navy' : 'btn-ghost']" @click="move = { to: s, reason: '', quoted_price: lead.quoted_price ?? '', customer_id: '' }">{{ STAGE_LABEL[s] }}</button></div>
      <div v-if="move" class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div v-if="['quotation', 'negotiation'].includes(move.to)"><label class="label">Quoted price / MT</label><input v-model="move.quoted_price" type="number" class="input" /></div>
        <div v-if="move.to === 'lost'" class="sm:col-span-2"><label class="label">Reason lost *</label><input v-model="move.reason" class="input" placeholder="Price, competitor, project shelved…" /></div>
        <div v-if="move.to === 'won'" class="sm:col-span-2"><label class="label">Customer account (optional)</label><select v-model="move.customer_id" class="input"><option value="">—</option><option v-for="c in store.meta?.customers" :key="c.id" :value="c.id">{{ c.code }} · {{ c.name }}</option></select></div>
        <div class="flex items-end"><button class="btn-primary" @click="doMove">Confirm → {{ STAGE_LABEL[move.to] }}</button></div>
      </div>
    </div>
    <div class="mt-4">
      <div class="mb-1 text-xs font-semibold text-slate-500 uppercase">Activity</div>
      <div v-if="w" class="mb-2 flex gap-2"><input v-model="note" class="input" placeholder="Log a call, visit or note…" @keyup.enter="addNote" /><button class="btn-ghost" @click="addNote">Add</button></div>
      <ul class="max-h-56 space-y-1 overflow-y-auto text-sm"><li v-for="a in lead.activities" :key="a.id" class="flex gap-2"><span class="w-32 shrink-0 text-xs text-slate-400">{{ dateTime(a.ts) }}</span><span class="text-slate-500">{{ human(a.kind) }}</span><span>{{ a.text }}</span><span class="ml-auto text-xs text-slate-400">{{ a.by }}</span></li></ul>
    </div>
    <template #footer><button class="btn-ghost" @click="lead = null">Close</button><button v-if="w" class="btn-primary" @click="saveLead">Save</button></template>
  </Modal>
</template>
