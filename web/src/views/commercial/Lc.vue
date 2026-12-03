<script setup lang="ts">
// Module 03 — Commercial / LC & Import: shipment pipeline (Kanban), LC workbench, landed cost sheet, maturity calendar,
// bank LC limits, PIs and HS-code duty rates.
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, tkShort, date, human, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';

type Tab = 'pipeline' | 'lcs' | 'landed' | 'maturity' | 'banks' | 'pis' | 'hs' | 'bills';
const tab = ref<Tab>('pipeline');
const w = computed(() => can('lc', 'w'));
const sum = ref<any>(null);
const meta = ref<any>(null);
const pipe = ref<any[]>([]);
const lcs = ref<any[]>([]);
const landed = ref<any[]>([]);
const mats = ref<any[]>([]);
const banks = ref<any[]>([]);
const pis = ref<any[]>([]);

async function load() {
  [sum.value, meta.value, pipe.value, lcs.value, landed.value, mats.value, banks.value, pis.value] = await Promise.all([
    api.get('/lc/summary'), api.get('/lc/meta'), api.get('/lc/pipeline'), api.get('/lc/lcs'), api.get('/lc/landed'), api.get('/lc/maturities?days=120'), api.get('/lc/banks'), api.get('/lc/pis'),
  ]);
}
onMounted(load);

const COLS = [
  { k: 'ordered', label: 'Ordered', tone: 'border-slate-300' }, { k: 'on_water', label: 'On water', tone: 'border-sky-400' },
  { k: 'at_port', label: 'At port', tone: 'border-amber-400' }, { k: 'received', label: 'Received (45 days)', tone: 'border-ok' },
];
const col = (k: string) => pipe.value.filter((s) => s.status === k);
const colMt = (k: string) => col(k).reduce((a, s) => a + (s.bl_weight_mt ?? s.planned_mt ?? 0), 0);
const daysTo = (d: string) => (d ? Math.round((Date.parse(d) - Date.parse(store.meta?.today ?? new Date().toISOString().slice(0, 10))) / 86400000) : null);
const lcTypeLabel = (t: string) => ({ at_sight: 'At sight', deferred: 'Deferred', upas: 'UPAS', usance: 'Usance' })[t] ?? t;

/* ── Shipment detail ── */
const ship = ref<any>(null);
const act = ref<any>({});
async function openShip(id: number) {
  ship.value = await api.get(`/lc/shipments/${id}`);
  const s = ship.value;
  act.value = {
    bl_no: '', bl_date: store.meta?.today, vessel: '', eta: s.eta, bl_weight_mt: s.planned_mt, invoice_usd: '', ata: store.meta?.today, received_weight_mt: s.bl_weight_mt,
    accept_fx: '', docs: Object.fromEntries((meta.value?.docs ?? []).map((d: string) => [d, !!s.docs?.[d]])), boe_no: '', customs_fx: '', settle_fx: '', interest_rate_pct: '',
    charge: { type: 'C&F agent bill', payee: '', amount: '', ref: '' },
  };
}
async function step(path: string, body: any, msg: string) {
  await api.post(`/lc/shipments/${ship.value.id}/${path}`, body);
  toast(msg);
  await Promise.all([openShip(ship.value.id), load()]);
}
const next = computed(() => ({ ordered: 'on_water', on_water: 'at_port', at_port: 'received' } as Record<string, string>)[ship.value?.status]);

/* ── LC detail / new ── */
const lc = ref<any>(null);
const amend = ref<any>({ field: 'expiry_date', new_value: '', reason: '', charges: 2000 });
const newShip = ref<any>({ planned_mt: '', mode: 'Bulk', eta: '' });
async function openLc(id: number) { lc.value = await api.get(`/lc/lcs/${id}`); }
async function doAmend() {
  await api.post(`/lc/lcs/${lc.value.id}/amend`, amend.value);
  toast('Amendment recorded');
  amend.value = { field: 'expiry_date', new_value: '', reason: '', charges: 2000 };
  await Promise.all([openLc(lc.value.id), load()]);
}
async function addShip() {
  await api.post(`/lc/lcs/${lc.value.id}/shipments`, newShip.value);
  toast('Shipment booked');
  newShip.value = { planned_mt: '', mode: 'Bulk', eta: '' };
  await Promise.all([openLc(lc.value.id), load()]);
}
async function closeLc() { await api.post(`/lc/lcs/${lc.value.id}/close`); toast('LC closed'); lc.value = null; load(); }

const lcForm = ref<any>(null);
function newLc(pi?: any) {
  lcForm.value = { pi_id: pi?.id ?? '', bank_id: '', lc_type: 'upas', tenor_days: 180, fx_rate: 122.5, margin_pct: 10, commission_pct: 0.4, bank_charges: 6500, insurance_cover_no: '', insurance_premium: 0, expiry_date: '', last_shipment_date: pi?.shipment_by ?? '' };
}
const lcPi = computed(() => meta.value?.open_pis.find((p: any) => p.id === lcForm.value?.pi_id));
const lcBank = computed(() => banks.value.find((b) => b.id === lcForm.value?.bank_id));
const lcBdt = computed(() => (lcPi.value ? lcPi.value.qty_mt * lcPi.value.rate_usd * (lcForm.value.fx_rate || 0) : 0));
async function submitLc() {
  const r = await api.post('/lc/lcs', lcForm.value);
  toast(`${r.no} sent for management approval`);
  lcForm.value = null;
  load();
}
const piForm = ref<any>(null);
function newPi() {
  piForm.value = { pi_ref: '', vendor_id: '', item: '', scrap_grade_id: '', hs_code_id: meta.value?.hs[0]?.id, qty_mt: '', rate_usd: '', incoterm: 'CFR', tolerance_pct: 10, port: 'Chattogram', shipment_by: '', irc_no: '', irc_valid_until: '' };
}
async function submitPi() { const r = await api.post('/lc/pis', piForm.value); toast(`${r.no} recorded`); piForm.value = null; load(); }

/* ── Banks & HS ── */
const bankForm = ref<any>(null);
async function saveBank() { banks.value = await api.post('/lc/banks', bankForm.value); bankForm.value = null; toast('Bank limit saved'); load(); }
const hsForm = ref<any>(null);
async function saveHs() { await api.post('/lc/hs', hsForm.value); hsForm.value = null; toast('Duty rates saved'); load(); }
const preview = ref<any>(null);
const pv = ref<any>({ hs_code_id: '', cif_usd: 100000, customs_fx: 122.5 });
async function runPreview() { preview.value = await api.post('/lc/duty-preview', pv.value); }

/* ── Landed sheet ── */
const sheet = ref<any>(null);
async function openSheet(id: number) { sheet.value = (await api.get(`/lc/shipments/${id}`)).sheet; }
const matTotal = computed(() => mats.value.reduce((a, m) => a + m.booked_bdt, 0));
const matWeeks = computed(() => {
  const g: Record<string, { label: string; rows: any[]; total: number }> = {};
  for (const m of mats.value) {
    const d = daysTo(m.maturity_date) ?? 0;
    const k = d < 0 ? 'Overdue' : d <= 7 ? 'This week' : d <= 30 ? 'Within 30 days' : d <= 60 ? '31–60 days' : '61–120 days';
    (g[k] ??= { label: k, rows: [], total: 0 }).rows.push(m);
    g[k].total += m.booked_bdt;
  }
  return Object.values(g);
});
</script>

<template>
  <PageHead title="Commercial — LC & Import" sub="PI → LC (management approval, bank-limit check) → shipment → documents → bill of entry & duties → receipt → landed cost per MT.">
    <button v-if="w" class="btn-ghost" @click="newPi">+ Proforma invoice</button>
    <button v-if="w" class="btn-primary" @click="newLc()">+ Open LC</button>
  </PageHead>

  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
    <Kpi label="Open LCs" :value="num(sum.open_lcs.n)" :sub="`USD ${num(sum.open_lcs.usd)}`" />
    <Kpi label="Awaiting approval" :value="num(sum.pending_approval)" :tone="sum.pending_approval ? 'warn' : undefined" to="/approvals" />
    <Kpi label="Maturing in 30 days" :value="tkShort(sum.maturing_30.v)" :sub="`${sum.maturing_30.n} bill(s)`" :tone="sum.maturing_30.n ? 'bad' : 'ok'" />
    <Kpi label="LC limit utilised" :value="pct(sum.limit ? (sum.utilised / sum.limit) * 100 : 0)" :sub="`${tkShort(sum.utilised)} of ${tkShort(sum.limit)}`" />
    <Kpi label="Landed cost / MT (120 d)" :value="sum.landed_per_mt ? tk(sum.landed_per_mt) : '—'" tone="accent" />
    <Kpi label="Demurrage (90 d)" :value="tkShort(sum.demurrage_90)" :tone="sum.demurrage_90 ? 'warn' : 'ok'" />
  </div>

  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="[k, l] in ([['pipeline', 'Shipment pipeline'], ['lcs', 'LC workbench'], ['landed', 'Landed cost'], ['maturity', 'Maturity calendar'], ['banks', 'Bank limits'], ['pis', 'Proforma invoices'], ['hs', 'Duty rates (HS)'], ['bills', 'Bills register']] as [Tab, string][])"
      :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="tab = k">{{ l }}</span>
  </div>

  <!-- Kanban pipeline -->
  <div v-if="tab === 'pipeline'" class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
    <div v-for="c in COLS" :key="c.k" class="rounded-xl bg-slate-100/70 p-2">
      <div class="mb-2 flex items-center justify-between px-1 text-sm font-semibold text-navy">
        <span>{{ c.label }} <span class="text-slate-400">({{ col(c.k).length }})</span></span><span class="text-xs font-normal text-slate-500">{{ num(colMt(c.k)) }} MT</span>
      </div>
      <div class="space-y-2">
        <button v-for="s in col(c.k)" :key="s.id" :class="['card block w-full border-l-4 p-3 text-left text-sm transition hover:shadow-md', c.tone]" @click="openShip(s.id)">
          <div class="flex items-center justify-between gap-2"><span class="font-medium text-navy">{{ s.no }}</span><span class="text-xs text-slate-400">{{ s.lc_no ?? s.lc_ref }}</span></div>
          <div class="mt-0.5 truncate text-xs text-slate-600">{{ s.item }}</div>
          <div class="text-xs text-slate-500">{{ s.vendor }} · {{ s.bank.split(' ')[0] }} · {{ lcTypeLabel(s.lc_type) }}</div>
          <div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            <span class="chip bg-navy/8 text-navy">{{ num(s.bl_weight_mt ?? s.planned_mt) }} MT</span>
            <span v-if="s.vessel" class="chip bg-sky-50 text-sky-700">{{ s.vessel }}</span>
            <span v-if="s.status === 'on_water' && s.eta" :class="['chip', (daysTo(s.eta) ?? 0) < 0 ? 'bg-warn/15 text-amber-700' : 'bg-slate-100 text-slate-600']">ETA {{ date(s.eta) }}</span>
            <span v-if="s.status === 'at_port'" :class="['chip', (daysTo(s.ata) ?? 0) <= -7 ? 'bg-bad/10 text-bad' : 'bg-warn/15 text-amber-700']">at port {{ -(daysTo(s.ata) ?? 0) }} d</span>
            <span v-if="s.accepted_on" class="chip bg-ok/10 text-ok">docs ✓</span>
            <span v-if="s.boe_no" class="chip bg-ok/10 text-ok">B/E ✓</span>
            <span v-if="s.status === 'received' && s.landed_per_mt" class="chip bg-molten/10 text-molten">{{ tk(s.landed_per_mt) }}/MT</span>
          </div>
        </button>
        <div v-if="!col(c.k).length" class="rounded-lg border border-dashed border-slate-300 py-6 text-center text-xs text-slate-400">No shipments</div>
      </div>
    </div>
  </div>

  <!-- LC workbench -->
  <div v-if="tab === 'lcs'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>LC</th><th>Supplier / item</th><th>Bank</th><th>Type</th><th class="num">Amount USD</th><th class="num">Drawn</th><th>Expiry</th><th>Next maturity</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="l in lcs" :key="l.id" class="cursor-pointer" @click="openLc(l.id)">
          <td><div class="font-medium text-navy">{{ l.lc_no ?? l.no }}</div><div class="text-xs text-slate-400">{{ l.no }} · {{ l.pi_no }}</div></td>
          <td><div>{{ l.vendor }}</div><div class="text-xs text-slate-500">{{ l.item }} · {{ num(l.qty_mt) }} MT @ ${{ num(l.rate_usd) }}</div></td>
          <td>{{ l.bank }}</td><td>{{ lcTypeLabel(l.lc_type) }}<span v-if="l.tenor_days" class="text-xs text-slate-400"> {{ l.tenor_days }}d</span></td>
          <td class="num">{{ num(l.amount_usd) }}</td>
          <td class="num">{{ pct(l.amount_usd ? (l.shipped_usd / l.amount_usd) * 100 : 0, 0) }}</td>
          <td :class="(daysTo(l.expiry_date) ?? 99) < 15 && l.status === 'opened' ? 'font-medium text-amber-700' : ''">{{ date(l.expiry_date) }}</td>
          <td>{{ date(l.next_maturity) }}</td><td><Chip :s="l.status" /></td>
        </tr>
        <tr v-if="!lcs.length"><td colspan="9" class="py-8 text-center text-slate-400">No LCs yet — record a proforma invoice, then open an LC.</td></tr>
      </tbody>
    </table>
  </div>

  <!-- Landed cost -->
  <div v-if="tab === 'landed'" class="card overflow-x-auto">
    <div class="card-h">Landed cost per MT by shipment <span class="text-xs font-normal text-slate-400">LC-level costs allocated by B/L weight · per MT on received weight · shortage beyond {{ meta?.allowance_pct }}% is claimed</span></div>
    <table class="tbl">
      <thead><tr><th>Shipment</th><th>Supplier / item</th><th class="num">B/L MT</th><th class="num">Received MT</th><th class="num">Shortage</th><th class="num">Claim</th><th class="num">Demurrage</th><th class="num">Total landed</th><th class="num">Per MT</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in landed" :key="r.id">
          <td class="font-medium text-navy">{{ r.no }}<div class="text-xs text-slate-400">{{ r.lc_no }}</div></td><td>{{ r.vendor }}<div class="text-xs text-slate-500">{{ r.item }}</div></td>
          <td class="num">{{ num(r.bl_mt, 1) }}</td><td class="num">{{ r.received_mt != null ? num(r.received_mt, 1) : '—' }}</td>
          <td :class="['num', (r.shortage_pct ?? 0) > 0.5 ? 'text-bad' : '']">{{ r.shortage_pct != null ? pct(r.shortage_pct, 2) : '—' }}</td>
          <td class="num">{{ r.claim ? tk(r.claim) : '—' }}</td><td class="num">{{ r.demurrage ? tk(r.demurrage) : '—' }}</td>
          <td class="num">{{ tkShort(r.total) }}</td><td class="num font-semibold">{{ r.per_mt ? tk(r.per_mt) : '—' }}</td>
          <td><button class="btn-ghost btn-sm" @click="openSheet(r.id)">Cost sheet</button></td>
        </tr>
        <tr v-if="!landed.length"><td colspan="10" class="py-8 text-center text-slate-400">No shipments at port or received yet.</td></tr>
      </tbody>
    </table>
  </div>

  <!-- Maturity calendar -->
  <div v-if="tab === 'maturity'">
    <div class="mb-3 text-sm text-slate-500">Accepted deferred / UPAS / usance bills not yet paid — {{ tkShort(matTotal) }} in the next 120 days (booked rate).</div>
    <div v-for="g in matWeeks" :key="g.label" class="card mb-4 overflow-x-auto">
      <div class="card-h"><span :class="g.label === 'Overdue' || g.label === 'This week' ? 'text-bad' : ''">{{ g.label }}</span><span>{{ tkShort(g.total) }}</span></div>
      <table class="tbl">
        <thead><tr><th>Maturity</th><th>Bill</th><th>LC / bank</th><th>Supplier</th><th class="num">USD</th><th class="num">BDT (booked)</th><th></th></tr></thead>
        <tbody><tr v-for="m in g.rows" :key="m.id">
          <td class="font-medium">{{ date(m.maturity_date) }} <span class="text-xs text-slate-400">({{ daysTo(m.maturity_date) }} d)</span></td><td>{{ m.no }}</td>
          <td>{{ m.lc_no }} · {{ lcTypeLabel(m.lc_type) }}<div class="text-xs text-slate-400">{{ m.bank }}</div></td><td>{{ m.vendor }}</td>
          <td class="num">{{ num(m.liability_usd, 2) }}</td><td class="num">{{ tk(m.booked_bdt) }}</td>
          <td><button v-if="w" class="btn-ghost btn-sm" @click="openShip(m.id)">Settle…</button></td>
        </tr></tbody>
      </table>
    </div>
    <div v-if="!mats.length" class="card py-10 text-center text-slate-400">No bills maturing in the next 120 days.</div>
  </div>

  <!-- Banks -->
  <div v-if="tab === 'banks'">
    <div class="mb-3 flex justify-end"><button v-if="w" class="btn-ghost btn-sm" @click="bankForm = { name: '', branch: '', swift: '', limit_bdt: 0, upas_rate_pct: 6.5 }">+ Bank limit</button></div>
    <div class="grid gap-3 md:grid-cols-2">
      <div v-for="b in banks" :key="b.id" class="card p-4">
        <div class="flex items-start justify-between">
          <div><div class="font-semibold text-navy">{{ b.name }}</div><div class="text-xs text-slate-500">{{ b.branch }} · UPAS {{ b.upas_rate_pct }}% p.a.</div></div>
          <button v-if="w" class="text-xs text-molten" @click="bankForm = { ...b }">Edit</button>
        </div>
        <div class="mt-3 h-3 overflow-hidden rounded-full bg-slate-100">
          <div :class="['h-full', b.utilisation_pct >= 90 ? 'bg-bad' : b.utilisation_pct >= 75 ? 'bg-warn' : 'bg-ok']" :style="{ width: Math.min(100, b.utilisation_pct) + '%' }" />
        </div>
        <div class="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          <span class="text-slate-500">Limit</span><span class="text-right tabular-nums">{{ tkShort(b.limit_bdt) }}</span>
          <span class="text-slate-500">Undrawn open LCs ({{ b.open_lcs }})</span><span class="text-right tabular-nums">{{ tkShort(b.undrawn_bdt) }}</span>
          <span class="text-slate-500">Acceptances outstanding</span><span class="text-right tabular-nums">{{ tkShort(b.acceptances_bdt) }}</span>
          <span class="text-slate-500">Pending approval</span><span class="text-right tabular-nums">{{ tkShort(b.pending_bdt) }}</span>
          <span class="font-medium text-navy">Headroom</span><span :class="['text-right font-semibold tabular-nums', b.headroom_bdt < 0 ? 'text-bad' : 'text-navy']">{{ tkShort(b.headroom_bdt) }} ({{ pct(b.utilisation_pct, 0) }} used)</span>
        </div>
      </div>
      <div v-if="!banks.length" class="card py-10 text-center text-slate-400 md:col-span-2">No bank limits configured.</div>
    </div>
  </div>

  <!-- PIs -->
  <div v-if="tab === 'pis'" class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>PI</th><th>Date</th><th>Supplier</th><th>Item</th><th>HS</th><th class="num">Qty MT</th><th class="num">USD/MT</th><th class="num">Value USD</th><th>Ship by</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <tr v-for="p in pis" :key="p.id">
          <td class="font-medium text-navy">{{ p.no }}<div class="text-xs text-slate-400">{{ p.pi_ref }}</div></td><td>{{ date(p.date) }}</td><td>{{ p.vendor }}</td><td>{{ p.item }}</td><td>{{ p.hs_code }}</td>
          <td class="num">{{ num(p.qty_mt) }}</td><td class="num">{{ num(p.rate_usd, 2) }}</td><td class="num">{{ num(p.value_usd) }}</td><td>{{ date(p.shipment_by) }}</td><td><Chip :s="p.status" /></td>
          <td><button v-if="w && p.status === 'open'" class="btn-ghost btn-sm" @click="newLc(p)">Open LC</button></td>
        </tr>
        <tr v-if="!pis.length"><td colspan="11" class="py-8 text-center text-slate-400">No proforma invoices.</td></tr>
      </tbody>
    </table>
  </div>

  <!-- HS duty -->
  <div v-if="tab === 'hs'" class="grid gap-4 lg:grid-cols-3">
    <div class="card overflow-x-auto lg:col-span-2">
      <div class="card-h">Duty rates by HS code <button v-if="w" class="btn-ghost btn-sm" @click="hsForm = { hs_code: '', description: '', cd_pct: 0, rd_pct: 0, sd_pct: 0, vat_pct: 15, at_pct: 0, ait_pct: 0 }">+ HS code</button></div>
      <table class="tbl">
        <thead><tr><th>HS code</th><th>Description</th><th class="num">CD</th><th class="num">RD</th><th class="num">SD</th><th class="num">VAT</th><th class="num">AT</th><th class="num">AIT</th><th></th></tr></thead>
        <tbody>
          <tr v-for="h in meta?.hs ?? []" :key="h.id">
            <td class="font-medium">{{ h.hs_code }}</td><td>{{ h.description }}</td>
            <td class="num">{{ h.cd_pct }}%</td><td class="num">{{ h.rd_pct }}%</td><td class="num">{{ h.sd_pct }}%</td><td class="num">{{ h.vat_pct }}%</td><td class="num">{{ h.at_pct }}%</td><td class="num">{{ h.ait_pct }}%</td>
            <td><button v-if="w" class="text-xs text-molten" @click="hsForm = { ...h }">Edit</button></td>
          </tr>
          <tr v-if="!meta?.hs?.length"><td colspan="9" class="py-8 text-center text-slate-400">No HS codes configured.</td></tr>
        </tbody>
      </table>
      <p class="px-4 py-2 text-[11px] text-slate-400">Indicative — verify against the current Customs Tariff, Finance Act and SROs. CD/RD on assessable value; SD on AV+CD+RD; VAT &amp; AT on AV+CD+RD+SD; AIT on AV.</p>
    </div>
    <div class="card p-4">
      <div class="mb-2 text-sm font-semibold text-navy">Duty calculator</div>
      <label class="label">HS code</label><select v-model.number="pv.hs_code_id" class="input mb-2"><option value="" disabled>Select…</option><option v-for="h in meta?.hs ?? []" :key="h.id" :value="h.id">{{ h.hs_code }} — {{ h.description }}</option></select>
      <div class="grid grid-cols-2 gap-2"><div><label class="label">CIF USD</label><input v-model.number="pv.cif_usd" type="number" class="input" /></div><div><label class="label">Customs rate</label><input v-model.number="pv.customs_fx" type="number" class="input" /></div></div>
      <button class="btn-navy btn-sm mt-3" :disabled="!pv.hs_code_id" @click="runPreview">Calculate</button>
      <table v-if="preview" class="tbl mt-3">
        <tbody>
          <tr><td>Assessable value</td><td class="num">{{ tk(preview.av) }}</td></tr>
          <tr v-for="l in preview.lines" :key="l.duty"><td>{{ l.duty }} {{ l.rate }}% <span class="text-[11px] text-slate-400">{{ l.treatment }}</span></td><td class="num">{{ tk(l.amount) }}</td></tr>
          <tr class="font-semibold"><td>Total payable</td><td class="num">{{ tk(preview.total) }}</td></tr>
          <tr><td class="text-slate-500">of which cost (landed)</td><td class="num">{{ tk(preview.cost) }}</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <Register v-if="tab === 'bills'" reg="lc_bills" />

  <!-- Shipment modal -->
  <Modal v-if="ship" :title="`${ship.no} · ${human(ship.status)}`" wide @close="ship = null">
    <div class="mb-4 grid grid-cols-2 gap-x-6 gap-y-1 text-sm md:grid-cols-4">
      <div><span class="text-slate-500">LC</span><div>{{ ship.sheet.lc.lc_no }} ({{ lcTypeLabel(ship.sheet.lc.lc_type) }})</div></div>
      <div><span class="text-slate-500">Supplier</span><div>{{ ship.sheet.lc.vendor }}</div></div>
      <div><span class="text-slate-500">B/L</span><div>{{ ship.bl_no ?? '—' }} {{ ship.bl_date ? '· ' + date(ship.bl_date) : '' }}</div></div>
      <div><span class="text-slate-500">Vessel / ETA</span><div>{{ ship.vessel ?? '—' }} · {{ date(ship.ata ?? ship.eta) }}</div></div>
      <div><span class="text-slate-500">B/L weight</span><div>{{ ship.bl_weight_mt ? num(ship.bl_weight_mt, 1) + ' MT' : '—' }}</div></div>
      <div><span class="text-slate-500">Invoice</span><div>{{ ship.invoice_usd ? 'USD ' + num(ship.invoice_usd, 2) : '—' }}</div></div>
      <div><span class="text-slate-500">Documents</span><div>{{ ship.accepted_on ? 'Accepted ' + date(ship.accepted_on) + ' @ ' + ship.accept_fx : 'Not yet' }}</div></div>
      <div><span class="text-slate-500">Maturity</span><div>{{ ship.settled_on ? 'Paid ' + date(ship.settled_on) : date(ship.maturity_date) }}</div></div>
    </div>

    <div v-if="w" class="mb-4 space-y-3">
      <div v-if="next === 'on_water'" class="rounded-lg border border-slate-200 p-3">
        <div class="mb-2 text-sm font-semibold text-navy">Shipped — record B/L</div>
        <div class="grid grid-cols-2 gap-2 md:grid-cols-3">
          <div><label class="label">B/L no</label><input v-model="act.bl_no" class="input" /></div><div><label class="label">B/L date</label><input v-model="act.bl_date" type="date" class="input" /></div>
          <div><label class="label">Vessel</label><input v-model="act.vessel" class="input" /></div><div><label class="label">ETA Chattogram</label><input v-model="act.eta" type="date" class="input" /></div>
          <div><label class="label">B/L weight MT</label><input v-model.number="act.bl_weight_mt" type="number" class="input" /></div><div><label class="label">Invoice USD (blank = qty × rate)</label><input v-model.number="act.invoice_usd" type="number" class="input" /></div>
        </div>
        <button class="btn-primary btn-sm mt-2" @click="step('advance', { to: 'on_water', ...act, invoice_usd: act.invoice_usd || undefined }, 'Shipment on water')">Mark on water</button>
      </div>
      <div v-if="!ship.accepted_on && ['on_water', 'at_port'].includes(ship.status)" class="rounded-lg border border-slate-200 p-3">
        <div class="mb-2 text-sm font-semibold text-navy">Shipping documents — {{ ship.sheet.lc.lc_type === 'at_sight' ? 'retire (pay at sight)' : 'accept (creates maturity bill)' }}</div>
        <div class="grid grid-cols-1 gap-1 text-sm md:grid-cols-2"><label v-for="(_, d) in act.docs" :key="d" class="flex items-center gap-2"><input v-model="act.docs[d]" type="checkbox" /> {{ d }}</label></div>
        <div class="mt-2 flex items-end gap-2"><div><label class="label">Rate BDT/USD</label><input v-model.number="act.accept_fx" type="number" class="input w-32" /></div>
          <button class="btn-primary btn-sm" @click="step('accept', { accept_fx: act.accept_fx, docs: act.docs }, 'Documents accepted')">{{ ship.sheet.lc.lc_type === 'at_sight' ? 'Retire documents' : 'Accept documents' }}</button></div>
      </div>
      <div v-if="next === 'at_port'" class="flex items-end gap-2 rounded-lg border border-slate-200 p-3">
        <div><label class="label">Arrival (ATA)</label><input v-model="act.ata" type="date" class="input" /></div>
        <button class="btn-primary btn-sm" @click="step('advance', { to: 'at_port', ata: act.ata }, 'Vessel arrived')">Mark at port</button>
      </div>
      <div v-if="ship.status === 'at_port' && !ship.boe" class="rounded-lg border border-slate-200 p-3">
        <div class="mb-2 text-sm font-semibold text-navy">Bill of entry &amp; duties</div>
        <div class="flex flex-wrap items-end gap-2"><div><label class="label">B/E no</label><input v-model="act.boe_no" class="input w-40" /></div><div><label class="label">Customs rate</label><input v-model.number="act.customs_fx" type="number" class="input w-32" /></div>
          <button class="btn-primary btn-sm" @click="step('boe', { boe_no: act.boe_no, customs_fx: act.customs_fx }, 'Bill of entry lodged, duties posted')">Assess &amp; pay duties</button></div>
      </div>
      <div v-if="ship.status !== 'ordered'" class="rounded-lg border border-slate-200 p-3">
        <div class="mb-2 text-sm font-semibold text-navy">C&amp;F / port / demurrage / lighterage / transport</div>
        <div class="grid grid-cols-2 gap-2 md:grid-cols-5">
          <select v-model="act.charge.type" class="input md:col-span-2"><option v-for="c in meta?.charge_types ?? []" :key="c">{{ c }}</option></select>
          <input v-model="act.charge.payee" class="input" placeholder="Payee" /><input v-model.number="act.charge.amount" type="number" class="input" placeholder="Amount ৳" /><input v-model="act.charge.ref" class="input" placeholder="Bill ref" />
        </div>
        <button class="btn-ghost btn-sm mt-2" @click="step('charges', act.charge, 'Charge added to landed cost')">Add charge</button>
      </div>
      <div v-if="next === 'received'" class="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-3">
        <div><label class="label">Received weight MT (weighbridge)</label><input v-model.number="act.received_weight_mt" type="number" class="input w-44" /></div>
        <span v-if="act.received_weight_mt && ship.bl_weight_mt" class="pb-2 text-xs text-slate-500">shortage {{ num(ship.bl_weight_mt - act.received_weight_mt, 2) }} MT ({{ pct(((ship.bl_weight_mt - act.received_weight_mt) / ship.bl_weight_mt) * 100, 2) }})</span>
        <button class="btn-ok btn-sm" @click="step('advance', { to: 'received', received_weight_mt: act.received_weight_mt }, 'Received at plant — landed cost posted')">Receive at plant</button>
      </div>
      <div v-if="ship.accepted_on && !ship.settled_on" class="flex flex-wrap items-end gap-2 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
        <div class="w-full text-sm font-semibold text-navy">Settle bill (maturity {{ date(ship.maturity_date) }}) — USD {{ num(ship.liability_usd, 2) }} booked @ {{ ship.accept_fx }}</div>
        <div><label class="label">Payment rate</label><input v-model.number="act.settle_fx" type="number" class="input w-32" /></div>
        <div><label class="label">Interest % p.a. (blank = bank rate)</label><input v-model.number="act.interest_rate_pct" type="number" class="input w-40" /></div>
        <button class="btn-navy btn-sm" @click="step('settle', { settle_fx: act.settle_fx, interest_rate_pct: act.interest_rate_pct }, 'Bill settled')">Pay bill</button>
      </div>
    </div>

    <div v-if="ship.boe" class="mb-4">
      <div class="mb-1 text-sm font-semibold text-navy">Bill of entry {{ ship.boe.boe_no }} · {{ ship.boe.hs_code }} · AV {{ tk(ship.boe.assessable_value) }} (CIF USD {{ num(ship.boe.cif_usd, 2) }} @ {{ ship.boe.customs_fx }})</div>
      <table class="tbl"><thead><tr><th>Duty</th><th class="num">Base</th><th class="num">Rate</th><th class="num">Amount</th><th>Treatment</th></tr></thead>
        <tbody><tr v-for="l in ship.boe.lines" :key="l.duty"><td>{{ l.label }} ({{ l.duty }})</td><td class="num">{{ tk(l.base) }}</td><td class="num">{{ l.rate }}%</td><td class="num">{{ tk(l.amount) }}</td><td class="text-xs text-slate-500">{{ l.treatment }}</td></tr>
          <tr class="font-semibold"><td colspan="3">Total</td><td class="num">{{ tk(ship.boe.total) }}</td><td></td></tr></tbody></table>
    </div>
    <div>
      <div class="mb-1 text-sm font-semibold text-navy">Landed cost sheet</div>
      <table class="tbl"><tbody>
        <tr v-for="(l, i) in ship.sheet.lines" :key="i"><td>{{ l.label }}</td><td class="num">{{ tk(l.amount) }}</td></tr>
        <tr class="font-semibold"><td>Total landed cost</td><td class="num">{{ tk(ship.sheet.total) }}</td></tr>
        <tr v-if="ship.sheet.claim"><td class="text-bad">Less shortage claim ({{ num(ship.sheet.shortage.claimable_mt, 2) }} MT beyond allowance)</td><td class="num text-bad">−{{ tk(ship.sheet.claim) }}</td></tr>
        <tr class="font-semibold text-molten"><td>Per MT ({{ num(ship.sheet.basis_mt, 1) }} MT {{ ship.received_weight_mt ? 'received' : 'B/L, estimate' }})</td><td class="num">{{ ship.sheet.per_mt ? tk(ship.sheet.per_mt) : '—' }}</td></tr>
      </tbody></table>
      <div class="mt-2 text-xs text-slate-500">Memo (not in landed cost): VAT+AT input credit {{ tk(ship.sheet.memo.creditable_vat_at) }} · AIT {{ tk(ship.sheet.memo.ait) }} · interest {{ tk(ship.sheet.memo.interest) }} · exchange {{ ship.sheet.memo.exchange_diff > 0 ? 'loss' : 'gain' }} {{ tk(Math.abs(ship.sheet.memo.exchange_diff)) }} · allocation share {{ pct(ship.sheet.share * 100, 1) }}</div>
    </div>
    <div v-if="ship.charges.length" class="mt-3">
      <table class="tbl"><thead><tr><th>Date</th><th>Charge</th><th>Payee</th><th>Ref</th><th class="num">Amount</th></tr></thead>
        <tbody><tr v-for="c in ship.charges" :key="c.id"><td>{{ date(c.date) }}</td><td>{{ c.type }}</td><td>{{ c.payee }}</td><td>{{ c.ref ?? '—' }}</td><td class="num">{{ tk(c.amount) }}</td></tr></tbody></table>
    </div>
  </Modal>

  <!-- Landed sheet modal -->
  <Modal v-if="sheet" :title="`Landed cost sheet · ${sheet.shipment.no}`" @close="sheet = null">
    <div class="mb-2 text-sm text-slate-500">{{ sheet.lc.vendor }} · {{ sheet.lc.item }} · LC {{ sheet.lc.lc_no }}</div>
    <table class="tbl"><tbody>
      <tr v-for="(l, i) in sheet.lines" :key="i"><td>{{ l.label }}</td><td class="num">{{ tk(l.amount) }}</td><td class="num text-xs text-slate-400">{{ sheet.basis_mt ? tk(l.amount / sheet.basis_mt) : '' }}</td></tr>
      <tr class="font-semibold"><td>Total</td><td class="num">{{ tk(sheet.total) }}</td><td></td></tr>
      <tr v-if="sheet.claim"><td>Less shortage claim</td><td class="num">−{{ tk(sheet.claim) }}</td><td></td></tr>
      <tr class="font-semibold text-molten"><td>Per MT</td><td class="num">{{ sheet.per_mt ? tk(sheet.per_mt) : '—' }}</td><td></td></tr>
    </tbody></table>
    <div v-if="sheet.shortage" class="mt-3 text-sm">B/L {{ num(sheet.shortage.bl_mt, 2) }} MT vs received {{ num(sheet.shortage.received_mt, 2) }} MT → shortage {{ num(sheet.shortage.shortage_mt, 2) }} MT ({{ pct(sheet.shortage.shortage_pct, 2) }}); allowance {{ num(sheet.shortage.allowance_mt, 2) }} MT; claimable {{ num(sheet.shortage.claimable_mt, 2) }} MT.</div>
  </Modal>

  <!-- LC detail -->
  <Modal v-if="lc" :title="`${lc.lc_no ?? lc.no} · ${lc.bank}`" wide @close="lc = null">
    <div class="mb-3 grid grid-cols-2 gap-x-6 gap-y-1 text-sm md:grid-cols-4">
      <div><span class="text-slate-500">Status</span><div><Chip :s="lc.status" /></div></div>
      <div><span class="text-slate-500">Type</span><div>{{ lcTypeLabel(lc.lc_type) }} {{ lc.tenor_days ? lc.tenor_days + ' days' : '' }}</div></div>
      <div><span class="text-slate-500">Amount</span><div>USD {{ num(lc.amount_usd, 2) }} @ {{ lc.fx_rate }}</div></div>
      <div><span class="text-slate-500">Margin / commission</span><div>{{ tk(lc.margin_bdt) }} ({{ lc.margin_pct }}%) · {{ tk(lc.commission_bdt) }}</div></div>
      <div><span class="text-slate-500">Supplier</span><div>{{ lc.vendor }}</div></div><div><span class="text-slate-500">Item</span><div>{{ lc.item }} · {{ num(lc.qty_mt) }} MT ±{{ lc.tolerance_pct }}%</div></div>
      <div><span class="text-slate-500">Last shipment / expiry</span><div>{{ date(lc.last_shipment_date) }} / {{ date(lc.expiry_date) }}</div></div>
      <div><span class="text-slate-500">Raised / approved</span><div>{{ lc.created_by }} / {{ lc.approved_by ?? (lc.approval?.status ?? '—') }}</div></div>
    </div>
    <div class="mb-1 text-sm font-semibold text-navy">Shipments</div>
    <table class="tbl mb-3"><thead><tr><th>Shipment</th><th>Status</th><th>B/L</th><th class="num">MT</th><th class="num">USD</th><th>Maturity</th></tr></thead>
      <tbody>
        <tr v-for="s in lc.shipments" :key="s.id" class="cursor-pointer" @click="lc = null; openShip(s.id)"><td class="font-medium text-navy">{{ s.no }}</td><td><Chip :s="s.status" /></td><td>{{ s.bl_no ?? '—' }}</td><td class="num">{{ num(s.bl_weight_mt ?? s.planned_mt, 1) }}</td><td class="num">{{ s.invoice_usd ? num(s.invoice_usd) : '—' }}</td><td>{{ s.settled_on ? 'paid' : date(s.maturity_date) }}</td></tr>
        <tr v-if="!lc.shipments.length"><td colspan="6" class="py-4 text-center text-slate-400">No shipments booked.</td></tr>
      </tbody></table>
    <div v-if="w && lc.status === 'opened'" class="mb-3 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-3">
      <div><label class="label">Book shipment — MT</label><input v-model.number="newShip.planned_mt" type="number" class="input w-28" /></div>
      <div><label class="label">Mode</label><select v-model="newShip.mode" class="input w-32"><option>Bulk</option><option>Container</option><option>Break-bulk</option></select></div>
      <div><label class="label">Expected ETA</label><input v-model="newShip.eta" type="date" class="input" /></div>
      <button class="btn-primary btn-sm" :disabled="!newShip.planned_mt" @click="addShip">Book</button>
    </div>
    <div class="mb-1 text-sm font-semibold text-navy">Amendments</div>
    <table class="tbl mb-2"><thead><tr><th>#</th><th>Date</th><th>Field</th><th>Old → new</th><th>Reason</th><th class="num">Charges</th></tr></thead>
      <tbody><tr v-for="a in lc.amendments" :key="a.id"><td>{{ a.seq }}</td><td>{{ date(a.date) }}</td><td>{{ human(a.field) }}</td><td>{{ a.old_value }} → {{ a.new_value }}</td><td>{{ a.reason }}</td><td class="num">{{ tk(a.charges) }}</td></tr>
        <tr v-if="!lc.amendments.length"><td colspan="6" class="py-4 text-center text-slate-400">No amendments.</td></tr></tbody></table>
    <div v-if="w && lc.status === 'opened'" class="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-3">
      <div><label class="label">Amend</label><select v-model="amend.field" class="input w-44"><option value="amount_usd">Amount (USD)</option><option value="expiry_date">Expiry date</option><option value="last_shipment_date">Last shipment date</option><option value="tenor_days">Tenor (days)</option><option value="port">Port</option></select></div>
      <div><label class="label">New value</label><input v-model="amend.new_value" :type="amend.field.includes('date') ? 'date' : 'text'" class="input w-40" /></div>
      <div class="min-w-40 flex-1"><label class="label">Reason</label><input v-model="amend.reason" class="input" /></div>
      <div><label class="label">Charges</label><input v-model.number="amend.charges" type="number" class="input w-24" /></div>
      <button class="btn-ghost btn-sm" @click="doAmend">Record</button>
    </div>
    <template #footer><button v-if="w && lc.status === 'opened'" class="btn-ghost" @click="closeLc">Close LC</button><button class="btn-navy" @click="lc = null">Done</button></template>
  </Modal>

  <!-- New LC -->
  <Modal v-if="lcForm" title="Open letter of credit" wide @close="lcForm = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-3">
      <div class="col-span-2"><label class="label">Proforma invoice</label><select v-model.number="lcForm.pi_id" class="input"><option value="" disabled>Select…</option><option v-for="p in meta?.open_pis ?? []" :key="p.id" :value="p.id">{{ p.no }} · {{ p.vendor }} · {{ p.item }} · {{ num(p.qty_mt) }} MT @ ${{ p.rate_usd }}</option></select></div>
      <div><label class="label">Bank</label><select v-model.number="lcForm.bank_id" class="input"><option value="" disabled>Select…</option><option v-for="b in banks" :key="b.id" :value="b.id">{{ b.name }}</option></select></div>
      <div><label class="label">LC type</label><select v-model="lcForm.lc_type" class="input"><option v-for="t in meta?.lc_types ?? []" :key="t" :value="t">{{ lcTypeLabel(t) }}</option></select></div>
      <div v-if="lcForm.lc_type !== 'at_sight'"><label class="label">Tenor (days, 30–360)</label><input v-model.number="lcForm.tenor_days" type="number" class="input" /></div>
      <div><label class="label">Rate BDT/USD</label><input v-model.number="lcForm.fx_rate" type="number" class="input" /></div>
      <div><label class="label">Margin %</label><input v-model.number="lcForm.margin_pct" type="number" class="input" /></div>
      <div><label class="label">Commission %</label><input v-model.number="lcForm.commission_pct" type="number" class="input" /></div>
      <div><label class="label">Bank charges ৳</label><input v-model.number="lcForm.bank_charges" type="number" class="input" /></div>
      <div><label class="label">Insurance cover note</label><input v-model="lcForm.insurance_cover_no" class="input" /></div>
      <div><label class="label">Insurance premium ৳</label><input v-model.number="lcForm.insurance_premium" type="number" class="input" /></div>
      <div><label class="label">Last shipment date</label><input v-model="lcForm.last_shipment_date" type="date" class="input" /></div>
      <div><label class="label">LC expiry</label><input v-model="lcForm.expiry_date" type="date" class="input" /></div>
    </div>
    <div v-if="lcPi" class="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
      LC value ≈ {{ tk(lcBdt) }} · margin {{ tk(lcBdt * (lcForm.margin_pct || 0) / 100) }} · commission {{ tk(lcBdt * (lcForm.commission_pct || 0) / 100) }}
      <span v-if="lcBank"> · {{ lcBank.name }} headroom {{ tkShort(lcBank.headroom_bdt - lcBank.pending_bdt) }}
        <b v-if="lcBdt > lcBank.headroom_bdt - lcBank.pending_bdt" class="text-bad">— exceeds limit</b></span>
    </div>
    <p class="mt-2 text-xs text-slate-500">The LC is sent to the MD for approval; margin and commission are posted when it is approved.</p>
    <template #footer><button class="btn-ghost" @click="lcForm = null">Cancel</button><button class="btn-primary" :disabled="!lcForm.pi_id || !lcForm.bank_id" @click="submitLc">Submit for approval</button></template>
  </Modal>

  <!-- New PI -->
  <Modal v-if="piForm" title="Proforma invoice (import)" wide @close="piForm = null">
    <div class="grid grid-cols-2 gap-3 md:grid-cols-3">
      <div><label class="label">Supplier</label><select v-model.number="piForm.vendor_id" class="input"><option value="" disabled>Select…</option><option v-for="v in (store.meta?.vendors ?? []).filter((v: any) => !v.blacklisted)" :key="v.id" :value="v.id">{{ v.name }} ({{ v.origin }})</option></select></div>
      <div><label class="label">Supplier PI ref</label><input v-model="piForm.pi_ref" class="input" /></div>
      <div><label class="label">Item</label><input v-model="piForm.item" class="input" placeholder="HMS 1&2 (80:20) — bulk" /></div>
      <div><label class="label">Scrap grade (for stock)</label><select v-model.number="piForm.scrap_grade_id" class="input"><option value="">— not scrap —</option><option v-for="g in store.meta?.scrap_grades ?? []" :key="g.id" :value="g.id">{{ g.name }}</option></select></div>
      <div><label class="label">HS code</label><select v-model.number="piForm.hs_code_id" class="input"><option v-for="h in meta?.hs ?? []" :key="h.id" :value="h.id">{{ h.hs_code }} — {{ h.description }}</option></select></div>
      <div><label class="label">Incoterm</label><select v-model="piForm.incoterm" class="input"><option>CFR</option><option>CIF</option><option>FOB</option></select></div>
      <div><label class="label">Qty MT</label><input v-model.number="piForm.qty_mt" type="number" class="input" /></div>
      <div><label class="label">Rate USD/MT</label><input v-model.number="piForm.rate_usd" type="number" class="input" /></div>
      <div><label class="label">Tolerance ±%</label><input v-model.number="piForm.tolerance_pct" type="number" class="input" /></div>
      <div><label class="label">Latest shipment</label><input v-model="piForm.shipment_by" type="date" class="input" /></div>
      <div><label class="label">IRC no</label><input v-model="piForm.irc_no" class="input" /></div>
      <div><label class="label">IRC valid until</label><input v-model="piForm.irc_valid_until" type="date" class="input" /></div>
    </div>
    <div v-if="piForm.qty_mt && piForm.rate_usd" class="mt-2 text-sm text-slate-500">PI value USD {{ num(piForm.qty_mt * piForm.rate_usd, 2) }}</div>
    <template #footer><button class="btn-ghost" @click="piForm = null">Cancel</button><button class="btn-primary" :disabled="!piForm.vendor_id" @click="submitPi">Save PI</button></template>
  </Modal>

  <Modal v-if="bankForm" :title="bankForm.id ? 'Edit bank limit' : 'Bank LC limit'" @close="bankForm = null">
    <div class="grid grid-cols-2 gap-3">
      <div class="col-span-2"><label class="label">Bank</label><input v-model="bankForm.name" class="input" /></div>
      <div class="col-span-2"><label class="label">Branch</label><input v-model="bankForm.branch" class="input" /></div>
      <div><label class="label">LC limit ৳</label><input v-model.number="bankForm.limit_bdt" type="number" class="input" /></div>
      <div><label class="label">UPAS / usance rate % p.a.</label><input v-model.number="bankForm.upas_rate_pct" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="bankForm = null">Cancel</button><button class="btn-primary" @click="saveBank">Save</button></template>
  </Modal>

  <Modal v-if="hsForm" :title="hsForm.id ? `Duty rates · ${hsForm.hs_code}` : 'New HS code'" @close="hsForm = null">
    <div class="grid grid-cols-3 gap-3">
      <div><label class="label">HS code</label><input v-model="hsForm.hs_code" class="input" /></div>
      <div class="col-span-2"><label class="label">Description</label><input v-model="hsForm.description" class="input" /></div>
      <div v-for="k in ['cd_pct', 'rd_pct', 'sd_pct', 'vat_pct', 'at_pct', 'ait_pct']" :key="k"><label class="label">{{ k.replace('_pct', '').toUpperCase() }} %</label><input v-model.number="hsForm[k]" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="hsForm = null">Cancel</button><button class="btn-primary" @click="saveHs">Save</button></template>
  </Modal>
</template>
