<script setup lang="ts">
// Module 19 — VAT & tax. Mushak registers generated from transactions, VDS/TDS payments, notes and the 9.1 return.
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { t } from '../../i18n';
import { num, tk, tkShort, date, kgToMt } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

const route = useRoute();
const router = useRouter();
const TABS: [string, string][] = [['return', 'Mushak 9.1 return'], ['m61', '6.1 Purchases'], ['m62', '6.2 Sales'], ['m621', '6.2.1 Combined'], ['payments', 'Payments · VDS/TDS (6.6)'], ['purchases', 'Purchase invoices'], ['notes', '6.7 / 6.8 Notes'], ['rules', 'Rates & rules']];
const tab = computed(() => (route.params.tab as string) || 'return');
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const w = can('vat', 'w');
const sum = ref<any>(null);
const from = ref(today().slice(0, 8) + '01');
const to = ref(today());
const reg = ref<any>(null);
const list = ref<any[]>([]);
const rules = ref<any[]>([]);
const payables = ref<any[]>([]);
const accounts = ref<any[]>([]);
const form = ref<any>(null);
const period = ref(today().slice(0, 7));
const ret = ref<any>(null);
const challan = ref<any>(null);

async function loadTab() {
  reg.value = null; list.value = [];
  if (tab.value === 'return') ret.value = await api.get(`/vat/returns/${period.value}`);
  else if (['m61', 'm62', 'm621'].includes(tab.value)) reg.value = await api.get(`/vat/${tab.value}?from=${from.value}&to=${to.value}`);
  else if (tab.value === 'payments') list.value = await api.get('/vat/payments');
  else if (tab.value === 'purchases') list.value = await api.get('/vat/purchases');
  else if (tab.value === 'notes') list.value = await api.get('/vat/notes');
}
onMounted(async () => {
  sum.value = await api.get('/vat/summary');
  rules.value = await api.get('/vat/rules');
  if (sum.value.previous_return?.status !== 'submitted' && sum.value.returns.find((r: any) => r.status === 'draft')) period.value = sum.value.returns.find((r: any) => r.status === 'draft').period;
  loadTab();
});
watch(tab, loadTab);
const rulesOf = (k: string) => rules.value.filter((r) => r.kind === k && r.active);
async function openForm(kind: string) {
  if (!payables.value.length) payables.value = await api.get('/vat/payables');
  if (!accounts.value.length) accounts.value = await api.get('/gl/accounts').catch(() => []);
  const base = { date: today() };
  form.value = kind === 'payment' ? { kind, ...base, vendor_id: '', gross: null, vds_rule: 'VDS_SUPPLY', tds_rule: 'TDS_GOODS', bill_ref: '', reference: '' }
    : kind === 'purchase' ? { kind, ...base, vendor_id: '', supplier_invoice: '', description: '', account_code: '1330', rule_code: 'IN_STD', value: null, cost_center: '' }
    : { kind, ...base, type: 'credit', party_id: '', against_ref: '', value: null, reason: '', account_code: '1330' };
}
const preview = computed(() => {
  const f = form.value;
  if (!f) return null;
  const rate = (code: string) => rules.value.find((r) => r.code === code)?.rate_pct ?? 0;
  if (f.kind === 'payment') { const v = (+f.gross || 0) * rate(f.vds_rule) / 100, tx = (+f.gross || 0) * rate(f.tds_rule) / 100; return `VDS ${tk(v, 2)} · TDS ${tk(tx, 2)} · net to supplier ${tk((+f.gross || 0) - v - tx, 2)}`; }
  if (f.kind === 'purchase') { const v = (+f.value || 0) * rate(f.rule_code) / 100; return `Input VAT ${tk(v, 2)} · bill total ${tk((+f.value || 0) + v, 2)}`; }
  const v = (+f.value || 0) * rate(f.type === 'credit' ? 'OUT_STD' : 'IN_STD') / 100;
  return `VAT ${tk(v, 2)} · total ${tk((+f.value || 0) + v, 2)}`;
});
async function submitForm() {
  const f = form.value;
  const url = f.kind === 'payment' ? '/vat/payments' : f.kind === 'purchase' ? '/vat/purchases' : '/vat/notes';
  const r = await api.post(url, f);
  toast(`${r.no} posted${r.cert_no ? ` · Mushak 6.6 ${r.cert_no}` : ''}`);
  form.value = null; payables.value = [];
  loadTab();
}
async function build() { ret.value = await api.post(`/vat/returns/${period.value}/build`); toast(`9.1 ${period.value} rebuilt from transactions`); sum.value = await api.get('/vat/summary'); }
async function submit() {
  ret.value = await api.post(`/vat/returns/${period.value}/submit`, challan.value);
  challan.value = null; toast(`Mushak 9.1 ${period.value} submitted and locked`);
  sum.value = await api.get('/vat/summary');
}
async function exportReturn(format: 'csv' | 'json') {
  const f = await api.get(`/vat/returns/${period.value}/export?format=${format}`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([f.body], { type: f.mime }));
  a.download = f.filename;
  a.click();
}
async function saveRule(r: any) { await api.put(`/vat/rules/${r.code}`, { rate_pct: r.rate_pct, active: r.active, section: r.section }); toast(`${r.code} updated`); rules.value = await api.get('/vat/rules'); }
const d = computed(() => ret.value?.data);
const parties = computed(() => (form.value?.kind === 'note' && form.value.type === 'credit' ? (store.meta?.customers ?? []) : (store.meta?.vendors ?? [])));
</script>

<template>
  <PageHead :title="t('VAT & tax')" sub="Mushak registers built from MRRs, purchase invoices, dispatch invoices and notes; VDS/TDS on supplier payments; the monthly 9.1 return with treasury challan. Rates come from the rule table — confirm with your VAT consultant.">
    <RouterLink to="/r/doc_controlled" class="btn-ghost">Licences & certificates</RouterLink>
  </PageHead>
  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-5">
    <Kpi label="Output VAT (this month)" :value="tkShort(sum.current.supplies.vat)" :sub="`${num(sum.current.supplies.invoices)} invoices`" />
    <Kpi label="Input VAT (this month)" :value="tkShort(sum.current.purchases.vat)" />
    <Kpi label="Net payable so far" :value="tkShort(sum.current.net_payable)" tone="accent" />
    <Kpi label="Last month's 9.1" :value="sum.previous_return?.status ?? 'not built'" :tone="sum.previous_return?.status === 'submitted' ? 'ok' : 'bad'" :sub="sum.previous_return?.challan_no ?? ''" />
    <Kpi label="VDS / TDS payable" :value="tkShort(sum.vds_payable)" :sub="`TDS ${tkShort(sum.tds_payable)}`" />
  </div>
  <div class="tabs mb-4 overflow-x-auto"><span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="router.push(`/vat/${k}`)">{{ l }}</span></div>

  <!-- 9.1 -->
  <template v-if="tab === 'return'">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <div><label class="label">Tax period</label><input v-model="period" type="month" class="input" @change="loadTab" /></div>
      <template v-if="ret">
        <Chip :s="ret.status === 'submitted' ? 'completed' : ret.status === 'draft' ? 'pending' : 'draft'" :label="ret.status" />
        <button v-if="w && ret.status !== 'submitted'" class="btn-ghost" @click="build">Build from transactions</button>
        <button v-if="w && ret.status === 'draft'" class="btn-primary" @click="challan = { challan_no: '', challan_date: today(), challan_bank: 'Sonali Bank, Laldighi Branch', challan_amount: d.total_deposit }">Submit with treasury challan…</button>
        <button v-if="ret.status !== 'not built'" class="btn-ghost" @click="exportReturn('csv')">Export CSV</button>
        <button v-if="ret.status !== 'not built'" class="btn-ghost" @click="exportReturn('json')">Export JSON</button>
      </template>
    </div>
    <div v-if="d" class="grid gap-4 lg:grid-cols-3">
      <div class="card overflow-x-auto lg:col-span-2">
        <div class="card-h">Mushak 9.1 · {{ ret.period }} <span class="text-xs font-normal text-slate-400">{{ ret.status === 'not built' ? 'preview — not saved' : ret.status === 'submitted' ? `submitted by ${ret.submitted_by}; locked` : `draft built by ${ret.built_by}` }}</span></div>
        <table class="tbl">
          <thead><tr><th>Part</th><th>Item</th><th class="num">Value</th><th class="num">VAT</th></tr></thead>
          <tbody>
            <tr><td>3</td><td>Supplies — standard rated (6.2, {{ num(d.supplies.invoices) }} invoices)</td><td class="num">{{ tk(d.supplies.value) }}</td><td class="num">{{ tk(d.supplies.vat) }}</td></tr>
            <tr v-for="p in d.purchases.by_source" :key="p.source"><td>4</td><td>Purchases — {{ p.source }} ({{ p.n }})</td><td class="num">{{ tk(p.value) }}</td><td class="num">{{ tk(p.vat) }}</td></tr>
            <tr><td>5</td><td>Increasing adjustment — debit notes 6.8</td><td></td><td class="num">{{ tk(d.increasing_adj) }}</td></tr>
            <tr><td>6</td><td>Decreasing adjustment — credit notes 6.7</td><td></td><td class="num">{{ tk(d.decreasing_adj) }}</td></tr>
            <tr><td>7</td><td>Credit brought forward from last period</td><td></td><td class="num">{{ tk(d.carry_forward) }}</td></tr>
            <tr class="font-semibold"><td>7</td><td>Net VAT payable</td><td></td><td class="num">{{ tk(d.net_payable) }}</td></tr>
            <tr><td>7</td><td>VDS deducted as withholding entity (6.6)</td><td></td><td class="num">{{ tk(d.vds_deducted) }}</td></tr>
            <tr><td>8</td><td>Closing credit carried forward</td><td></td><td class="num">{{ tk(d.closing_credit) }}</td></tr>
            <tr class="text-base font-bold"><td></td><td>Total to deposit by treasury challan</td><td></td><td class="num">{{ tk(d.total_deposit) }}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="card p-4 text-sm">
        <div class="label">Treasury challan</div>
        <template v-if="ret.challan_no"><b>{{ ret.challan_no }}</b><br />{{ date(ret.challan_date) }} · {{ ret.challan_bank }}<br />{{ tk(ret.challan_amount) }}</template>
        <span v-else class="text-slate-400">Not yet deposited.</span>
        <div class="label mt-4">On submission</div>
        <p class="text-xs text-slate-600">Input VAT is set off against output VAT (Dr 2200 / Cr 1400) and the challan is posted (Dr 2200 net payable, Dr 2210 VDS / Cr 1120 bank). The period is then locked for VAT documents.</p>
        <div class="label mt-4">Export layout</div>
        <p class="text-xs text-slate-600">CSV columns: layout, period, bin, part, code, description, value_bdt, vat_bdt. Codes: S-STD, P-LOCAL, P-IMPORT, ADJ-INC, ADJ-DEC, CF, NET, VDS, CREDIT, CHALLAN. JSON carries the same fields. NBR e-return mapping to be confirmed.</p>
      </div>
    </div>
  </template>

  <!-- Registers -->
  <template v-else-if="['m61', 'm62', 'm621'].includes(tab)">
    <div class="mb-3 flex flex-wrap items-end gap-2">
      <div><label class="label">From</label><input v-model="from" type="date" class="input" @change="loadTab" /></div>
      <div><label class="label">To</label><input v-model="to" type="date" class="input" @change="loadTab" /></div>
      <span v-if="reg?.totals" class="pb-2 text-sm text-slate-500">{{ num(reg.totals.count) }} entries · value {{ tk(reg.totals.value) }} · VAT {{ tk(reg.totals.vat) }}</span>
      <span v-if="reg?.rate_mismatches" class="chip bg-bad/10 text-bad">{{ reg.rate_mismatches }} invoice(s) not at the standard {{ reg.standard_rate }}%</span>
    </div>
    <div v-if="reg" class="card overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>Date</th><th v-if="tab === 'm621'">Type</th><th>Document</th><th>{{ tab === 'm62' ? 'Buyer' : 'Supplier / buyer' }}</th><th>BIN</th><th>Description</th><th class="num">Qty MT</th><th class="num">Value</th><th class="num">VAT</th><th v-if="tab === 'm621'" class="num">Net VAT (running)</th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in reg.rows" :key="i">
            <td class="whitespace-nowrap">{{ date(r.date) }}</td><td v-if="tab === 'm621'"><Chip :s="r.kind === 'sale' ? 'completed' : 'pending'" :label="r.kind" /></td>
            <td class="text-xs whitespace-nowrap text-navy">{{ r.no }}<span v-if="r.source" class="ml-1 text-slate-400">{{ r.source }}</span></td><td>{{ r.party }}</td><td class="text-xs">{{ r.bin }}</td>
            <td class="max-w-xs truncate text-xs">{{ r.description }}</td><td class="num">{{ r.qty_kg ? kgToMt(r.qty_kg) : '' }}</td><td class="num">{{ tk(r.value) }}</td><td class="num">{{ tk(r.vat) }}</td>
            <td v-if="tab === 'm621'" class="num">{{ tk(r.net_vat) }}</td>
          </tr>
          <tr v-if="!reg.rows.length"><td colspan="10" class="py-8 text-center text-slate-400">No entries in this range.</td></tr>
        </tbody>
      </table>
    </div>
  </template>

  <!-- Payments, purchases, notes -->
  <template v-else-if="tab === 'payments' || tab === 'purchases' || tab === 'notes'">
    <div class="mb-3 flex justify-end"><button v-if="w" class="btn-primary" @click="openForm(tab === 'payments' ? 'payment' : tab === 'purchases' ? 'purchase' : 'note')">+ {{ tab === 'payments' ? 'Supplier payment' : tab === 'purchases' ? 'Purchase invoice' : 'Credit / debit note' }}</button></div>
    <div class="card overflow-x-auto">
      <table v-if="tab === 'payments'" class="tbl">
        <thead><tr><th>No.</th><th>Date</th><th>Supplier</th><th>Against</th><th class="num">Gross</th><th class="num">VDS</th><th class="num">TDS</th><th class="num">Net paid</th><th>6.6 cert.</th></tr></thead>
        <tbody>
          <tr v-for="p in list" :key="p.id"><td class="text-xs text-navy">{{ p.no }}</td><td>{{ date(p.date) }}</td><td>{{ p.vendor }}</td><td class="text-xs">{{ p.bill_ref }}</td><td class="num">{{ tk(p.gross) }}</td>
            <td class="num">{{ tk(p.vds_amount) }} <span class="text-xs text-slate-400">{{ p.vds_rate }}%</span></td><td class="num">{{ tk(p.tds_amount) }} <span class="text-xs text-slate-400">{{ p.tds_rate }}%</span></td><td class="num font-medium">{{ tk(p.net_paid) }}</td>
            <td><RouterLink v-if="p.cert_no" :to="`/print/mushak-6-6/${p.id}`" class="text-xs text-navy hover:text-molten">{{ p.cert_no }} ⎙</RouterLink></td></tr>
          <tr v-if="!list.length"><td colspan="9" class="py-8 text-center text-slate-400">No supplier payments recorded.</td></tr>
        </tbody>
      </table>
      <table v-else-if="tab === 'purchases'" class="tbl">
        <thead><tr><th>No.</th><th>Date</th><th>Supplier</th><th>Mushak 6.3</th><th>Description</th><th>Charged to</th><th class="num">Value</th><th class="num">Input VAT</th></tr></thead>
        <tbody>
          <tr v-for="p in list" :key="p.id"><td class="text-xs text-navy">{{ p.no }}</td><td>{{ date(p.date) }}</td><td>{{ p.vendor }}</td><td class="text-xs">{{ p.supplier_invoice }}</td><td>{{ p.description }}</td><td class="text-xs">{{ p.account_code }} {{ p.cost_center ?? '' }}</td><td class="num">{{ tk(p.value) }}</td><td class="num">{{ tk(p.vat_amount) }} <span class="text-xs text-slate-400">{{ p.vat_rate }}%</span></td></tr>
          <tr v-if="!list.length"><td colspan="8" class="py-8 text-center text-slate-400">No purchase invoices.</td></tr>
        </tbody>
      </table>
      <table v-else class="tbl">
        <thead><tr><th>No.</th><th>Form</th><th>Date</th><th>Party</th><th>BIN</th><th>Against</th><th>Reason</th><th class="num">Value</th><th class="num">VAT</th></tr></thead>
        <tbody>
          <tr v-for="n in list" :key="n.id"><td class="text-xs text-navy">{{ n.no }}</td><td>{{ n.type === 'credit' ? '6.7 credit' : '6.8 debit' }}</td><td>{{ date(n.date) }}</td><td>{{ n.party }}</td><td class="text-xs">{{ n.party_bin }}</td><td class="text-xs">{{ n.against_ref }}</td><td class="max-w-xs truncate text-xs">{{ n.reason }}</td><td class="num">{{ tk(n.value) }}</td><td class="num">{{ tk(n.vat) }}</td></tr>
          <tr v-if="!list.length"><td colspan="9" class="py-8 text-center text-slate-400">No credit or debit notes.</td></tr>
        </tbody>
      </table>
    </div>
  </template>

  <!-- Rules -->
  <div v-else class="card overflow-x-auto">
    <div class="card-h">Rate & rule table <span class="text-xs font-normal text-slate-400">every VAT, VDS and TDS rate used by the system comes from here; changes are audited and apply to new documents</span></div>
    <table class="tbl">
      <thead><tr><th>Code</th><th>Kind</th><th>Description</th><th>Section / SRO</th><th class="num">Rate %</th><th>Active</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in rules" :key="r.code">
          <td class="text-xs font-medium">{{ r.code }}</td><td class="text-xs uppercase">{{ r.kind }}</td><td>{{ r.label }}<div v-if="r.notes" class="text-[11px] text-slate-400">{{ r.notes }}</div></td>
          <td><input v-model="r.section" class="input" :disabled="!w" /></td>
          <td><input v-model.number="r.rate_pct" type="number" step="0.01" class="input w-24 text-right" :disabled="!w" /></td>
          <td><input v-model="r.active" type="checkbox" :true-value="1" :false-value="0" :disabled="!w" /></td>
          <td><button v-if="w" class="btn-ghost btn-sm" @click="saveRule(r)">Save</button></td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="form" :title="form.kind === 'payment' ? 'Supplier payment with VDS / TDS' : form.kind === 'purchase' ? 'Purchase invoice (Mushak 6.3 received)' : 'Credit note (6.7) / debit note (6.8)'" @close="form = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div><label class="label">Date</label><input v-model="form.date" type="date" class="input" /></div>
      <template v-if="form.kind === 'payment'">
        <div><label class="label">Supplier *</label><select v-model="form.vendor_id" class="input"><option value="">—</option><option v-for="v in payables" :key="v.id" :value="v.id">{{ v.name }} · payable {{ tkShort(v.payable) }}</option></select></div>
        <div><label class="label">Bill amount settled (gross) *</label><input v-model.number="form.gross" type="number" class="input" /></div>
        <div><label class="label">Against bill(s)</label><input v-model="form.bill_ref" class="input" /></div>
        <div><label class="label">VDS rule</label><select v-model="form.vds_rule" class="input"><option v-for="r in rulesOf('vds')" :key="r.code" :value="r.code">{{ r.label }} ({{ r.rate_pct }}%)</option></select></div>
        <div><label class="label">TDS rule</label><select v-model="form.tds_rule" class="input"><option v-for="r in rulesOf('tds')" :key="r.code" :value="r.code">{{ r.label }} ({{ r.rate_pct }}%)</option></select></div>
        <div class="sm:col-span-2"><label class="label">Bank reference (RTGS / cheque)</label><input v-model="form.reference" class="input" /></div>
      </template>
      <template v-else-if="form.kind === 'purchase'">
        <div><label class="label">Supplier *</label><select v-model="form.vendor_id" class="input"><option value="">—</option><option v-for="v in store.meta?.vendors ?? []" :key="v.id" :value="v.id">{{ v.name }}</option></select></div>
        <div><label class="label">Supplier's Mushak 6.3 no.</label><input v-model="form.supplier_invoice" class="input" /></div>
        <div><label class="label">Taxable value *</label><input v-model.number="form.value" type="number" class="input" /></div>
        <div class="sm:col-span-2"><label class="label">Description *</label><input v-model="form.description" class="input" /></div>
        <div><label class="label">Charge to account</label><select v-model="form.account_code" class="input"><option v-for="a in accounts.filter((x: any) => ['asset', 'expense'].includes(x.type))" :key="a.code" :value="a.code">{{ a.code }} · {{ a.name }}</option></select></div>
        <div><label class="label">Input VAT rule</label><select v-model="form.rule_code" class="input"><option v-for="r in rulesOf('input')" :key="r.code" :value="r.code">{{ r.label }} ({{ r.rate_pct }}%)</option></select></div>
      </template>
      <template v-else>
        <div><label class="label">Form</label><select v-model="form.type" class="input"><option value="credit">6.7 credit note — to a customer</option><option value="debit">6.8 debit note — to a supplier</option></select></div>
        <div><label class="label">{{ form.type === 'credit' ? 'Customer' : 'Supplier' }} *</label><select v-model="form.party_id" class="input"><option value="">—</option><option v-for="p in parties" :key="p.id" :value="p.id">{{ p.name }}</option></select></div>
        <div><label class="label">Against invoice / document</label><input v-model="form.against_ref" class="input" /></div>
        <div><label class="label">Value (excl. VAT) *</label><input v-model.number="form.value" type="number" class="input" /></div>
        <div v-if="form.type === 'debit'"><label class="label">Goods returned from account</label><select v-model="form.account_code" class="input"><option value="1330">1330 · Stores & spares</option><option value="1300">1300 · Scrap & raw materials</option></select></div>
        <div class="sm:col-span-2"><label class="label">Reason *</label><input v-model="form.reason" class="input" /></div>
      </template>
    </div>
    <p class="mt-3 rounded-lg bg-slate-50 p-2 text-sm text-navy">{{ preview }}</p>
    <template #footer><button class="btn-ghost" @click="form = null">Cancel</button><button class="btn-primary" @click="submitForm">Post</button></template>
  </Modal>

  <Modal v-if="challan" :title="`Submit Mushak 9.1 · ${period}`" @close="challan = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div><label class="label">Treasury challan no. *</label><input v-model="challan.challan_no" class="input" /></div>
      <div><label class="label">Challan date *</label><input v-model="challan.challan_date" type="date" class="input" /></div>
      <div><label class="label">Bank / branch</label><input v-model="challan.challan_bank" class="input" /></div>
      <div><label class="label">Amount deposited *</label><input v-model.number="challan.challan_amount" type="number" class="input" /></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">Required: {{ tk(d?.total_deposit) }} (net VAT + VDS). After submission the return and all VAT documents of {{ period }} are locked.</p>
    <template #footer><button class="btn-ghost" @click="challan = null">Cancel</button><button class="btn-primary" @click="submit">Submit & lock</button></template>
  </Modal>
</template>
