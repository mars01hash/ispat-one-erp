<script setup lang="ts">
// Module 18 extras — standard cost per stage, monthly variance analysis, scenario simulator and break-even.
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { t } from '../../i18n';
import { num, tk, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';

const tab = ref<'variance' | 'simulator' | 'standards'>('variance');
const w = can('costing', 'w');
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const period = ref(today().slice(0, 7));
const v = ref<any>(null);
const trend = ref<any[]>([]);
const std = ref<any>(null);
const inp = ref<any>({});
const sim = ref<any>(null);
const loadVar = async () => (v.value = await api.get(`/costing/variance?period=${period.value}`));
async function loadStd() { std.value = await api.get('/costing/standards'); }
async function simulate() { sim.value = await api.post('/costing/simulate', inp.value); }
onMounted(async () => {
  loadVar(); loadStd();
  trend.value = await api.get('/costing/trend');
  const b = await api.get('/costing/baseline');
  inp.value = { ...b };
  simulate();
});
async function saveStd(s: any) { std.value = { ...(await api.put(`/costing/standards/${s.id}`, { std_qty: s.std_qty, std_price: s.std_price })), params: std.value.params }; toast(`${s.label} updated`); loadVar(); }
async function saveParam(p: any) { await api.put(`/costing/params/${p.key}`, { value: p.value }); toast(`${p.label} updated`); loadVar(); }
async function reset() { inp.value = { ...(await api.get('/costing/baseline')) }; simulate(); }
const FIELDS: [string, string, number][] = [['scrap_price_local', 'Local scrap price (BDT/MT)', 500], ['import_share_pct', 'Imported scrap share (%)', 1], ['import_scrap_usd', 'Imported scrap CFR (USD/MT)', 5], ['fx_rate', 'Exchange rate (BDT/USD)', 0.5], ['power_tariff', 'Power tariff (BDT/kWh)', 0.1], ['melt_kwh_per_mt', 'Melt power (kWh/MT billet)', 5], ['melt_yield_pct', 'Melt yield (billet ÷ charge, %)', 0.1], ['mill_yield_pct', 'Rolling yield (%)', 0.1], ['selling_price', 'Selling price ex-VAT (BDT/MT)', 500], ['volume_mt_month', 'Volume (MT / month)', 100], ['fixed_cost_month', 'Fixed costs (BDT / month)', 100000]];
const varClass = (x: number) => (x > 0.5 ? 'text-bad' : x < -0.5 ? 'text-ok' : '');
</script>

<template>
  <PageHead :title="t('Standard costing')" sub="Standards per stage, actual-vs-standard variances (price, usage, yield) from heats and rolling shifts, and a what-if simulator for scrap price, power tariff, exchange rate and yield. Adverse variances in red.">
    <RouterLink to="/finance" class="btn-ghost">Actual cost per size →</RouterLink>
  </PageHead>
  <div class="tabs mb-4">
    <span :class="['tab', tab === 'variance' && 'active']" @click="tab = 'variance'">Variance analysis</span>
    <span :class="['tab', tab === 'simulator' && 'active']" @click="tab = 'simulator'">Scenario simulator & break-even</span>
    <span :class="['tab', tab === 'standards' && 'active']" @click="tab = 'standards'">Standards</span>
  </div>

  <template v-if="tab === 'variance'">
    <div class="mb-3 flex items-end gap-2"><div><label class="label">Month</label><input v-model="period" type="month" class="input" @change="loadVar" /></div></div>
    <div v-if="v" class="space-y-4">
      <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Billet cost / MT — actual" :value="tk(v.melt.act_per_mt)" :sub="`standard ${tk(v.melt.std_per_mt)}`" :tone="(v.melt.act_per_mt ?? 0) > (v.melt.std_per_mt ?? 0) ? 'bad' : 'ok'" />
        <Kpi label="Melt yield" :value="pct(v.melt.melt_yield_pct)" :sub="`standard ${pct(v.melt.std_yield_pct)}`" />
        <Kpi label="Rebar cost / MT — actual" :value="tk(v.mill.act_per_mt)" :sub="`standard ${tk(v.mill.std_per_mt)}`" :tone="(v.mill.act_per_mt ?? 0) > (v.mill.std_per_mt ?? 0) ? 'bad' : 'ok'" />
        <Kpi label="Rolling yield" :value="pct(v.mill.mill_yield_pct)" :sub="`standard ${pct(v.mill.std_yield_pct)}`" />
      </div>
      <div v-for="[k, label, out] in [['melt', `Melt shop & CCM · ${v.heats} heats`, 'billet'], ['mill', `Rolling mill · ${v.shifts} shifts`, 'FG']]" :key="k" class="card overflow-x-auto">
        <div class="card-h">{{ label }} · output {{ num(v[k].output_mt, 1) }} MT {{ out }}</div>
        <table class="tbl">
          <thead><tr><th>Element</th><th class="num">Actual qty</th><th class="num">Standard qty</th><th class="num">Actual price</th><th class="num">Std price</th><th class="num">Actual cost</th><th class="num">Standard cost</th><th class="num">Price var.</th><th class="num">Usage / yield var.</th><th class="num">Total</th></tr></thead>
          <tbody>
            <tr v-for="l in v[k].lines" :key="l.element">
              <td>{{ l.label }} <span class="text-xs text-slate-400">({{ l.uom }})</span></td><td class="num">{{ num(l.act_qty, 1) }}</td><td class="num">{{ num(l.std_qty, 1) }}</td>
              <td class="num">{{ num(l.act_price, 2) }}</td><td class="num">{{ num(l.std_price, 2) }}</td><td class="num">{{ tk(l.act_cost) }}</td><td class="num">{{ tk(l.std_cost) }}</td>
              <td :class="['num', varClass(l.price_var)]">{{ tk(l.price_var) }}</td><td :class="['num', varClass(l.qty_var)]">{{ tk(l.qty_var) }} <span class="text-[10px] text-slate-400">{{ l.basis }}</span></td><td :class="['num font-semibold', varClass(l.total_var)]">{{ tk(l.total_var) }}</td>
            </tr>
            <tr v-if="!v[k].lines.length"><td colspan="10" class="py-6 text-center text-slate-400">No production in this month.</td></tr>
            <tr v-else class="font-semibold"><td colspan="5">Total</td><td class="num">{{ tk(v[k].act_cost) }}</td><td class="num">{{ tk(v[k].std_cost) }}</td><td :class="['num', varClass(v[k].price_var)]">{{ tk(v[k].price_var) }}</td><td :class="['num', varClass(v[k].qty_var)]">{{ tk(v[k].qty_var) }}</td><td :class="['num', varClass(v[k].total_var)]">{{ tk(v[k].total_var) }}</td></tr>
          </tbody>
        </table>
      </div>
      <div v-if="trend.length" class="card overflow-x-auto">
        <div class="card-h">Trend — cost per MT, actual vs standard</div>
        <table class="tbl"><thead><tr><th>Month</th><th class="num">Billet actual</th><th class="num">Billet std</th><th class="num">Rebar actual</th><th class="num">Rebar std</th><th class="num">Melt variance</th><th class="num">Mill variance</th></tr></thead>
          <tbody><tr v-for="r in trend" :key="r.period"><td>{{ r.period }}</td><td class="num">{{ tk(r.billet_act) }}</td><td class="num">{{ tk(r.billet_std) }}</td><td class="num">{{ tk(r.rebar_act) }}</td><td class="num">{{ tk(r.rebar_std) }}</td><td :class="['num', varClass(r.melt_var)]">{{ tk(r.melt_var) }}</td><td :class="['num', varClass(r.mill_var)]">{{ tk(r.mill_var) }}</td></tr></tbody>
        </table>
      </div>
    </div>
  </template>

  <div v-else-if="tab === 'simulator'" class="grid gap-4 lg:grid-cols-3">
    <div class="card p-4">
      <div class="mb-2 flex items-center justify-between"><b class="text-navy">Assumptions</b><button class="btn-ghost btn-sm" @click="reset">Reset to last 30 days</button></div>
      <div v-for="[k, label, step] in FIELDS" :key="k" class="mb-2"><label class="label">{{ label }}</label><input v-model.number="inp[k]" type="number" :step="step" class="input" @change="simulate" /></div>
      <p class="text-[11px] text-slate-400">Fixed costs default to last month's GL expenses excluding COGS ({{ inp.fixed_source }}).</p>
    </div>
    <div v-if="sim" class="space-y-4 lg:col-span-2">
      <div class="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Kpi label="Scrap mix / MT" :value="tk(sim.scrap_mix_per_mt)" />
        <Kpi label="Billet cost / MT" :value="tk(sim.billet_cost_per_mt)" />
        <Kpi label="Rebar cost / MT" :value="tk(sim.rebar_cost_per_mt)" />
        <Kpi label="Margin / MT" :value="tk(sim.margin_per_mt)" :sub="pct(sim.margin_pct)" :tone="sim.margin_per_mt >= 0 ? 'ok' : 'bad'" />
        <Kpi label="Profit / month" :value="tk(sim.profit_month)" :tone="sim.profit_month >= 0 ? 'ok' : 'bad'" :sub="`contribution ${tk(sim.contribution_month)}`" />
        <Kpi label="Break-even volume" :value="sim.break_even_mt ? `${num(sim.break_even_mt)} MT` : 'n/a'" :sub="`break-even price ${tk(sim.break_even_price)}`" :tone="sim.break_even_mt && sim.break_even_mt <= sim.inputs.volume_mt_month ? 'ok' : 'warn'" />
      </div>
      <div class="card overflow-x-auto">
        <div class="card-h">Sensitivity — margin per MT (rows: local scrap price, columns: selling price)</div>
        <table class="tbl">
          <thead><tr><th>Scrap ↓ / Price →</th><th v-for="p in sim.sensitivity.price" :key="p" class="num">{{ num(p) }}</th></tr></thead>
          <tbody><tr v-for="(s, i) in sim.sensitivity.scrap" :key="s"><td class="font-medium">{{ num(s) }}</td>
            <td v-for="(m, j) in sim.sensitivity.grid[i]" :key="j" :class="['num', m < 0 ? 'bg-bad/10 text-bad' : 'bg-ok/5 text-ok', i === 3 && j === 3 ? 'font-bold' : '']">{{ num(m) }}</td></tr></tbody>
        </table>
      </div>
    </div>
  </div>

  <div v-else-if="std" class="grid gap-4 xl:grid-cols-3">
    <div v-for="[k, label, total] in [['melt', 'Melt shop — per MT billet', std.billet_per_mt], ['mill', 'Rolling mill — per MT rebar', std.rebar_per_mt]]" :key="k" class="card overflow-x-auto">
      <div class="card-h">{{ label }} <span>{{ tk(total) }}</span></div>
      <table class="tbl"><thead><tr><th>Element</th><th class="num">Qty / MT</th><th class="num">Price</th><th class="num">Cost</th><th></th></tr></thead>
        <tbody><tr v-for="s in std[k]" :key="s.id">
          <td class="text-xs">{{ s.label }}<div class="text-slate-400">{{ s.uom }}</div></td>
          <td><input v-model.number="s.std_qty" type="number" step="0.001" class="input w-24 text-right" :disabled="!w" /></td>
          <td><input v-if="s.element !== 'billet'" v-model.number="s.std_price" type="number" step="0.01" class="input w-28 text-right" :disabled="!w" /><span v-else class="text-xs text-slate-400">billet std</span></td>
          <td class="num">{{ tk(s.cost) }}</td><td><button v-if="w" class="btn-ghost btn-sm" @click="saveStd(s)">Save</button></td>
        </tr></tbody>
      </table>
    </div>
    <div class="card overflow-x-auto">
      <div class="card-h">Actual input prices & simulator parameters</div>
      <table class="tbl"><tbody><tr v-for="p in std.params" :key="p.key"><td class="text-xs">{{ p.label }}</td><td><input v-model.number="p.value" type="number" class="input w-32 text-right" :disabled="!w" /></td><td><button v-if="w" class="btn-ghost btn-sm" @click="saveParam(p)">Save</button></td></tr></tbody></table>
    </div>
  </div>
</template>
