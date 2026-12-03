<script setup lang="ts">
// Module 17 — general ledger workspace. Tabs are routed (/gl/<tab>) so alerts and drill-downs can deep-link.
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api';
import { can, toast } from '../../store';
import { t } from '../../i18n';
import { num, tkShort } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import BarChart from '../../components/BarChart.vue';
import GlJournals from './GlJournals.vue';
import GlLedger from './GlLedger.vue';
import GlVouchers from './GlVouchers.vue';
import GlStatements from './GlStatements.vue';
import GlBank from './GlBank.vue';
import GlBudgets from './GlBudgets.vue';
import GlPeriods from './GlPeriods.vue';
import GlTreasury from './GlTreasury.vue';
import GlSetup from './GlSetup.vue';

const route = useRoute();
const router = useRouter();
const TABS: [string, string][] = [['overview', 'Overview'], ['statements', 'Statements'], ['journals', 'Journals'], ['ledger', 'Account ledger'], ['vouchers', 'Vouchers'], ['bank', 'Bank reconciliation'], ['budgets', 'Budgets'], ['treasury', 'Treasury'], ['periods', 'Periods'], ['setup', 'Setup']];
const tab = computed(() => (route.params.tab as string) || 'overview');
const go = (k: string) => router.push(`/gl/${k === 'overview' ? '' : k}`);
const s = ref<any>(null);
const load = async () => (s.value = await api.get('/gl/summary'));
onMounted(load);
async function sync() {
  const r = await api.post('/gl/sync');
  const n = Object.values(r.posted as Record<string, number>).reduce((a, b) => a + b, 0);
  toast(n ? `Posted ${n} new journal(s)` : 'Ledger is up to date');
  if (r.errors.length) toast(`${r.errors.length} document(s) could not be posted: ${r.errors[0]}`, 'error');
  load();
}
const mlabel = (p: string) => new Date(p + '-01').toLocaleString('en', { month: 'short' });
</script>

<template>
  <PageHead :title="t('General ledger')" sub="Double-entry books posted automatically from MRRs, heats, rolling, dispatches and receipts, plus vouchers from every module. Click any figure to drill down to the source document.">
    <button v-if="can('gl', 'w')" class="btn-ghost" @click="sync">⟳ Post new documents</button>
  </PageHead>
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="[k, l] in TABS" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="go(k)">{{ l }}</span>
  </div>

  <template v-if="tab === 'overview'">
    <div v-if="s" class="space-y-5">
      <div class="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <Kpi label="Revenue (MTD)" :value="tkShort(s.mtd.revenue)" />
        <Kpi label="Gross margin (MTD)" :value="`${num(s.mtd.gross_margin_pct, 1)}%`" :sub="tkShort(s.mtd.gross_profit)" :tone="s.mtd.gross_profit >= 0 ? 'ok' : 'bad'" />
        <Kpi label="Net profit (MTD)" :value="tkShort(s.mtd.net_profit)" :tone="s.mtd.net_profit >= 0 ? 'ok' : 'bad'" to="/gl/statements" />
        <Kpi label="Cash & bank" :value="tkShort(s.cash)" to="/gl/ledger?account=1120" />
        <Kpi label="Vouchers pending" :value="num(s.pending_jv)" :tone="s.pending_jv ? 'warn' : 'ok'" to="/gl/vouchers" />
        <Kpi label="Unreconciled bank lines" :value="num(s.unmatched_bank)" :tone="s.unmatched_bank ? 'warn' : 'ok'" to="/gl/bank" />
      </div>
      <div class="grid gap-4 lg:grid-cols-3">
        <div class="card lg:col-span-2">
          <div class="card-h">Income vs expense by month</div>
          <div class="p-4"><BarChart :data="s.trend" x-key="period" :x-fmt="mlabel" :series="[{ key: 'income', label: 'Income', color: '#21496f' }, { key: 'expense', label: 'Expense', color: '#F26B1D' }]" unit="৳" /></div>
        </div>
        <div class="card">
          <div class="card-h">Balance sheet today <span :class="['chip', s.balanced ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">{{ s.balanced ? 'balanced' : 'out of balance' }}</span></div>
          <table class="tbl">
            <tbody>
              <tr><td>Total assets</td><td class="num">{{ tkShort(s.bs.assets) }}</td></tr>
              <tr><td>Liabilities</td><td class="num">{{ tkShort(s.bs.liabilities) }}</td></tr>
              <tr><td>Equity incl. current profit</td><td class="num">{{ tkShort(s.bs.equity) }}</td></tr>
            </tbody>
          </table>
          <div class="card-h border-t">Journals by source <span class="text-xs font-normal text-slate-400">{{ num(s.journals) }} total</span></div>
          <div class="flex flex-wrap gap-1.5 p-3">
            <RouterLink v-for="x in s.by_source" :key="x.ref_type" :to="`/gl/journals?ref_type=${x.ref_type}`" class="chip bg-navy/8 text-navy hover:bg-navy/15">{{ x.ref_type }} · {{ num(x.n) }}</RouterLink>
          </div>
          <div class="px-3 pb-3 text-xs text-slate-500">Closed periods: {{ s.locked.join(', ') || 'none' }}</div>
        </div>
      </div>
    </div>
    <div v-else class="card p-8 text-center text-slate-400">Loading…</div>
  </template>
  <GlStatements v-else-if="tab === 'statements'" />
  <GlJournals v-else-if="tab === 'journals'" />
  <GlLedger v-else-if="tab === 'ledger'" />
  <GlVouchers v-else-if="tab === 'vouchers'" @changed="load" />
  <GlBank v-else-if="tab === 'bank'" />
  <GlBudgets v-else-if="tab === 'budgets'" />
  <GlTreasury v-else-if="tab === 'treasury'" />
  <GlPeriods v-else-if="tab === 'periods'" />
  <GlSetup v-else-if="tab === 'setup'" />
</template>
