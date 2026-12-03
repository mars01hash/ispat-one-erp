<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, loadMeta } from '../api';
import { can, toast } from '../store';
import { t } from '../i18n';
import PageHead from '../components/PageHead.vue';
import Modal from '../components/Modal.vue';

type Field = { k: string; l: string; type?: 'number' | 'bool' | 'select'; opts?: string[] };
const DEFS: Record<string, { title: string; fields: Field[] }> = {
  customers: { title: 'Customers / dealers', fields: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Name' }, { k: 'type', l: 'Type', type: 'select', opts: ['Dealer', 'Sub-dealer', 'Retailer', 'Project', 'Corporate', 'Government', 'Export'] }, { k: 'zone', l: 'Zone' }, { k: 'district', l: 'District' }, { k: 'phone', l: 'Phone' }, { k: 'credit_limit', l: 'Credit limit', type: 'number' }, { k: 'credit_days', l: 'Credit days', type: 'number' }, { k: 'security_deposit', l: 'Security deposit', type: 'number' }, { k: 'bin', l: 'BIN' }, { k: 'tin', l: 'TIN' }, { k: 'sales_officer', l: 'Sales officer' }, { k: 'blocked', l: 'Blocked', type: 'bool' }] },
  vendors: { title: 'Vendors', fields: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Name' }, { k: 'type', l: 'Type', type: 'select', opts: ['Trader', 'Ship-breaker', 'Collector', 'Manufacturer', 'Service'] }, { k: 'origin', l: 'Origin' }, { k: 'phone', l: 'Phone' }, { k: 'tin', l: 'TIN' }, { k: 'bin', l: 'BIN' }, { k: 'rating', l: 'Rating', type: 'number' }, { k: 'blacklisted', l: 'Blacklisted', type: 'bool' }] },
  scrap_grades: { title: 'Scrap grades & rate board', fields: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Name' }, { k: 'yield_factor', l: 'Yield factor', type: 'number' }, { k: 'std_deduction_pct', l: 'Std deduction %', type: 'number' }, { k: 'rate_per_mt', l: 'Rate / MT', type: 'number' }, { k: 'active', l: 'Active', type: 'bool' }] },
  products: { title: 'Finished goods', fields: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Name' }, { k: 'grade', l: 'Grade' }, { k: 'size_mm', l: 'Size mm', type: 'number' }, { k: 'kg_per_m', l: 'kg/m', type: 'number' }, { k: 'length_m', l: 'Length m', type: 'number' }, { k: 'pcs_per_bundle', l: 'Pcs / bundle', type: 'number' }, { k: 'brand', l: 'Brand' }, { k: 'active', l: 'Active', type: 'bool' }] },
  steel_grades: { title: 'Steel grade specifications', fields: [{ k: 'code', l: 'Grade' }, { k: 'standard', l: 'Standard' }, ...['c_max', 'mn_max', 'si_max', 's_max', 'p_max', 'cu_max', 'cev_max', 'ys_min', 'ys_max', 'ts_ys_min', 'elong_min', 'agt_min'].map((k) => ({ k, l: k.replace('_', ' '), type: 'number' as const }))] },
  vehicles: { title: 'Vehicles', fields: [{ k: 'reg_no', l: 'Registration' }, { k: 'type', l: 'Type' }, { k: 'ownership', l: 'Ownership', type: 'select', opts: ['Own', 'Hired', 'Customer'] }, { k: 'transporter', l: 'Transporter' }, { k: 'std_tare_kg', l: 'Std tare kg', type: 'number' }, { k: 'capacity_mt', l: 'Capacity MT', type: 'number' }] },
  zones: { title: 'Sales zones', fields: [{ k: 'code', l: 'Code' }, { k: 'name', l: 'Name' }, { k: 'name_bn', l: 'Name (বাংলা)' }, { k: 'freight_per_mt', l: 'Freight / MT', type: 'number' }] },
};
const route = useRoute();
const router = useRouter();
const entity = computed(() => (route.params.entity as string) || 'customers');
const def = computed(() => DEFS[entity.value]);
const rows = ref<any[]>([]);
const q = ref('');
async function load() { rows.value = await api.get(`/masters/${entity.value}`); }
onMounted(load);
watch(entity, load);
const filtered = computed(() => rows.value.filter((r) => !q.value || JSON.stringify(r).toLowerCase().includes(q.value.toLowerCase())).slice(0, 300));

const edit = ref<any>(null);
async function save() {
  const body = { ...edit.value };
  for (const f of def.value.fields) if (f.type === 'bool') body[f.k] = body[f.k] ? 1 : 0;
  if (edit.value.id) await api.put(`/masters/${entity.value}/${edit.value.id}`, body);
  else await api.post(`/masters/${entity.value}`, body);
  toast('Saved. The change is in the audit trail.');
  edit.value = null;
  load();
  loadMeta();
}
</script>

<template>
  <PageHead :title="t('Masters')" sub="Configuration over customisation: grades, specs, rates and parties are data, not code.">
    <button v-if="can('masters', 'w')" class="btn-primary" @click="edit = {}">+ Add</button>
  </PageHead>
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="(d, k) in DEFS" :key="k" :class="['tab whitespace-nowrap', entity === k && 'active']" @click="router.push(`/masters/${k}`)">{{ d.title }}</span>
  </div>
  <input v-model="q" class="input mb-3 max-w-sm" placeholder="Filter…" />
  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th v-for="f in def.fields" :key="f.k">{{ f.l }}</th><th></th></tr></thead>
      <tbody>
        <tr v-for="r in filtered" :key="r.id">
          <td v-for="f in def.fields" :key="f.k" :class="f.type === 'number' ? 'num' : ''">{{ f.type === 'bool' ? (r[f.k] ? '✓' : '') : r[f.k] }}</td>
          <td><button v-if="can('masters', 'w')" class="text-xs text-molten" @click="edit = { ...r }">Edit</button></td>
        </tr>
      </tbody>
    </table>
  </div>
  <Modal v-if="edit" :title="(edit.id ? 'Edit ' : 'New ') + def.title.toLowerCase()" @close="edit = null">
    <div class="grid grid-cols-2 gap-3">
      <div v-for="f in def.fields" :key="f.k">
        <label class="label">{{ f.l }}</label>
        <label v-if="f.type === 'bool'" class="flex items-center gap-2 text-sm"><input v-model="edit[f.k]" type="checkbox" :true-value="1" :false-value="0" /> Yes</label>
        <select v-else-if="f.type === 'select'" v-model="edit[f.k]" class="input"><option v-for="o in f.opts" :key="o">{{ o }}</option></select>
        <input v-else v-model="edit[f.k]" :type="f.type === 'number' ? 'number' : 'text'" step="any" class="input" />
      </div>
    </div>
    <template #footer><button class="btn-ghost" @click="edit = null">{{ t('Cancel') }}</button><button class="btn-primary" @click="save">{{ t('Save') }}</button></template>
  </Modal>
</template>
