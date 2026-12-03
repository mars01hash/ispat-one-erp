<script setup lang="ts">
// Module 24 — fixed-asset register, monthly depreciation run, disposals and CWIP capex projects.
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { t } from '../../i18n';
import { num, tk, tkShort, date, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Attachments from './Attachments.vue';

const tab = ref<'register' | 'runs' | 'capex'>('register');
const w = can('assets', 'w');
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const s = ref<any>(null);
const assets = ref<any[]>([]);
const runs = ref<any[]>([]);
const projects = ref<any[]>([]);
const cats = ref<any[]>([]);
const q = ref('');
const cat = ref('');
const showDisposed = ref(false);
const sel = ref<any>(null);
const form = ref<any>(null);
const disp = ref<any>(null);
const proj = ref<any>(null);
const cost = ref<any>(null);
const runP = ref('');
async function load() {
  [s.value, assets.value, runs.value, projects.value, cats.value] = await Promise.all([api.get('/fa/summary'), api.get('/fa/assets'), api.get('/fa/runs'), api.get('/fa/projects'), api.get('/fa/categories')]);
  runP.value = s.value.next_period;
}
onMounted(load);
const rows = computed(() => assets.value.filter((a) => (showDisposed.value || a.status === 'active') && (!cat.value || a.category_code === cat.value) && (!q.value || `${a.no} ${a.name} ${a.location} ${a.custodian}`.toLowerCase().includes(q.value.toLowerCase()))));
async function open(a: any) { sel.value = await api.get(`/fa/assets/${a.id}`); }
async function createAsset() { const r = await api.post('/fa/assets', form.value); toast(`${r.no} capitalised`); form.value = null; load(); }
async function run() { const r = await api.post('/fa/runs', { period: runP.value }); toast(`Depreciation ${r.period}: ${tk(r.total)} on ${r.assets} assets`); load(); }
async function dispose() { const r = await api.post(`/fa/assets/${disp.value.id}/dispose`, disp.value); toast(`${r.no} disposed · ${r.gain >= 0 ? 'gain' : 'loss'} ${tk(Math.abs(r.gain))}`); disp.value = null; sel.value = null; load(); }
async function saveProject() { const r = await api.post('/fa/projects', proj.value); toast(`${r.no} opened`); proj.value = null; load(); }
async function addCost() { await api.post(`/fa/projects/${cost.value.id}/costs`, cost.value); toast('Cost booked to CWIP'); cost.value = null; load(); }
async function capitalise(p: any) {
  if (!confirm(`Capitalise ${p.name} (${tk(p.spent)}) as a fixed asset today?`)) return;
  const r = await api.post(`/fa/projects/${p.id}/capitalise`, { date: today() }); toast(`Capitalised as ${r.no}`); load();
}
</script>

<template>
  <PageHead :title="t('Fixed assets')" sub="Asset register with custodians and locations, straight-line / reducing-balance depreciation posted monthly to the ledger (Dr 5400 / Cr 1650), disposals with gain or loss, and capex projects through CWIP.">
    <button v-if="w" class="btn-primary" @click="form = { name: '', category_id: cats[0]?.id, location: '', custodian: '', cost: null, salvage: 0, acquired_on: today(), funding: 'payable' }">+ Asset</button>
  </PageHead>
  <div v-if="s" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
    <Kpi label="Assets in use" :value="num(s.count)" />
    <Kpi label="Gross cost" :value="tkShort(s.cost)" />
    <Kpi label="Net book value" :value="tkShort(s.nbv)" />
    <Kpi label="Depreciation / month" :value="tkShort(s.monthly)" :sub="s.last_run ? `last run ${s.last_run.period}` : 'never run'" />
    <Kpi label="Capital work-in-progress" :value="tkShort(s.cwip)" />
  </div>
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'register' && 'active']" @click="tab = 'register'">Asset register</span>
    <span :class="['tab', tab === 'runs' && 'active']" @click="tab = 'runs'">Depreciation</span>
    <span :class="['tab', tab === 'capex' && 'active']" @click="tab = 'capex'">Capex projects (CWIP)</span>
  </div>

  <template v-if="tab === 'register'">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <input v-model="q" class="input w-60" placeholder="Search name, tag, location, custodian" />
      <select v-model="cat" class="input w-auto"><option value="">All categories</option><option v-for="c in cats" :key="c.code" :value="c.code">{{ c.name }}</option></select>
      <label class="flex items-center gap-1 text-sm text-slate-600"><input v-model="showDisposed" type="checkbox" /> show disposed</label>
    </div>
    <div class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Asset</th><th>Category</th><th>Location</th><th>Custodian</th><th>Acquired</th><th>Method</th><th class="num">Cost</th><th class="num">Accum. dep.</th><th class="num">NBV</th><th class="num">Monthly</th><th>Status</th></tr></thead>
        <tbody>
          <tr v-for="a in rows" :key="a.id" class="cursor-pointer" @click="open(a)">
            <td><div class="font-medium text-navy">{{ a.name }}</div><div class="text-xs text-slate-400">{{ a.no }}</div></td><td class="text-xs">{{ a.category }}</td><td class="text-xs">{{ a.location }}</td><td class="text-xs">{{ a.custodian }}</td>
            <td>{{ date(a.acquired_on) }}</td><td class="text-xs">{{ a.method === 'RB' ? `RB ${a.rb_rate_pct}%` : a.method === 'SL' ? `SL ${a.life_months / 12} y` : '—' }}</td>
            <td class="num">{{ tk(a.cost) }}</td><td class="num">{{ tk(a.accumulated) }}</td><td class="num font-medium">{{ tk(a.nbv) }}</td><td class="num">{{ tk(a.monthly) }}</td><td><Chip :s="a.status === 'active' ? 'ok' : 'cancelled'" :label="a.status" /></td>
          </tr>
          <tr v-if="!rows.length"><td colspan="11" class="py-8 text-center text-slate-400">No assets match.</td></tr>
        </tbody>
      </table>
    </div>
    <div v-if="s?.by_category.length" class="card mt-4 overflow-x-auto">
      <div class="card-h">Schedule by category</div>
      <table class="tbl"><thead><tr><th>Category</th><th class="num">Assets</th><th class="num">Cost</th><th class="num">Accumulated</th><th class="num">NBV</th><th class="num">Monthly dep.</th></tr></thead>
        <tbody><tr v-for="c in s.by_category" :key="c.category"><td>{{ c.category }}</td><td class="num">{{ c.n }}</td><td class="num">{{ tk(c.cost) }}</td><td class="num">{{ tk(c.accumulated) }}</td><td class="num">{{ tk(c.nbv) }}</td><td class="num">{{ tk(c.monthly) }}</td></tr></tbody>
      </table>
    </div>
  </template>

  <template v-else-if="tab === 'runs'">
    <div v-if="w" class="mb-3 flex items-end gap-2">
      <div><label class="label">Run depreciation for</label><input v-model="runP" type="month" class="input" /></div>
      <button class="btn-primary" @click="run">Run & post</button>
      <span class="pb-2 text-xs text-slate-500">One run per month, in order; posted on the last day of the month (the month must be open). Assets start depreciating the month after capitalisation.</span>
    </div>
    <div class="card max-w-3xl overflow-x-auto">
      <table class="tbl"><thead><tr><th>Period</th><th class="num">Assets</th><th class="num">Depreciation</th><th>Journal</th><th>Run by</th></tr></thead>
        <tbody>
          <tr v-for="r in runs" :key="r.id"><td class="font-medium">{{ r.period }}</td><td class="num">{{ r.assets }}</td><td class="num">{{ tk(r.total) }}</td><td><RouterLink v-if="r.journal_no" :to="`/gl/journals?ref_type=FA-DEP`" class="text-xs text-navy hover:text-molten">{{ r.journal_no }}</RouterLink></td><td class="text-xs">{{ r.run_by }}</td></tr>
          <tr v-if="!runs.length"><td colspan="5" class="py-8 text-center text-slate-400">No depreciation runs yet.</td></tr>
        </tbody>
      </table>
    </div>
  </template>

  <template v-else>
    <div v-if="w" class="mb-3 flex justify-end"><button class="btn-primary" @click="proj = { name: '', budget: null, category_id: cats[0]?.id, location: '', start_date: today(), target_date: '', owner: '' }">+ Capex project</button></div>
    <div class="grid gap-4 lg:grid-cols-2">
      <div v-for="p in projects" :key="p.id" class="card p-4">
        <div class="flex items-start justify-between gap-2">
          <div><div class="font-semibold text-navy">{{ p.name }}</div><div class="text-xs text-slate-500">{{ p.no }} · {{ p.category }} · {{ p.location }} · owner {{ p.owner }}</div></div>
          <Chip :s="p.status === 'capitalised' ? 'completed' : 'pending'" :label="p.status" />
        </div>
        <div class="mt-3 flex items-baseline justify-between text-sm"><span>Spent {{ tk(p.spent) }} of {{ tk(p.budget) }}</span><span :class="p.used_pct > 100 ? 'font-semibold text-bad' : 'text-slate-500'">{{ pct(p.used_pct, 0) }}</span></div>
        <div class="mt-1 h-2 rounded bg-slate-100"><div class="h-2 rounded" :class="p.used_pct > 100 ? 'bg-bad' : 'bg-molten'" :style="{ width: Math.min(100, p.used_pct ?? 0) + '%' }" /></div>
        <table class="tbl mt-3"><tbody><tr v-for="c in p.costs" :key="c.id"><td class="text-xs">{{ date(c.date) }}</td><td class="text-xs">{{ c.description }}<div class="text-slate-400">{{ c.vendor }}</div></td><td class="num">{{ tk(c.amount) }}</td></tr></tbody></table>
        <div class="mt-3 flex gap-2 text-xs">
          <span v-if="p.asset_no" class="text-slate-500">Capitalised {{ date(p.capitalised_on) }} as {{ p.asset_no }}</span>
          <template v-else-if="w"><button class="btn-ghost btn-sm" @click="cost = { id: p.id, date: today(), description: '', vendor: '', amount: null, funding: 'payable' }">+ Cost</button><button class="btn-ok btn-sm" :disabled="!p.spent" @click="capitalise(p)">Capitalise</button></template>
        </div>
      </div>
      <div v-if="!projects.length" class="card p-8 text-center text-slate-400">No capex projects.</div>
    </div>
  </template>

  <Modal v-if="sel" :title="`${sel.no} · ${sel.name}`" wide @close="sel = null">
    <div class="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
      <div><div class="label">Category</div>{{ sel.category }}</div><div><div class="label">Location</div>{{ sel.location }}</div><div><div class="label">Custodian</div>{{ sel.custodian }}</div><div><div class="label">Tag</div>{{ sel.tag }}</div>
      <div><div class="label">Cost</div>{{ tk(sel.cost) }}</div><div><div class="label">Salvage</div>{{ tk(sel.salvage) }}</div><div><div class="label">Accumulated</div>{{ tk(sel.accumulated) }}</div><div><div class="label">NBV</div><b>{{ tk(sel.nbv) }}</b></div>
    </div>
    <div v-if="sel.status === 'disposed'" class="mt-3 text-sm text-slate-600">Disposed {{ date(sel.disposed_on) }} for {{ tk(sel.proceeds) }} — {{ sel.disposal_reason }}</div>
    <div class="label mt-4">Depreciation history (brought forward {{ tk(sel.opening_accum) }})</div>
    <div class="flex flex-wrap gap-2 text-xs"><span v-for="h in sel.history" :key="h.period" class="chip bg-navy/8 text-navy">{{ h.period }} · {{ tk(h.amount) }}</span><span v-if="!sel.history.length" class="text-slate-400">none posted yet</span></div>
    <Attachments entity="fa_assets" :entity-id="sel.id" module="assets" />
    <template #footer>
      <button v-if="w && sel.status === 'active'" class="btn-bad mr-auto" @click="disp = { id: sel.id, date: today(), proceeds: 0, reason: '' }">Dispose…</button>
      <button class="btn-ghost" @click="sel = null">Close</button>
    </template>
  </Modal>

  <Modal v-if="disp" title="Dispose asset" @close="disp = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div><label class="label">Date</label><input v-model="disp.date" type="date" class="input" /></div>
      <div><label class="label">Sale proceeds</label><input v-model.number="disp.proceeds" type="number" class="input" /></div>
      <div class="sm:col-span-2"><label class="label">Reason</label><input v-model="disp.reason" class="input" /></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">Posts Dr bank (proceeds) + Dr accumulated depreciation / Cr cost, with the difference to gain (4510) or loss (5820).</p>
    <template #footer><button class="btn-ghost" @click="disp = null">Cancel</button><button class="btn-bad" @click="dispose">Dispose & post</button></template>
  </Modal>

  <Modal v-if="form" title="New fixed asset" @close="form = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="sm:col-span-2"><label class="label">Name *</label><input v-model="form.name" class="input" /></div>
      <div><label class="label">Category *</label><select v-model="form.category_id" class="input"><option v-for="c in cats" :key="c.id" :value="c.id">{{ c.name }} ({{ c.method }}{{ c.life_years ? ` ${c.life_years} y` : '' }})</option></select></div>
      <div><label class="label">Acquired on</label><input v-model="form.acquired_on" type="date" class="input" /></div>
      <div><label class="label">Cost *</label><input v-model.number="form.cost" type="number" class="input" /></div>
      <div><label class="label">Salvage value</label><input v-model.number="form.salvage" type="number" class="input" /></div>
      <div><label class="label">Location</label><input v-model="form.location" class="input" /></div>
      <div><label class="label">Custodian</label><input v-model="form.custodian" class="input" /></div>
      <div class="sm:col-span-2"><label class="label">Funded by</label><select v-model="form.funding" class="input"><option value="payable">Supplier credit (2100)</option><option value="bank">Bank payment (1120)</option></select></div>
    </div>
    <template #footer><button class="btn-ghost" @click="form = null">Cancel</button><button class="btn-primary" @click="createAsset">Capitalise & post</button></template>
  </Modal>

  <Modal v-if="proj" title="New capex project" @close="proj = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="sm:col-span-2"><label class="label">Project *</label><input v-model="proj.name" class="input" /></div>
      <div><label class="label">Budget *</label><input v-model.number="proj.budget" type="number" class="input" /></div>
      <div><label class="label">Asset category on completion</label><select v-model="proj.category_id" class="input"><option v-for="c in cats" :key="c.id" :value="c.id">{{ c.name }}</option></select></div>
      <div><label class="label">Location</label><input v-model="proj.location" class="input" /></div>
      <div><label class="label">Owner</label><input v-model="proj.owner" class="input" /></div>
      <div><label class="label">Start</label><input v-model="proj.start_date" type="date" class="input" /></div>
      <div><label class="label">Target commissioning</label><input v-model="proj.target_date" type="date" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="proj = null">Cancel</button><button class="btn-primary" @click="saveProject">Open project</button></template>
  </Modal>

  <Modal v-if="cost" title="Book cost to CWIP" @close="cost = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div><label class="label">Date</label><input v-model="cost.date" type="date" class="input" /></div>
      <div><label class="label">Amount *</label><input v-model.number="cost.amount" type="number" class="input" /></div>
      <div class="sm:col-span-2"><label class="label">Description *</label><input v-model="cost.description" class="input" /></div>
      <div><label class="label">Vendor</label><input v-model="cost.vendor" class="input" /></div>
      <div><label class="label">Funded by</label><select v-model="cost.funding" class="input"><option value="payable">Supplier credit (2100)</option><option value="bank">Bank (1120)</option></select></div>
    </div>
    <template #footer><button class="btn-ghost" @click="cost = null">Cancel</button><button class="btn-primary" @click="addCost">Post Dr 1700</button></template>
  </Modal>
</template>
