<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { tk, pct } from '../../fmt';

const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const from = ref(today().slice(0, 7));
const to = ref(today().slice(0, 7));
const data = ref<any>(null);
const edit = ref<Record<string, number>>({});
const accounts = ref<any[]>([]);
const editing = ref(false);
const load = async () => (data.value = await api.get(`/gl/budgets?from=${from.value}&to=${to.value}`));
onMounted(async () => { accounts.value = (await api.get('/gl/accounts')).filter((a: any) => ['income', 'expense'].includes(a.type)); load(); });
const rows = computed(() => data.value?.rows ?? []);
const tot = (type: string, k: string) => rows.value.filter((r: any) => r.type === type).reduce((s: number, r: any) => s + r[k], 0);
function startEdit() {
  edit.value = Object.fromEntries(accounts.value.map((a) => [a.code, rows.value.find((r: any) => r.code === a.code)?.budget ?? 0]));
  editing.value = true;
}
async function save() {
  const items = Object.entries(edit.value).filter(([, v]) => v !== null && v !== undefined).map(([account_code, amount]) => ({ account_code, period: from.value, amount: +amount || 0 }));
  await api.put('/gl/budgets', { items });
  toast(`Budget for ${from.value} saved`);
  editing.value = false; load();
}
</script>

<template>
  <div class="mb-3 flex flex-wrap items-end gap-2">
    <div><label class="label">From month</label><input v-model="from" type="month" class="input" @change="load" /></div>
    <div><label class="label">To month</label><input v-model="to" type="month" class="input" @change="load" /></div>
    <div class="flex-1" />
    <button v-if="can('gl', 'w') && !editing" class="btn-ghost" @click="startEdit">Edit budget for {{ from }}</button>
  </div>
  <div v-if="editing" class="card mb-4 overflow-x-auto">
    <div class="card-h">Budget {{ from }} (monthly, BDT) <span class="flex gap-2"><button class="btn-ghost btn-sm" @click="editing = false">Cancel</button><button class="btn-primary btn-sm" @click="save">Save</button></span></div>
    <div class="grid gap-2 p-4 md:grid-cols-3">
      <div v-for="a in accounts" :key="a.code"><label class="label">{{ a.code }} · {{ a.name }}</label><input v-model.number="edit[a.code]" type="number" class="input text-right" /></div>
    </div>
  </div>
  <div v-if="data" class="card overflow-x-auto">
    <div class="card-h">Budget vs actual · {{ data.from }} – {{ data.to }} <span class="text-xs font-normal text-slate-500">variance shown as favourable (+) / adverse (−)</span></div>
    <table class="tbl">
      <thead><tr><th>Account</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th><th class="num">Used</th><th class="w-48"></th></tr></thead>
      <tbody>
        <template v-for="type in ['income', 'expense']" :key="type">
          <tr><td colspan="6" class="bg-slate-50 text-xs font-semibold text-slate-500 uppercase">{{ type === 'income' ? 'Income' : 'Expenses' }}</td></tr>
          <tr v-for="r in rows.filter((x: any) => x.type === type)" :key="r.code">
            <td><RouterLink :to="`/gl/ledger?account=${r.code}`" class="hover:text-molten">{{ r.code }} · {{ r.name }}</RouterLink></td>
            <td class="num">{{ tk(r.budget) }}</td><td class="num">{{ tk(r.actual) }}</td>
            <td :class="['num font-medium', r.favourable ? 'text-ok' : 'text-bad']">{{ tk(r.variance) }}</td><td class="num">{{ r.used_pct == null ? '—' : pct(r.used_pct, 0) }}</td>
            <td><div class="h-2 rounded bg-slate-100"><div class="h-2 rounded" :class="r.favourable ? 'bg-ok' : 'bg-bad'" :style="{ width: Math.min(100, r.used_pct ?? 0) + '%' }" /></div></td>
          </tr>
          <tr class="font-semibold"><td>Total {{ type }}</td><td class="num">{{ tk(tot(type, 'budget')) }}</td><td class="num">{{ tk(tot(type, 'actual')) }}</td><td class="num">{{ tk(tot(type, 'variance')) }}</td><td colspan="2"></td></tr>
        </template>
        <tr v-if="!rows.length"><td colspan="6" class="py-8 text-center text-slate-400">No budget or actuals for this range.</td></tr>
      </tbody>
    </table>
  </div>
</template>
