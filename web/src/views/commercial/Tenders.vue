<script setup lang="ts">
// Module 32 — Tenders, e-GP & bank guarantees.
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { num, tk, tkShort, date, pct } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Kpi from '../../components/Kpi.vue';
import Chip from '../../components/Chip.vue';
import Modal from '../../components/Modal.vue';
import Register from '../../components/Register.vue';

type Tab = 'tenders' | 'bgs' | 'contracts' | 'analysis';
const tab = ref<Tab>('tenders');
const w = computed(() => can('tenders', 'w'));
const sum = ref<any>(null), bgs = ref<any[]>([]), tenders = ref<any[]>([]), an = ref<any>(null);
const regKey = ref(0);
async function load() {
  [sum.value, bgs.value, tenders.value, an.value] = await Promise.all([api.get('/tenders/summary'), api.get('/tenders/bgs'), api.get('/reg/tender_tenders'), api.get('/tenders/analysis')]);
}
onMounted(load);
const changed = () => { load(); };
const actionable = computed(() => tenders.value.filter((t) => (t.status === 'preparing' && !t.boq_approved_by) || t.status === 'won'));
const pendingApproval = ref<Set<number>>(new Set());
async function requestBoq(t: any) {
  await api.post(`/tenders/${t.id}/request-boq-approval`);
  pendingApproval.value.add(t.id);
  toast('BOQ pricing sent for approval');
}
const award = ref<any>(null);
async function doAward() {
  await api.post(`/tenders/${award.value.t.id}/award`, award.value);
  toast('Contract created from NOA');
  award.value = null;
  regKey.value++;
  load();
}
const renew = ref<any>(null);
async function doRenew() {
  await api.post(`/tenders/bgs/${renew.value.b.id}/renew`, { new_expiry: renew.value.new_expiry, commission_pct_qtr: renew.value.commission_pct_qtr });
  toast('BG renewed');
  renew.value = null;
  load();
}
async function bgStatus(b: any, to: string) {
  await api.post(`/reg/tender_bgs/${b.id}/status`, { to });
  toast(`BG ${b.bg_no} ${to}`);
  load();
}
const stateChip: Record<string, string> = { ok: 'bg-ok/10 text-ok', expiring: 'bg-warn/15 text-amber-700', critical: 'bg-bad/10 text-bad', expired_unreleased: 'bg-bad/10 text-bad' };
const bgFilter = ref<'active' | 'all'>('active');
const shownBgs = computed(() => bgs.value.filter((b) => bgFilter.value === 'all' || b.status === 'active'));
</script>

<template>
  <PageHead title="Tenders, e-GP & Bank Guarantees" sub="Deadlines, BOQ approval before submission (preparer cannot approve), bid security, award & contract, BG register with renewal alerts, win/loss." />
  <div v-if="sum" class="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
    <Kpi label="Under preparation" :value="num(sum.preparing)" :sub="`${sum.due_7} due within 7 days`" :tone="sum.due_7 ? 'warn' : undefined" />
    <Kpi label="Submitted, awaiting result" :value="num(sum.submitted.n)" :sub="tkShort(sum.submitted.v)" />
    <Kpi label="Win rate" :value="sum.win_rate != null ? pct(sum.win_rate, 0) : '—'" tone="accent" />
    <Kpi label="Live contracts" :value="tkShort(sum.contracts.v)" :sub="`retention ${tkShort(sum.contracts.r)}`" />
    <Kpi label="BGs issued (live)" :value="tkShort(sum.bg_issued)" :sub="`margin held ${tkShort(sum.bg_margin)}`" />
    <Kpi label="BGs expiring ≤30 d" :value="num(sum.bg_expiring_30)" :tone="sum.bg_expiring_30 ? 'bad' : 'ok'" />
  </div>
  <div class="tabs mb-4">
    <span v-for="[k, l] in ([['tenders', 'Tenders'], ['bgs', 'Bank guarantees'], ['contracts', 'Contracts & retention'], ['analysis', 'Win / loss']] as [Tab, string][])" :key="k" :class="['tab', tab === k && 'active']" @click="tab = k">{{ l }}</span>
  </div>

  <template v-if="tab === 'tenders'">
    <div v-if="w && actionable.length" class="card mb-4">
      <div class="card-h">Needs action</div>
      <div class="divide-y divide-slate-100">
        <div v-for="t in actionable" :key="t.id" class="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
          <div><span class="font-medium text-navy">{{ t.no }}</span> · {{ t.title }} <span class="text-xs text-slate-500">· {{ t.procuring_entity }} · deadline {{ date(t.submission_deadline) }} · {{ tk(t.bid_value) }}</span></div>
          <button v-if="t.status === 'preparing'" class="btn-ghost btn-sm" :disabled="pendingApproval.has(t.id)" @click="requestBoq(t)">{{ pendingApproval.has(t.id) ? 'Approval requested' : 'Request BOQ approval' }}</button>
          <button v-else class="btn-primary btn-sm" @click="award = { t, noa_no: '', noa_date: store.meta?.today, contract_value: t.bid_value, completion_date: '', ld_pct_per_week: 0.5, ld_cap_pct: 10, retention_pct: 5, perf_security_pct: 10 }">Award &amp; create contract</button>
        </div>
      </div>
    </div>
    <Register :key="'t' + regKey" reg="tender_tenders" @changed="changed" />
  </template>

  <template v-if="tab === 'bgs'">
    <div class="mb-3 flex items-center gap-2">
      <select v-model="bgFilter" class="input w-auto"><option value="active">Live BGs</option><option value="all">All BGs</option></select>
      <span class="text-xs text-slate-500">New BGs are recorded in the register below; issued BGs post margin and commission automatically.</span>
    </div>
    <div class="card mb-4 overflow-x-auto">
      <table class="tbl">
        <thead><tr><th>BG</th><th>Direction / type</th><th>Bank</th><th>Beneficiary / applicant</th><th class="num">Amount</th><th class="num">Margin</th><th>Expiry</th><th>Status</th><th></th></tr></thead>
        <tbody>
          <tr v-for="b in shownBgs" :key="b.id">
            <td class="font-medium text-navy">{{ b.bg_no }}<div class="text-xs text-slate-400">{{ b.no }}{{ b.tender_no ? ' · ' + b.tender_no : '' }}</div></td>
            <td>{{ b.direction }}<div class="text-xs text-slate-500">{{ b.bg_type }}</div></td><td>{{ b.bank }}</td><td class="max-w-56 truncate">{{ b.party }}</td>
            <td class="num">{{ tk(b.amount) }}</td><td class="num">{{ b.margin_amt ? tk(b.margin_amt) : '—' }}</td>
            <td><span :class="['chip', stateChip[b.state] ?? 'bg-slate-100 text-slate-500']">{{ date(b.expiry_date) }}</span><div v-if="b.status === 'active'" class="text-[11px] text-slate-400">{{ b.days_left < 0 ? `${-b.days_left} d past` : `${b.days_left} d left` }}</div></td>
            <td><Chip :s="b.status" /></td>
            <td class="whitespace-nowrap">
              <template v-if="w && b.status === 'active'">
                <button class="btn-ghost btn-sm mr-1" @click="renew = { b, new_expiry: '', commission_pct_qtr: b.commission_pct_qtr }">Renew</button>
                <button class="btn-ghost btn-sm" @click="bgStatus(b, 'released')">Release</button>
              </template>
            </td>
          </tr>
          <tr v-if="!shownBgs.length"><td colspan="9" class="py-8 text-center text-slate-400">No bank guarantees.</td></tr>
        </tbody>
      </table>
    </div>
    <Register reg="tender_bgs" @changed="changed" />
  </template>

  <Register v-if="tab === 'contracts'" :key="'c' + regKey" reg="tender_contracts" />

  <div v-if="tab === 'analysis' && an" class="grid gap-4 lg:grid-cols-2">
    <div v-for="[title, rows] in ([['By channel', an.by_channel], ['By customer type', an.by_customer_type], ['Lost to competitor', an.by_competitor]] as [string, any[]][])" :key="title" class="card overflow-x-auto">
      <div class="card-h">{{ title }}</div>
      <table class="tbl"><thead><tr><th></th><th class="num">Bids</th><th class="num">Won</th><th class="num">Lost</th><th class="num">Win rate</th><th class="num">Avg gap vs L1</th><th class="num">Value won</th></tr></thead>
        <tbody><tr v-for="r in rows" :key="r.key"><td>{{ r.key }}</td><td class="num">{{ r.bids }}</td><td class="num">{{ r.won }}</td><td class="num">{{ r.lost }}</td><td class="num">{{ pct(r.win_rate, 0) }}</td><td class="num">{{ r.avg_gap_pct != null ? pct(r.avg_gap_pct, 2) : '—' }}</td><td class="num">{{ tkShort(r.value_won) }}</td></tr>
          <tr v-if="!rows.length"><td colspan="7" class="py-6 text-center text-slate-400">No decided tenders yet.</td></tr></tbody></table>
    </div>
    <div class="card overflow-x-auto">
      <div class="card-h">Loss reasons</div>
      <table class="tbl"><tbody><tr v-for="r in an.by_reason" :key="r.reason"><td>{{ r.reason }}</td><td class="num">{{ r.n }}</td></tr>
        <tr v-if="!an.by_reason.length"><td class="py-6 text-center text-slate-400">No losses recorded.</td></tr></tbody></table>
    </div>
  </div>

  <Modal v-if="award" :title="`Award · ${award.t.no}`" @close="award = null">
    <div class="grid grid-cols-2 gap-3">
      <div><label class="label">NOA no</label><input v-model="award.noa_no" class="input" /></div><div><label class="label">NOA date</label><input v-model="award.noa_date" type="date" class="input" /></div>
      <div><label class="label">Contract value ৳</label><input v-model.number="award.contract_value" type="number" class="input" /></div><div><label class="label">Completion due</label><input v-model="award.completion_date" type="date" class="input" /></div>
      <div><label class="label">LD % per week</label><input v-model.number="award.ld_pct_per_week" type="number" class="input" /></div><div><label class="label">LD cap %</label><input v-model.number="award.ld_cap_pct" type="number" class="input" /></div>
      <div><label class="label">Performance security %</label><input v-model.number="award.perf_security_pct" type="number" class="input" /></div><div><label class="label">Retention %</label><input v-model.number="award.retention_pct" type="number" class="input" /></div>
    </div>
    <template #footer><button class="btn-ghost" @click="award = null">Cancel</button><button class="btn-primary" :disabled="!award.noa_no" @click="doAward">Create contract</button></template>
  </Modal>
  <Modal v-if="renew" :title="`Renew BG ${renew.b.bg_no}`" @close="renew = null">
    <p class="mb-3 text-sm text-slate-500">Current expiry {{ date(renew.b.expiry_date) }}. Margin is carried over; commission is charged for the extension.</p>
    <div class="grid grid-cols-2 gap-3"><div><label class="label">New expiry</label><input v-model="renew.new_expiry" type="date" class="input" /></div><div><label class="label">Commission % / quarter</label><input v-model.number="renew.commission_pct_qtr" type="number" class="input" /></div></div>
    <template #footer><button class="btn-ghost" @click="renew = null">Cancel</button><button class="btn-primary" :disabled="!renew.new_expiry" @click="doRenew">Renew</button></template>
  </Modal>
</template>
