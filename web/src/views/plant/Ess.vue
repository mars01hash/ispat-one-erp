<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../api';
import { toast } from '../../store';
import { num, tk, date } from '../../fmt';
import PageHead from '../../components/PageHead.vue';
import Chip from '../../components/Chip.vue';

const me = ref<any>(null), err = ref('');
const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const f = ref<any>({ type: 'CL', from_date: today, to_date: today, reason: '' });
async function load() {
  try { me.value = await api.get('/ess/me', { quiet: true }); } catch (e: any) { err.value = e.message; }
}
onMounted(load);
const days = computed(() => (f.value.to_date >= f.value.from_date ? Math.round((Date.parse(f.value.to_date) - Date.parse(f.value.from_date)) / 86400_000) + 1 : 0));
async function apply() {
  const r = await api.post('/ess/leave', f.value);
  toast(`Leave ${r.no} submitted to HR (${r.days} day(s))`);
  f.value = { type: 'CL', from_date: today, to_date: today, reason: '' };
  load();
}
async function withdraw(l: any) { await api.post(`/ess/leave/${l.id}/cancel`); toast(`${l.no} withdrawn`, 'info'); load(); }
const ST: Record<string, string> = { P: 'present', A: 'absent', L: 'leave', W: 'weekly off', H: 'holiday' };
const thisMonth = computed(() => (me.value?.attendance ?? []).filter((a: any) => a.date.slice(0, 7) === today.slice(0, 7)));
</script>

<template>
  <PageHead title="My HR" sub="Your payslips, leave balance, attendance and leave applications." />
  <div v-if="err" class="card p-6 text-sm text-slate-600">{{ err }}</div>
  <template v-if="me">
    <div class="card mb-4 grid gap-3 p-4 text-sm md:grid-cols-4">
      <div><div class="text-xs text-slate-500">Employee</div><b>{{ me.employee.name }}</b> · {{ me.employee.code }}</div>
      <div><div class="text-xs text-slate-500">Position</div>{{ me.employee.designation }} · {{ me.employee.department }}</div>
      <div><div class="text-xs text-slate-500">Shift group / joined</div>{{ me.employee.shift_group }} · {{ date(me.employee.join_date) }}</div>
      <div><div class="text-xs text-slate-500">Salary paid to</div>{{ me.employee.pay_mode }} {{ me.employee.account_no }}</div>
    </div>
    <div class="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
      <div v-for="b in me.balances.filter((x: any) => x.paid)" :key="b.code" class="card p-4"><div class="text-xs text-slate-500">{{ b.name }}</div><div class="text-2xl font-semibold text-navy">{{ num(b.balance, 1) }}</div><div class="text-xs text-slate-400">{{ num(b.taken) }} taken{{ b.pending ? ` · ${b.pending} pending` : '' }}</div></div>
    </div>
    <div class="grid gap-4 lg:grid-cols-2">
      <div class="card">
        <div class="card-h">Payslips</div>
        <table class="tbl"><thead><tr><th>Month</th><th class="num">Gross</th><th class="num">Deductions</th><th class="num">Net pay</th><th></th></tr></thead>
          <tbody><tr v-for="p in me.payslips" :key="p.id"><td>{{ p.month }}</td><td class="num">{{ tk(p.gross) }}</td><td class="num">{{ tk(p.total_deduction) }}</td><td class="num font-semibold">{{ tk(p.net) }}</td><td><a :href="`/print/payslip/${p.id}`" target="_blank" class="text-molten">View / print</a></td></tr></tbody></table>
        <p v-if="!me.payslips.length" class="p-4 text-sm text-slate-500">No released payslips yet — they appear once payroll is approved.</p>
      </div>
      <div class="card p-4">
        <div class="mb-2 text-xs font-semibold text-slate-500 uppercase">Apply for leave</div>
        <div class="grid grid-cols-2 gap-2">
          <div class="col-span-2"><label class="label">Leave type</label><select v-model="f.type" class="input"><option v-for="t in me.leave_types" :key="t.code" :value="t.code">{{ t.name }}</option></select></div>
          <div><label class="label">From</label><input v-model="f.from_date" type="date" class="input" /></div>
          <div><label class="label">To</label><input v-model="f.to_date" type="date" :min="f.from_date" class="input" /></div>
          <div class="col-span-2"><label class="label">Reason</label><input v-model="f.reason" class="input" /></div>
        </div>
        <div class="mt-3 flex items-center justify-between"><span class="text-sm text-slate-500">{{ days }} day(s)</span><button class="btn-primary" :disabled="!days || !f.reason" @click="apply">Submit to HR</button></div>
      </div>
    </div>
    <div class="mt-4 grid gap-4 lg:grid-cols-2">
      <div class="card overflow-x-auto"><div class="card-h">My leave applications</div>
        <table class="tbl"><tbody><tr v-for="l in me.leaves" :key="l.id"><td>{{ l.no }}</td><td>{{ l.type }}</td><td>{{ date(l.from_date) }} – {{ date(l.to_date) }}</td><td class="num">{{ l.days }} d</td><td><Chip :s="l.status" /></td><td><button v-if="l.status === 'applied'" class="btn-ghost btn-sm" @click="withdraw(l)">Withdraw</button></td></tr></tbody></table>
        <p v-if="!me.leaves.length" class="p-4 text-sm text-slate-500">No applications.</p></div>
      <div class="card overflow-x-auto"><div class="card-h">Attendance this month <span class="text-xs font-normal text-slate-500">{{ thisMonth.filter((a: any) => a.status === 'P').length }} present · OT {{ thisMonth.reduce((s: number, a: any) => s + a.ot_hours, 0) }} h</span></div>
        <table class="tbl"><tbody><tr v-for="a in thisMonth" :key="a.date"><td>{{ date(a.date) }}</td><td>{{ a.shift }}</td><td><Chip :s="a.status === 'P' ? 'ok' : a.status === 'A' ? 'danger' : 'pending'" :label="ST[a.status]" /></td><td>{{ a.in_time ?? '' }}{{ a.out_time ? ' – ' + a.out_time : '' }}</td><td class="num">{{ a.ot_hours ? `OT ${a.ot_hours} h` : '' }}</td></tr></tbody></table>
        <p v-if="!thisMonth.length" class="p-4 text-sm text-slate-500">No attendance recorded this month yet.</p></div>
    </div>
  </template>
</template>
