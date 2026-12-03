<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';
import { num, tk, tkShort, date, pct, human } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

const vessels = ref<any[]>([]);
const meta = ref<any>(null);
const sel = ref<number | null>(null);
const v = ref<any>(null);
const tab = ref<'overview' | 'permits' | 'cutting' | 'recovery' | 'hazmat' | 'pl'>('overview');
const w = computed(() => can('shipbreak', 'w'));

async function load() {
  vessels.value = await api.get('/shipbreak/vessels');
  if (!meta.value) meta.value = await api.get('/shipbreak/meta');
  if (!sel.value && vessels.value.length) sel.value = vessels.value[0].id;
  if (sel.value) v.value = await api.get(`/shipbreak/vessels/${sel.value}`);
}
onMounted(load);
async function pick(id: number) { sel.value = id; await load(); }

const nv = ref<any>(null);
async function createVessel() { const r = await api.post('/shipbreak/vessels', nv.value); toast(`Vessel ${r.no} registered`); nv.value = null; sel.value = r.id; await load(); }
async function setPermit(p: any, status: string) {
  const ref_no = status === 'obtained' ? prompt(`Reference / certificate no. for “${p.item}”`) : '';
  if (status === 'obtained' && !ref_no) return;
  await api.put(`/shipbreak/permits/${p.id}`, { status, ref_no }); await load();
}
async function beach() { await api.post(`/shipbreak/vessels/${sel.value}/beach`, {}); toast('Vessel beached'); await load(); }
const cut = ref<any>(null);
async function saveCut() { await api.post('/shipbreak/cutting', cut.value); toast('Cutting progress logged'); cut.value = null; await load(); }
const rec = ref<any>(null);
async function saveRec() { await api.post('/shipbreak/recovery', { ...rec.value, vessel_id: sel.value }); toast('Recovery recorded'); rec.value = null; await load(); }
const mv = ref<any>(null);
async function doMove() {
  if (mv.value.kind === 'transfer') { const r = await api.post(`/shipbreak/recovery/${mv.value.lot.id}/transfer`, { qty_kg: mv.value.qty_kg }); toast(`${r.no} · Mushak 6.5 ${r.mushak65_no}: ${num(r.qty_kg)} kg ${r.grade} into the scrap yard`); }
  else { await api.post(`/shipbreak/recovery/${mv.value.lot.id}/sell`, { qty_kg: mv.value.qty_kg, amount: mv.value.amount }); toast('Sale recorded'); }
  mv.value = null; await load();
}
const cost = ref<any>(null);
async function saveCost() { await api.post('/shipbreak/costs', { ...cost.value, vessel_id: sel.value }); toast('Cost added'); cost.value = null; await load(); }
const hz = ref<any>(null);
async function saveHz() { await api.post('/shipbreak/hazmat', { ...hz.value, vessel_id: sel.value }); toast('Hazmat removal logged'); hz.value = null; await load(); }
</script>

<template>
  <PageHead title="Ship-breaking yard" sub="Vessel acquisition, permits & IHM, cutting by block, recovery vs LDT, transfers to the mill's scrap yard and vessel P&L.">
    <button v-if="w" class="btn-primary" @click="nv = { name: '', imo: '', type: 'Bulk carrier', flag: '', built: '', ldt: '', price_per_ldt_usd: '', fx_rate: 121, lc_ref: '', cash_buyer: '' }">+ New vessel</button>
  </PageHead>
  <div v-if="!vessels.length" class="card p-10 text-center text-slate-400">No vessels yet.</div>
  <div class="mb-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
    <button v-for="x in vessels" :key="x.id" :class="['card p-4 text-left transition', sel === x.id ? 'ring-2 ring-molten' : '']" @click="pick(x.id)">
      <div class="flex justify-between"><b class="text-navy">{{ x.name }}</b><Chip :s="x.status === 'completed' ? 'completed' : x.status === 'acquired' ? 'pending' : 'info'" :label="human(x.status)" /></div>
      <div class="text-xs text-slate-500">{{ x.no }} · {{ x.type }} · LDT {{ num(x.ldt) }} t · ${{ num(x.price_per_ldt_usd) }}/LDT</div>
      <div class="mt-2 grid grid-cols-3 gap-1 text-xs"><span>Cut {{ pct(x.cutting_pct, 0) }}</span><span>Recovered {{ pct(x.recovery_pct, 1) }}</span><span :class="x.profit_to_date >= 0 ? 'text-ok' : 'text-slate-500'">P&L {{ tkShort(x.profit_to_date) }}</span></div>
      <div v-if="x.pending_permits" class="mt-1 text-xs text-amber-600">{{ x.pending_permits }} permit(s) pending</div>
    </button>
  </div>

  <template v-if="v">
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-6">
      <Kpi label="Total cost" :value="tkShort(v.total_cost)" :sub="`৳${num(v.cost_per_ldt)}/LDT`" />
      <Kpi label="Recovered" :value="`${num(v.recovered_mt, 0)} t`" :sub="`${pct(v.recovery_pct)} of LDT`" />
      <Kpi label="Cutting progress" :value="pct(v.cutting_pct, 0)" />
      <Kpi label="Recovery value" :value="tkShort(v.recovery_value)" />
      <Kpi label="P&L to date" :value="tkShort(v.profit_to_date)" :tone="v.profit_to_date >= 0 ? 'ok' : 'warn'" />
      <Kpi label="Projected P&L" :value="v.projected_profit == null ? '—' : tkShort(v.projected_profit)" :tone="(v.projected_profit ?? 0) >= 0 ? 'ok' : 'bad'" sub="at 92% recovery" />
    </div>
    <div class="tabs mb-4 overflow-x-auto"><span v-for="[t, l] in ([['overview', 'Blocks & cutting'], ['permits', 'Permits & NOCs'], ['recovery', 'Recovery & transfers'], ['hazmat', 'IHM / hazmat'], ['pl', 'Vessel P&L']] as const)" :key="t" :class="['tab whitespace-nowrap', tab === t && 'active']" @click="tab = t">{{ l }}</span></div>

    <div v-if="tab === 'overview'">
      <div v-if="v.vessel.status === 'acquired'" class="card mb-3 flex items-center justify-between p-3 text-sm"><span>Vessel not beached yet. Beaching needs the import permission, DoE NOC, gas-free certificate and IHM verification.</span><button v-if="w" class="btn-navy" @click="beach">Beach vessel</button></div>
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <div v-for="b in v.blocks" :key="b.id" class="card p-3 text-sm">
          <div class="flex justify-between"><b>{{ b.block }}</b><span class="text-xs text-slate-400">{{ num(b.est_ldt) }} t</span></div>
          <div class="mt-2 h-2 overflow-hidden rounded bg-slate-100"><div class="h-full bg-molten" :style="{ width: b.cut_pct + '%' }" /></div>
          <div class="mt-1 flex justify-between text-xs"><span>{{ pct(b.cut_pct, 0) }} cut</span><button v-if="w && b.cut_pct < 100 && v.vessel.status !== 'acquired'" class="text-molten" @click="cut = { block_id: b.id, block: b.block, cut_pct: b.cut_pct, workers: 20, permit_no: '', lpg_kg: '', oxygen_m3: '' }">Log progress</button></div>
        </div>
      </div>
      <div class="card mt-4 overflow-x-auto"><div class="card-h">Cutting log</div>
        <table class="tbl"><thead><tr><th>Date</th><th>Block</th><th class="num">% done</th><th class="num">Workers</th><th>Hot-work permit</th><th class="num">LPG kg</th><th class="num">O₂ m³</th></tr></thead>
          <tbody><tr v-for="l in v.cutting_log" :key="l.id"><td>{{ date(l.date) }}</td><td>{{ l.block }}</td><td class="num">{{ l.pct_done }}</td><td class="num">{{ l.workers }}</td><td>{{ l.permit_no }}</td><td class="num">{{ num(l.lpg_kg) }}</td><td class="num">{{ num(l.oxygen_m3) }}</td></tr>
            <tr v-if="!v.cutting_log.length"><td colspan="7" class="py-6 text-center text-slate-400">No cutting yet.</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'permits'" class="card overflow-x-auto">
      <table class="tbl"><thead><tr><th>Permission / NOC</th><th>Status</th><th>Reference</th><th>Date</th><th></th></tr></thead>
        <tbody><tr v-for="p in v.permits" :key="p.id"><td>{{ p.item }}</td><td><Chip :s="p.status === 'obtained' ? 'approved' : p.status === 'pending' ? 'pending' : 'info'" :label="human(p.status)" /></td><td>{{ p.ref_no || '—' }}</td><td>{{ date(p.date) }}</td>
          <td class="whitespace-nowrap"><template v-if="w && p.status !== 'obtained'"><button class="btn-ok btn-sm mr-1" @click="setPermit(p, 'obtained')">Obtained</button><button class="btn-ghost btn-sm" @click="setPermit(p, 'not_applicable')">N/A</button></template></td></tr></tbody></table>
    </div>

    <div v-else-if="tab === 'recovery'">
      <div class="mb-3 flex justify-end"><button v-if="w && v.vessel.status !== 'acquired'" class="btn-primary" @click="rec = { category: 'Melting scrap', grade_code: 'SHIP', qty_kg: '', rate_per_mt: '', description: '' }">+ Record recovery</button></div>
      <div class="card mb-4 overflow-x-auto"><div class="card-h">Recovery by category vs LDT</div>
        <table class="tbl"><thead><tr><th>Category</th><th class="num">Recovered t</th><th class="num">% of LDT</th><th class="num">To mill t</th><th class="num">Sold t</th><th class="num">Book value</th></tr></thead>
          <tbody><tr v-for="r in v.recovery" :key="r.category"><td>{{ r.category }}</td><td class="num">{{ num(r.kg / 1000, 1) }}</td><td class="num">{{ pct(r.pct_of_ldt, 2) }}</td><td class="num">{{ num(r.transferred_kg / 1000, 1) }}</td><td class="num">{{ num(r.sold_kg / 1000, 1) }}</td><td class="num">{{ tk(r.book_value) }}</td></tr></tbody></table></div>
      <div class="card overflow-x-auto"><div class="card-h">Recovery lots</div>
        <table class="tbl"><thead><tr><th>Date</th><th>Category</th><th>Grade</th><th class="num">Qty kg</th><th class="num">Rate / t</th><th class="num">Balance kg</th><th></th></tr></thead>
          <tbody><tr v-for="l in v.lots" :key="l.id"><td>{{ date(l.date) }}</td><td>{{ l.category }}</td><td>{{ l.grade_code || '—' }}</td><td class="num">{{ num(l.qty_kg) }}</td><td class="num">{{ tk(l.rate_per_mt) }}</td><td class="num">{{ num(l.balance_kg) }}</td>
            <td class="whitespace-nowrap"><template v-if="w && l.balance_kg > 0"><button v-if="meta?.transferable.includes(l.category)" class="btn-navy btn-sm mr-1" @click="mv = { kind: 'transfer', lot: l, qty_kg: l.balance_kg }">To scrap yard</button><button class="btn-ghost btn-sm" @click="mv = { kind: 'sell', lot: l, qty_kg: l.balance_kg, amount: Math.round((l.balance_kg / 1000) * l.rate_per_mt) }">Sell</button></template></td></tr>
            <tr v-if="!v.lots.length"><td colspan="7" class="py-6 text-center text-slate-400">No recovery yet.</td></tr></tbody></table></div>
      <div v-if="v.transfers.length" class="card mt-4 overflow-x-auto"><div class="card-h">Transfers to the mill (stock ledger doc SBY)</div>
        <table class="tbl"><thead><tr><th>Doc</th><th>Mushak 6.5</th><th>Date</th><th>Grade</th><th class="num">kg</th><th class="num">Value</th></tr></thead>
          <tbody><tr v-for="t in v.transfers" :key="t.id"><td>{{ t.no }}</td><td>{{ t.mushak65_no }}</td><td>{{ date(t.date) }}</td><td>{{ t.grade_code }}</td><td class="num">{{ num(t.qty_kg) }}</td><td class="num">{{ tk((t.qty_kg / 1000) * t.rate_per_mt) }}</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'hazmat'">
      <div class="mb-3 flex justify-end"><button v-if="w" class="btn-primary" @click="hz = { material: '', qty: '', unit: 'kg', location: '', disposed_to: '', manifest_no: '' }">+ Log removal</button></div>
      <div class="card overflow-x-auto"><table class="tbl"><thead><tr><th>Date</th><th>Material</th><th class="num">Qty</th><th>Location</th><th>Disposed to</th><th>Manifest</th></tr></thead>
        <tbody><tr v-for="h in v.hazmat" :key="h.id"><td>{{ date(h.date) }}</td><td>{{ h.material }}</td><td class="num">{{ num(h.qty, 1) }} {{ h.unit }}</td><td>{{ h.location }}</td><td>{{ h.disposed_to }}</td><td>{{ h.manifest_no }}</td></tr>
          <tr v-if="!v.hazmat.length"><td colspan="6" class="py-6 text-center text-slate-400">No hazardous material removals logged.</td></tr></tbody></table></div>
    </div>

    <div v-else-if="tab === 'pl'" class="grid gap-4 lg:grid-cols-2">
      <div class="card p-4 text-sm"><div class="mb-2 font-semibold text-navy">Cost</div>
        <div class="flex justify-between border-b py-1"><span>Acquisition ({{ num(v.vessel.ldt) }} LDT × ${{ v.vessel.price_per_ldt_usd }} × {{ v.vessel.fx_rate }})</span><b>{{ tk(v.acquisition_bdt) }}</b></div>
        <div v-for="c in v.costs" :key="c.head" class="flex justify-between border-b py-1"><span>{{ c.head }}</span><span>{{ tk(c.amount) }}</span></div>
        <div class="flex justify-between py-1 font-semibold"><span>Total</span><span>{{ tk(v.total_cost) }}</span></div>
        <button v-if="w" class="btn-ghost btn-sm mt-2" @click="cost = { head: meta.cost_heads[0], amount: '', remarks: '' }">+ Add cost</button></div>
      <div class="card p-4 text-sm"><div class="mb-2 font-semibold text-navy">Recovery value</div>
        <div v-for="r in v.recovery" :key="r.category" class="flex justify-between border-b py-1"><span>{{ r.category }}</span><span>{{ tk(r.book_value) }}</span></div>
        <div class="flex justify-between py-1 font-semibold"><span>Value (sold at sale price, rest at book)</span><span>{{ tk(v.recovery_value) }}</span></div>
        <div class="mt-3 flex justify-between text-base"><span>P&L to date</span><b :class="v.profit_to_date >= 0 ? 'text-ok' : 'text-bad'">{{ tk(v.profit_to_date) }}</b></div>
        <div class="flex justify-between"><span>Projected at 92% recovery</span><b>{{ v.projected_profit == null ? '—' : tk(v.projected_profit) }}</b></div></div>
    </div>
  </template>

  <Modal v-if="nv" title="Register vessel" @close="nv = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Vessel name</label><input v-model="nv.name" class="input" /></div>
      <div><label class="label">IMO no.</label><input v-model="nv.imo" class="input" /></div><div><label class="label">Type</label><select v-model="nv.type" class="input"><option>Bulk carrier</option><option>Oil tanker</option><option>Container ship</option><option>General cargo</option></select></div>
      <div><label class="label">Flag</label><input v-model="nv.flag" class="input" /></div><div><label class="label">Built</label><input v-model="nv.built" type="number" class="input" /></div>
      <div><label class="label">LDT (t)</label><input v-model="nv.ldt" type="number" class="input" /></div><div><label class="label">Price / LDT (USD)</label><input v-model="nv.price_per_ldt_usd" type="number" class="input" /></div>
      <div><label class="label">FX rate (BDT/USD)</label><input v-model="nv.fx_rate" type="number" class="input" /></div><div><label class="label">LC ref</label><input v-model="nv.lc_ref" class="input" /></div>
      <div class="col-span-2"><label class="label">Cash buyer</label><input v-model="nv.cash_buyer" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="nv = null">Cancel</button><button class="btn-primary" @click="createVessel">Register</button></template>
  </Modal>
  <Modal v-if="cut" :title="`Cutting — ${cut.block}`" @close="cut = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Cumulative % cut</label><input v-model="cut.cut_pct" type="number" class="input" /></div><div><label class="label">Workers</label><input v-model="cut.workers" type="number" class="input" /></div>
      <div><label class="label">Hot-work permit no.</label><input v-model="cut.permit_no" class="input" /></div><div><label class="label">LPG kg</label><input v-model="cut.lpg_kg" type="number" class="input" /></div>
      <div><label class="label">Oxygen m³</label><input v-model="cut.oxygen_m3" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="cut = null">Cancel</button><button class="btn-primary" @click="saveCut">Save</button></template>
  </Modal>
  <Modal v-if="rec" title="Record recovery" @close="rec = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Category</label><select v-model="rec.category" class="input"><option v-for="c in meta.categories" :key="c">{{ c }}</option></select></div>
      <div v-if="meta.transferable.includes(rec.category)"><label class="label">Scrap grade</label><select v-model="rec.grade_code" class="input"><option v-for="g in meta.grades" :key="g.code" :value="g.code">{{ g.code }} · {{ g.name }}</option></select></div>
      <div><label class="label">Quantity kg</label><input v-model="rec.qty_kg" type="number" class="input" /></div><div><label class="label">Value / t (blank = grade rate)</label><input v-model="rec.rate_per_mt" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Description</label><input v-model="rec.description" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="rec = null">Cancel</button><button class="btn-primary" @click="saveRec">Save</button></template>
  </Modal>
  <Modal v-if="mv" :title="mv.kind === 'transfer' ? 'Transfer to scrap yard' : 'Sell recovered items'" @close="mv = null">
    <p class="mb-2 text-sm text-slate-500">{{ mv.lot.category }} {{ mv.lot.grade_code || '' }} · balance {{ num(mv.lot.balance_kg) }} kg</p>
    <div class="grid grid-cols-2 gap-3"><div><label class="label">Quantity kg</label><input v-model="mv.qty_kg" type="number" class="input" /></div><div v-if="mv.kind === 'sell'"><label class="label">Sale amount ৳</label><input v-model="mv.amount" type="number" class="input" /></div></div>
    <p v-if="mv.kind === 'transfer'" class="mt-2 text-xs text-slate-400">Posts a scrap receipt to the core stock ledger (doc SBY) and issues a Mushak 6.5 transfer reference.</p>
    <template #footer><button class="btn-ghost" @click="mv = null">Cancel</button><button class="btn-primary" @click="doMove">Confirm</button></template>
  </Modal>
  <Modal v-if="cost" title="Add vessel cost" @close="cost = null">
    <div class="grid grid-cols-2 gap-3"><div><label class="label">Head</label><select v-model="cost.head" class="input"><option v-for="h in meta.cost_heads" :key="h">{{ h }}</option></select></div><div><label class="label">Amount ৳</label><input v-model="cost.amount" type="number" class="input" /></div>
      <div class="col-span-2"><label class="label">Remarks</label><input v-model="cost.remarks" class="input" /></div></div>
    <template #footer><button class="btn-ghost" @click="cost = null">Cancel</button><button class="btn-primary" @click="saveCost">Add</button></template>
  </Modal>
  <Modal v-if="hz" title="Hazardous material removal" @close="hz = null">
    <div class="grid grid-cols-2 gap-3"><div class="col-span-2"><label class="label">Material</label><input v-model="hz.material" class="input" placeholder="Asbestos, oil sludge, PCB, ODS…" /></div>
      <div><label class="label">Quantity</label><input v-model="hz.qty" type="number" class="input" /></div><div><label class="label">Unit</label><select v-model="hz.unit" class="input"><option>kg</option><option>t</option><option>m³</option><option>L</option><option>pcs</option></select></div>
      <div><label class="label">Location on ship</label><input v-model="hz.location" class="input" /></div><div><label class="label">Manifest no.</label><input v-model="hz.manifest_no" class="input" /></div>
      <div class="col-span-2"><label class="label">Disposed to (TSDF)</label><input v-model="hz.disposed_to" class="input" /></div></div>
    <template #footer><button class="btn-ghost" @click="hz = null">Cancel</button><button class="btn-primary" @click="saveHz">Save</button></template>
  </Modal>
</template>
