<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { tk, date, dateTime } from '../../fmt';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Attachments from './Attachments.vue';

const emit = defineEmits<{ changed: [] }>();
const rows = ref<any[]>([]);
const status = ref('');
const accounts = ref<any[]>([]);
const ccs = ref<any[]>([]);
const sel = ref<any>(null);
const remarks = ref('');
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const blank = () => ({ date: today(), narration: '', lines: [{ account_code: '', debit: null as number | null, credit: null as number | null, cost_center: '', memo: '' }, { account_code: '', debit: null, credit: null, cost_center: '', memo: '' }] });
const form = ref<any>(null);
const load = async () => (rows.value = await api.get(`/gl/jv?status=${status.value}`));
onMounted(async () => { [accounts.value, ccs.value] = await Promise.all([api.get('/gl/accounts'), api.get('/gl/cost-centers')]); load(); });
const dr = computed(() => (form.value?.lines ?? []).reduce((s: number, l: any) => s + (+l.debit || 0), 0));
const cr = computed(() => (form.value?.lines ?? []).reduce((s: number, l: any) => s + (+l.credit || 0), 0));
const balanced = computed(() => dr.value > 0 && Math.abs(dr.value - cr.value) < 0.005);
async function save() {
  const r = await api.post('/gl/jv', form.value);
  toast(`${r.no} submitted for approval`);
  form.value = null;
  load(); emit('changed');
}
async function decide(decision: 'approved' | 'rejected') {
  const r = await api.post(`/gl/jv/${sel.value.id}/decide`, { decision, remarks: remarks.value });
  toast(`${r.no} ${r.status}`);
  sel.value = null; remarks.value = '';
  load(); emit('changed');
}
async function resubmit(v: any) { await api.post(`/gl/jv/${v.id}/submit`); toast(`${v.no} resubmitted`); sel.value = null; load(); }
</script>

<template>
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <select v-model="status" class="input w-auto" @change="load"><option value="">All vouchers</option><option value="pending">Pending approval</option><option value="posted">Posted</option><option value="rejected">Rejected</option><option value="reversed">Reversed</option></select>
    <span class="text-sm text-slate-500">Maker–checker: a voucher posts only when someone other than its maker approves it (finance controller up to the matrix limit, MD above).</span>
    <div class="flex-1" />
    <button v-if="can('gl', 'w')" class="btn-primary" @click="form = blank()">+ Journal voucher</button>
  </div>
  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>No.</th><th>Date</th><th>Narration</th><th>Maker</th><th>Checker</th><th class="num">Amount</th><th>Status</th></tr></thead>
      <tbody>
        <tr v-for="v in rows" :key="v.id" class="cursor-pointer" @click="sel = v">
          <td class="text-xs font-medium text-navy">{{ v.no }}</td><td>{{ date(v.date) }}</td><td class="max-w-md truncate">{{ v.narration }}</td>
          <td class="text-xs">{{ v.created_by }}</td><td class="text-xs">{{ v.approved_by ?? '' }}</td><td class="num">{{ tk(v.total) }}</td>
          <td><Chip :s="v.status" /><span v-if="v.can_decide" class="chip ml-1 bg-molten/10 text-molten">your action</span></td>
        </tr>
        <tr v-if="!rows.length"><td colspan="7" class="py-8 text-center text-slate-400">No vouchers.</td></tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="form" title="New journal voucher" wide @close="form = null">
    <div class="mb-3 grid gap-3 md:grid-cols-4">
      <div><label class="label">Date *</label><input v-model="form.date" type="date" class="input" /></div>
      <div class="md:col-span-3"><label class="label">Narration *</label><input v-model="form.narration" class="input" placeholder="What is this entry for?" /></div>
    </div>
    <table class="tbl">
      <thead><tr><th>Account</th><th>Cost centre</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th><th></th></tr></thead>
      <tbody>
        <tr v-for="(l, i) in form.lines" :key="i">
          <td><select v-model="l.account_code" class="input min-w-56"><option value="">—</option><option v-for="a in accounts" :key="a.code" :value="a.code">{{ a.code }} · {{ a.name }}</option></select></td>
          <td><select v-model="l.cost_center" class="input"><option value="">—</option><option v-for="c in ccs" :key="c.code" :value="c.code">{{ c.code }}</option></select></td>
          <td><input v-model="l.memo" class="input" /></td>
          <td><input v-model.number="l.debit" type="number" step="0.01" class="input w-32 text-right" @input="l.debit && (l.credit = null)" /></td>
          <td><input v-model.number="l.credit" type="number" step="0.01" class="input w-32 text-right" @input="l.credit && (l.debit = null)" /></td>
          <td><button v-if="form.lines.length > 2" class="text-slate-400 hover:text-bad" @click="form.lines.splice(i, 1)">✕</button></td>
        </tr>
        <tr class="font-semibold"><td colspan="3"><button class="btn-ghost btn-sm" @click="form.lines.push({ account_code: '', debit: null, credit: null, cost_center: '', memo: '' })">+ line</button></td><td class="num">{{ tk(dr, 2) }}</td><td class="num">{{ tk(cr, 2) }}</td><td></td></tr>
      </tbody>
    </table>
    <p :class="['mt-2 text-sm', balanced ? 'text-ok' : 'text-bad']">{{ balanced ? 'Balanced' : `Difference ${tk(dr - cr, 2)}` }}</p>
    <template #footer>
      <button class="btn-ghost" @click="form = null">Cancel</button>
      <button class="btn-primary" :disabled="!balanced || !form.narration" @click="save">Submit for approval</button>
    </template>
  </Modal>

  <Modal v-if="sel" :title="`Journal voucher ${sel.no}`" wide @close="sel = null">
    <div class="mb-2 flex flex-wrap items-center gap-3 text-sm"><Chip :s="sel.status" /><span>{{ date(sel.date) }}</span><span class="text-slate-500">maker {{ sel.created_by }} · {{ dateTime(sel.created_at) }}</span><span v-if="sel.approved_by" class="text-slate-500">checker {{ sel.approved_by }} · {{ dateTime(sel.decided_at) }}</span></div>
    <p class="mb-3">{{ sel.narration }}</p>
    <table class="tbl">
      <thead><tr><th>Account</th><th>CC</th><th>Memo</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
      <tbody><tr v-for="l in sel.lines" :key="l.id"><td>{{ l.account_code }} · {{ l.account_name }}</td><td>{{ l.cost_center ?? '' }}</td><td class="text-xs">{{ l.memo ?? '' }}</td><td class="num">{{ l.debit ? tk(l.debit, 2) : '' }}</td><td class="num">{{ l.credit ? tk(l.credit, 2) : '' }}</td></tr></tbody>
    </table>
    <p v-if="sel.reject_reason" class="mt-2 text-sm text-bad">Rejected: {{ sel.reject_reason }}</p>
    <Attachments entity="gl_jv" :entity-id="sel.id" module="gl" />
    <template #footer>
      <template v-if="sel.can_decide">
        <input v-model="remarks" class="input mr-auto max-w-xs" placeholder="Remarks" />
        <button class="btn-bad" @click="decide('rejected')">Reject</button>
        <button class="btn-ok" @click="decide('approved')">Approve & post</button>
      </template>
      <span v-else-if="sel.status === 'pending'" class="mr-auto text-xs text-slate-400">{{ sel.created_by === store.user?.username ? 'You prepared this voucher — another approver must decide.' : 'Not in your approval authority.' }}</span>
      <button v-if="sel.status === 'rejected' && sel.created_by === store.user?.username" class="btn-ghost" @click="resubmit(sel)">Resubmit</button>
      <button class="btn-ghost" @click="sel = null">Close</button>
    </template>
  </Modal>
</template>
