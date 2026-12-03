<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, toast } from '../../store';

const map = ref<any[]>([]);
const accounts = ref<any[]>([]);
const ccs = ref<any[]>([]);
const acc = ref<any>({ code: '', name: '', type: 'expense' });
const load = async () => { [map.value, accounts.value, ccs.value] = await Promise.all([api.get('/gl/auto-map'), api.get('/gl/accounts'), api.get('/gl/cost-centers')]); };
onMounted(load);
async function setMap(m: any, account: string) { await api.put(`/gl/auto-map/${m.key}`, { account }); toast(`${m.label} → ${account}`); load(); }
async function addAccount() { await api.post('/gl/accounts', acc.value); toast(`Account ${acc.value.code} added`); acc.value = { code: '', name: '', type: 'expense' }; load(); }
const RULES = [
  ['MRR (scrap receipt)', 'Dr 1300 scrap inventory', 'Cr 2100 supplier (party)'],
  ['Heat', 'Dr 1310 billets at stock cost · Dr 1300 return scrap', 'Cr 1300 scrap consumed · Cr 2500 conversion absorbed'],
  ['Rolling shift', 'Dr 1320 FG · Dr 1300 end-cuts', 'Cr 1310 billets · Cr 2500 conversion absorbed'],
  ['Dispatch invoice', 'Dr 1200 receivable (value + VAT) · Dr 5100 COGS', 'Cr 4100 sales · Cr 2200 output VAT · Cr 1320 FG at stock cost'],
  ['Verified receipt', 'Dr 1120 bank (1110 if cash)', 'Cr 1200 receivable (party)'],
  ['Opening stock', 'Dr inventory', 'Cr 3200 opening balances'],
];
</script>

<template>
  <div class="grid gap-4 xl:grid-cols-2">
    <div class="card overflow-x-auto">
      <div class="card-h">Auto-posting rules (operational documents → journals)</div>
      <table class="tbl"><thead><tr><th>Document</th><th>Debit</th><th>Credit</th></tr></thead>
        <tbody><tr v-for="r in RULES" :key="r[0]"><td class="font-medium">{{ r[0] }}</td><td class="text-xs">{{ r[1] }}</td><td class="text-xs">{{ r[2] }}</td></tr></tbody>
      </table>
      <div class="card-h border-t">Account mapping <span class="text-xs font-normal text-slate-400">applies to documents posted after a change</span></div>
      <table class="tbl"><tbody>
        <tr v-for="m in map" :key="m.key"><td class="text-xs">{{ m.label }}</td><td>
          <select :value="m.account" class="input" :disabled="!can('gl', 'w')" @change="setMap(m, ($event.target as HTMLSelectElement).value)"><option v-for="a in accounts" :key="a.code" :value="a.code">{{ a.code }} · {{ a.name }}</option></select>
        </td></tr>
      </tbody></table>
    </div>
    <div class="space-y-4">
      <div class="card overflow-x-auto">
        <div class="card-h">Chart of accounts <span class="text-xs font-normal text-slate-400">{{ accounts.length }} accounts</span></div>
        <div class="max-h-96 overflow-y-auto"><table class="tbl"><tbody>
          <tr v-for="a in accounts" :key="a.code"><td><RouterLink :to="`/gl/ledger?account=${a.code}`" class="text-navy hover:text-molten">{{ a.code }}</RouterLink></td><td>{{ a.name }}</td><td class="text-xs text-slate-500">{{ a.type }}</td></tr>
        </tbody></table></div>
        <div v-if="can('gl', 'w')" class="flex flex-wrap items-end gap-2 border-t border-slate-100 p-3">
          <div><label class="label">Code</label><input v-model="acc.code" class="input w-24" maxlength="4" /></div>
          <div class="flex-1"><label class="label">Name</label><input v-model="acc.name" class="input" /></div>
          <div><label class="label">Type</label><select v-model="acc.type" class="input"><option>asset</option><option>liability</option><option>equity</option><option>income</option><option>expense</option></select></div>
          <button class="btn-primary" :disabled="!acc.code || !acc.name" @click="addAccount">Add</button>
        </div>
      </div>
      <div class="card">
        <div class="card-h">Cost centres</div>
        <div class="flex flex-wrap gap-2 p-3"><span v-for="c in ccs" :key="c.code" class="chip bg-navy/8 text-navy">{{ c.code }} · {{ c.name }}</span></div>
      </div>
    </div>
  </div>
</template>
