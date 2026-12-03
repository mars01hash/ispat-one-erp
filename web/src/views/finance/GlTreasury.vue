<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { can, store, toast } from '../../store';
import { tk, tkShort, date, pct } from '../../fmt';
import Kpi from '../../components/Kpi.vue';
import Modal from '../../components/Modal.vue';

const loans = ref<any[]>([]);
const sel = ref<any>(null);
const form = ref<any>(null);
const repay = ref<any>(null);
const today = () => store.meta?.today ?? new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const prevMonth = () => { const d = new Date(today().slice(0, 8) + '01'); d.setUTCDate(0); return d.toISOString().slice(0, 7); };
const accrueP = ref(prevMonth());
async function load() {
  loans.value = await api.get('/gl/loans');
  if (sel.value) sel.value = loans.value.find((l) => l.id === sel.value.id) ?? null;
}
onMounted(load);
const active = computed(() => loans.value.filter((l) => l.status === 'active'));
const sum = (k: string) => active.value.reduce((s, l) => s + (l[k] ?? 0), 0);
async function create() { const r = await api.post('/gl/loans', form.value); toast(`${r.no} disbursed and posted`); form.value = null; load(); }
async function accrue() { const r = await api.post('/gl/loans/accrue', { period: accrueP.value }); toast(r.length ? `Interest accrued on ${r.length} facilit(ies)` : 'Nothing to accrue (already done for this month)'); load(); }
async function doRepay() { await api.post(`/gl/loans/${repay.value.id}/repay`, repay.value); toast('Repayment posted'); repay.value = null; load(); }
</script>

<template>
  <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
    <Kpi label="Borrowings outstanding" :value="tkShort(sum('outstanding'))" :sub="`${active.length} facilities`" />
    <Kpi label="Interest accrued, unpaid" :value="tkShort(sum('interest_payable'))" />
    <Kpi label="Interest charged to date" :value="tkShort(sum('interest_accrued'))" />
    <Kpi label="Next instalment" :value="tkShort(active.map((l) => l.next_due?.installment ?? 0).reduce((a, b) => a + b, 0))" :sub="active.find((l) => l.next_due)?.next_due?.due_date ?? ''" />
  </div>
  <div class="mb-3 flex flex-wrap items-end gap-2">
    <template v-if="can('gl', 'w')">
      <div><label class="label">Accrue interest for</label><input v-model="accrueP" type="month" class="input" /></div>
      <button class="btn-ghost" @click="accrue">Accrue</button>
      <div class="flex-1" />
      <button class="btn-primary" @click="form = { lender: '', facility: 'Term loan', principal: null, rate_pct: 11, tenor_months: 36, repayment: 'EMI', start_date: today(), covenant: '' }">+ New facility</button>
    </template>
  </div>
  <div class="card overflow-x-auto">
    <table class="tbl">
      <thead><tr><th>No.</th><th>Lender</th><th>Facility</th><th class="num">Sanctioned</th><th class="num">Rate</th><th>Start</th><th class="num">Tenor</th><th class="num">Outstanding</th><th class="num">Interest payable</th><th>Next due</th><th></th></tr></thead>
      <tbody>
        <tr v-for="l in loans" :key="l.id" class="cursor-pointer" @click="sel = l">
          <td class="text-xs text-navy">{{ l.no }}</td><td>{{ l.lender }}</td><td>{{ l.facility }} <span class="text-xs text-slate-400">({{ l.repayment }})</span></td>
          <td class="num">{{ tkShort(l.principal) }}</td><td class="num">{{ pct(l.rate_pct, 2) }}</td><td>{{ date(l.start_date) }}</td><td class="num">{{ l.tenor_months }} m</td>
          <td class="num font-semibold">{{ tk(l.outstanding) }}</td><td class="num">{{ tk(l.interest_payable) }}</td>
          <td class="text-xs">{{ l.next_due ? `${date(l.next_due.due_date)} · ${tk(l.next_due.installment)}` : '—' }}</td>
          <td @click.stop><button v-if="can('gl', 'w') && l.status === 'active'" class="btn-ghost btn-sm" @click="repay = { id: l.id, date: today(), principal: l.next_due?.principal ?? 0, interest: l.next_due?.interest ?? 0 }">Repay</button></td>
        </tr>
        <tr v-if="!loans.length"><td colspan="11" class="py-8 text-center text-slate-400">No loans or working-capital facilities.</td></tr>
      </tbody>
    </table>
  </div>

  <Modal v-if="sel" :title="`${sel.no} · ${sel.lender}`" wide @close="sel = null">
    <p v-if="sel.covenant" class="mb-3 text-sm"><b>Covenants:</b> {{ sel.covenant }}</p>
    <div class="grid gap-4 lg:grid-cols-2">
      <div>
        <div class="label">Repayment schedule</div>
        <div class="max-h-80 overflow-y-auto rounded-lg border border-slate-200">
          <table class="tbl"><thead><tr><th>#</th><th>Due</th><th class="num">Principal</th><th class="num">Interest</th><th class="num">Balance</th></tr></thead>
            <tbody><tr v-for="s in sel.schedule" :key="s.no" :class="s.due_date < today() ? 'text-slate-400' : ''"><td>{{ s.no }}</td><td>{{ date(s.due_date) }}</td><td class="num">{{ tk(s.principal) }}</td><td class="num">{{ tk(s.interest) }}</td><td class="num">{{ tk(s.balance) }}</td></tr></tbody>
          </table>
        </div>
      </div>
      <div>
        <div class="label">Postings</div>
        <table class="tbl"><thead><tr><th>Date</th><th>Event</th><th class="num">Principal</th><th class="num">Interest</th></tr></thead>
          <tbody><tr v-for="e in sel.events" :key="e.id"><td>{{ date(e.date) }}</td><td>{{ e.type }}{{ e.period ? ` ${e.period}` : '' }}</td><td class="num">{{ e.principal ? tk(e.principal) : '' }}</td><td class="num">{{ e.interest ? tk(e.interest) : '' }}</td></tr></tbody>
        </table>
      </div>
    </div>
  </Modal>

  <Modal v-if="form" title="New loan / facility" @close="form = null">
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="sm:col-span-2"><label class="label">Lender *</label><input v-model="form.lender" class="input" /></div>
      <div><label class="label">Facility</label><select v-model="form.facility" class="input"><option>Term loan</option><option>LTR / working capital</option><option>UPAS</option><option>Overdraft</option><option>Cash credit</option></select></div>
      <div><label class="label">Repayment</label><select v-model="form.repayment" class="input"><option>EMI</option><option>Bullet</option></select></div>
      <div><label class="label">Principal *</label><input v-model.number="form.principal" type="number" class="input" /></div>
      <div><label class="label">Rate % p.a. *</label><input v-model.number="form.rate_pct" type="number" step="0.01" class="input" /></div>
      <div><label class="label">Tenor (months) *</label><input v-model.number="form.tenor_months" type="number" class="input" /></div>
      <div><label class="label">Disbursed on</label><input v-model="form.start_date" type="date" class="input" /></div>
      <div class="sm:col-span-2"><label class="label">Covenants</label><input v-model="form.covenant" class="input" /></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">Posts Dr 1120 bank / Cr {{ form.facility === 'Term loan' ? '2310 term loans' : '2300 short-term loans' }}.</p>
    <template #footer><button class="btn-ghost" @click="form = null">Cancel</button><button class="btn-primary" @click="create">Disburse & post</button></template>
  </Modal>

  <Modal v-if="repay" title="Loan repayment" @close="repay = null">
    <div class="grid gap-3 sm:grid-cols-3">
      <div><label class="label">Date</label><input v-model="repay.date" type="date" class="input" /></div>
      <div><label class="label">Principal</label><input v-model.number="repay.principal" type="number" step="0.01" class="input" /></div>
      <div><label class="label">Interest</label><input v-model.number="repay.interest" type="number" step="0.01" class="input" /></div>
    </div>
    <p class="mt-2 text-xs text-slate-500">Interest is first set against the accrual (2500); any excess goes to finance cost (5700).</p>
    <template #footer><button class="btn-ghost" @click="repay = null">Cancel</button><button class="btn-primary" @click="doRepay">Post repayment</button></template>
  </Modal>
</template>
