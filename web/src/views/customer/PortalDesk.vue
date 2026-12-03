<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, ApiError } from '../../api';
import { can, toast } from '../../store';
import { num, tk, date, dateTime } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';

const tab = ref<'orders' | 'slips' | 'points' | 'pods' | 'schemes' | 'users'>('orders');
const sum = ref<any>(null);
const orders = ref<any[]>([]);
const status = ref('pending');
const slips = ref<any[]>([]);
const reds = ref<any[]>([]);
const pods = ref<any[]>([]);
async function load() {
  sum.value = await api.get('/portal/desk/summary');
  orders.value = await api.get(`/portal/desk/orders?status=${status.value}`);
  if (tab.value === 'slips') slips.value = await api.get('/portal/desk/deposits');
  if (tab.value === 'points') reds.value = await api.get('/portal/desk/redemptions');
  if (tab.value === 'pods') pods.value = await api.get('/portal/desk/pods');
}
onMounted(load);
function setTab(t: typeof tab.value) { tab.value = t; load(); }

const conv = ref<any>(null);
function openConvert(o: any) { conv.value = { o, lines: o.lines.map((l: any) => ({ product_id: l.product_id, size_mm: l.size_mm, qty_mt: l.qty_mt, atp_mt: l.atp_mt, rate: l.current_rate })), credit_reason: '', needReason: false }; }
async function doConvert() {
  try {
    const r = await api.post(`/portal/desk/orders/${conv.value.o.id}/convert`, { lines: conv.value.lines.map((l: any) => ({ product_id: l.product_id, qty_mt: +l.qty_mt })), credit_reason: conv.value.credit_reason || undefined }, { quiet: true });
    toast(`DO ${r.do.no} issued${r.do.status === 'pending_approval' ? ' — waiting for credit approval' : ''}`);
    for (const w of r.do.warnings ?? []) toast(w, 'info');
    conv.value = null; await load();
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) { conv.value.needReason = true; toast(e.message, 'error'); } else toast((e as Error).message, 'error');
  }
}
const rej = ref<any>(null);
async function doReject() { await api.post(`/portal/desk/orders/${rej.value.id}/reject`, { reason: rej.value.reason }); toast('Request rejected'); rej.value = null; await load(); }
const img = ref('');
async function showSlip(s: any) { img.value = (await api.get(`/portal/desk/deposits/${s.id}/image`)).image; }
async function decide(r: any, approve: boolean) { await api.post(`/portal/desk/redemptions/${r.id}/decide`, { approve }); toast(approve ? 'Approved' : 'Rejected'); await load(); }
</script>

<template>
  <PageHead title="Portal desk" sub="Dealer order requests → DO, uploaded deposit slips, scheme redemptions and proof of delivery from the driver app." />
  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
    <Kpi label="Order requests waiting" :value="num(sum.pending_orders)" :tone="sum.pending_orders ? 'warn' : 'ok'" />
    <Kpi label="Slips awaiting Accounts" :value="num(sum.pending_slips)" :tone="sum.pending_slips ? 'warn' : 'ok'" to="/payments" />
    <Kpi label="Redemptions pending" :value="num(sum.pending_redemptions)" />
    <Kpi label="PODs today" :value="num(sum.pods_today)" />
  </div>
  <div class="tabs mb-4 overflow-x-auto">
    <span v-for="[k, l] in ([['orders', 'Order requests'], ['slips', 'Deposit slips'], ['points', 'Redemptions'], ['schemes', 'Schemes'], ['pods', 'Proof of delivery'], ['users', 'Portal logins']] as const)" :key="k" :class="['tab whitespace-nowrap', tab === k && 'active']" @click="setTab(k)">{{ l }}</span>
  </div>

  <div v-if="tab === 'orders'">
    <div class="mb-3 flex gap-2"><select v-model="status" class="input w-auto" @change="load"><option value="pending">Pending</option><option value="converted">Converted</option><option value="rejected">Rejected</option><option value="cancelled">Cancelled</option><option value="all">All</option></select></div>
    <div class="grid gap-3 lg:grid-cols-2">
      <div v-for="o in orders" :key="o.id" class="card p-4 text-sm">
        <div class="flex justify-between"><div><b class="text-navy">{{ o.no }}</b> · {{ o.customer_code }} {{ o.customer_name }}</div><Chip :s="o.status === 'converted' ? 'approved' : o.status" /></div>
        <div class="text-xs text-slate-500">{{ dateTime(o.created_at) }} · zone {{ o.zone }}<span v-if="o.preferred_date"> · lift on {{ date(o.preferred_date) }}</span><span v-if="o.delivery_note"> · “{{ o.delivery_note }}”</span></div>
        <table class="tbl mt-2"><thead><tr><th>Size</th><th class="num">MT</th><th class="num">Rate now</th><th class="num">ATP MT</th></tr></thead>
          <tbody><tr v-for="l in o.lines" :key="l.size_mm"><td>{{ l.size_mm }} mm</td><td class="num">{{ num(l.qty_mt, 1) }}</td><td class="num">{{ tk(l.current_rate) }}</td><td :class="['num', l.atp_mt < l.qty_mt ? 'text-bad' : '']">{{ num(l.atp_mt, 1) }}</td></tr></tbody></table>
        <div v-if="o.credit" class="mt-2 text-xs">Credit available <b :class="o.credit.available < o.est_value * 1.15 ? 'text-bad' : 'text-ok'">{{ tk(o.credit.available) }}</b> vs order {{ tk(o.est_value * 1.15) }} incl. VAT<span v-if="o.credit.overdue"> · overdue {{ tk(o.credit.overdue) }}</span></div>
        <div v-if="o.do_no" class="mt-1 text-xs text-ok">→ DO {{ o.do_no }} by {{ o.decided_by }}</div>
        <div v-if="o.reject_reason" class="mt-1 text-xs text-bad">{{ o.reject_reason }}</div>
        <div v-if="o.status === 'pending' && can('sales', 'w')" class="mt-3 flex gap-2"><button class="btn-primary btn-sm" @click="openConvert(o)">Convert to DO</button><button class="btn-ghost btn-sm" @click="rej = { id: o.id, reason: '' }">Reject</button></div>
      </div>
      <div v-if="!orders.length" class="card p-8 text-center text-slate-400 lg:col-span-2">No {{ status === 'all' ? '' : status }} order requests.</div>
    </div>
  </div>

  <div v-else-if="tab === 'slips'" class="card overflow-x-auto">
    <table class="tbl"><thead><tr><th>Uploaded</th><th>Dealer</th><th>Bank / reference</th><th class="num">Amount</th><th>Receipt</th><th>Status</th><th></th></tr></thead>
      <tbody><tr v-for="s in slips" :key="s.id"><td>{{ dateTime(s.created_at) }}<div class="text-xs text-slate-400">by {{ s.created_by }}</div></td><td>{{ s.customer_code }} {{ s.customer_name }}</td><td>{{ s.bank }}<div class="text-xs text-slate-400">{{ s.reference }} · deposited {{ date(s.deposit_date) }}</div></td><td class="num">{{ tk(s.amount) }}</td><td>{{ s.receipt_no }}</td><td><Chip :s="s.status" /><div v-if="s.verified_by" class="text-xs text-slate-400">{{ s.verified_by }}</div></td><td><button class="btn-ghost btn-sm" @click="showSlip(s)">View slip</button></td></tr>
        <tr v-if="!slips.length"><td colspan="7" class="py-8 text-center text-slate-400">No slips uploaded from the portal.</td></tr></tbody></table>
    <p class="p-3 text-xs text-slate-400">Each slip created a pending receipt entered by the dealer. Accounts verifies it on the Payments screen against the bank statement.</p>
  </div>

  <div v-else-if="tab === 'points'" class="card overflow-x-auto">
    <table class="tbl"><thead><tr><th>Date</th><th>Dealer</th><th>Item</th><th class="num">Points</th><th>Status</th><th></th></tr></thead>
      <tbody><tr v-for="r in reds" :key="r.id"><td>{{ date(r.created_at) }}</td><td>{{ r.customer_code }} {{ r.customer_name }}</td><td>{{ r.item }}</td><td class="num">{{ num(r.points) }}</td><td><Chip :s="r.status" /></td><td><template v-if="r.status === 'pending' && can('sales', 'w')"><button class="btn-ok btn-sm mr-1" @click="decide(r, true)">Approve</button><button class="btn-ghost btn-sm" @click="decide(r, false)">Reject</button></template></td></tr>
        <tr v-if="!reds.length"><td colspan="6" class="py-8 text-center text-slate-400">No redemption requests.</td></tr></tbody></table>
  </div>

  <Register v-else-if="tab === 'schemes'" reg="portal_schemes" />

  <div v-else-if="tab === 'pods'" class="card overflow-x-auto">
    <table class="tbl"><thead><tr><th>Captured</th><th>Dispatch</th><th>Customer</th><th>Driver</th><th>Method</th><th>Receiver</th><th>Location</th></tr></thead>
      <tbody><tr v-for="p in pods" :key="p.id"><td>{{ dateTime(p.captured_at) }}</td><td>{{ p.no }}<div class="text-xs text-slate-400">{{ p.vehicle_no }}</div></td><td>{{ p.customer_name }}</td><td>{{ p.driver }}</td><td>{{ p.method }}{{ p.otp_verified ? ' ✓' : '' }}{{ p.photo_bytes ? ' 📷' : '' }}</td><td>{{ p.receiver_name }}</td><td class="text-xs">{{ p.lat ? `${(+p.lat).toFixed(3)}, ${(+p.lng).toFixed(3)}` : '—' }}</td></tr>
        <tr v-if="!pods.length"><td colspan="7" class="py-8 text-center text-slate-400">No proof of delivery captured yet.</td></tr></tbody></table>
  </div>

  <div v-else-if="tab === 'users' && sum" class="card overflow-x-auto">
    <table class="tbl"><thead><tr><th>Login</th><th>Name</th><th>Role</th><th>Linked to</th></tr></thead>
      <tbody><tr v-for="u in sum.portal_users" :key="u.username"><td class="font-mono">{{ u.username }}</td><td>{{ u.name }}</td><td>{{ u.role }}</td><td>{{ u.customer_name || u.vendor_name || (u.role === 'driver' ? 'dispatches by driver name' : '—') }}</td></tr></tbody></table>
  </div>

  <Modal v-if="conv" :title="`Convert ${conv.o.no} to a DO`" @close="conv = null">
    <p class="mb-3 text-sm text-slate-500">{{ conv.o.customer_name }} — the DO goes through the normal credit check. You may reduce quantities.</p>
    <div v-for="l in conv.lines" :key="l.product_id" class="mb-2 grid grid-cols-3 items-center gap-2 text-sm"><span>{{ l.size_mm }} mm · {{ tk(l.rate) }}</span><input v-model="l.qty_mt" type="number" step="0.1" class="input" /><span class="text-xs text-slate-400">ATP {{ num(l.atp_mt, 1) }} MT</span></div>
    <div v-if="conv.needReason" class="mt-3"><label class="label">Credit override reason (goes for approval)</label><input v-model="conv.credit_reason" class="input" /></div>
    <template #footer><button class="btn-ghost" @click="conv = null">Cancel</button><button class="btn-primary" @click="doConvert">{{ conv.needReason ? 'Issue DO for approval' : 'Issue DO' }}</button></template>
  </Modal>
  <Modal v-if="rej" title="Reject order request" @close="rej = null">
    <label class="label">Reason (shown to the dealer)</label><input v-model="rej.reason" class="input" />
    <template #footer><button class="btn-ghost" @click="rej = null">Cancel</button><button class="btn-bad" :disabled="!rej.reason" @click="doReject">Reject</button></template>
  </Modal>
  <div v-if="img" class="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" @click="img = ''"><img v-if="img.startsWith('data:image')" :src="img" class="max-h-full max-w-full rounded" alt="Deposit slip" /><a v-else :href="img" download="slip.pdf" class="btn-primary">Download PDF</a></div>
</template>
