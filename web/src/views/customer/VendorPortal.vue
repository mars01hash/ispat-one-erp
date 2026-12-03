<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { store } from '../../store';
import { num, tk, tkShort, date, dateTime, pct } from '../../fmt';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';

const isVendor = computed(() => store.user?.role === 'vendor');
const preview = ref<number | ''>('');
const h = ref<any>(null);
const tab = ref<'pos' | 'mrr' | 'ledger' | 'rates'>('mrr');
const qs = computed(() => (!isVendor.value && preview.value ? `?vendor_id=${preview.value}` : ''));
async function load() { if (isVendor.value || preview.value) h.value = await api.get(`/portal/vendor/home${qs.value}`); }
onMounted(load);
const mrr = ref<any>(null);
async function openMrr(m: any) { mrr.value = await api.get(`/portal/vendor/mrr/${m.id}${qs.value}`); }
</script>

<template>
  <div class="mx-auto max-w-4xl">
    <div v-if="!isVendor" class="card mb-4 flex flex-wrap items-center gap-2 p-3 text-sm">
      <span class="text-slate-500">Staff preview — vendor:</span>
      <select v-model="preview" class="input w-auto flex-1" @change="load"><option value="">Choose…</option><option v-for="v in store.meta?.vendors" :key="v.id" :value="v.id">{{ v.code }} · {{ v.name }}</option></select>
    </div>
    <div v-if="!h" class="card p-10 text-center text-slate-400">{{ isVendor ? 'Loading…' : 'Choose a vendor to preview their portal.' }}</div>
    <template v-else>
      <div class="mb-4 rounded-xl bg-navy p-4 text-white">
        <div class="text-xs text-slate-300">{{ h.vendor.code }} · {{ h.vendor.type }} · {{ h.vendor.origin }}</div>
        <div class="text-lg font-semibold">{{ h.vendor.name }}</div>
        <div class="mt-3 grid grid-cols-3 gap-2 text-center">
          <div><div class="text-[11px] text-slate-300">Payable to you</div><div class="font-semibold">{{ tkShort(h.payable) }}</div></div>
          <div><div class="text-[11px] text-slate-300">This month</div><div class="font-semibold">{{ num(h.mtd.mt, 1) }} MT · {{ h.mtd.loads }} loads</div></div>
          <div><div class="text-[11px] text-slate-300">Avg deduction</div><div class="font-semibold">{{ pct(h.mtd.deduction_pct, 2) }}</div></div>
        </div>
      </div>
      <div class="mb-3 flex gap-1 overflow-x-auto">
        <button v-for="[k, l] in ([['mrr', 'Receipts (MRR)'], ['pos', 'Purchase orders'], ['ledger', 'Payable ledger'], ['rates', 'Scrap rate board']] as const)" :key="k" :class="['shrink-0 rounded-full px-3.5 py-1.5 text-sm', tab === k ? 'bg-molten text-white' : 'border border-slate-200 bg-white text-slate-600']" @click="tab = k">{{ l }}</button>
      </div>
      <div v-if="tab === 'mrr'" class="card overflow-x-auto">
        <table class="tbl"><thead><tr><th>MRR</th><th>Truck</th><th class="num">Your weight</th><th class="num">Net</th><th class="num">Deduction</th><th class="num">Accepted</th><th class="num">Amount</th></tr></thead>
          <tbody><tr v-for="m in h.mrrs" :key="m.id" class="cursor-pointer" @click="openMrr(m)"><td><div class="font-medium text-navy">{{ m.no }}</div><div class="text-xs text-slate-400">{{ dateTime(m.graded_at) }}</div></td><td>{{ m.vehicle_no }}</td><td class="num">{{ num(m.supplier_weight_kg) }}</td><td class="num">{{ num(m.net_kg) }}</td><td class="num">{{ num(m.deduction_kg) }} <span class="text-xs text-slate-400">({{ pct(m.deduction_pct, 2) }})</span></td><td class="num">{{ num(m.accepted_kg) }}</td><td class="num">{{ tk(m.amount) }}</td></tr>
            <tr v-if="!h.mrrs.length"><td colspan="7" class="py-8 text-center text-slate-400">No receipts yet.</td></tr></tbody></table>
      </div>
      <div v-else-if="tab === 'pos'" class="space-y-3">
        <div v-for="p in h.pos" :key="p.id" class="card p-3 text-sm">
          <div class="flex justify-between"><b class="text-navy">{{ p.no }}</b><Chip :s="p.status" /></div>
          <div class="text-xs text-slate-500">{{ date(p.date) }} · {{ p.type }} · {{ num(p.received_mt, 1) }} / {{ num(p.qty_mt, 1) }} MT received · {{ tk(p.value) }}</div>
          <div class="mt-2 h-1.5 overflow-hidden rounded bg-slate-100"><div class="h-full bg-ok" :style="{ width: Math.min(100, (p.received_mt / Math.max(1, p.qty_mt)) * 100) + '%' }" /></div>
          <div class="mt-1 flex flex-wrap gap-1"><span v-for="l in p.lines" :key="l.code" class="chip bg-slate-100 text-slate-600">{{ l.code }} {{ num(l.qty_mt) }} MT @ {{ tk(l.rate_per_mt) }}</span></div>
        </div>
        <div v-if="!h.pos.length" class="card p-8 text-center text-slate-400">No purchase orders.</div>
      </div>
      <div v-else-if="tab === 'ledger'" class="card overflow-x-auto">
        <table class="tbl"><thead><tr><th>Date</th><th>Document</th><th class="num">Billed</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead>
          <tbody><tr v-for="(l, i) in h.ledger" :key="i"><td>{{ date(l.date) }}</td><td>{{ l.doc_type }} {{ l.doc_no }}<div class="text-xs text-slate-400">{{ l.narration }}</div></td><td class="num">{{ l.credit ? tk(l.credit) : '' }}</td><td class="num">{{ l.debit ? tk(l.debit) : '' }}</td><td class="num">{{ tk(l.balance) }}</td></tr>
            <tr v-if="!h.ledger.length"><td colspan="5" class="py-8 text-center text-slate-400">No entries.</td></tr></tbody></table>
      </div>
      <div v-else class="card overflow-x-auto">
        <div class="card-h">Today's scrap rate board <span class="text-xs font-normal text-slate-400">৳ / MT accepted weight</span></div>
        <table class="tbl"><thead><tr><th>Grade</th><th class="num">Rate</th><th class="num">Std deduction</th><th class="num">Your last PO rate</th></tr></thead>
          <tbody><tr v-for="r in h.rates" :key="r.code"><td><b>{{ r.code }}</b> <span class="text-xs text-slate-500">{{ r.name }}</span></td><td class="num">{{ tk(r.rate_per_mt) }}</td><td class="num">{{ pct(r.std_deduction_pct) }}</td><td class="num">{{ tk(r.your_last_po_rate) }}</td></tr></tbody></table>
      </div>
    </template>
    <Modal v-if="mrr" :title="`MRR ${mrr.no}`" @close="mrr = null">
      <div class="mb-2 text-sm">Truck {{ mrr.vehicle_no }} · PO {{ mrr.po_no || '—' }} · gross {{ num(mrr.gross_kg) }} · tare {{ num(mrr.tare_kg) }} · net {{ num(mrr.net_kg) }} kg</div>
      <table class="tbl"><thead><tr><th>Grade</th><th class="num">Share</th><th class="num">Moist./dust/NF/other %</th><th class="num">Deduction kg</th><th class="num">Accepted</th><th class="num">Amount</th></tr></thead>
        <tbody><tr v-for="l in mrr.lines" :key="l.code"><td>{{ l.code }}</td><td class="num">{{ l.pct }}%</td><td class="num">{{ l.moisture_pct }}/{{ l.dust_pct }}/{{ l.nonferrous_pct }}/{{ l.other_pct }}</td><td class="num">{{ num(l.deduction_kg) }}</td><td class="num">{{ num(l.accepted_kg) }}</td><td class="num">{{ tk(l.amount) }}</td></tr></tbody></table>
      <div v-if="mrr.remarks" class="mt-2 text-xs text-slate-500">{{ mrr.remarks }}</div>
    </Modal>
  </div>
</template>
