<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { store, can, toast } from '../store';
import { t } from '../i18n';
import { num, tk, date } from '../fmt';
import PageHead from '../components/PageHead.vue';
import Chip from '../components/Chip.vue';
import Modal from '../components/Modal.vue';

const pos = ref<any[]>([]);
const detail = ref<any>(null);
async function load() { pos.value = await api.get('/procurement/pos'); }
onMounted(load);
const open = async (p: any) => (detail.value = await api.get(`/procurement/pos/${p.id}`));

const show = ref(false);
const f = ref<any>({ vendor_id: '', type: 'Local scrap', remarks: '', lines: [] });
const grades = computed(() => (store.meta?.scrap_grades ?? []).filter((g: any) => g.code !== 'RET'));
function openNew() {
  f.value = { vendor_id: '', type: 'Local scrap', remarks: '', lines: [{ scrap_grade_id: grades.value[0].id, qty_mt: 500, rate_per_mt: grades.value[0].rate_per_mt }] };
  show.value = true;
}
const setRate = (l: any) => (l.rate_per_mt = grades.value.find((g: any) => g.id === l.scrap_grade_id)?.rate_per_mt);
const value = computed(() => f.value.lines.reduce((s: number, l: any) => s + l.qty_mt * l.rate_per_mt, 0));
async function submit() {
  const r = await api.post('/procurement/pos', f.value);
  toast(`${r.no} created and sent for approval`);
  show.value = false;
  load();
}
</script>

<template>
  <PageHead :title="t('Procurement')" sub="Scrap purchase orders and rate contracts. A PO's creator can never approve it.">
    <button v-if="can('procurement', 'w')" class="btn-primary" @click="openNew">+ New scrap PO</button>
  </PageHead>

  <div class="card mb-5">
    <div class="card-h">Daily scrap rate board (BDT / MT)</div>
    <div class="grid grid-cols-2 gap-px bg-slate-100 sm:grid-cols-3 lg:grid-cols-5">
      <div v-for="g in grades" :key="g.id" class="bg-white p-3">
        <div class="text-xs text-slate-500">{{ g.name }}</div>
        <div class="font-semibold text-navy tabular-nums">{{ tk(g.rate_per_mt) }}</div>
        <div class="text-[11px] text-slate-400">std deduction {{ g.std_deduction_pct }}% · yield {{ Math.round(g.yield_factor * 100) }}%</div>
      </div>
    </div>
  </div>

  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>PO</th><th>Date</th><th>Supplier</th><th>Type</th><th class="num">Ordered (MT)</th><th class="num">Received (MT)</th><th class="num">Value</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="p in pos" :key="p.id" class="cursor-pointer" @click="open(p)">
          <td class="font-medium text-navy">{{ p.no }}</td><td>{{ date(p.date) }}</td><td>{{ p.vendor_name }}</td><td>{{ p.type }}</td>
          <td class="num">{{ num(p.qty_mt) }}</td>
          <td class="num">{{ num(p.received_mt, 1) }} <span class="text-xs text-slate-400">({{ Math.round((p.received_mt / p.qty_mt) * 100) }}%)</span></td>
          <td class="num">{{ tk(p.value) }}</td><td><Chip :s="p.status" /></td>
        </tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="detail" :title="detail.no" @close="detail = null">
    <div class="mb-3 text-sm">{{ detail.vendor_name }} · {{ detail.type }} · {{ date(detail.date) }} · <Chip :s="detail.status" /></div>
    <table class="tbl">
      <thead><tr><th>Grade</th><th class="num">Qty MT</th><th class="num">Rate</th><th class="num">Received MT</th></tr></thead>
      <tbody><tr v-for="l in detail.lines" :key="l.id"><td>{{ l.name }}</td><td class="num">{{ num(l.qty_mt) }}</td><td class="num">{{ tk(l.rate_per_mt) }}</td><td class="num">{{ num(l.received_mt, 2) }}</td></tr></tbody>
    </table>
    <div class="mt-3 text-xs text-slate-500">Created by {{ detail.created_by }}<span v-if="detail.approved_by"> · decided by {{ detail.approved_by }}</span></div>
  </Modal>

  <Modal v-if="show" title="New scrap purchase order" wide @close="show = false">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">Supplier</label><select v-model.number="f.vendor_id" class="input"><option value="" disabled>Select…</option><option v-for="v in store.meta.vendors" :key="v.id" :value="v.id" :disabled="v.blacklisted">{{ v.name }}</option></select></div>
      <div><label class="label">Type</label><select v-model="f.type" class="input"><option>Local scrap</option><option>Import scrap</option><option>Ship-breaking scrap</option></select></div>
    </div>
    <table class="tbl mt-4">
      <thead><tr><th>Grade</th><th>Qty MT</th><th>Rate / MT</th><th class="num">Value</th><th></th></tr></thead>
      <tbody>
        <tr v-for="(l, i) in f.lines" :key="i">
          <td><select v-model.number="l.scrap_grade_id" class="input" @change="setRate(l)"><option v-for="g in grades" :key="g.id" :value="g.id">{{ g.name }}</option></select></td>
          <td><input v-model.number="l.qty_mt" type="number" class="input w-28" /></td>
          <td><input v-model.number="l.rate_per_mt" type="number" class="input w-32" /></td>
          <td class="num">{{ tk(l.qty_mt * l.rate_per_mt) }}</td>
          <td><button v-if="f.lines.length > 1" class="text-slate-400 hover:text-bad" @click="f.lines.splice(i, 1)">✕</button></td>
        </tr>
      </tbody>
    </table>
    <button class="mt-2 text-sm text-molten" @click="f.lines.push({ scrap_grade_id: grades[1].id, qty_mt: 100, rate_per_mt: grades[1].rate_per_mt })">+ Add grade</button>
    <div class="mt-3"><label class="label">Remarks</label><input v-model="f.remarks" class="input" /></div>
    <template #footer><span class="mr-auto self-center text-sm text-slate-500">Total {{ tk(value) }}</span><button class="btn-ghost" @click="show = false">{{ t('Cancel') }}</button><button class="btn-primary" :disabled="!f.vendor_id" @click="submit">Submit for approval</button></template>
  </Modal>
</template>
