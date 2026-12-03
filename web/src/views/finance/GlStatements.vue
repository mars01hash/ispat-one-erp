<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../../api';
import { store } from '../../store';
import { t } from '../../i18n';
import { tk, pct, date } from '../../fmt';

const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const kind = ref<'tb' | 'pl' | 'bs' | 'cf'>('pl');
const from = ref(today().slice(0, 8) + '01');
const to = ref(today());
const cc = ref('');
const ccs = ref<any[]>([]);
const data = ref<any>(null);
async function load() {
  data.value = null;
  const qs = kind.value === 'bs' ? `asof=${to.value}` : `from=${from.value}&to=${to.value}&cc=${cc.value}`;
  data.value = await api.get(`/gl/${kind.value}?${qs}`);
}
onMounted(async () => { ccs.value = await api.get('/gl/cost-centers'); load(); });
watch([kind, cc], load);
const preset = (k: 'mtd' | 'last' | 'ytd') => {
  const d = today();
  if (k === 'mtd') { from.value = d.slice(0, 8) + '01'; to.value = d; }
  if (k === 'last') { const x = new Date(d.slice(0, 8) + '01'); x.setUTCDate(0); to.value = x.toISOString().slice(0, 10); from.value = to.value.slice(0, 8) + '01'; }
  if (k === 'ytd') { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); from.value = `${m >= 7 ? y : y - 1}-07-01`; to.value = d; }
  load();
};
const SECTIONS: [string, string][] = [['revenue', 'Revenue'], ['cogs', 'Cost of goods sold'], ['opex', 'Operating expenses'], ['other_income', 'Other income'], ['finance', 'Finance cost'], ['tax', 'Income tax']];
const plRows = (sec: string) => (data.value?.rows ?? []).filter((r: any) => r.section === sec);
const ledger = (code: string) => `/gl/ledger?account=${code}&from=${from.value}&to=${to.value}${cc.value ? '&cc=' + cc.value : ''}`;
const bsGroups = computed(() => data.value?.groups ? [
  ['Non-current assets', data.value.groups.non_current_assets], ['Current assets', data.value.groups.current_assets],
] : []);
</script>

<template>
  <div class="mb-4 flex flex-wrap items-end gap-2">
    <div class="tabs mr-2">
      <span :class="['tab', kind === 'pl' && 'active']" @click="kind = 'pl'">{{ t('Profit & loss') }}</span>
      <span :class="['tab', kind === 'bs' && 'active']" @click="kind = 'bs'">{{ t('Balance sheet') }}</span>
      <span :class="['tab', kind === 'cf' && 'active']" @click="kind = 'cf'">{{ t('Cash flow') }}</span>
      <span :class="['tab', kind === 'tb' && 'active']" @click="kind = 'tb'">{{ t('Trial balance') }}</span>
    </div>
    <div v-if="kind !== 'bs'"><label class="label">From</label><input v-model="from" type="date" class="input" @change="load" /></div>
    <div><label class="label">{{ kind === 'bs' ? 'As at' : 'To' }}</label><input v-model="to" type="date" class="input" @change="load" /></div>
    <div v-if="kind === 'pl' || kind === 'tb'"><label class="label">Cost centre</label><select v-model="cc" class="input"><option value="">All</option><option v-for="c in ccs" :key="c.code" :value="c.code">{{ c.code }} · {{ c.name }}</option></select></div>
    <div v-if="kind !== 'bs'" class="flex gap-1"><button class="btn-ghost btn-sm" @click="preset('mtd')">MTD</button><button class="btn-ghost btn-sm" @click="preset('last')">Last month</button><button class="btn-ghost btn-sm" @click="preset('ytd')">FY to date</button></div>
  </div>

  <div v-if="!data" class="card p-8 text-center text-slate-400">Loading…</div>

  <!-- Profit & loss -->
  <div v-else-if="kind === 'pl'" class="card max-w-4xl overflow-x-auto">
    <div class="card-h">Statement of profit or loss · {{ date(data.from) }} – {{ date(data.to) }}{{ data.cc ? ` · ${data.cc}` : '' }}</div>
    <table class="tbl">
      <tbody>
        <template v-for="[sec, label] in SECTIONS" :key="sec">
          <tr v-if="plRows(sec).length"><td colspan="2" class="bg-slate-50 text-xs font-semibold tracking-wide text-slate-500 uppercase">{{ label }}</td></tr>
          <tr v-for="r in plRows(sec)" :key="r.code"><td class="pl-6"><RouterLink :to="ledger(r.code)" class="hover:text-molten">{{ r.code }} · {{ r.name }}</RouterLink></td><td class="num">{{ tk(r.amount) }}</td></tr>
          <tr v-if="sec === 'cogs'" class="font-semibold"><td>Gross profit <span class="text-xs font-normal text-slate-400">({{ pct(data.totals.gross_margin_pct) }})</span></td><td class="num">{{ tk(data.totals.gross_profit) }}</td></tr>
          <tr v-if="sec === 'other_income'" class="font-semibold"><td>Operating profit (EBIT)</td><td class="num">{{ tk(data.totals.ebit) }}</td></tr>
        </template>
        <tr class="font-semibold"><td>Profit before tax</td><td class="num">{{ tk(data.totals.pbt) }}</td></tr>
        <tr class="text-base font-bold"><td>Net profit / (loss)</td><td :class="['num', data.totals.net_profit < 0 ? 'text-bad' : 'text-ok']">{{ tk(data.totals.net_profit) }}</td></tr>
        <tr v-if="!data.rows.length"><td colspan="2" class="py-8 text-center text-slate-400">No income or expense posted in this range.</td></tr>
      </tbody>
    </table>
  </div>

  <!-- Balance sheet -->
  <div v-else-if="kind === 'bs'" class="grid max-w-6xl gap-4 lg:grid-cols-2">
    <div class="card overflow-x-auto">
      <div class="card-h">Assets · as at {{ date(data.asof) }}</div>
      <table class="tbl"><tbody>
        <template v-for="[label, rows] in bsGroups" :key="label">
          <tr><td colspan="2" class="bg-slate-50 text-xs font-semibold text-slate-500 uppercase">{{ label }}</td></tr>
          <tr v-for="r in rows" :key="r.code"><td class="pl-6"><RouterLink :to="`/gl/ledger?account=${r.code}&from=2000-01-01&to=${data.asof}`" class="hover:text-molten">{{ r.code }} · {{ r.name }}</RouterLink></td><td :class="['num', r.amount < 0 && 'text-slate-500']">{{ tk(r.amount) }}</td></tr>
        </template>
        <tr class="font-bold"><td>Total assets</td><td class="num">{{ tk(data.totals.assets) }}</td></tr>
      </tbody></table>
    </div>
    <div class="card overflow-x-auto">
      <div class="card-h">Equity & liabilities <span :class="['chip', data.balanced ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">{{ data.balanced ? 'balances' : `difference ${tk(data.difference, 2)}` }}</span></div>
      <table class="tbl"><tbody>
        <tr><td colspan="2" class="bg-slate-50 text-xs font-semibold text-slate-500 uppercase">Equity</td></tr>
        <tr v-for="r in data.equity" :key="r.code"><td class="pl-6">{{ r.code }} · {{ r.name }}</td><td class="num">{{ tk(r.amount) }}</td></tr>
        <tr><td class="pl-6">Profit / (loss) not yet closed to retained earnings</td><td :class="['num', data.profit < 0 && 'text-bad']">{{ tk(data.profit) }}</td></tr>
        <tr><td colspan="2" class="bg-slate-50 text-xs font-semibold text-slate-500 uppercase">Non-current liabilities</td></tr>
        <tr v-for="r in data.groups.non_current_liabilities" :key="r.code"><td class="pl-6"><RouterLink :to="`/gl/ledger?account=${r.code}&from=2000-01-01&to=${data.asof}`" class="hover:text-molten">{{ r.code }} · {{ r.name }}</RouterLink></td><td class="num">{{ tk(r.amount) }}</td></tr>
        <tr><td colspan="2" class="bg-slate-50 text-xs font-semibold text-slate-500 uppercase">Current liabilities</td></tr>
        <tr v-for="r in data.groups.current_liabilities" :key="r.code"><td class="pl-6"><RouterLink :to="`/gl/ledger?account=${r.code}&from=2000-01-01&to=${data.asof}`" class="hover:text-molten">{{ r.code }} · {{ r.name }}</RouterLink></td><td class="num">{{ tk(r.amount) }}</td></tr>
        <tr class="font-bold"><td>Total equity & liabilities</td><td class="num">{{ tk(data.totals.liabilities_and_equity) }}</td></tr>
      </tbody></table>
    </div>
  </div>

  <!-- Cash flow -->
  <div v-else-if="kind === 'cf'" class="card max-w-4xl overflow-x-auto">
    <div class="card-h">Cash flow statement (indirect, simplified) · {{ date(data.from) }} – {{ date(data.to) }} <span :class="['chip', data.reconciles ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">{{ data.reconciles ? 'reconciles to cash' : 'does not reconcile' }}</span></div>
    <table class="tbl"><tbody>
      <template v-for="[k, label] in [['operating', 'Operating activities'], ['investing', 'Investing activities'], ['financing', 'Financing activities']]" :key="k">
        <tr><td colspan="2" class="bg-slate-50 text-xs font-semibold text-slate-500 uppercase">{{ label }}</td></tr>
        <tr v-for="(r, i) in data.items[k]" :key="i"><td class="pl-6">{{ r.label }}</td><td :class="['num', r.amount < 0 && 'text-bad']">{{ tk(r.amount) }}</td></tr>
        <tr v-if="!data.items[k].length"><td class="pl-6 text-slate-400" colspan="2">—</td></tr>
        <tr class="font-semibold"><td>Net cash from {{ label.toLowerCase() }}</td><td class="num">{{ tk(data.totals[k]) }}</td></tr>
      </template>
      <tr class="font-bold"><td>Net change in cash & bank</td><td class="num">{{ tk(data.totals.net_change) }}</td></tr>
      <tr><td>Opening cash & bank</td><td class="num">{{ tk(data.opening_cash) }}</td></tr>
      <tr class="font-bold"><td>Closing cash & bank</td><td class="num">{{ tk(data.closing_cash) }}</td></tr>
    </tbody></table>
    <p class="p-4 text-xs text-slate-500">Indirect method: net profit adjusted for depreciation and working-capital movements; non-cash balance-sheet movements are classified by account (fixed assets & CWIP → investing; loans & equity → financing).</p>
  </div>

  <!-- Trial balance -->
  <div v-else class="card overflow-x-auto">
    <div class="card-h">Trial balance · {{ date(data.from) }} – {{ date(data.to) }}{{ data.cc ? ` · ${data.cc}` : '' }} <span :class="['chip', data.balanced ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad']">{{ data.balanced ? 'balanced' : 'NOT balanced' }}</span></div>
    <table class="tbl">
      <thead><tr><th>Account</th><th>Type</th><th class="num">Opening</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Closing Dr</th><th class="num">Closing Cr</th></tr></thead>
      <tbody>
        <tr v-for="r in data.rows" :key="r.code">
          <td><RouterLink :to="ledger(r.code)" class="text-navy hover:text-molten">{{ r.code }} · {{ r.name }}</RouterLink></td><td class="text-xs text-slate-500">{{ r.type }}</td>
          <td class="num">{{ tk(r.opening) }}</td><td class="num">{{ tk(r.debit) }}</td><td class="num">{{ tk(r.credit) }}</td>
          <td class="num">{{ r.closing > 0 ? tk(r.closing) : '' }}</td><td class="num">{{ r.closing < 0 ? tk(-r.closing) : '' }}</td>
        </tr>
        <tr v-if="!data.rows.length"><td colspan="7" class="py-8 text-center text-slate-400">No balances.</td></tr>
        <tr class="font-bold"><td colspan="3">Totals</td><td class="num">{{ tk(data.totals.debit) }}</td><td class="num">{{ tk(data.totals.credit) }}</td><td class="num">{{ tk(data.totals.closing_dr) }}</td><td class="num">{{ tk(data.totals.closing_cr) }}</td></tr>
      </tbody>
    </table>
  </div>
</template>
